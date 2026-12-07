import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  approve,
  listQueue,
  loadCopy,
  LOW_COVERAGE_THRESHOLD,
  markSuperseded,
  requestRevision,
} from "../src/agents/review-store.js";

function seedCopies(t: TestContext, records: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), "review-"));
  mkdirSync(dir, { recursive: true });
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, rec] of Object.entries(records)) {
    writeFileSync(join(dir, name), JSON.stringify(rec), "utf8");
  }
  return dir;
}

function readJson(dir: string, file: string): Record<string, any> {
  return JSON.parse(readFileSync(join(dir, file), "utf8"));
}

const BASE = {
  sku: "SKU-1001",
  scenarioId: "mega_sale",
  formId: "taobao_detail",
  title: "双11囤纸尿裤攻略",
  body: "夜里换纸尿裤不吵醒宝宝,适用体重 9-14kg,厚度仅 2mm。",
  bullets: ["瞬时吸收不反渗", "全域透气腰围", "9-14kg 服帖"],
  savedAt: "2026-12-07T02:00:00.000Z",
};

test("队列:无 status 旧档与 pending 入队;approved/revision_requested 不入;savedAt 升序;过滤", (t) => {
  const dir = seedCopies(t, {
    "20261207-SKU-1001-taobao_detail-mega_sale__1.json": { ...BASE, status: "approved" },
    "20261207-SKU-1002-xhs_note-seeding__1.json": { ...BASE, sku: "SKU-1002", formId: "xhs_note", savedAt: "2026-12-07T03:00:00.000Z" }, // 一期旧档(无 status)
    "20261207-SKU-1001-taobao_detail-mega_sale__2.json": { ...BASE, status: "revision_requested" },
    "20261207-SKU-1001-xhs_note-mega_sale__1.json": { ...BASE, formId: "xhs_note", status: "pending", savedAt: "2026-12-07T01:00:00.000Z" },
  });
  const all = listQueue(dir);
  assert.deepEqual(all.map((i) => i.file), [
    "20261207-SKU-1001-xhs_note-mega_sale__1.json", // 01:00 最早
    "20261207-SKU-1002-xhs_note-seeding__1.json", // 03:00
  ]);
  assert.deepEqual(listQueue(dir, { sku: "SKU-1002" }).map((i) => i.record.sku), ["SKU-1002"]);
  assert.equal(listQueue(dir, { formId: "xhs_note" }).length, 2);
  assert.equal(listQueue(dir, { sku: "SKU-NOPE" }).length, 0);
});

test("队列:目录不存在 = 空队列;坏 JSON fail-fast 抛错且含文件名", (t) => {
  const missing = join(tmpdir(), "review-nope-");
  assert.deepEqual(listQueue(missing), []);
  const dir = seedCopies(t, {});
  writeFileSync(join(dir, "bad.json"), "{oops", "utf8");
  assert.throws(() => listQueue(dir), /bad\.json/);
});

test("链深度:revisionOf 回溯计数,断链/环不炸", (t) => {
  const dir = seedCopies(t, {
    "20261207-SKU-1001-taobao_detail-mega_sale__1.json": { ...BASE, status: "revision_requested" },
    "20261207-SKU-1001-taobao_detail-mega_sale__2.json": { ...BASE, status: "pending", revisionOf: "20261207-SKU-1001-taobao_detail-mega_sale__1.json" },
  });
  const q = listQueue(dir);
  assert.equal(q.length, 1);
  assert.equal(q[0].chainDepth, 2);
  // 断链:revisionOf 指向不存在的文件 → 深度按已知链算,不抛错
  const dir2 = seedCopies(t, { "a.json": { ...BASE, revisionOf: "ghost.json" } });
  assert.equal(listQueue(dir2)[0].chainDepth, 2);
  // 环:a、b 互指为修订版 → 深度止于 2,不死循环,两稿都在队列
  const dir3 = seedCopies(t, {
    "a.json": { ...BASE, status: "pending", revisionOf: "b.json" },
    "b.json": { ...BASE, status: "pending", revisionOf: "a.json" },
  });
  const cycle = listQueue(dir3);
  assert.equal(cycle.length, 2);
  assert.deepEqual(cycle.map((i) => i.chainDepth), [2, 2]);
});

