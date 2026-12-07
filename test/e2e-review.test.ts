/**
 * 审核界面纯渲染:listQueue → renderQueueTable / renderDetail(含版本链与批注)。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listQueue } from "../src/agents/review-store.js";
import { renderDetail, renderQueueTable } from "../src/gateway/review-view.js";

const ROOT = "20261207-SKU-1001-taobao_detail-mega_sale__1.json";
const CHILD = "20261208-SKU-1001-taobao_detail-mega_sale__1.json";

function seed(): string {
  const dir = mkdtempSync(join(tmpdir(), "review-view-"));
  mkdirSync(dir, { recursive: true });
  const files: Record<string, unknown> = {
    [ROOT]: {
      sku: "SKU-1001", scenarioId: "mega_sale", formId: "taobao_detail",
      title: "双11囤纸尿裤攻略", body: "旧正文", bullets: ["瞬时吸收不反渗"],
      savedAt: "2026-12-07T02:00:00.000Z", status: "revision_requested", supersededBy: CHILD,
      review: { history: [{ action: "revision_requested", reviewer: "阿禾", notes: "价格改为到手价叙事", at: "2026-12-07T03:00:00.000Z" }] },
    },
    [CHILD]: {
      sku: "SKU-1001", scenarioId: "mega_sale", formId: "taobao_detail",
      title: "双11囤纸尿裤攻略(修订)", body: "新正文".repeat(60), bullets: ["瞬时吸收不反渗", "全域透气腰围", "9-14kg 服帖"],
      savedAt: "2026-12-08T02:00:00.000Z", status: "pending", revisionOf: ROOT,
      coverage: { sellingPointRatio: 0.5, sellingPoints: [{ hit: false }], params: [] },
    },
    "20261207-SKU-1002-xhs_note-seeding__1.json": {
      sku: "SKU-1002", scenarioId: "seeding", formId: "xhs_note",
      title: "用了三周的真实感受", body: "短正文", bullets: [], savedAt: "2026-12-07T04:00:00.000Z",
    },
  };
  for (const [name, rec] of Object.entries(files)) writeFileSync(join(dir, name), JSON.stringify(rec), "utf8");
  return dir;
}

test("队列表格:打回原稿不入队;修订稿 v2 带低覆盖警示;旧档入队", (t) => {
  const dir = seed();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const q = listQueue(dir);
  assert.deepEqual(q.map((i) => i.file), ["20261207-SKU-1002-xhs_note-seeding__1.json", CHILD]); // savedAt 升序
  const table = renderQueueTable(q);
  assert.ok(table.includes("| 2 | 2026-12-08 | SKU-1001 | taobao_detail | mega_sale | v2 |"), table);
  assert.ok(table.includes("⚠️"), "低覆盖应有警示");
  assert.ok(table.includes("用了三周的真实感受"));
});

test("详情:正文/卖点/覆盖率/存档名/版本链与打回批注", (t) => {
  const dir = seed();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const q = listQueue(dir);
  const child = q.find((i) => i.file === CHILD)!;
  const rootRec = JSON.parse(readFileSync(join(dir, ROOT), "utf8"));
  const detail = renderDetail(child, [{ file: ROOT, record: rootRec }]);
  assert.ok(detail.includes("双11囤纸尿裤攻略(修订)"));
  assert.ok(detail.includes(`npm run revise -- ${CHILD}`));
  assert.ok(detail.includes("v2"));
  assert.ok(detail.includes("卖点 0/1"), "覆盖率明细");
  assert.ok(detail.includes("版本链"));
  assert.ok(detail.includes(ROOT));
  assert.ok(detail.includes("价格改为到手价叙事"), "祖先批注");
});

test("详情:旧档缺 savedAt 不出现 undefined;coverageSkipped 分支生效", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-view-legacy-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rec = {
    sku: "SKU-2000", scenarioId: "mega_sale", formId: "taobao_detail",
    title: "一期旧档", body: "旧正文", bullets: [],
    coverageSkipped: "SKU 不在目录",
  };
  writeFileSync(join(dir, "old.json"), JSON.stringify(rec), "utf8");
  const q = listQueue(dir);
  const detail = renderDetail(q[0], []);
  assert.ok(!detail.includes("undefined"), detail);
  assert.ok(detail.includes("覆盖率:SKU 不在目录"), detail);
  assert.ok(detail.includes("保存于 -"), detail);
});

test("队列表格:标题中的竖线与 CRLF 折叠为空格,不留裸 CR", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "review-view-cell-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rec = {
    sku: "SKU-3000", scenarioId: "seeding", formId: "xhs_note",
    title: "a|b\r\nc", body: "正文", bullets: [], savedAt: "2026-12-01T00:00:00.000Z",
  };
  writeFileSync(join(dir, "20261201-SKU-3000-xhs_note-seeding__1.json"), JSON.stringify(rec), "utf8");
  const table = renderQueueTable(listQueue(dir));
  assert.ok(table.includes("a b c"), table);
  assert.ok(!table.includes("\r"), "不应残留裸 CR");
});
