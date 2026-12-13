/**
 * 素材建档工具:parse_product_assets(草稿,不落盘) + save_product(确认后落库)。
 * 草稿只在对话中流转(设计文档 §6/§7);抽取 schema 与校验在本层,VisionLayer 是哑管道。
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { Type } from "typebox";
import type { CustomTool } from "./tools.js";
import type { Catalog, Product } from "./catalog.js";
import type { StyleEngine } from "./style-engine.js";
import type { AssetImage, VisionLayer } from "./vision.js";

export const MAX_IMAGES = 8;
export const MAX_BYTES = 4 * 1024 * 1024;

const MIME_BY_EXT: Record<string, string> = {
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
};

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export interface IngestToolDeps {
  catalog: Catalog;
  styles: StyleEngine;
  vision: VisionLayer;
  /** products.json 路径(save_product 落库用) */
  productsPath: string;
}

// ---------- 抽取结果的类型与解析 ----------

export interface FieldDraft {
  value: unknown;
  evidence?: { file: string; kind: string } | null;
  needsConfirm?: boolean;
}

export interface ParamDraft {
  key: string;
  value: string;
  evidence?: { file: string; kind: string } | null;
}

export interface ExtractionResult {
  name?: FieldDraft;
  category?: FieldDraft;
  brand?: FieldDraft;
  price?: FieldDraft;
  originalPrice?: FieldDraft;
  params?: ParamDraft[];
  sellingPoints?: FieldDraft[];
}

/** 剥 ```json 围栏后解析并校验:name/category 的 value 必须是非空字符串 */
export function parseExtraction(raw: string): ExtractionResult {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw.trim());
  const text = (fenced ? fenced[1] : raw).trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`vision 返回的不是合法 JSON(${err instanceof Error ? err.message : String(err)})`);
  }
  if (!isPlainObject(parsed)) throw new Error("vision 返回的不是 JSON 对象");
  const name = (parsed.name as FieldDraft | undefined)?.value;
  const category = (parsed.category as FieldDraft | undefined)?.value;
  if (typeof name !== "string" || !name.trim() || typeof category !== "string" || !category.trim()) {
    throw new Error("name/category 的 value 缺失或为空");
  }
  if (parsed.params !== undefined && !Array.isArray(parsed.params)) throw new Error("params 必须是数组");
  if (parsed.sellingPoints !== undefined && !Array.isArray(parsed.sellingPoints)) {
    throw new Error("sellingPoints 必须是数组");
  }
  return parsed as ExtractionResult;
}

/** 展开输入路径(文件或目录;目录只取直属图片,忽略其他后缀) */
export function expandImagePaths(paths: string[]): { images: string[]; problems: string[] } {
  const images: string[] = [];
  const problems: string[] = [];
  for (const p of paths) {
    let st;
    try {
      st = statSync(p);
    } catch {
      problems.push(`路径不存在:${p}`);
      continue;
    }
    if (st.isFile()) {
      if (!MIME_BY_EXT[extname(p).toLowerCase()]) {
        problems.push(`不是支持的图片格式(${Object.keys(MIME_BY_EXT).join("/")}):${p}`);
        continue;
      }
      images.push(p);
    } else if (st.isDirectory()) {
      let names: string[];
      try {
        names = readdirSync(p);
      } catch (err) {
        problems.push(`目录读取失败:${p}(${err instanceof Error ? err.message : String(err)})`);
        continue;
      }
      for (const n of names.sort()) {
        if (MIME_BY_EXT[extname(n).toLowerCase()]) images.push(join(p, n));
      }
    } else {
      problems.push(`不是文件也不是目录:${p}`);
    }
  }
  return { images, problems };
}

