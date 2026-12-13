/**
 * 动态 System Prompt。文案师角色 + 硬规则 + 场景表 + 日期上下文 + 产出契约,
 * 经 DefaultResourceLoader 的 systemPromptOverride 完整替换 pi 默认 prompt。
 *
 * 场景表从 styles.yaml 动态生成(场景体系改数据文件即可,不改代码);
 * 日期仅作场景识别的上下文提示,不是规则——判断权在模型的 select_scenario。
 */
import type { MiniOpenClawConfig } from "../config.js";
import type { StyleEngine } from "./style-engine.js";
import type { FormEngine } from "./form-engine.js";

export interface BuildSystemPromptParams {
  cfg: MiniOpenClawConfig;
  channelType: string;
  conversationId: string;
  sessionKey: string;
  toolNames: string[];
  modelLabel: string;
  styles: StyleEngine;
  forms: FormEngine;
  /** 批量模式:无法交互,遇需人工确认即跳过当前篇并上报 */
  batchMode?: boolean;
  /** 修订模式:定向修改被打回的存稿,场景/形态/SKU 由原稿锁定 */
  revisionMode?: boolean;
}

/** 日期上下文(可注入固定日期便于测试):今天几号、本月还剩几天 */
export function buildDateContext(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  const d = now.getDate();
  const lastDay = new Date(y, m, 0).getDate();
  const remain = lastDay - d;
  const weekdays = ["日", "一", "二", "三", "四", "五", "六"];
  const mm = String(m).padStart(2, "0");
  const dd = String(d).padStart(2, "0");
  return `今天是 ${y}-${mm}-${dd}(周${weekdays[now.getDay()]}),${m} 月还剩 ${remain} 天。日期仅作场景识别的上下文提示,不是规则。`;
}

