// scripts/revise.ts
/**
 * 修订 CLI:npm run revise -- <存档文件名>(文件名见 npm run review 详情页)
 * 前置校验 → Gateway.runReviseUnit(headless agent)→ 验证新存档 → 打印 agent 回复。
 * agent 未存档(含批注事实缺失上报)→ 非零退出码,供调度器判断。
 */
import { loadConfig } from "../src/config.js";
import { createMockModel } from "../src/agents/mock-model.js";
import { createModelLayer } from "../src/agents/model.js";
import { Gateway } from "../src/gateway/gateway.js";
import { loadCopy } from "../src/agents/review-store.js";
import { checkRevivable, findRevisionResult } from "../src/gateway/revise.js";

async function main(): Promise<void> {
  const file = process.argv.slice(2).find((a) => !a.startsWith("--"));
  if (!file) {
    console.error("用法:npm run revise -- <存档文件名>(文件名见 npm run review 详情页)");
    process.exit(1);
  }
  const cfg = await loadConfig();

  // ---- 前置校验:不满足直接退出,不初始化模型 ----
  const loaded = loadCopy(cfg.copiesDir, file);
  if ("error" in loaded) {
    console.error(`❌ ${loaded.error}`);
    process.exit(1);
  }
  const problem = checkRevivable(loaded.record, file);
  if (problem) {
    console.error(`❌ ${problem}`);
    process.exit(1);
  }

  if (cfg.model.mode !== "real") {
    console.warn("⚠️ 当前为 mock 模型:修订质量需真实模型,本次仅供联调演示。");
  }
  const mock = cfg.model.mode === "mock" ? createMockModel({ tokensPerSecond: 0 }) : undefined;
  mock?.enableSmartResponder();
  const modelLayer = await createModelLayer(cfg, mock);
  const modelLabel =
    cfg.model.mode === "mock" ? `faux/${modelLayer.model.id}(本地 Mock)` : `${cfg.model.provider}/${cfg.model.modelId}`;
  const gateway = new Gateway({ cfg, modelLayer, modelLabel });
  await gateway.start(); // 不注册渠道:修订走 runReviseUnit,无交互

  console.log(`▶ 修订 ${file} ...`);
  let r: Awaited<ReturnType<typeof gateway.runReviseUnit>>;
  try {
    r = await gateway.runReviseUnit(file);
  } finally {
    await gateway.stop();
  }
  const found = r.ok ? findRevisionResult(cfg.copiesDir, file) : undefined;

  if (r.finalReply) console.log(`\nAgent 回复:\n${r.finalReply}\n`);
  if (!r.ok) {
    console.error(`❌ 修订运行失败:${r.error}`);
    process.exitCode = 1;
    return;
  }
  if (!found) {
    console.error("❌ 运行完成但未找到修订存档(agent 未调用 save_copy 或校验未通过,详见上方回复与日志)");
    process.exitCode = 1;
    return;
  }
  console.log(`✅ 修订稿已存档:${found.file}`);
  console.log("已回到待审队列,运行 npm run review 审核。");
}

main().catch((err) => {
  console.error("修订 CLI 失败:", err);
  process.exit(1);
});
