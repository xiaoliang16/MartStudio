import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFormEngine } from "../src/agents/form-engine.js";
import { createFormTools } from "../src/agents/form-tools.js";

const YAML = `
forms:
  xhs_note:
    name: 小红书种草笔记
    platform: 小红书
    tone: 真实体验
    structure: [体验开场, 干货总结]
    output: { bullets: { min: 2, max: 5 } }
`;
const forms = loadFormEngine((() => {
  const p = join(mkdtempSync(join(tmpdir(), "ft-")), "forms.yaml");
  writeFileSync(p, YAML, "utf8");
  return p;
})());

test("select_form:选中返回形态卡内容并回调审计;未知 id 拒绝", async () => {
  const seen: Array<{ formId: string; rationale: string }> = [];
  const tool = createFormTools(forms, (formId, rationale) => seen.push({ formId, rationale }))[0];

  const out = await tool.execute({ form_id: "xhs_note", rationale: "用户提到小红书笔记" });
  assert.ok(out.includes("小红书种草笔记"));
  assert.ok(out.includes("体验开场"));
  assert.equal(seen.length, 1);
  assert.equal(seen[0].formId, "xhs_note");
  assert.equal(seen[0].rationale, "用户提到小红书笔记");

  const bad = await tool.execute({ form_id: "nope", rationale: "x" });
  assert.ok(bad.includes("未知形态"));
});
