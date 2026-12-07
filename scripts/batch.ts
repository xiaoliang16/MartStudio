// scripts/batch.ts
/**
 * 批量任务 CLI:npm run batch -- tasks/mega-sale-1111.yaml [--force]
 * 清单校验 → 矩阵展开 → 逐单元 headless 运行(Gateway.runBatchUnit)→ 汇总报告落盘。
 * v1 顺序执行(真实模型防限流);runBatchUnit 内部经 RunQueue,跨 SKU 并发二期开放。
 * batchId = 清单名(ASCII 净化)+日期+原始名短哈希:中文名被净化后可能撞车(如都剩"11"),
 * 短哈希保证不同清单不共用 batchId(报告互覆/RunQueue 会话键串场景);同清单同日仍稳定。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createMockModel } from "../src/agents/mock-model.js";
import { createModelLayer } from "../src/agents/model.js";
import { loadFormEngine } from "../src/agents/form-engine.js";
import { loadStyleEngine } from "../src/agents/style-engine.js";
import { loadConfig } from "../src/config.js";
import { listQueue } from "../src/agents/review-store.js";
import { Gateway } from "../src/gateway/gateway.js";
import { sanitizeFilename, todayStamp } from "../src/utils/naming.js";
import {
  coverageSummary,
  expandTasks,
  findCopyRecord,
  hasExistingCopy,
  loadTaskList,
  renderBatchReport,
  type BatchUnitResult,
} from "../src/gateway/batch.js";

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const force = args.includes("--force");
  const taskPath = args.find((a) => !a.startsWith("--"));
  if (!taskPath) {
    console.error("用法:npm run batch -- tasks/<清单>.yaml [--force]");
    process.exit(1);
  }

  const cfg = await loadConfig();
  const mock = cfg.model.mode === "mock" ? createMockModel({ tokensPerSecond: 0 }) : undefined;
  mock?.enableSmartResponder();
  const modelLayer = await createModelLayer(cfg, mock);
  const modelLabel =
    cfg.model.mode === "mock" ? `faux/${modelLayer.model.id}(本地 Mock)` : `${cfg.model.provider}/${cfg.model.modelId}`;

  const gateway = new Gateway({ cfg, modelLayer, modelLabel });
  await gateway.start(); // 不注册渠道:批量走 runBatchUnit,无交互

  const list = loadTaskList(taskPath);
  const forms = loadFormEngine(join(cfg.dataDir, "forms.yaml"));
  const styles = loadStyleEngine(join(cfg.dataDir, "styles.yaml"));
  const units = expandTasks(list, forms, styles);
  const nameHash = createHash("md5").update(list.name).digest("hex").slice(0, 6);
  const batchId = `${sanitizeFilename(list.name)}-${todayStamp()}-${nameHash}`;
  console.log(
    `批量任务「${list.name}」:共 ${units.length} 个单元(${list.items.length} SKU × ${list.forms.length} 形态),batchId=${batchId}`,
  );

  const results: BatchUnitResult[] = [];
  for (const unit of units) {
    if (!force && hasExistingCopy(cfg.copiesDir, unit)) {
      results.push({ unit, status: "skipped", detail: "已有存档(幂等跳过;--force 可重跑)" });
      continue;
    }
    console.log(`▶ ${unit.sku} ${unit.formId} v${unit.version} ...`);
    const r = await gateway.runBatchUnit(unit, batchId);
    if (!r.ok) {
      const detail = r.error ?? "运行失败";
      console.error(`✗ ${unit.sku} ${unit.formId} v${unit.version}:${detail}`);
      results.push({ unit, status: "failed", detail });
      continue;
    }
    const found = findCopyRecord(cfg.copiesDir, unit);
    if (!found) {
      const detail = "运行成功但未找到存档(模型未完成 save_copy)";
      console.error(`✗ ${unit.sku} ${unit.formId} v${unit.version}:${detail}`);
      results.push({ unit, status: "failed", detail });
      continue;
    }
    results.push({ unit, status: "ok", detail: "", file: found.file, coverage: coverageSummary(found.record) });
  }

  const reportDir = join(cfg.copiesDir, "reports");
  mkdirSync(reportDir, { recursive: true });
  const reportFile = join(reportDir, `batch-${batchId}.md`);
  const pending = listQueue(cfg.copiesDir).length;
  writeFileSync(reportFile, renderBatchReport(results, list.name, pending), "utf8");

  const ok = results.filter((x) => x.status === "ok").length;
  console.log(`\n完成:${ok}/${results.length} 成功。待审队列现有 ${pending} 篇,运行 npm run review 开始审核。汇总报告:${reportFile}`);
  await gateway.stop();
  // 有失败单元时以非零码退出,供调度器判断;用 exitCode 而非 exit,确保 stop 与报告已落盘
  if (results.some((x) => x.status === "failed")) process.exitCode = 1;
}

main().catch((err) => {
  console.error("批量任务失败:", err);
  process.exit(1);
});
