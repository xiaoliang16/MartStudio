import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { loadStyleEngine } from "../src/agents/style-engine.js";
import { buildAgentSystemPrompt, buildDateContext } from "../src/agents/system-prompt.js";
import { loadFormEngine } from "../src/agents/form-engine.js";
import { defaultConfig } from "../src/config.js";

const styles = loadStyleEngine(join(import.meta.dirname, "fixtures", "styles.yaml"));
const forms = loadFormEngine(join(import.meta.dirname, "..", "data", "forms.yaml"));

test("prompt 含文案师角色、场景表、硬规则与产出契约", () => {
  const prompt = buildAgentSystemPrompt({
    cfg: defaultConfig("D:/demo"),
    channelType: "demo",
    conversationId: "c1",
    sessionKey: "main:demo:c1",
    toolNames: ["select_scenario", "get_product", "save_copy"],
    modelLabel: "faux/mock-1",
    styles,
    forms,
  });
  assert.ok(prompt.includes("电商文案"), "角色");
  assert.ok(prompt.includes("事实完整性") && prompt.includes("绝不编造"), "硬规则1");
  assert.ok(prompt.includes("显式上报"), "硬规则2");
  assert.ok(prompt.includes("必走流程") && prompt.includes("save_copy"), "硬规则3+契约");
  assert.ok(prompt.includes("month_end_promo") && prompt.includes("月底冲量"), "场景表");
  assert.ok(prompt.includes("默认 everyday"), "选择规则");
});

test("日期上下文:固定日期可算剩余天数(仅提示,非规则)", () => {
  const line = buildDateContext(new Date(2026, 10, 8)); // 2026-11-08,11 月共 30 天
  assert.ok(line.includes("2026-11-08"));
  assert.ok(line.includes("还剩 22 天"));
  assert.ok(line.includes("仅作场景识别的上下文提示"));
});

test("日期上下文:月末当天剩余天数为 0", () => {
  const line = buildDateContext(new Date(2026, 0, 31)); // 2026-01-31,1 月共 31 天
  assert.ok(line.includes("2026-01-31"));
  assert.ok(line.includes("还剩 0 天"));
});

test("extraInstructions 非空时渲染 Additional instructions 段落", () => {
  const prompt = buildAgentSystemPrompt({
    cfg: { ...defaultConfig("D:/demo"), extraInstructions: ["所有文案末尾附一句提问引导互动"] },
    channelType: "demo",
    conversationId: "c1",
    sessionKey: "main:demo:c1",
    toolNames: ["select_scenario"],
    modelLabel: "faux/mock-1",
    styles,
    forms,
  });
  assert.ok(prompt.includes("## Additional instructions"));
  assert.ok(prompt.includes("所有文案末尾附一句提问引导互动"));
});

function buildWith(overrides: Partial<Parameters<typeof buildAgentSystemPrompt>[0]> = {}) {
  return buildAgentSystemPrompt({
    cfg: defaultConfig("D:/demo"),
    channelType: "demo",
    conversationId: "c1",
    sessionKey: "main:demo:c1",
    toolNames: ["select_scenario", "select_form", "get_product", "get_hits", "save_copy"],
    modelLabel: "faux/mock-1",
    styles,
    forms,
    ...overrides,
  });
}

test("prompt 含形态表、爆款硬规则与产出契约", () => {
  const p = buildWith();
  assert.ok(p.includes("内容形态"), "形态表标题");
  assert.ok(p.includes("taobao_detail") && p.includes("淘宝详情页"), "形态表行");
  forms.formIds.forEach((id) => assert.ok(p.includes(id), `形态表应含 ${id}`));
  assert.ok(p.includes("select_form"), "流程含 select_form");
  assert.ok(p.includes("get_hits 需在 select_form 与 get_product 之后"), "流程顺序说明");
  assert.ok(p.includes("禁止搬运"), "爆款硬规则");
  assert.ok(
    p.includes("品类风格卡与形态卡的 vocabulary.avoid"),
    "规则4覆盖形态卡禁用词",
  );
  assert.ok(p.includes("form_id"), "产出契约含 form_id");
});

test("batchMode:注入批量规则段;默认缺失", () => {
  assert.ok(!buildWith().includes("批量模式"));
  const p = buildWith({ batchMode: true });
  assert.ok(p.includes("批量模式"));
  assert.ok(p.includes("跳过当前篇") && p.includes("不等待运营回复"));
  assert.ok(p.includes("优先于硬规则 2") && p.includes("绝不编造"), "批量段优先级声明");
});

test("revisionMode:注入修订规则段;默认缺失", () => {
  assert.ok(!buildWith().includes("修订模式"));
  const p = buildWith({ revisionMode: true });
  assert.ok(p.includes("## 修订模式"));
  assert.ok(p.includes("不需要调用 select_scenario / select_form"), "口径锁定");
  assert.ok(p.includes("get_product 仍必须调用"), "事实护栏不放松");
  assert.ok(p.includes("revision_of"), "save_copy 契约");
  assert.ok(p.includes("只修改批注涉及的部分"), "定向修改");
  assert.ok(p.includes("get_hits 可跳过"), "范文检索豁免");
  assert.ok(p.includes("未给出原稿或 revision_of"), "指令缺参兜底");
  assert.ok(p.includes("优先于硬规则 3") && p.includes("绝不编造"), "优先级声明");
});

test("建档规则段:两步流程/禁止未确认落库/需确认必须回应", () => {
  const p = buildWith();
  assert.ok(p.includes("## 商品建档"), "段落标题");
  assert.ok(p.includes("parse_product_assets"), "第一步工具");
  assert.ok(p.includes("save_product"), "第二步工具");
  assert.ok(p.includes("禁止未经确认直接落库"), "硬约束");
  assert.ok(p.includes("必须得到运营明确回应"), "需确认字段");
  assert.ok(p.includes("以口头为准"), "口头修正优先");
  assert.ok(p.includes("优先于硬规则 1 与 3"), "优先级声明");
});
