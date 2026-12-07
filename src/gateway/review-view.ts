/**
 * 审核界面纯渲染:队列表格 + 稿件详情(含版本链与批注)。
 * scripts/review.ts 消费;纯函数无副作用,便于单测。
 */
import type { CopyRecord } from "../agents/copy-tools.js";
import type { ReviewItem } from "../agents/review-store.js";

export interface ChainEntry {
  file: string;
  record: CopyRecord;
}

function truncate(s: string, n: number): string {
  const chars = Array.from(s);
  return chars.length > n ? `${chars.slice(0, n).join("")}…` : s;
}

function fileDate(file: string): string {
  const m = /^(\d{8})-/.exec(file);
  if (!m) return "-";
  const d = m[1];
  return `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`;
}

function coverageCell(item: ReviewItem): string {
  const cov = item.record.coverage;
  if (!cov) return "-";
  const sp = `${cov.sellingPoints.filter((s) => s.hit).length}/${cov.sellingPoints.length}`;
  return item.lowCoverage ? `${sp} ⚠️` : sp;
}

export function renderQueueTable(items: ReviewItem[]): string {
  const cell = (s: string) => s.replace(/[\r\n|]+/g, " ");
  const lines = [
    "| # | 日期 | SKU | 形态 | 场景 | 版 | 卖点覆盖 | 标题 |",
    "|---|---|---|---|---|---|---|---|",
  ];
  items.forEach((it, i) => {
    lines.push(
      `| ${i + 1} | ${fileDate(it.file)} | ${cell(it.record.sku)} | ${cell(it.record.formId)} | ${cell(it.record.scenarioId)} | v${it.chainDepth} | ${coverageCell(it)} | ${cell(truncate(it.record.title, 20))} |`,
    );
  });
  return lines.join("\n");
}

/**
 * 渲染稿件详情。
 * @param ancestors 版本链,须按根 → 父顺序排列,且不含本稿自身
 */
export function renderDetail(item: ReviewItem, ancestors: ChainEntry[]): string {
  const r = item.record;
  const lines: string[] = [
    `## ${r.title}`,
    "",
    `存档:${item.file}(修订请运行:npm run revise -- ${item.file})`,
    `口径:SKU ${r.sku} / 场景 ${r.scenarioId} / 形态 ${r.formId} · v${item.chainDepth} · 保存于 ${item.savedAt || "-"}`,
  ];
  if (r.coverage) {
    const sp = r.coverage.sellingPoints;
    const pp = r.coverage.params;
    lines.push(
      `覆盖率:卖点 ${sp.filter((s) => s.hit).length}/${sp.length} · 参数 ${pp.filter((p) => p.hit).length}/${pp.length}${item.lowCoverage ? " ⚠️ 低覆盖" : ""}`,
    );
  } else if (r.coverageSkipped) {
    lines.push(`覆盖率:${r.coverageSkipped}`);
  }
  lines.push("", "### 正文", "", r.body);
  if (r.bullets.length > 0) lines.push("", "### 卖点", "", ...r.bullets.map((b) => `- ${b}`));
  if (r.extras?.shots?.length) lines.push("", "### 分镜", "", ...r.extras.shots.map((s) => `- ${s}`));
  if (r.extras?.tags?.length) lines.push("", "### 标签", "", r.extras.tags.join(" "));
  const hist = r.review?.history ?? [];
  if (hist.length > 0 || ancestors.length > 0) {
    lines.push("", "### 审核轨迹");
    if (ancestors.length > 0) {
      lines.push("", "版本链(根 → 本稿):");
      for (const a of ancestors) {
        lines.push(`- ${a.file}`);
        for (const h of a.record.review?.history ?? []) {
          if (h.action === "revision_requested") {
            lines.push(`  打回(${h.reviewer || "未署名"}):${(h.notes ?? "").replace(/\n/g, " / ")}`);
          }
        }
      }
      lines.push(`- ${item.file}(本稿)`);
    }
    for (const h of hist) {
      lines.push(
        `- ${h.at} ${h.action}${h.reviewer ? ` by ${h.reviewer}` : ""}${h.notes ? `:${h.notes.replace(/\n/g, " / ")}` : ""}`,
      );
    }
  }
  return lines.join("\n");
}
