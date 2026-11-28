/**
 * 爆款范文库。加载 data/hits/<form_id>.yaml,同品类优先检索。
 *
 * 空目录/缺文件 = 合法的"无范文"状态(get_hits 显式提示后照常动笔);
 * 条目结构坏 = fail-fast。范文只提供结构与语感参考,事实禁止搬运
 * (由 system prompt 硬规则 + eval 保证)。
 */
import { readdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

export interface HitEntry {
  source: string;
  /** 品类匹配键,与 products.json 的 category 对齐 */
  category?: string;
  text: string;
  /** 拆解标注:为什么是爆款(hook/structure/emotion 等自由键) */
  why: Record<string, string>;
  /** 预留:运营可填互动数据,当前加载器未消费 */
  metrics?: Record<string, number>;
}

export interface HitSearchResult {
  hits: HitEntry[];
  /** true = 没有同品类条目,返回的是跨品类参考(需显式上报) */
  crossCategory: boolean;
}

export interface HitStore {
  /** 有范文库的形态 id 集合(文件名 stem) */
  listForms(): string[];
  /** undefined = 该形态无范文库;调用方据此提示"无范文照常动笔" */
  search(formId: string, category: string, limit?: number): HitSearchResult | undefined;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function loadHitStore(hitsDir: string): HitStore {
  const byForm = new Map<string, HitEntry[]>();
  if (existsSync(hitsDir)) {
    for (const name of readdirSync(hitsDir)) {
      if (!name.endsWith(".yaml") && !name.endsWith(".yml")) continue;
      const formId = name.replace(/\.ya?ml$/, "");
      let parsed: { hits?: unknown };
      try {
        parsed = parse(readFileSync(join(hitsDir, name), "utf8")) as { hits?: unknown };
      } catch (err) {
        throw new Error(`${name} 解析失败:${err instanceof Error ? err.message : String(err)}`);
      }
      const list = parsed?.hits;
      if (!Array.isArray(list)) throw new Error(`${name} 缺少 hits 数组`);
      for (const e of list) {
        if (!isPlainObject(e)) throw new Error(`${name} 存在非映射条目`);
        if (typeof e.text !== "string" || e.text.trim().length === 0) throw new Error(`${name} 有条目缺 text 或 text 为空`);
        if (e.why !== undefined && !isPlainObject(e.why)) throw new Error(`${name} 有条目的 why 必须是映射`);
        for (const v of Object.values((e.why as Record<string, unknown>) ?? {})) {
          if (typeof v !== "string") throw new Error(`${name} 有条目的 why 值必须都是字符串`);
        }
        let category: string | undefined;
        if (e.category !== undefined) {
          if (typeof e.category !== "string") throw new Error(`${name} 有条目的 category 必须是字符串`);
          category = e.category.trim();
          if (category.length === 0) throw new Error(`${name} 有条目的 category 为空`);
        }
        let source: string;
        if (e.source === undefined) {
          source = formId;
        } else {
          if (typeof e.source !== "string") throw new Error(`${name} 有条目的 source 必须是字符串`);
          source = e.source.trim();
        }
        byForm.set(formId, [
          ...(byForm.get(formId) ?? []),
          { source, category, text: e.text, why: (e.why as Record<string, string>) ?? {} },
        ]);
      }
    }
  }
  return {
    listForms: () => [...byForm.keys()],
    search: (formId, category, limit = 3) => {
      const all = byForm.get(formId);
      if (!all || all.length === 0) return undefined;
      const same = all.filter((h) => h.category === category).slice(0, limit);
      if (same.length > 0) return { hits: same, crossCategory: false };
      // 跨品类只给 1 条代表样例(仅参考语感,避免事实混淆)
      return { hits: all.slice(0, 1), crossCategory: true };
    },
  };
}
