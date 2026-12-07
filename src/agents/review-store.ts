/**
 * 审核存档纯逻辑层:待审队列 / 状态机转移 / 取代标记。
 *
 * 状态机(设计文档 §5):pending(含无 status 的一期旧档)→ approved | revision_requested;
 * approved 为终态。修订不改原稿状态,只追加 supersededBy 字段(内容永不改写)。
 * 审核状态写在存档 JSON 里(跟着稿件走),不做独立台账。
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { CopyRecord } from "./copy-tools.js";

/** 卖点覆盖率低于此比例视为低覆盖(队列标 ⚠️);与批量报告共用同一阈值 */
export const LOW_COVERAGE_THRESHOLD = 2 / 3;

export type ReviewStatus = "pending" | "approved" | "revision_requested";

export interface ReviewFilter {
  sku?: string;
  formId?: string;
}

export interface ReviewItem {
  /** 存档文件名(队列内的稿件 id) */
  file: string;
  record: CopyRecord;
  savedAt: string;
  /** 版本链深度:1 = 原稿,2 = 第一次修订…… */
  chainDepth: number;
  lowCoverage: boolean;
}

export type ReviewOpResult = { ok: true; error?: undefined } | { ok: false; error: string };

export type LoadCopyResult = { record: CopyRecord; error?: undefined } | { record?: undefined; error: string };

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 只接受 copiesDir 下的纯文件名(防路径穿越),读取并解析一条存档;失败抛错且含文件名 */
function readRecord(copiesDir: string, file: string): CopyRecord {
  if (!file || file.includes("/") || file.includes("\\") || !file.endsWith(".json")) {
    throw new Error(`非法存档名:${file}`);
  }
  let rec: unknown;
  try {
    rec = JSON.parse(readFileSync(join(copiesDir, file), "utf8"));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") throw new Error(`存档不存在:${file}`);
    throw new Error(`存档解析失败:${file}(${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isPlainObject(rec)) throw new Error(`存档不是 JSON 对象:${file}`);
  return rec as unknown as CopyRecord;
}

function statusOf(rec: CopyRecord): ReviewStatus {
  return rec.status ?? "pending";
}

function writeRecord(copiesDir: string, file: string, rec: CopyRecord): void {
  writeFileSync(join(copiesDir, file), JSON.stringify(rec, null, 2), "utf8");
}

/** 待审队列:pending(含无 status 旧档),按 savedAt 升序(先入先审);坏 JSON fail-fast 抛错 */
export function listQueue(copiesDir: string, filter?: ReviewFilter): ReviewItem[] {
  if (!existsSync(copiesDir)) return [];
  const all = new Map<string, CopyRecord>();
  for (const name of readdirSync(copiesDir)) {
    if (!name.endsWith(".json")) continue;
    all.set(name, readRecord(copiesDir, name));
  }
  const items: ReviewItem[] = [];
  for (const [file, record] of all) {
    if (statusOf(record) !== "pending") continue;
    if (filter?.sku && record.sku !== filter.sku) continue;
    if (filter?.formId && record.formId !== filter.formId) continue;
    let depth = 1;
    let cur = record;
    const seen = new Set<string>([file]);
    // 链深度语义:断链(父文件缺失)也计入深度,即"自称是修订版"即 v2;环由 seen 集合终止
    while (cur.revisionOf && !seen.has(cur.revisionOf)) {
      seen.add(cur.revisionOf);
      depth += 1;
      const next = all.get(cur.revisionOf);
      if (!next) break; // 断链:目标文件不存在,深度按已知链算
      cur = next;
    }
    const ratio = record.coverage?.sellingPointRatio;
    items.push({
      file,
      record,
      savedAt: record.savedAt ?? "",
      chainDepth: depth,
      lowCoverage: ratio !== undefined && ratio < LOW_COVERAGE_THRESHOLD,
    });
  }
  items.sort((a, b) => (a.savedAt === b.savedAt ? a.file.localeCompare(b.file) : a.savedAt < b.savedAt ? -1 : 1));
  return items;
}

/** 按文件名加载存档;不存在/不可解析/非法名返回错误串 */
export function loadCopy(copiesDir: string, file: string): LoadCopyResult {
  try {
    return { record: readRecord(copiesDir, file) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

/** 通过:pending → approved(终态) */
export function approve(copiesDir: string, file: string, reviewer?: string): ReviewOpResult {
  let rec: CopyRecord;
  try {
    rec = readRecord(copiesDir, file);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  const st = statusOf(rec);
  if (st === "approved") return { ok: false, error: "该稿已是 approved 终态,不可再审核" };
  if (st === "revision_requested") {
    if (rec.supersededBy) return { ok: false, error: `已有修订版 ${rec.supersededBy},请审那份` };
    return { ok: false, error: "该稿是待修订状态,不是待审状态(运行 npm run revise 修订)" };
  }
  rec.status = "approved";
  rec.review = {
    history: [...(rec.review?.history ?? []), { action: "approved" as const, reviewer, at: new Date().toISOString() }],
  };
  writeRecord(copiesDir, file, rec);
  return { ok: true };
}

/** 打回:pending → revision_requested;批注必填非空(多行原样保存) */
export function requestRevision(
  copiesDir: string,
  file: string,
  notes: string,
  reviewer?: string,
): ReviewOpResult {
  let rec: CopyRecord;
  try {
    rec = readRecord(copiesDir, file);
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  if (!notes.trim()) return { ok: false, error: "打回批注不能为空" };
  const st = statusOf(rec);
  if (st === "approved") return { ok: false, error: "该稿已是 approved 终态,不可再审核" };
  if (st === "revision_requested") {
    if (rec.supersededBy) return { ok: false, error: `已有修订版 ${rec.supersededBy},请审那份` };
    return { ok: false, error: "该稿已是待修订状态,勿重复打回" };
  }
  rec.status = "revision_requested";
  rec.review = {
    history: [
      ...(rec.review?.history ?? []),
      { action: "revision_requested" as const, reviewer, notes, at: new Date().toISOString() },
    ],
  };
  writeRecord(copiesDir, file, rec);
  return { ok: true };
}

/** 标记原稿被修订版取代(供 save_copy 修订流程调用;状态合法性由调用方校验) */
export function markSuperseded(copiesDir: string, file: string, supersededBy: string): void {
  const rec = readRecord(copiesDir, file);
  rec.supersededBy = supersededBy;
  writeRecord(copiesDir, file, rec);
}
