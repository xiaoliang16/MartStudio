import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CopyRecord } from "../src/agents/copy-tools.js";
import { buildRevisePrompt, checkRevivable, findRevisionResult } from "../src/gateway/revise.js";

function rec(over: Partial<CopyRecord> = {}): CopyRecord {
  return {
    sku: "SKU-1001",
    scenarioId: "mega_sale",
    formId: "taobao_detail",
    title: "双11囤纸尿裤攻略",
    body: "旧正文:夜里换纸尿裤不吵醒宝宝。",
    bullets: ["瞬时吸收不反渗", "全域透气腰围"],
    savedAt: "2026-12-07T02:00:00.000Z",
    status: "revision_requested",
    extras: { shots: ["镜1(0-3s):钩子", "镜2(3-10s):展示"] },
    review: {
      history: [
        { action: "revision_requested", reviewer: "阿禾", notes: "价格改为到手价叙事\n第二段换个生活化说法", at: "2026-12-07T03:00:00.000Z" },
      ],
    },
    ...over,
  };
}

test("checkRevivable:pending/approved/superseded 三种不可修订,revision_requested 可修订", () => {
  assert.match(checkRevivable(rec({ status: "pending" }), "a.json")!, /先 npm run review 打回/);
  assert.match(checkRevivable(rec({ status: "approved" }), "a.json")!, /已通过/);
  assert.match(checkRevivable(rec({ supersededBy: "v2.json" }), "a.json")!, /已有修订版 v2\.json/);
  assert.equal(checkRevivable(rec(), "a.json"), undefined);
});

test("buildRevisePrompt:原稿/批注/口径锁定/修订规则全部注入", () => {
  const p = buildRevisePrompt({ file: "20261207-SKU-1001-taobao_detail-mega_sale__1.json", record: rec() });
  assert.ok(p.includes("【修订任务】存档 20261207-SKU-1001-taobao_detail-mega_sale__1.json"));
  assert.ok(p.includes("SKU SKU-1001 / 场景 mega_sale / 形态 taobao_detail"));
  assert.ok(p.includes("标题:双11囤纸尿裤攻略"));
  assert.ok(p.includes("旧正文:夜里换纸尿裤不吵醒宝宝。"));
  assert.ok(p.includes("- 瞬时吸收不反渗"));
  assert.ok(p.includes("镜1(0-3s):钩子"));
  assert.ok(p.includes("价格改为到手价叙事"));
  assert.ok(p.includes("第二段换个生活化说法"));
  assert.ok(p.includes('revision_of="20261207-SKU-1001-taobao_detail-mega_sale__1.json"'));
  assert.ok(p.includes("只修改批注涉及的部分"));
  assert.ok(p.includes("不得编造"));
});

test("buildRevisePrompt:无批注时输出安全停止兜底行", () => {
  const p = buildRevisePrompt({ file: "a.json", record: rec({ review: { history: [] } }) });
  assert.ok(p.includes("原稿未记录批注"), p);
});

test("findRevisionResult:取 savedAt 最新的修订版;排除自身;无结果 undefined;坏 JSON 跳过", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "revise-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(dir, { recursive: true });
  const original = "20261207-SKU-1001-taobao_detail-mega_sale__1.json";
  writeFileSync(join(dir, original), JSON.stringify(rec()), "utf8");
  writeFileSync(join(dir, "bad.json"), "{oops", "utf8");
  assert.equal(findRevisionResult(dir, original), undefined);
  writeFileSync(
    join(dir, "20261208-...__1.json"),
    JSON.stringify(rec({ status: "pending", revisionOf: original, savedAt: "2026-12-08T01:00:00.000Z" })),
    "utf8",
  );
  writeFileSync(
    join(dir, "20261208-...__2.json"),
    JSON.stringify(rec({ status: "pending", revisionOf: original, savedAt: "2026-12-08T02:00:00.000Z" })),
    "utf8",
  );
  const found = findRevisionResult(dir, original);
  assert.equal(found!.file, "20261208-...__2.json");
});
