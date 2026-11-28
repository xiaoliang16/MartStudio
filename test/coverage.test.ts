import test from "node:test";
import assert from "node:assert/strict";
import { computeCoverage } from "../src/agents/coverage.js";
import type { Product } from "../src/agents/catalog.js";

const product: Product = {
  sku: "SKU-1001",
  name: "云柔亲肤婴儿纸尿裤 L码 44片",
  category: "母婴-纸尿裤",
  price: 89.9,
  params: { 材质: "热风无纺布", 适用体重: "9-14kg", 厚度: "2mm" },
  sellingPoints: ["瞬时吸收不反渗", "全域透气腰围"],
};

test("卖点:全串或任一 4 字滑窗命中即算覆盖;参数:值精确子串匹配", () => {
  const text = "夜里换纸尿裤不吵醒宝宝,瞬时吸收表层干爽,适用 9-14kg,厚度只有 2mm。";
  const cov = computeCoverage(product, text);
  assert.equal(cov.sellingPoints[0].hit, true); // "瞬时吸收" 滑窗命中
  assert.equal(cov.sellingPoints[1].hit, false); // 透气腰围未出现
  assert.equal(cov.sellingPointRatio, 0.5);
  assert.equal(cov.params.filter((p) => p.hit).length, 2); // 9-14kg 与 2mm
  assert.equal(cov.params.find((p) => p.key === "材质")?.hit, false);
});

test("空白与短卖点:滑窗长度取 min(4, len),不越界不误报", () => {
  const short: Product = { ...product, sellingPoints: ["锁水"] };
  const cov = computeCoverage(short, "整夜锁水干爽");
  assert.equal(cov.sellingPoints[0].hit, true);
  const cov2 = computeCoverage(product, "");
  assert.equal(cov2.sellingPointRatio, 0);
});

test("规范化:全角字母数字、破折号/加号/斜杠变体统一后命中", () => {
  const cov = computeCoverage(product, "适用体重 9～14kg,轻薄贴身");
  assert.equal(cov.params.find((p) => p.key === "适用体重")?.hit, true);
  const perfume: Product = { ...product, params: { 香调: "玫瑰+木质调" } };
  const cov2 = computeCoverage(perfume, "前调玫瑰＋木质调收尾");
  assert.equal(cov2.params.find((p) => p.key === "香调")?.hit, true);
});

test("分隔符改写:斜杠/加号 vs 逗号/顿号,统一折叠后命中", () => {
  const earbuds: Product = { ...product, params: { 续航: "单耳8小时/含仓32小时" } };
  const cov = computeCoverage(earbuds, "单耳 8 小时，含仓 32 小时");
  assert.equal(cov.params.find((p) => p.key === "续航")?.hit, true);
  const perfume: Product = { ...product, params: { 香调: "玫瑰+木质调" } };
  const cov2 = computeCoverage(perfume, "玫瑰、木质调收尾");
  assert.equal(cov2.params.find((p) => p.key === "香调")?.hit, true);
});

test("参数边界:短数字值不被更长数字串误包含", () => {
  const miss = computeCoverage(product, "升级 12mm 厚底设计");
  assert.equal(miss.params.find((p) => p.key === "厚度")?.hit, false);
  const hit = computeCoverage(product, "厚度只有 2mm");
  assert.equal(hit.params.find((p) => p.key === "厚度")?.hit, true);
  const all = computeCoverage(product, "瞬时吸收不反渗,全域透气腰围");
  assert.equal(all.sellingPointRatio, 1);
});
