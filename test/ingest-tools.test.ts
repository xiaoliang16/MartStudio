import test from "node:test";
import assert from "node:assert/strict";
import type { TestContext } from "node:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadCatalog } from "../src/agents/catalog.js";
import { loadStyleEngine } from "../src/agents/style-engine.js";
import { createVisionMock } from "../src/agents/vision.js";
import { createIngestTools, MAX_IMAGES } from "../src/agents/ingest-tools.js";

/** 1x1 透明 PNG */
const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function env(t: TestContext) {
  const root = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "ingest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // 种子目录:单商品 SKU-1001(建议 SKU 确定性 = SKU-1002)
  const productsPath = join(dir, "products.json");
  writeFileSync(
    productsPath,
    JSON.stringify({
      products: [
        { sku: "SKU-1001", name: "云柔纸尿裤", category: "母婴-纸尿裤", params: {}, sellingPoints: [] },
      ],
    }),
    "utf8",
  );
  const styles = loadStyleEngine(join(root, "data", "styles.yaml"));
  const catalog = loadCatalog(productsPath);
  const vision = createVisionMock();
  const tools = createIngestTools({ catalog, styles, vision: vision.layer, productsPath });
  const parse = tools.find((x) => x.name === "parse_product_assets")!;
  return { dir, productsPath, catalog, vision, parse };
}

/** 建一个小图目录 */
function seedAssets(dir: string, count = 1): string {
  const assets = join(dir, "assets");
  mkdirSync(assets, { recursive: true });
  for (let i = 1; i <= count; i++) writeFileSync(join(assets, `0${i}.png`), TINY_PNG);
  return assets;
}

const EXTRACTION = JSON.stringify({
  name: { value: "测试婴儿枕 A款", evidence: { file: "01.png", kind: "ocr" } },
  category: { value: "母婴-纸尿裤", evidence: { file: "01.png", kind: "ocr" } },
  brand: { value: null, evidence: null },
  price: { value: 59.9, evidence: { file: "01.png", kind: "ocr" }, needsConfirm: true },
  originalPrice: { value: null, evidence: null, needsConfirm: true },
  params: [{ key: "材质", value: "棉", evidence: { file: "01.png", kind: "ocr" } }],
  sellingPoints: [{ value: "可水洗", evidence: { file: "01.png", kind: "inferred" }, needsConfirm: true }],
});

test("成功路径:草稿含 SKU 建议/证据/需确认/待补充/品类卡对照;零写盘", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse(EXTRACTION);
  // 捕获下发的指令:清单必须带上文件名,否则真实模型无法归属证据
  let capturedInstruction = "";
  const origAnalyze = vision.layer.analyze.bind(vision.layer);
  vision.layer.analyze = async (imgs, instruction) => {
    capturedInstruction = instruction;
    return origAnalyze(imgs, instruction);
  };
  const out = await parse.execute({ paths: [seedAssets(dir)] });
  assert.ok(out.includes("建档草稿"), out);
  assert.ok(out.includes("SKU-1002"), `建议 SKU 应为 1002:${out}`);
  assert.ok(out.includes("01.png OCR"), "证据列");
  assert.ok(out.includes("59.9"), out);
  assert.ok(out.includes("⚠️ 需确认"), "价格需确认");
  assert.ok(out.includes("待补充"), "品牌/原价待补充");
  assert.ok(out.includes("✔ 有品类卡"), out);
  assert.ok(out.includes("材质=棉"), out);
  assert.ok(out.includes("1)可水洗"), out);
  assert.equal(vision.state.callCount, 1);
  assert.ok(capturedInstruction.includes("本次图片依次为:1.01.png"), capturedInstruction);
  // 零写盘:parse 只读素材,不产生任何新文件(products.json + assets 目录之外)
  assert.equal(readdirSync(dir).length, 2, "parse 不落盘(仅 products.json 与 assets 目录)");
});

test("价格需确认强制:模型漏标 needsConfirm 也强制 ⚠️(不信任模型标记)", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse(
    JSON.stringify({
      ...JSON.parse(EXTRACTION),
      price: { value: 59.9, evidence: { file: "01.png", kind: "ocr" } }, // 无 needsConfirm
    }),
  );
  const out = await parse.execute({ paths: [seedAssets(dir)] });
  assert.ok(out.includes("⚠️ 需确认"), out);
  assert.ok(out.includes("59.9"), out);
});

