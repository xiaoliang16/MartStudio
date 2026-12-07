import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadTaskList,
  expandTasks,
  buildBatchPrompt,
  hasExistingCopy,
  findCopyRecord,
  renderBatchReport,
  coverageSummary,
  type BatchUnit,
  type BatchUnitResult,
} from "../src/gateway/batch.js";
import { loadFormEngine } from "../src/agents/form-engine.js";
import { loadStyleEngine } from "../src/agents/style-engine.js";

const root = process.cwd();
const forms = loadFormEngine(join(root, "data", "forms.yaml"));
const styles = loadStyleEngine(join(root, "data", "styles.yaml"));

function taskFile(yaml: string): string {
  const p = join(mkdtempSync(join(tmpdir(), "bt-")), "task.yaml");
  writeFileSync(p, yaml, "utf8");
  return p;
}

const VALID = `
name: 双11主推
scenario: mega_sale
forms: [taobao_detail, xhs_note]
items:
  - sku: SKU-1001
    versions: 2
  - sku: SKU-1002
`;

test("loadTaskList:合法清单加载;结构不合法 fail-fast", () => {
  const list = loadTaskList(taskFile(VALID));
  assert.equal(list.name, "双11主推");
  assert.throws(() => loadTaskList(taskFile("name: x\n")), /缺少 scenario/);
  assert.throws(
    () => loadTaskList(taskFile("name: x\nscenario: mega_sale\nforms: [taobao_detail, taobao_detail]\nitems: [{sku: SKU-1001}]\n")),
    /forms 不得重复/,
  );
  assert.throws(
    () => loadTaskList(taskFile("name: x\nscenario: mega_sale\nforms: [taobao_detail]\nitems: [{sku: SKU-1001, versions: 0}]\n")),
    /items 的 versions 必须 ≥1/,
  );
  // 场景枚举校验在 expandTasks(纯逻辑层不知道 yaml 之外的枚举),这里联查展开
  assert.throws(
    () => expandTasks(loadTaskList(taskFile("name: x\nscenario: nope\nforms: [taobao_detail]\nitems: [{sku: SKU-1001}]\n")), forms, styles),
    /未知场景/,
  );
});

test("expandTasks:SKU×形态×版本矩阵;版本默认 1;未知形态抛错;角度轮换", () => {
  const list = loadTaskList(taskFile(VALID));
  const units = expandTasks(list, forms, styles);
  // SKU-1001×2形态×2版 + SKU-1002×2形态×1版 = 4+2(计划原文误写 3,按矩阵语义修正)
  assert.equal(units.length, 6);
  assert.deepEqual(
    units.filter((u) => u.sku === "SKU-1001" && u.formId === "taobao_detail").map((u) => u.version),
    [1, 2],
  );
  const bad = { ...list, forms: ["nope"] };
  assert.throws(() => expandTasks(bad, forms, styles), /未知形态/);

  const p1 = buildBatchPrompt(units[0], forms, styles);
  const p2 = buildBatchPrompt({ ...units[0], version: 2 }, forms, styles);
  const p3 = buildBatchPrompt({ ...units[0], version: 3 }, forms, styles);
  assert.ok(p1.includes("痛点切入") && p2.includes("场景切入") && p3.includes("参数对比"), "angles 按 (N-1)%len 轮换");
  assert.ok(p1.includes("SKU-1001") && p1.includes("淘宝详情页") && p1.includes("平台大促"));
});

test("hasExistingCopy:按 SKU+形态+场景 前缀判断幂等", () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-"));
  const unit: BatchUnit = { sku: "SKU-1001", formId: "taobao_detail", scenarioId: "mega_sale", version: 1 };
  assert.equal(hasExistingCopy(dir, unit), false);
  writeFileSync(join(dir, "20261122-SKU-1001-taobao_detail-mega_sale__1.json"), "{}", "utf8");
  assert.equal(hasExistingCopy(dir, unit), true);
});

test("hasExistingCopy:版本感知——前 N 版均已存档才算幂等", () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-"));
  const v1: BatchUnit = { sku: "SKU-1001", formId: "taobao_detail", scenarioId: "mega_sale", version: 1 };
  const v2: BatchUnit = { ...v1, version: 2 };
  writeFileSync(join(dir, "20261122-SKU-1001-taobao_detail-mega_sale__1.json"), "{}", "utf8");
  assert.equal(hasExistingCopy(dir, v1), true); // 只有 __1:v1 跳过
  assert.equal(hasExistingCopy(dir, v2), false); // v2 继续跑(角度轮换)
  writeFileSync(join(dir, "20261122-SKU-1001-taobao_detail-mega_sale__2.json"), "{}", "utf8");
  assert.equal(hasExistingCopy(dir, v1), true); // 全量成功后重跑两者都跳过
  assert.equal(hasExistingCopy(dir, v2), true);
});

