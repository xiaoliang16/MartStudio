/**
 * 商品目录数据层。加载 data/products.json,提供精确与模糊查询。
 *
 * params 是自由 key-value(不同品类参数差异大,不写死 schema);
 * sellingPoints 单独成列,是运营提炼的一级卖点,文案必须体现;
 * price/originalPrice 双字段支撑打折场景的原价锚点。
 */
import { readFileSync } from "node:fs";

export interface Product {
  sku: string;
  name: string;
  category: string;
  brand?: string;
  price?: number;
  originalPrice?: number;
  params: Record<string, string>;
  sellingPoints: string[];
  /** 溯源:素材建档入库时的来源文件与时间(人工维护的旧数据无此字段) */
  source?: { files: string[]; at: string };
}

export interface Catalog {
  findBySku(sku: string): Product | undefined;
  /** 关键字模糊搜索:匹配 sku/名称/品类/品牌(大小写不敏感);空关键字返回全部 */
  search(keyword: string): Product[];
  all(): Product[];
  /** 运行时追加(素材建档入库):校验必填/SKU 唯一后更新内存索引;文件写入由调用方(save_product)负责 */
  append(product: Product): { ok: true; error?: undefined } | { ok: false; error: string };
}

interface ProductsFile {
  products: Product[];
}

export function loadCatalog(productsPath: string): Catalog {
  let parsed: ProductsFile;
  try {
    parsed = JSON.parse(readFileSync(productsPath, "utf8")) as ProductsFile;
  } catch (err) {
    throw new Error(
      `products.json 不存在或解析失败:${productsPath}(${err instanceof Error ? err.message : String(err)})`,
    );
  }
  const list = parsed?.products;
  if (!Array.isArray(list) || list.length === 0) throw new Error("products.json 未包含任何商品");
  const seen = new Set<string>();
  for (const p of list) {
    if (!p || typeof p !== "object") throw new Error("商品条目不是对象");
    if (p.price !== undefined && typeof p.price !== "number") {
      throw new Error(`商品 ${p.sku} 的 price 必须是数字`);
    }
    if (p.originalPrice !== undefined && typeof p.originalPrice !== "number") {
      throw new Error(`商品 ${p.sku} 的 originalPrice 必须是数字`);
    }
    if (!p.sku || !p.name || !p.category) {
      throw new Error(`商品缺少 sku/name/category:${JSON.stringify(p).slice(0, 80)}`);
    }
    if (seen.has(p.sku)) throw new Error(`SKU 重复:${p.sku}`);
    seen.add(p.sku);
    p.params = p.params ?? {};
    p.sellingPoints = p.sellingPoints ?? [];
  }
  const bySku = new Map(list.map((p) => [p.sku, p]));
  return {
    findBySku: (sku) => bySku.get(sku),
    search: (keyword) => {
      const k = keyword.trim().toLowerCase();
      if (!k) return list;
      return list.filter((p) =>
        [p.sku, p.name, p.category, p.brand ?? ""].join(" ").toLowerCase().includes(k),
      );
    },
    all: () => list,
    append: (p) => {
      if (!p || typeof p !== "object") return { ok: false, error: "商品条目不是对象" };
      if (!p.sku || !p.name || !p.category) {
        return { ok: false, error: `商品缺少 sku/name/category:${JSON.stringify(p).slice(0, 80)}` };
      }
      if (p.price !== undefined && typeof p.price !== "number") return { ok: false, error: `商品 ${p.sku} 的 price 必须是数字` };
      if (p.originalPrice !== undefined && typeof p.originalPrice !== "number") {
        return { ok: false, error: `商品 ${p.sku} 的 originalPrice 必须是数字` };
      }
      if (bySku.has(p.sku)) return { ok: false, error: `SKU 已存在:${p.sku}` };
      // 浅拷贝仅顶层:params/sellingPoints/source 仍与调用方共享,追加后调用方不得再修改传入对象
      const norm: Product = { ...p, params: p.params ?? {}, sellingPoints: p.sellingPoints ?? [] };
      list.push(norm);
      bySku.set(norm.sku, norm);
      return { ok: true };
    },
  };
}