test("json 围栏剥离:```json 包裹的返回照常解析", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse("```json\n" + EXTRACTION + "\n```");
  const out = await parse.execute({ paths: [seedAssets(dir)] });
  assert.ok(out.includes("建档草稿"), out);
});

test("输入校验:路径不存在/非图片/目录无图/超量 各自拒绝", async (t) => {
  const { dir, vision, parse } = env(t);
  assert.match(String(await parse.execute({ paths: [join(dir, "ghost")] })), /路径不存在/);
  writeFileSync(join(dir, "note.txt"), "x");
  assert.match(String(await parse.execute({ paths: [join(dir, "note.txt")] })), /不是支持的图片格式/);
  const mixed = join(dir, "mixed");
  mkdirSync(mixed);
  writeFileSync(join(mixed, "a.txt"), "x");
  assert.match(String(await parse.execute({ paths: [mixed] })), /未找到图片/);
  const big = seedAssets(dir, MAX_IMAGES + 1);
  assert.match(String(await parse.execute({ paths: [big] })), /超过.*8/);
  assert.equal(vision.state.callCount, 0, "非法批次不得调用视觉层");
});

test("目录混排非图片忽略;单张超 4MB 拒绝且明确到文件", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse(EXTRACTION);
  const mixed = seedAssets(dir, 1);
  writeFileSync(join(mixed, "说明.txt"), "x");
  const out = await parse.execute({ paths: [mixed] });
  assert.ok(out.includes("建档草稿"), out); // txt 被忽略不报错
  const fat = join(dir, "fat.png");
  writeFileSync(fat, Buffer.alloc(4 * 1024 * 1024 + 1));
  assert.match(String(await parse.execute({ paths: [fat] })), /fat\.png/);
});

test("非法 JSON:name/category 缺失 或 解析失败 → 拒绝且提示重试", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse("不是 JSON");
  assert.match(String(await parse.execute({ paths: [seedAssets(dir)] })), /解析失败/);
  vision.setResponse(JSON.stringify({ name: { value: "只有名字" }, category: { value: null, evidence: null } }));
  assert.match(String(await parse.execute({ paths: [seedAssets(dir)] })), /解析失败/);
  vision.setResponse(JSON.stringify({ ...JSON.parse(EXTRACTION), params: { 材质: "棉" } }));
  assert.match(String(await parse.execute({ paths: [seedAssets(dir)] })), /解析失败/);
});

test("跨目录重名:草稿照常渲染不崩溃;指令带图片清单", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse(EXTRACTION);
  seedAssets(dir, 1); // assets/01.png
  const assets2 = join(dir, "assets2");
  mkdirSync(assets2);
  writeFileSync(join(assets2, "01.png"), TINY_PNG);
  const out = await parse.execute({ paths: [join(dir, "assets"), assets2] });
  assert.ok(out.includes("建档草稿"), out);
  assert.equal(vision.state.callCount, 1);
});

test("无品类卡的品类:草稿标 ⚠️ 无品类卡(不拦截)", async (t) => {
  const { dir, vision, parse } = env(t);
  vision.setResponse(
    EXTRACTION.replace("母婴-纸尿裤", "家居-全新品类"),
  );
  const out = await parse.execute({ paths: [seedAssets(dir)] });
  assert.ok(out.includes("⚠️ 无品类卡"), out);
});

function readProducts(path: string): { products: Array<Record<string, any>> } {
  return JSON.parse(readFileSync(path, "utf8"));
}

const SAVE_ARGS = {
  sku: "SKU-2001",
  name: "测试婴儿枕 A款",
  category: "母婴-纸尿裤",
  brand: "测试品牌",
  params: { 材质: "棉" },
  sellingPoints: ["可水洗"],
  price: 59.9,
  originalPrice: 79,
  source_files: ["01.png"],
};

function makeSave(t: TestContext) {
  const e = env(t);
  const tools = createIngestTools({
    catalog: e.catalog,
    styles: loadStyleEngine(join(process.cwd(), "data", "styles.yaml")),
    vision: e.vision.layer,
    productsPath: e.productsPath,
  });
  return { ...e, save: tools.find((x) => x.name === "save_product")! };
}

