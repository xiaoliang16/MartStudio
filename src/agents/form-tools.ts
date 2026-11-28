/**
 * 形态工具:select_form(封闭枚举)。
 *
 * 与 select_scenario 同构:enum 由 forms.yaml 动态生成,选择必须带 rationale,
 * onSelected 回调经 Gateway 记审计日志;返回形态卡内容注入上下文指导生成。
 */
import { Type } from "typebox";
import type { CustomTool } from "./tools.js";
import type { FormEngine } from "./form-engine.js";

export function createFormTools(
  forms: FormEngine,
  onSelected: (formId: string, rationale: string) => void,
): CustomTool[] {
  // enum 由数据文件生成:形态体系改 forms.yaml 即可,代码与数据不会脱节
  const formIdSchema = Type.Union(forms.formIds.map((id) => Type.Literal(id)));
  return [
    {
      name: "select_form",
      description: "从封闭形态枚举中选定本次文案的内容形态(平台×结构)。每次文案任务、每种形态都必须先调用本工具。",
      parameters: Type.Object({
        form_id: formIdSchema,
        rationale: Type.String({ minLength: 1, description: "一句话说明为什么选这个形态(引用用户原话/平台要求)" }),
      }),
      async execute(args) {
        const id = String(args.form_id ?? "");
        const card = forms.getFormCard(id);
        if (!card) {
          return `❌ 未知形态:${id}。合法形态只有:${forms.formIds.join("、")}`;
        }
        onSelected(id, String(args.rationale ?? ""));
        const parts = [
          `已选定形态:${card.name}(${id},平台:${card.platform})`,
          `语气基调:${card.tone}`,
          `结构:${card.structure.join(" → ")}`,
        ];
        if (card.length) {
          const seg = [
            card.length.body_min !== undefined ? `最少 ${card.length.body_min} 字` : "",
            card.length.body_max !== undefined ? `最多 ${card.length.body_max} 字` : "",
          ].filter(Boolean);
          if (seg.length > 0) parts.push(`字数:${seg.join(",")}(存档时硬校验)`);
        }
        if (card.output.bullets) {
          parts.push(`卖点列表:${card.output.bullets.min === 0 && card.output.bullets.max === 0 ? "不需要" : `${card.output.bullets.min}-${card.output.bullets.max} 条`}`);
        }
        if (card.output.tags) {
          parts.push(`标签数量:${card.output.tags.min}-${card.output.tags.max} 个(存档时硬校验)`);
        }
        if (card.output.extras?.length) {
          parts.push(`额外字段(必填):${card.output.extras.join("、")}`);
        }
        if (card.output.min_params !== undefined) {
          parts.push(`关键参数至少原文体现 ${card.output.min_params} 项参数值(存档时硬校验),如 9-14kg、2mm 需原文出现`);
        }
        if (card.vocabulary?.avoid?.length) {
          parts.push(`平台禁用词(硬约束):${card.vocabulary.avoid.join("/")}`);
        }
        if (card.example) parts.push(`参考范文:\n${card.example.trim()}`);
        return parts.join("\n");
      },
    },
  ];
}