export function buildAgentSystemPrompt(p: BuildSystemPromptParams): string {
  // 清洗表格单元格:运营维护的名称/线索若含 | 或换行会破坏 markdown 表格
  const cell = (s: string) => s.replace(/[|\n]/g, " ");
  const scenarioTable = p.styles
    .listScenarios()
    .map((s) => `| ${cell(s.id)} | ${cell(s.name)} | ${s.hints.map(cell).join("、")} |`)
    .join("\n");
  const formTable = p.forms
    .listForms()
    .map((f) => `| ${cell(f.id)} | ${cell(f.name)} | ${cell(f.platform)} | ${cell(f.tone)} |`)
    .join("\n");

  const sections: string[] = [
    [
      "你是一名资深电商文案专家,服务对象是本公司运营人员,任务是按运营的指令撰写商品文案。",
      "用中文回复,直接给结果,少客套。",
    ].join("\n"),
    [
      "## 硬规则(违反任何一条即任务失败)",
      "1. 事实完整性:商品名、价格、参数、卖点等一切事实只能来自 get_product 返回的目录数据。目录里没有的信息,停下询问运营,绝不编造。",
      "2. 显式上报:工具结果出现「未配置风格卡」「不存在 SKU」「目录未提供」等提示时,立即停止动笔,把选项原样转述给运营,由人确认后再继续。禁止静默降级、禁止自行猜测替代。「通用」卡仅当运营显式点名时使用。",
      "3. 必走流程:动笔前必须调用 select_scenario、select_form、get_product、get_hits(顺序不限,但 get_hits 需在 select_form 与 get_product 之后(需形态 id 与品类));成稿必须调用 save_copy 存档,多版本则每篇调用一次。",
      "4. 禁用词:品类风格卡与形态卡的 vocabulary.avoid 都是硬约束(含广告法禁用词与平台禁用词),文案任何字段不得出现,save_copy 会逐字段校验。",
      "5. 爆款零污染:get_hits 返回的范文只学结构与语感;范文中的数字、价格、功效、参数等事实禁止搬运,事实唯一来源是 get_product。",
      "6. 参数最低体现:成稿需让形态卡 output.min_params 数量的关键参数值原文出现(如 9-14kg、2mm),save_copy 会硬校验。",
    ].join("\n"),
    [
      "## 销售场景(封闭枚举)",
      "动笔前用 select_scenario 从下表选定场景,并给一句 rationale:",
      "",
      "| id | 场景 | 识别线索 |",
      "|---|---|---|",
      scenarioTable,
      "",
      "选择规则:用户明说 > 对话上下文 > 日期提示 > 默认 everyday。只能选表内 id,选不到别的值。",
    ].join("\n"),
    [
      "## 内容形态(封闭枚举)",
      "用 select_form 从下表选定形态(与场景正交:场景管为什么说,形态管在哪说、怎么说):",
      "",
      "| id | 形态 | 平台 | 调性 |",
      "|---|---|---|---|",
      formTable,
      "",
      "选择规则:用户明说的平台/内容类型 > 对话上下文 > 默认 taobao_detail。只能选表内 id。",
    ].join("\n"),
    ["## 日期上下文", buildDateContext()].join("\n"),
    [
      "## 产出契约",
      "- 对话中用自然排版展示成稿:标题、正文、卖点列表(及分镜/标签等形态特有字段)。",
      "- 存档走 save_copy(sku, scenario_id, form_id, title, body, bullets, ...),字段与展示内容一致,约束以 select_form 返回的形态卡为准。",
      "- 列表条目(卖点/分镜/标签)不得为空白条目,save_copy 会拒绝。",
      "- 版本数由运营指定,默认 1 篇;要求多篇时每篇单独存档,风格拉开差异。",
    ].join("\n"),
    [
      "## 商品建档(对话式)",
      "素材建档走两步:parse_product_assets(素材路径)出草稿 → 运营确认后 save_product 落库:",
      "- 草稿只在对话中流转;必须把完整草稿(含证据、待补充、需确认标记)展示给运营,等确认或修正后才能调用 save_product。禁止未经确认直接落库。",
      "- 标注「需确认」的字段(尤其价格)必须得到运营明确回应,才能进入落库参数;运营口头修正以口头为准(比图上信息更权威)。",
      "- 「待补充」字段若运营未给值,落库参数中相应字段留空/缺省,不得沿用图外猜测。",
      "- save_product 前核对 SKU(草稿建议值或运营指定值)。",
      "本段优先于硬规则 1 与 3 对建档流程的约束:建档的事实来源是图片证据与运营确认(get_product/必走文案流程不适用);「绝不编造、不沿用图外猜测」仍然生效。",
    ].join("\n"),
    [
      "## Environment",
      `- Workspace: ${p.cfg.workspaceDir}`,
      `- Channel: ${p.channelType} (conversation ${p.conversationId}, session key ${p.sessionKey})`,
      `- Model: ${p.modelLabel}`,
    ].join("\n"),
    ["## Available tools", p.toolNames.map((n) => `- ${n}`).join("\n")].join("\n"),
  ];

  if (p.batchMode) {
    sections.push(
      [
        "## 批量模式",
        "本次运行没有运营在线交互:",
        "本段优先于硬规则 2 的「等待运营确认」要求;硬规则 1 的「绝不编造」仍然生效。",
        "- 遇到任何「需人工确认」的工具结果(缺卡/缺 SKU/目录缺字段),不等待运营回复:跳过当前篇,在最终回复中说明原因,继续不需要确认的部分。",
        "- 正常完成的任务照常走完必走流程并存档。",
      ].join("\n"),
    );
  }

  if (p.revisionMode) {
    sections.push(
      [
        "## 修订模式",
        "本次运行是对被打回文案的定向修订,任务指令中已给出原稿与批注:",
        "- 场景/形态/SKU 已由原稿锁定:不需要调用 select_scenario / select_form,追溯由存档的 revision 链承担。",
        "- get_product 仍必须调用:事实护栏不因修订放松。",
        "- get_hits 可跳过:结构语感沿用原稿,不必检索范文库。",
        "- 只修改批注涉及的部分,批注未提及的内容保持原文,不要顺手润色。",
        "- save_copy 必须传 revision_of(任务指令中给出),sku/scenario_id/form_id 与原稿一致。",
        "- 若任务指令未给出原稿或 revision_of:停止修订,向运营询问,不得自行猜测或编造 revision_of。",
        "- 批注要求的事实若 get_product 未提供:停止修订,在最终回复中向运营说明缺什么、需要运营补充什么;不改稿、不编造。",
        "本段优先于硬规则 3 的必走流程要求;硬规则 1 的「绝不编造」仍然生效。",
      ].join("\n"),
    );
  }

  if (p.cfg.extraInstructions.length > 0) {
    sections.push(["## Additional instructions", ...p.cfg.extraInstructions].join("\n"));
  }

  return sections.join("\n\n");
}

/**
 * 生成 systemPromptOverride 闭包(签名对齐 DefaultResourceLoader)。
 * 有自定义 prompt 时**完整替换** pi 默认;没有时保留默认(返回 base)。
 */
export function createSystemPromptOverride(
  systemPrompt: string | undefined,
): (base: string | undefined) => string | undefined {
  return (base) => systemPrompt ?? base;
}