export function buildExtractionInstruction(): string {
  return [
    "你是电商商品信息抽取器。只依据图片可见信息,输出严格 JSON(允许 ```json 围栏),不要输出其他文字。",
    "字段结构:",
    "{",
    '  "name": { "value": "字符串或null", "evidence": { "file": "图片文件名", "kind": "ocr或inferred" } 或 null },',
    '  "category": { 同上 },',
    '  "brand": { 同上 },',
    '  "price": { "value": 数字或null, "evidence": 同上, "needsConfirm": true },',
    '  "originalPrice": { 同 price },',
    '  "params": [ { "key": "中文短词", "value": "字符串", "evidence": 同上 } ],',
    '  "sellingPoints": [ { "value": "字符串", "evidence": 同上, "needsConfirm": true或false } ]',
    "}",
    "规则:",
    "1. value 来自图上文字用 kind:\"ocr\",来自画面推断用 kind:\"inferred\";图上无据则 value:null、evidence:null,禁止编造。",
    "2. price/originalPrice 一律 needsConfirm:true(图上多为促销价)。",
    "3. sellingPoints 由推断得出的 needsConfirm:true;图上明写的可为 false。",
    "4. params 取规格/材质/尺寸等键值对。",
    '5. category 尽量给「大类-子类」形式(如 母婴-纸尿裤)。',
  ].join("\n");
}

function evText(e?: { file: string; kind: string } | null): string {
  if (!e) return "-";
  return `${e.file} ${e.kind === "ocr" ? "OCR" : "推断"}`;
}

/** 建议 SKU:目录中 ^SKU-(\d+)$ 最大数字 +1(无匹配则 1001) */
export function suggestSku(catalog: Catalog): string {
  let max = 1000;
  for (const p of catalog.all()) {
    const m = /^SKU-(\d+)$/.exec(p.sku);
    if (m) max = Math.max(max, Number.parseInt(m[1], 10));
  }
  return `SKU-${max + 1}`;
}

/** 渲染对话用建档草稿(设计文档 §6.3) */
export function renderDraft(parsed: ExtractionResult, catalog: Catalog, styles: StyleEngine): string {
  const lines: string[] = [
    "## 建档草稿(未入库,确认后才会写入目录)",
    `建议 SKU:${suggestSku(catalog)}(待确认;可由运营指定)`,
    "",
    "| 字段 | 值 | 证据 | 状态 |",
    "|---|---|---|---|",
  ];
  const row = (label: string, value: string, ev: string, status: string) =>
    lines.push(`| ${label} | ${value.replace(/[|\n]/g, " ")} | ${ev.replace(/[|\n]/g, " ")} | ${status} |`);
  const field = (label: string, d: FieldDraft | undefined) => {
    if (d && d.value !== null && d.value !== undefined && String(d.value).trim() !== "") {
      row(label, String(d.value), evText(d.evidence), d.needsConfirm ? "⚠️ 需确认" : "✔");
    } else {
      row(label, "待补充", "-", "-");
    }
  };
  field("名称", parsed.name);
  const cat = parsed.category?.value;
  const catKey = typeof cat === "string" ? cat.trim() : "";
  if (catKey) {
    const has = styles.listCategoryCards().includes(catKey);
    row("品类", catKey, evText(parsed.category?.evidence), has ? "✔ 有品类卡" : "⚠️ 无品类卡");
  } else {
    row("品类", "待补充", "-", "-");
  }
  field("品牌", parsed.brand);
  const priceField = (label: string, d: FieldDraft | undefined) => {
    if (d && d.value !== null && d.value !== undefined && String(d.value).trim() !== "") {
      row(label, String(d.value), evText(d.evidence), "⚠️ 需确认"); // 价格一律需确认(设计文档 §6.2),不信任模型标记
    } else {
      row(label, "待补充", "-", "-");
    }
  };
  priceField("价格", parsed.price);
  priceField("原价", parsed.originalPrice);
  const params = parsed.params ?? [];
  const paramText = params.map((p) => `${p.key}=${p.value}`).join(";");
  row("参数", paramText || "待补充", params.map((p) => evText(p.evidence)).join("/") || "-", params.length ? "✔" : "-");
  const sps = parsed.sellingPoints ?? [];
  const spText = sps.map((s, i) => `${i + 1})${String(s.value ?? "")}`).join(" ");
  row("卖点", spText || "待补充", sps.map((s) => evText(s.evidence)).join("/") || "-", spText ? "✔" : "-");
  lines.push("", "确认后请说「确认」并给修正;「需确认」字段(尤其价格)必须明确回应。");
  return lines.join("\n");
}

