import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCatalog } from "../src/agents/catalog.js";

const FIXTURE = join(import.meta.dirname, "fixtures", "products.json");

test("按 SKU 精确查找,查不到返回 undefined", () => {
  const catalog = loadCatalog(FIXTURE);
  assert.equal(catalog.findBySku("SKU-1001")!.name, "云柔亲肤婴儿纸尿裤 L码 44片");
  assert.equal(catalog.findBySku("SKU-404"), undefined);
});

test("关键字模糊搜索(命中 sku/名称/品类)", () => {
  const catalog = loadCatalog(FIXTURE);
  assert.equal(catalog.search("纸尿裤").length, 1);
  assert.equal(catalog.search("sku-9").length, 1);
  assert.equal(catalog.search("美妆").length, 1);
  assert.equal(catalog.search("不存在的关键字").length, 0);
  assert.equal(catalog.search("").length, 3);
});

test("缺字段的数据文件抛错(fail-fast)", () => {
  const bad = join(import.meta.dirname, "fixtures", "products-bad.json");
  assert.throws(() => loadCatalog(bad), /缺少 sku\/name\/category/);
});

test("price 为字符串时抛错(必须为数字)", () => {
  const bad = join(import.meta.dirname, "fixtures", "products-bad-price.json");
  assert.throws(() => loadCatalog(bad), /price 必须是数字/);
});

test("SKU 重复时抛错", () => {
  const bad = join(import.meta.dirname, "fixtures", "products-dup.json");
  assert.throws(() => loadCatalog(bad), /SKU 重复/);
});

test("append:成功入内存索引;重复 SKU/缺必填拒绝", () => {
  const catalog = loadCatalog(FIXTURE);
  const before = catalog.all().length;
  const r = catalog.append({ sku: "SKU-2001", name: "测试新品", category: "母婴-纸尿裤", params: { 材质: "棉" }, sellingPoints: ["软"] });
  assert.deepEqual(r, { ok: true });
  assert.equal(catalog.all().length, before + 1);
  assert.equal(catalog.findBySku("SKU-2001")!.name, "测试新品");
  assert.match(catalog.append({ sku: "SKU-2001", name: "重复", category: "x", params: {}, sellingPoints: [] }).error!, /SKU 已存在/);
  assert.match(catalog.append({ sku: "", name: "无SKU", category: "x", params: {}, sellingPoints: [] }).error!, /缺少 sku\/name\/category/);
  assert.equal(catalog.all().length, before + 1, "拒绝的 append 不得改变目录");
  assert.match(catalog.append(null as never).error!, /不是对象/);
  assert.match(catalog.append({ sku: "SKU-2002", name: "坏价格", category: "x", price: "99" as never, params: {}, sellingPoints: [] }).error!, /price 必须是数字/);
});

test("loadCatalog 容忍 source 溯源字段(素材建档入库的条目)", () => {
  const dir = mkdtempSync(join(tmpdir(), "cat-src-"));
  try {
    const file = join(dir, "products.json");
    writeFileSync(
      file,
      JSON.stringify({
        products: [
          {
            sku: "SKU-3001", name: "溯源商品", category: "母婴-纸尿裤",
            params: {}, sellingPoints: [],
            source: { files: ["01.png"], at: "2026-12-13T02:00:00.000Z" },
          },
        ],
      }),
      "utf8",
    );
    const catalog = loadCatalog(file);
    assert.equal(catalog.findBySku("SKU-3001")!.source!.files[0], "01.png");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
