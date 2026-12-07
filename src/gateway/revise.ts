/**
 * 修订任务的纯逻辑层:可修订校验 / 修订 prompt 构建 / 修订结果验证。
 * 执行编排(scripts/revise.ts)与 Gateway.runReviseUnit 依赖这里的纯函数,便于单测。
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CopyRecord } from "../agents/copy-tools.js";

export interface ReviseTarget {
  file: string;
  record: CopyRecord;
}

/** 可修订校验:返回 undefined = 可修订;否则返回错误信息(CLI 直接打印) */
export function checkRevivable(record: CopyRecord, file: string): string | undefined {
  const st = record.status ?? "pending";
  if (st === "pending") return `该稿不是待修订状态(先 npm run review 打回):${file}`;
  if (st === "approved") return `该稿已通过审核,无需修订:${file}`;
  if (record.supersededBy) return `已有修订版 ${record.supersededBy},请审那份`;
  return undefined;
}

/** 修订 prompt:原稿全文 + 打回批注 + 口径锁定与修订规则(设计文档 §8.2) */
export function buildRevisePrompt(target: ReviseTarget): string {
  const r = target.record;
  const lines: string[] = [
    `【修订任务】存档 ${target.file} 被审核打回,请按批注修订。`,
    `商品口径已锁定:SKU ${r.sku} / 场景 ${r.scenarioId} / 形态 ${r.formId},不得更换。`,
    "",
    "## 原稿",
    `标题:${r.title}`,
    `正文:${r.body}`,
    "卖点:",
    ...r.bullets.map((b) => `- ${b}`),
  ];
  if (r.extras?.shots?.length) lines.push("分镜:", ...r.extras.shots.map((s) => `- ${s}`));
  if (r.extras?.tags?.length) lines.push("标签:", ...r.extras.tags.map((t) => `- ${t}`));
  const notes = (r.review?.history ?? [])
    .filter((h) => h.action === "revision_requested")
    .map((h) => h.notes ?? "")
    .filter((n) => n.trim().length > 0);
  lines.push("", "## 打回批注(逐条满足)");
  if (notes.length > 0) {
    lines.push(...notes.map((n, i) => `${i + 1}. ${n}`));
  } else {
    lines.push("(原稿未记录批注:与运营确认需求后再动笔,无法确认则停止并说明)");
  }
  lines.push(
    "",
    "## 修订规则",
    "1. 只修改批注涉及的部分,批注未提及的内容保持原文,不要顺手润色。",
    "2. 事实仍唯一来自 get_product:批注要求的信息(如到手价、新参数)若目录未提供,停止修订,在最终回复中说明缺什么、需要运营补充什么;不得编造。",
    "3. 必须调用 get_product 重新核对事实(即便原稿已有)。",
    `4. 成稿调用 save_copy,必须传 revision_of="${target.file}",sku/scenario_id/form_id 与原稿一致;所有校验(字数/禁用词/参数体现)照常生效。`,
    "5. 完成后简要说明改了哪些点。",
  );
  return lines.join("\n");
}

/** 运行后验证:找 revisionOf 指向原稿、且不是原稿自身的最新存档(savedAt 最大) */
export function findRevisionResult(copiesDir: string, originalFile: string): ReviseTarget | undefined {
  try {
    let best: ReviseTarget | undefined;
    for (const name of readdirSync(copiesDir)) {
      if (!name.endsWith(".json") || name === originalFile) continue;
      let rec: CopyRecord;
      try {
        rec = JSON.parse(readFileSync(join(copiesDir, name), "utf8")) as CopyRecord;
      } catch {
        continue; // 坏文件不阻塞查找
      }
      if (rec?.revisionOf !== originalFile) continue;
      // savedAt 均由 save_copy 以 new Date().toISOString() 写入(定宽 UTC),字典序比较安全;外部手改档案不保证
      if (!best || (rec.savedAt ?? "") > (best.record.savedAt ?? "")) best = { file: name, record: rec };
    }
    return best;
  } catch {
    return undefined;
  }
}
