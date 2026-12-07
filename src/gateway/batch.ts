/**
 * 批量任务的纯逻辑层:清单加载校验 / 矩阵展开 / 单元 prompt / 幂等判断 / 报告渲染。
 * 执行编排(scripts/batch.ts)与 Gateway.runBatchUnit 依赖这里的纯函数,便于单测。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type { FormEngine } from "../agents/form-engine.js";
import type { StyleEngine } from "../agents/style-engine.js";
import { sanitizeFilename } from "../utils/naming.js";
import { LOW_COVERAGE_THRESHOLD } from "../agents/review-store.js";

export interface BatchTaskItem {
  sku: string;
  versions?: number;
}

export interface BatchTaskList {
  name: string;
  scenario: string;
  forms: string[];
  versions?: number;
  items: BatchTaskItem[];
}

export interface BatchUnit {
  sku: string;
  formId: string;
  scenarioId: string;
  /** 1 起始;对应角度轮换 (N-1)%angles.length */
  version: number;
}

export type BatchUnitStatus = "ok" | "skipped" | "failed";

export interface BatchUnitResult {
  unit: BatchUnit;
  status: BatchUnitStatus;
  detail: string;
  file?: string;
  coverage?: { sellingPointRatio: number; sellingPoints: string; params: string };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** 加载并 fail-fast 校验任务清单(结构/枚举错误启动即报) */
export function loadTaskList(path: string): BatchTaskList {
  let parsed: unknown;
  try {
    parsed = parse(readFileSync(path, "utf8"));
  } catch (err) {
    throw new Error(`任务清单解析失败:${path}(${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isPlainObject(parsed)) throw new Error("任务清单不是映射");
  const name = typeof parsed.name === "string" && parsed.name ? parsed.name : "";
  if (!name) throw new Error("任务清单缺少 name");
  if (typeof parsed.scenario !== "string" || !parsed.scenario) throw new Error("任务清单缺少 scenario");
  if (!Array.isArray(parsed.forms) || parsed.forms.length === 0 || !parsed.forms.every((f) => typeof f === "string")) {
    throw new Error("任务清单 forms 必须是非空字符串数组");
  }
  if (new Set(parsed.forms).size !== parsed.forms.length) throw new Error("任务清单 forms 不得重复");
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) throw new Error("任务清单 items 必须是非空数组");
  for (const it of parsed.items) {
    if (!isPlainObject(it) || typeof it.sku !== "string" || !it.sku) throw new Error("items 每项必须有 sku");
    const itemVersions = typeof it.versions === "number" ? it.versions : undefined;
    if (itemVersions !== undefined && (!Number.isInteger(itemVersions) || itemVersions < 1)) {
      throw new Error("items 的 versions 必须 ≥1");
    }
  }
  const versions = typeof parsed.versions === "number" ? parsed.versions : undefined;
  if (versions !== undefined && (!Number.isInteger(versions) || versions < 1)) throw new Error("versions 必须 ≥1");
  return { name, scenario: parsed.scenario, forms: parsed.forms as string[], versions, items: parsed.items as BatchTaskItem[] };
}

/** 展开 SKU × 形态 × 版本 矩阵;未知形态/场景 = 程序性错误,fail-fast */
export function expandTasks(list: BatchTaskList, forms: FormEngine, styles: StyleEngine): BatchUnit[] {
  for (const f of list.forms) {
    if (!forms.getFormCard(f)) throw new Error(`未知形态:${f}。合法形态:${forms.formIds.join("、")}`);
  }
  if (!styles.getScenarioCard(list.scenario)) {
    throw new Error(`未知场景:${list.scenario}。合法场景:${styles.scenarioIds.join("、")}`);
  }
  const units: BatchUnit[] = [];
  for (const item of list.items) {
    for (const formId of list.forms) {
      const versions = item.versions ?? list.versions ?? 1;
      for (let v = 1; v <= versions; v++) {
        units.push({ sku: item.sku, formId, scenarioId: list.scenario, version: v });
      }
    }
  }
  return units;
}

/** 单元 prompt:场景/形态/版本/角度 + 必走流程指令 */
export function buildBatchPrompt(unit: BatchUnit, forms: FormEngine, styles: StyleEngine): string {
  const card = forms.getFormCard(unit.formId);
  const scenario = styles.getScenarioCard(unit.scenarioId);
  const angle = card?.angles?.length ? `,本版本采用切入角度「${card.angles[(unit.version - 1) % card.angles.length]}」` : "";
  return [
    `【批量任务】请为 ${unit.sku} 撰写「${card?.name ?? unit.formId}」形态的电商文案。`,
    `销售场景:「${scenario?.name ?? unit.scenarioId}」,第 ${unit.version} 版${angle}。`,
    "按必走流程完成(select_scenario/select_form/get_product/get_hits/存档),完成后简要汇报。",
  ].join("");
}

/** 存档文件名的中缀,与 copy-tools 的 `${date}-${sku}-${formId}-${scenarioId}__N` 构造一致 */
function copyInfix(unit: BatchUnit): string {
  return `-${sanitizeFilename(unit.sku)}-${sanitizeFilename(unit.formId)}-${sanitizeFilename(unit.scenarioId)}__`;
}

/**
 * 幂等(版本感知):该 SKU+形态+场景 的前 N 版均已有存档(中缀匹配的存档数 ≥ unit.version)
 * 才视为已处理。versions:1 行为等同"存在即跳过";多版本批次中已跑完的版本跳过、
 * 未跑完的版本(角度轮换)继续执行。
 */
export function hasExistingCopy(copiesDir: string, unit: BatchUnit): boolean {
  const infix = copyInfix(unit);
  try {
    let count = 0;
    for (const name of readdirSync(copiesDir)) {
      if (name.endsWith(".json") && name.includes(infix)) count++;
    }
    return count >= unit.version;
  } catch {
    return false;
  }
}

/** 找到该单元最近一次存档(同中缀下数值序号最大;日期前缀只增不减)的文件与记录;找不到返回 undefined */
export function findCopyRecord(
  copiesDir: string,
  unit: BatchUnit,
): { file: string; record: Record<string, unknown> } | undefined {
  const infix = copyInfix(unit);
  try {
    let best: { name: string; n: number } | undefined;
    for (const name of readdirSync(copiesDir)) {
      if (!name.endsWith(".json") || !name.includes(infix)) continue;
      const at = name.indexOf(infix);
      if (at === -1) continue;
      const n = Number.parseInt(name.slice(at + infix.length, -".json".length), 10);
      if (Number.isFinite(n) && (!best || n > best.n)) best = { name, n };
    }
    if (!best) return undefined;
    const file = join(copiesDir, best.name);
    return { file, record: JSON.parse(readFileSync(file, "utf8")) };
  } catch {
    return undefined;
  }
}

/** 渲染 markdown 汇总报告:总览 / 明细 / 需人工确认清单;listName 可选用于标题区分批次;pendingCount 可选,>0 时在结尾注入待审队列提示(引导运行 npm run review) */
export function renderBatchReport(results: BatchUnitResult[], listName?: string, pendingCount?: number): string {
  const ok = results.filter((r) => r.status === "ok").length;
  const skipped = results.filter((r) => r.status === "skipped").length;
  const failed = results.filter((r) => r.status === "failed").length;
  const lowCoverage = results.filter((r) => r.status === "ok" && (r.coverage?.sellingPointRatio ?? 1) < LOW_COVERAGE_THRESHOLD);

  const lines: string[] = [
    `# 批量任务报告${listName ? ":" + listName : ""}`,
    "",
    `计划 ${results.length} · 成功 ${ok} · 跳过 ${skipped} · 失败 ${failed}`,
    "",
    "## 明细",
    "",
    "| SKU | 形态 | 场景 | 版本 | 状态 | 卖点覆盖 | 存档/原因 |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const r of results) {
    const cov = r.coverage ? `${r.coverage.sellingPoints}(${r.coverage.params})` : "-";
    // file 里的 \ 统一为 /,单元格内的 | 转义,防止破坏 markdown 表格
    const cell = (s: string) => s.replace(/\|/g, "\\|");
    const archive = r.file ? cell(r.file.replace(/\\/g, "/")) : cell(r.detail);
    lines.push(`| ${r.unit.sku} | ${r.unit.formId} | ${r.unit.scenarioId} | ${r.unit.version} | ${r.status} | ${cov} | ${archive} |`);
  }

  const needHuman: string[] = [];
  for (const r of results.filter((x) => x.status === "skipped")) {
    needHuman.push(`- [跳过] ${r.unit.sku} ${r.unit.formId} v${r.unit.version}:${r.detail}`);
  }
  for (const r of results.filter((x) => x.status === "failed")) {
    needHuman.push(`- [失败] ${r.unit.sku} ${r.unit.formId} v${r.unit.version}:${r.detail}`);
  }
  for (const r of lowCoverage) {
    needHuman.push(`- [⚠️ 低覆盖] ${r.unit.sku} ${r.unit.formId} v${r.unit.version}:卖点覆盖 ${r.coverage?.sellingPoints},低于 2/3,建议人工复核改写(${r.file ?? "-"})`);
  }
  if (needHuman.length > 0) {
    lines.push("", "## 需人工确认清单", "", ...needHuman);
  }
  if (pendingCount !== undefined && pendingCount > 0) {
    lines.push("", `> 生成完毕后:待审队列现有 ${pendingCount} 篇,运行 npm run review 开始审核。`);
  }
  lines.push("");
  return lines.join("\n");
}

/** 从存档记录提取覆盖率摘要(报告表格与人工清单用) */
export function coverageSummary(
  record: Record<string, unknown>,
): { sellingPointRatio: number; sellingPoints: string; params: string } | undefined {
  const cov = record.coverage as
    | { sellingPointRatio?: number; sellingPoints?: Array<{ hit: boolean }>; params?: Array<{ hit: boolean }> }
    | undefined;
  if (!cov || typeof cov.sellingPointRatio !== "number" || !Array.isArray(cov.sellingPoints)) return undefined;
  const sp = `${cov.sellingPoints.filter((s) => s.hit).length}/${cov.sellingPoints.length}`;
  const pp = Array.isArray(cov.params) ? `${cov.params.filter((p) => p.hit).length}/${cov.params.length}` : "-";
  return { sellingPointRatio: cov.sellingPointRatio, sellingPoints: sp, params: pp };
}