test("低覆盖标记:coverage.sellingPointRatio < 2/3 时 lowCoverage=true", (t) => {
  const dir = seedCopies(t, {
    "low.json": { ...BASE, coverage: { sellingPointRatio: 0.5, sellingPoints: [{ hit: false }], params: [] } },
    "high.json": { ...BASE, savedAt: "2026-12-07T02:30:00.000Z", coverage: { sellingPointRatio: 1, sellingPoints: [{ hit: true }], params: [] } },
    "none.json": { ...BASE, savedAt: "2026-12-07T02:45:00.000Z", coverageSkipped: "SKU 不在目录" },
  });
  const byFile = new Map(listQueue(dir).map((i) => [i.file, i]));
  assert.equal(byFile.get("low.json")!.lowCoverage, true);
  assert.equal(byFile.get("high.json")!.lowCoverage, false);
  assert.equal(byFile.get("none.json")!.lowCoverage, false);
  assert.equal(LOW_COVERAGE_THRESHOLD, 2 / 3);
});

test("approve:pending/旧档 → approved 写 history;非法转移各自拒绝且不写入", (t) => {
  const dir = seedCopies(t, {
    "p.json": { ...BASE },
    "old.json": { ...BASE, savedAt: "2026-12-07T01:30:00.000Z" },
    "a.json": { ...BASE, savedAt: "2026-12-07T01:40:00.000Z", status: "approved" },
    "r.json": { ...BASE, savedAt: "2026-12-07T01:50:00.000Z", status: "revision_requested" },
    "rs.json": { ...BASE, savedAt: "2026-12-07T01:55:00.000Z", status: "revision_requested", supersededBy: "v2.json" },
  });
  assert.deepEqual(approve(dir, "p.json", "阿禾"), { ok: true });
  const rec = readJson(dir, "p.json");
  assert.equal(rec.status, "approved");
  assert.equal(rec.review.history.length, 1);
  assert.equal(rec.review.history[0].action, "approved");
  assert.equal(rec.review.history[0].reviewer, "阿禾");
  assert.ok(rec.review.history[0].at);
  // 一期旧档:首次动作补写 status
  assert.deepEqual(approve(dir, "old.json"), { ok: true });
  assert.equal(readJson(dir, "old.json").status, "approved");
  // 非法转移
  assert.match(approve(dir, "a.json").error!, /终态/);
  assert.match(approve(dir, "r.json").error!, /待修订/);
  assert.match(approve(dir, "rs.json").error!, /已有修订版 v2\.json/);
  assert.match(approve(dir, "ghost.json").error!, /ghost\.json/);
});

test("requestRevision:写 status+批注+署名;空批注拒绝;重复打回拒绝", (t) => {
  const dir = seedCopies(t, { "p.json": { ...BASE } });
  assert.match(requestRevision(dir, "p.json", "   ").error!, /批注不能为空/);
  assert.deepEqual(requestRevision(dir, "p.json", "价格改为到手价叙事\n第二段换个生活化说法", "阿禾"), { ok: true });
  const rec = readJson(dir, "p.json");
  assert.equal(rec.status, "revision_requested");
  assert.equal(rec.review.history[0].action, "revision_requested");
  assert.equal(rec.review.history[0].notes, "价格改为到手价叙事\n第二段换个生活化说法");
  assert.equal(rec.review.history[0].reviewer, "阿禾");
  assert.match(requestRevision(dir, "p.json", "再打回").error!, /勿重复打回/);
});

test("markSuperseded:只追加 supersededBy,其余不动;loadCopy 错误分支", (t) => {
  const dir = seedCopies(t, { "p.json": { ...BASE, status: "revision_requested" } });
  markSuperseded(dir, "p.json", "20261208-SKU-1001-taobao_detail-mega_sale__1.json");
  const rec = readJson(dir, "p.json");
  assert.equal(rec.supersededBy, "20261208-SKU-1001-taobao_detail-mega_sale__1.json");
  assert.equal(rec.status, "revision_requested"); // 状态不变
  assert.equal(rec.title, BASE.title);
  // loadCopy:成功 / 不存在 / 路径穿越
  assert.ok("record" in loadCopy(dir, "p.json"));
  assert.match(loadCopy(dir, "ghost.json").error!, /ghost\.json/);
  assert.match(loadCopy(dir, "../etc/passwd").error!, /非法存档名/);
  assert.match(loadCopy(dir, "p.txt").error!, /非法存档名/);
});
