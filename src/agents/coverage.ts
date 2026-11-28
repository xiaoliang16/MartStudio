/**
 * 卖点/参数覆盖率计算(纯函数,软指标)。
 *
 * 卖点命中 = 全串出现,或任一 4 字滑窗出现(容忍改写保留核心词组);
 * 参数命中 = 参数值精确子串,且两侧不做 ASCII 字母数字越界(避免 2mm 误含于 12mm)。
 * 关键词级匹配会漏报同义改写——所以只做记录与人工复核,不做硬拦截。
 */
import type { Product } from "./catalog.js";

export interface CoverageResult {
  sellingPoints: Array<{ point: string; hit: boolean }>;
  params: Array<{ key: string; value: string; hit: boolean }>;
  sellingPointRatio: number;
}

/**
 * 统一空白与常见全角/变体分隔符:
 * 全角字母数字 → 半角;全角百分号 ％ → %(广告法禁用词如 100% 的变体旁路);
 * 破折号变体(－ – — ~ ～)→ "-";
 * 分隔符变体(+ ＋ ﹢ / ／ , ， 、 ; ;)统一 → "|"(两侧同时折叠,改写换分隔符不误判)。
 * 导出供合规预检复用:禁用词与文案同一套规范化,变体改写不再绕过硬门禁。
 */
export function normalize(s: string): string {
  return s
    .replace(/\s+/g, "")
    .replace(/[０-９Ａ-Ｚａ-ｚ]/g, (c) =>
      String.fromCharCode(c.charCodeAt(0) - 0xfee0),
    )
    .replace(/％/g, "%")
    .replace(/[－–—~～]/g, "-")
    .replace(/[+＋﹢/／,，、;；]/g, "|");
}

/**
 * 在已规范化字符串上取 size 字滑窗。假设输入全为 BMP 字符:
 * UTF-16 slice 可能拆开代理对,现目录均为 BMP,即使拆开也只是假阴性,不影响正确性。
 */
function windows(norm: string, size: number): string[] {
  const w = Math.min(size, norm.length);
  if (w <= 0) return [];
  const out: string[] = [];
  for (let i = 0; i + w <= norm.length; i++) out.push(norm.slice(i, i + w));
  return out;
}

function isAsciiAlnum(c: string | undefined): boolean {
  return c !== undefined && /[A-Za-z0-9]/.test(c);
}

/**
 * 边界子串匹配:字符串边缘视为满足边界;value 首末字符是 ASCII 字母数字时,
 * 对应一侧邻字符不得是 ASCII 字母数字(否则 "2mm" 会误命中 "12mm" 的尾部)。
 */
function boundedIncludes(hay: string, value: string): boolean {
  const firstAlnum = isAsciiAlnum(value[0]);
  const lastAlnum = isAsciiAlnum(value[value.length - 1]);
  let i = hay.indexOf(value);
  while (i !== -1) {
    const before = i > 0 ? hay[i - 1] : undefined;
    const after = i + value.length < hay.length ? hay[i + value.length] : undefined;
    if ((!firstAlnum || !isAsciiAlnum(before)) && (!lastAlnum || !isAsciiAlnum(after))) return true;
    i = hay.indexOf(value, i + 1);
  }
  return false;
}

export function computeCoverage(product: Product, text: string): CoverageResult {
  const hay = normalize(text);
  const hitOf = (needle: string): boolean => {
    const n = normalize(needle);
    if (!n || !hay) return false;
    return hay.includes(n) || windows(n, 4).some((w) => hay.includes(w));
  };
  const sellingPoints = product.sellingPoints.map((point) => ({ point, hit: hitOf(point) }));
  const params = Object.entries(product.params).map(([key, value]) => {
    const v = normalize(String(value));
    return { key, value: String(value), hit: !!hay && !!v && boundedIncludes(hay, v) };
  });
  const ratio = sellingPoints.length === 0 ? 0 : sellingPoints.filter((s) => s.hit).length / sellingPoints.length;
  return { sellingPoints, params, sellingPointRatio: ratio };
}
