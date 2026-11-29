// test/e2e-forms.test.ts
/**
 * 一期 e2e:形态链路(select_form/get_hits/形态化存档) + 批量单元(headless) + 事实零污染。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMockModel } from "../src/agents/mock-model.js";
import { createModelLayer } from "../src/agents/model.js";
import { RecordingChannel } from "../src/channels/recording.js";
import { defaultConfig } from "../src/config.js";
import { Gateway } from "../src/gateway/gateway.js";
import { findCopyRecord } from "../src/gateway/batch.js";

async function setup() {
  const cfg = defaultConfig(process.cwd());
  const tmp = mkdtempSync(join(tmpdir(), "forms-e2e-"));
  cfg.stateDir = join(tmp, "state");
  cfg.agentDir = join(cfg.stateDir, "agent");
  cfg.sessionDir = join(cfg.stateDir, "sessions");
  cfg.copiesDir = join(cfg.stateDir, "copies");
  const mock = createMockModel({ tokensPerSecond: 0 });
  mock.enableSmartResponder();
  const modelLayer = await createModelLayer(cfg, mock);
  const gateway = new Gateway({ cfg, modelLayer, modelLabel: "faux/mock-1" });
  const channel = new RecordingChannel({ conversationId: "e2e-forms" });
  gateway.registerChannel(channel);
  await gateway.start();
  return { cfg, gateway, channel, cleanup: () => rmSync(tmp, { recursive: true, force: true }) };
}

test("e2e:小红书笔记多形态链路(tags/coverage/事实零污染)", async (t) => {
  const { cfg, gateway, channel, cleanup } = await setup();
  t.after(cleanup);

  await channel.inject("给 SKU-1001 写一篇小红书种草笔记文案");
  const statuses = channel.statuses().join("\n");
  assert.ok(statuses.includes("select_form"), "应调用 select_form");
  assert.ok(statuses.includes("get_hits"), "应调用 get_hits");

  const files = readdirSync(cfg.copiesDir);
  assert.equal(files.length, 1);
  const record = JSON.parse(readFileSync(join(cfg.copiesDir, files[0]), "utf8"));
  assert.equal(record.formId, "xhs_note");
  assert.ok(record.extras.tags.length >= 3, "tags 数量符合形态卡区间");
  assert.ok(record.coverage, "存档应含覆盖率");
  assert.ok(files[0].includes("xhs_note"), "文件名含形态");
  // 事实零污染:范文体文本不得出现在成稿(范文含"红屁屁也消下去了")
  assert.ok(!record.body.includes("红屁屁"), "成稿不得搬运范文文本");
  assert.equal(gateway.formSelections[0]?.formId, "xhs_note");

  await gateway.stop();
});

test("e2e:批量单元 headless 运行并落档", async (t) => {
  const { cfg, gateway, cleanup } = await setup();
  t.after(cleanup);

  const unit = { sku: "SKU-1001", formId: "taobao_detail", scenarioId: "mega_sale", version: 1 };
  const r = await gateway.runBatchUnit(unit, "e2e-batch");
  assert.equal(r.ok, true, `批量单元应成功:${r.error}`);

  const found = findCopyRecord(cfg.copiesDir, unit);
  assert.ok(found, "应能找到存档");
  assert.equal(found!.record.formId, "taobao_detail");
  assert.ok(String(found!.file).includes("taobao_detail"));
  assert.ok(gateway.stats.toolCalls >= 4, "批量链路应至少跑完 4 个工具");

  await gateway.stop();
});
