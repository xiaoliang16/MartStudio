/**
 * 范文工具:get_hits(form_id, category)。
 *
 * category 来自 get_product 返回的商品品类(必走流程保证顺序)。
 * 三种结果:同品类命中 / 跨品类显式上报 / 无库提示——全部非报错,
 * 范文是增强不是前置。命中/跨品类时返回文本固定带"禁止搬运事实"提示。
 */
import { Type } from "typebox";
import type { CustomTool } from "./tools.js";
import type { HitStore } from "./hits.js";

export const NO_HITS_MARKER = "暂无爆款范文";
export const CROSS_CATEGORY_MARKER = "仅跨品类参考";

function formatEntry(i: number, h: { source: string; text: string; why: Record<string, string> }): string {
  const why = Object.entries(h.why)
    .map(([k, v]) => `${k}:${v}`)
    .join("; ");
  return `### 参考 ${i + 1}(来源:${h.source})\n${h.text.trim()}\n拆解:${why || "(未标注)"}`;
}

export function createHitTools(hits: HitStore): CustomTool[] {
  return [
    {
      name: "get_hits",
      description: "检索该形态的爆款范文(同品类 2-3 条/跨品类 1 条)作为结构与语感参考。必须在 get_product 之后调用(需要品类)。",
      parameters: Type.Object({
        form_id: Type.String({ description: "形态 id(select_form 的结果)" }),
        category: Type.String({ description: "商品品类(get_product 返回的品类)" }),
      }),
      async execute(args) {
        const formId = String(args.form_id ?? "");
        const category = String(args.category ?? "").trim();
        if (category.length === 0) {
          return "❌ category 为空:请先调用 get_product 获取品类后重试。";
        }
        const result = hits.search(formId, category);
        if (!result) {
          return [
            `ℹ️ ${NO_HITS_MARKER}:形态「${formId}」还没有范文库(data/hits/${formId}.yaml)。`,
            "本次按形态卡的结构与范文要求撰写即可,运营后续可补充范文库。",
          ].join("\n");
        }
        const head = result.crossCategory
          ? `⚠️ ${CROSS_CATEGORY_MARKER}:品类「${category}」暂无同品类范文,以下是跨品类条目,只学结构不学内容。`
          : `已检索到 ${result.hits.length} 条「${category}」同品类爆款范文。`;
        const rule = "硬规则:范文只学结构与语感;其中的数字、价格、功效、参数等事实禁止搬运,事实唯一来源是 get_product 的结果。";
        return [head, ...result.hits.map((h, i) => formatEntry(i, h)), rule].join("\n\n");
      },
    },
  ];
}
