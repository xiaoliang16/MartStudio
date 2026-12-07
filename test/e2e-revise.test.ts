/**
 * 零 key 端到端:打回存稿 → runReviseUnit → mock 剧本 save_copy(revision_of)
 * → 新稿 pending+revisionOf / 原稿 supersededBy;以及前置校验不消耗模型。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMockModel, scriptedToolCallScenario } from "../src/agents/mock-model.js";
import { createModelLayer } from "../src/agents/model.js";
import { defaultConfig } from "../src/config.js";
import { Gateway } from "../src/gateway/gateway.js";
import { findRevisionResult } from "../src/gateway/revise.js";

const ORIGINAL = "20261207-SKU-1001-taobao_detail-mega_sale__1.json";
// 426 字,落在 taobao_detail 300-800 区间;含 3/3 卖点与 9-14kg、2mm 参数
const BODY =
  "夜里换纸尿裤不吵醒宝宝,瞬时吸收不反渗表层干爽。全域透气腰围不勒小肚肚。适用体重 9-14kg,厚度仅 2mm。0荧光剂0香精,敏肌宝宝也安心。".repeat(
    6,
  );

function seedRejected(copiesDir: string, over: Record<string, unknown> = {}): void {
  mkdirSync(copiesDir, { recursive: true });
  writeFileSync(
    join(copiesDir, ORIGINAL),
    JSON.stringify({
      sku: "SKU-1001",
      scenarioId: "mega_sale",
      formId: "taobao_detail",
      title: "双11囤纸尿裤攻略",
      body: "旧正文",
      bullets: ["瞬时吸收不反渗", "全域透气腰围", "9-14kg 服帖"],
      savedAt: "2026-12-07T02:00:00.000Z",
      status: "revision_requested",
      review: {
        history: [
          { action: "revision_requested", reviewer: "阿禾", notes: "价格改为到手价叙事", at: "2026-12-07T03:00:00.000Z" },
        ],
      },
      ...over,
    }),
    "utf8",
  );
}

async function makeGateway(copiesDir: string, stateRoot: string) {
  const cfg = defaultConfig(process.cwd());
  // 全目录指向临时 state,不污染真实 .mini-openclaw(对齐 e2e-copy.test 的做法)
  cfg.stateDir = join(stateRoot, "state");
  cfg.agentDir = join(cfg.stateDir, "agent");
  cfg.sessionDir = join(cfg.stateDir, "sessions");
  cfg.copiesDir = copiesDir;
  const mock = createMockModel({ tokensPerSecond: 0 });
  const modelLayer = await createModelLayer(cfg, mock);
  const gateway = new Gateway({ cfg, modelLayer, modelLabel: "faux/mock-1" });
  await gateway.start();
  return { gateway, mock };
}

test("e2e:修订全链路(剧本 save_copy 带 revision_of)", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "revise-e2e-"));
  const copiesDir = join(tmp, "copies");
  seedRejected(copiesDir);
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const { gateway, mock } = await makeGateway(copiesDir, tmp);
  mock.setResponses(
    scriptedToolCallScenario(
      "save_copy",
      {
        sku: "SKU-1001",
        scenario_id: "mega_sale",
        form_id: "taobao_detail",
        title: "双11囤纸尿裤攻略(到手价版)",
        body: BODY,
        bullets: ["瞬时吸收不反渗", "全域透气腰围", "9-14kg 服帖"],
        revision_of: ORIGINAL,
      },
      "已按批注完成修订:价格改为到手价叙事。",
    ),
  );

  const r = await gateway.runReviseUnit(ORIGINAL);
  assert.ok(r.ok, r.error ?? "runReviseUnit 失败但无错误信息");
  assert.ok(r.finalReply!.includes("修订"), `finalReply 应回传 agent 摘要:${r.finalReply}`);

  const found = findRevisionResult(copiesDir, ORIGINAL);
  assert.ok(found, "应产生修订存档");
  assert.notEqual(found!.file, ORIGINAL);
  assert.equal(found!.record.revisionOf, ORIGINAL);
  assert.equal(found!.record.status, "pending");
  const oldRec = JSON.parse(readFileSync(join(copiesDir, ORIGINAL), "utf8"));
  assert.equal(oldRec.supersededBy, found!.file);
  assert.equal(oldRec.body, "旧正文");
  await gateway.stop();
});

test("e2e:前置校验失败不消耗模型(pending 稿不可修订)", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "revise-e2e2-"));
  const copiesDir = join(tmp, "copies");
  seedRejected(copiesDir, { status: "pending" });
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const { gateway, mock } = await makeGateway(copiesDir, tmp);
  const r = await gateway.runReviseUnit(ORIGINAL);
  assert.ok(!r.ok);
  assert.match(r.error!, /先 npm run review 打回/);
  assert.equal(mock.state.callCount, 0, "前置校验失败不应调用模型");
  await gateway.stop();
});

test("e2e:批注事实缺失→agent 上报不改稿(无新档,finalReply 带上报)", async (t) => {
  const tmp = mkdtempSync(join(tmpdir(), "revise-e2e3-"));
  const copiesDir = join(tmp, "copies");
  seedRejected(copiesDir);
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  const { gateway, mock } = await makeGateway(copiesDir, tmp);
  mock.setResponses(
    scriptedToolCallScenario(
      "get_product",
      { sku: "SKU-1001" },
      "批注要求的到手价不在商品目录中,无法完成修订;请运营补充价格信息后重试。",
    ),
  );

  const r = await gateway.runReviseUnit(ORIGINAL);
  assert.ok(r.ok, r.error ?? "run failed");
  assert.ok(r.finalReply!.includes("无法完成修订"), `finalReply 应回传上报:${r.finalReply}`);
  assert.equal(findRevisionResult(copiesDir, ORIGINAL), undefined, "未产生修订存档");
  const oldRec = JSON.parse(readFileSync(join(copiesDir, ORIGINAL), "utf8"));
  assert.equal(oldRec.supersededBy, undefined, "原稿未被取代");
  await gateway.stop();
});