test("findCopyRecord:同中缀取数值序号最大的存档", () => {
  const dir = mkdtempSync(join(tmpdir(), "bc-"));
  const unit: BatchUnit = { sku: "SKU-1001", formId: "taobao_detail", scenarioId: "mega_sale", version: 1 };
  assert.equal(findCopyRecord(dir, unit), undefined);
  writeFileSync(join(dir, "20261122-SKU-1001-taobao_detail-mega_sale__2.json"), JSON.stringify({ v: 2 }), "utf8");
  writeFileSync(join(dir, "20261122-SKU-1001-taobao_detail-mega_sale__10.json"), JSON.stringify({ v: 10 }), "utf8");
  const found = findCopyRecord(dir, unit);
  assert.ok(found);
  assert.ok(found.file.endsWith("__10.json")); // 字典序会把 __10 排在 __2 前,必须按数值取
  assert.equal((found.record as { v: number }).v, 10);
});

test("renderBatchReport:总览/明细/人工确认清单(跳过项+低覆盖标黄)", () => {
  const units = expandTasks(loadTaskList(taskFile(VALID)), forms, styles);
  const results: BatchUnitResult[] = [
    { unit: units[0], status: "ok", detail: "", file: "copies/x.json", coverage: { sellingPointRatio: 1, sellingPoints: "2/2", params: "3/3" } },
    { unit: units[1], status: "ok", detail: "", file: "copies/y.json", coverage: { sellingPointRatio: 0.5, sellingPoints: "1/2", params: "1/3" } },
    { unit: units[2], status: "skipped", detail: "目录中不存在 SKU「SKU-9002」", },
    { unit: units[3], status: "failed", detail: "mock 运行超时" },
    { unit: units[4], status: "ok", detail: "", file: "copies/z|1.json", coverage: { sellingPointRatio: 1, sellingPoints: "2/2", params: "3/3" } },
  ];
  const md = renderBatchReport(results);
  // 2 个 ok + 1 个 skipped + 1 个 failed + 1 个 ok = 成功 3(计划原文误写,按加总=计划数修正)
  assert.ok(md.includes("计划 5 · 成功 3 · 跳过 1 · 失败 1"));
  assert.ok(md.includes("SKU-9002"));
  assert.ok(md.includes("⚠️ 低覆盖"));
  assert.ok(md.includes("1/2"));
  // failed 且无 file:存档/原因 列显示 detail
  assert.ok(md.includes("| failed | - | mock 运行超时 |"));
  // file 单元格内的 | 转义,不破坏表格
  assert.ok(md.includes("copies/z\\|1.json"));
  // 需人工确认清单含 failed 项
  assert.ok(md.includes("- [失败] SKU-1001 xhs_note v2:mock 运行超时"));
});

test("coverageSummary:正常提取与缺失兜底", () => {
  const s = coverageSummary({
    coverage: { sellingPointRatio: 0.5, sellingPoints: [{ hit: true }, { hit: false }], params: [{ hit: true }, { hit: false }, { hit: true }] },
  });
  assert.deepEqual(s, { sellingPointRatio: 0.5, sellingPoints: "1/2", params: "2/3" });
  assert.equal(coverageSummary({}), undefined);
  assert.equal(coverageSummary({ coverageSkipped: "SKU 不在目录" }), undefined);
});

test("renderBatchReport:pendingCount 注入待审提示行;缺省或 0 不出现", () => {
  const unit = { sku: "SKU-1001", formId: "taobao_detail", scenarioId: "mega_sale", version: 1 };
  const results = [{ unit, status: "ok" as const, detail: "", file: "a.json" }];
  const withCount = renderBatchReport(results, "测试批次", 3);
  assert.ok(withCount.includes("待审队列现有 3 篇"), withCount);
  assert.ok(withCount.includes("npm run review"), withCount);
  assert.ok(!renderBatchReport(results, "测试批次").includes("待审队列现有"), "缺省不提示");
  assert.ok(!renderBatchReport(results, "测试批次", 0).includes("待审队列现有"), "0 篇不提示");
});