test("save_product 成功:备份+追加+内存同步+source 溯源", async (t) => {
  const { productsPath, catalog, save } = makeSave(t);
  const out = await save.execute(SAVE_ARGS);
  assert.ok(out.includes("✅ 已入目录:SKU-2001"), out);
  assert.ok(!out.includes("无风格卡"), "有品类卡时不应出现无卡警告");
  const disk = readProducts(productsPath);
  assert.equal(disk.products.length, 2);
  const entry = disk.products.find((p) => p.sku === "SKU-2001")!;
  assert.equal(entry.source.files[0], "01.png");
  assert.ok(entry.source.at);
  assert.equal(entry.brand, "测试品牌");
  assert.equal(entry.originalPrice, 79);
  assert.ok(readFileSync(productsPath + ".bak", "utf8").includes("SKU-1001"), "备份为旧内容");
  assert.equal(catalog.findBySku("SKU-2001")!.name, "测试婴儿枕 A款");
});

test("save_product 省略 source_files/brand → source.files 为空数组,无 brand 字段", async (t) => {
  const { productsPath, save } = makeSave(t);
  const out = await save.execute({ ...SAVE_ARGS, brand: undefined, source_files: undefined, originalPrice: undefined });
  assert.ok(out.includes("✅ 已入目录"), out);
  const entry = readProducts(productsPath).products.find((p) => p.sku === "SKU-2001")!;
  assert.deepEqual(entry.source.files, []);
  assert.ok(entry.source.at);
  assert.equal(entry.brand, undefined);
  assert.equal(entry.originalPrice, undefined);
});

test("price 字符串数字可入库;垃圾值拒绝且零写盘", async (t) => {
  const { productsPath, save } = makeSave(t);
  const out = await save.execute({ ...SAVE_ARGS, price: "59.9" });
  assert.ok(out.includes("✅ 已入目录"), out);
  assert.equal(readProducts(productsPath).products.find((p) => p.sku === "SKU-2001")!.price, 59.9);
  assert.match(String(await save.execute({ ...SAVE_ARGS, sku: "SKU-2002", price: "abc" })), /price 必须是数字/);
  assert.equal(readProducts(productsPath).products.length, 2, "垃圾 price 拒绝且未写盘");
});

test("products.json 结构异常(非数组)→ 拒绝;备份仍先行", async (t) => {
  const { productsPath, save } = makeSave(t);
  writeFileSync(productsPath, JSON.stringify({ products: "x" }), "utf8");
  const out = await save.execute(SAVE_ARGS);
  assert.match(out, /结构异常/);
  assert.ok(readFileSync(productsPath + ".bak", "utf8").includes(":\"x\""), "异常文件已先备份(备份即当前内容)");
});

test("校验链:必填/重复 SKU/空白条目 各自拒绝且零写盘", async (t) => {
  const { productsPath, save } = makeSave(t);
  assert.match(String(await save.execute({ ...SAVE_ARGS, sku: "  " })), /sku\/name\/category/);
  assert.match(String(await save.execute({ ...SAVE_ARGS, sku: "SKU-1001" })), /SKU 已存在/);
  assert.match(String(await save.execute({ ...SAVE_ARGS, sellingPoints: [" ", "可水洗"] })), /空白/);
  assert.equal(readProducts(productsPath).products.length, 1, "全部拒绝,未写盘");
});

test("警告不拦截:原价低于售价提示;无品类卡提示;get_product 提示", async (t) => {
  const { save } = makeSave(t);
  const out = await save.execute({ ...SAVE_ARGS, category: "家居-全新品类", price: 99, originalPrice: 59 });
  assert.ok(out.includes("✅ 已入目录"), out);
  assert.ok(out.includes("⚠️ 原价 59 低于售价 99"), out);
  assert.ok(out.includes("无风格卡"), out);
  assert.ok(out.includes("get_product"), out);
});

test("备份失败(文件不存在)→ 拒绝且零写盘", async (t) => {
  const { dir, catalog } = env(t);
  const ghost = join(dir, "ghost-products.json");
  const tools = createIngestTools({ catalog, styles: loadStyleEngine(join(process.cwd(), "data", "styles.yaml")), vision: createVisionMock().layer, productsPath: ghost });
  const save = tools.find((x) => x.name === "save_product")!;
  assert.match(String(await save.execute(SAVE_ARGS)), /备份失败/);
});