export function createIngestTools(deps: IngestToolDeps): CustomTool[] {
  const parseTool: CustomTool = {
    name: "parse_product_assets",
    description:
      "解析素材图片(商品图/详情页截图)生成商品目录草稿:字段带证据(哪张图、OCR 或推断)、无据字段标待补充、价格标需确认。不写任何文件;草稿须完整展示给运营,确认后才能调 save_product。",
    parameters: Type.Object({
      paths: Type.Array(Type.String(), { description: "素材图片文件或目录路径(目录取直属图片,上限 8 张)" }),
    }),
    async execute(args) {
      const fail = (msg: string) => `❌ 素材解析失败:${msg}`;
      const paths = Array.isArray(args.paths) ? args.paths.map(String).filter((p) => p.trim()) : [];
      if (paths.length === 0) return fail("paths 为空");

      const { images, problems } = expandImagePaths(paths);
      if (problems.length > 0) return fail(problems.join(";"));
      if (images.length === 0) return fail("未找到图片文件");
      if (images.length > MAX_IMAGES) return fail(`图片数 ${images.length} 超过上限 ${MAX_IMAGES},请分批`);

      // 重名消歧:同 basename 碰撞时加父目录前缀,保证证据可归属
      const seen = new Map<string, number>();
      const assets: AssetImage[] = [];
      for (const p of images) {
        let name = basename(p);
        const n = (seen.get(name) ?? 0) + 1;
        seen.set(name, n);
        if (n > 1) name = `${basename(dirname(p))}/${name}`;
        let size: number;
        let base64: string;
        try {
          size = statSync(p).size;
          base64 = readFileSync(p).toString("base64");
        } catch (err) {
          return fail(`读取图片失败:${name}(${err instanceof Error ? err.message : String(err)})`);
        }
        if (size > MAX_BYTES) return fail(`图片超过 ${MAX_BYTES / 1024 / 1024}MB 上限:${name}`);
        assets.push({ name, base64, mime: MIME_BY_EXT[extname(p).toLowerCase()]! });
      }

      // 真实视觉模型看不到文件名;清单随指令下发,证据才能落到具体图片
      const instruction =
        buildExtractionInstruction() + "\n\n本次图片依次为:" + assets.map((a, i) => `${i + 1}.${a.name}`).join(", ");

      let raw: string;
      try {
        raw = await deps.vision.analyze(assets, instruction);
      } catch (err) {
        return fail(`${err instanceof Error ? err.message : String(err)}(可重试,或更换/补充素材图)`);
      }
      let parsed: ExtractionResult;
      try {
        parsed = parseExtraction(raw);
      } catch (err) {
        return fail(`${err instanceof Error ? err.message : String(err)}(可重试,或更换/补充素材图)`);
      }
      return renderDraft(parsed, deps.catalog, deps.styles);
    },
  };

  const saveProduct: CustomTool = {
    name: "save_product",
    description:
      "运营确认建档草稿后,把商品写入 products.json(自动备份 .bak)并同步内存目录,get_product 立即可查。仅在运营明确确认草稿后调用;「需确认」字段必须已被运营回应。",
    parameters: Type.Object({
      sku: Type.String({ description: "商品 SKU,目录内唯一" }),
      name: Type.String({ description: "商品名称" }),
      category: Type.String({ description: "品类,如 母婴-纸尿裤" }),
      brand: Type.Optional(Type.String({ description: "品牌" })),
      price: Type.Optional(Type.Number({ description: "售价" })),
      originalPrice: Type.Optional(Type.Number({ description: "原价(应 >= 售价)" })),
      params: Type.Record(Type.String(), Type.String(), { description: "参数键值对(中文键)" }),
      sellingPoints: Type.Array(Type.String(), { description: "一级卖点列表" }),
      source_files: Type.Optional(Type.Array(Type.String(), { description: "素材文件名(来自建档草稿证据),记录溯源" })),
    }),
    async execute(args) {
      const fail = (msg: string) => `❌ 保存失败:${msg}(修正后重新调用 save_product)`;
      const sku = String(args.sku ?? "").trim();
      const name = String(args.name ?? "").trim();
      const category = String(args.category ?? "").trim();
      const brand = String(args.brand ?? "").trim() || undefined;
      const readNum = (label: string, v: unknown): number | undefined | "bad" => {
        if (v === undefined || v === null || v === "") return undefined;
        const n = typeof v === "number" ? v : Number(v);
        return Number.isFinite(n) ? n : "bad";
      };
      const price = readNum("price", args.price);
      if (price === "bad") return fail("price 必须是数字");
      const originalPrice = readNum("originalPrice", args.originalPrice);
      if (originalPrice === "bad") return fail("originalPrice 必须是数字");
      const params: Record<string, string> = {};
      for (const [k, v] of Object.entries((args.params as Record<string, unknown>) ?? {})) {
        const key = k.trim();
        const val = String(v ?? "").trim();
        if (!key || !val) return fail(`参数存在空键或空值:${k}`);
        params[key] = val;
      }
      const sellingPoints = (Array.isArray(args.sellingPoints) ? args.sellingPoints : []).map((s) => String(s).trim());
      if (sellingPoints.some((s) => !s)) return fail("卖点列表存在空白条目");
      const sourceFiles = (Array.isArray(args.source_files) ? args.source_files : []).map(String);

      // ---- 校验链(设计文档 §7.2) ----
      if (!sku || !name || !category) return fail("sku/name/category 必填");
      const existed = deps.catalog.findBySku(sku);
      if (existed) return fail(`SKU 已存在:${sku}(${existed.name})`);
      const warns: string[] = [];
      if (price !== undefined && originalPrice !== undefined && originalPrice < price) {
        warns.push(`⚠️ 原价 ${originalPrice} 低于售价 ${price},已按提供值入库(清仓场景才应如此)`);
      }
      const hasCard = deps.styles.listCategoryCards().includes(category);
      if (!hasCard) warns.push(`⚠️ 品类「${category}」无风格卡,写文案时 get_product 会显式上报`);

      // ---- 落库:备份 → read-modify-write → 内存同步(设计文档 §7.3,顺序固定) ----
      let cur: string;
      try {
        cur = readFileSync(deps.productsPath, "utf8");
        writeFileSync(`${deps.productsPath}.bak`, cur, "utf8");
      } catch (err) {
        return fail(`备份失败:${err instanceof Error ? err.message : String(err)};未做任何写入`);
      }
      let data: { products: unknown[] };
      try {
        data = JSON.parse(cur) as { products: unknown[] };
      } catch (err) {
        return fail(`products.json 解析失败:${err instanceof Error ? err.message : String(err)}(备份已保留)`);
      }
      if (!Array.isArray(data.products)) return fail("products.json 结构异常(无 products 数组;备份已保留)");
      if (data.products.some((p) => (p as { sku?: string })?.sku === sku)) {
        return fail(`SKU 已存在于文件:${sku}(内存索引未含,可能上次运行部分失败;请先核对 products.json 与 .bak)`);
      }
      const entry: Product = {
        sku,
        name,
        category,
        params,
        sellingPoints,
        source: { files: sourceFiles, at: new Date().toISOString() },
      };
      if (brand) entry.brand = brand;
      if (price !== undefined) entry.price = price;
      if (originalPrice !== undefined) entry.originalPrice = originalPrice;
      data.products.push(entry);
      try {
        writeFileSync(deps.productsPath, JSON.stringify(data, null, 2), "utf8");
      } catch (err) {
        return fail(`写入失败:${err instanceof Error ? err.message : String(err)}(备份已保留于 ${basename(deps.productsPath)}.bak)`);
      }
      const appended = deps.catalog.append(entry);
      if (!appended.ok) {
        return fail(`${appended.error};文件已写入但内存目录未更新,重启后生效`);
      }
      return ["✅ 已入目录:" + sku + " " + name, ...warns, "get_product 现在即可查询。"].join("\n");
    },
  };

  return [parseTool, saveProduct];
}
