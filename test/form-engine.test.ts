import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadFormEngine } from "../src/agents/form-engine.js";

function withForms(yaml: string): string {
  const dir = mkdtempSync(join(tmpdir(), "forms-"));
  const p = join(dir, "forms.yaml");
  writeFileSync(p, yaml, "utf8");
  return p;
}

const VALID = `
forms:
  taobao_detail:
    name: 淘宝详情页
    platform: 淘宝/天猫
    tone: 专业可信
    structure: [钩子, 卖点, 行动]
    length: { body_min: 300, body_max: 800 }
    vocabulary: { avoid: [私信下单] }
    output:
      bullets: { min: 3, max: 8 }
      min_params: 2
    angles: [痛点切入, 场景切入]
`;

test("加载合法 forms.yaml:枚举保序、卡片可查", () => {
  const eng = loadFormEngine(withForms(VALID));
  assert.deepEqual([...eng.formIds], ["taobao_detail"]);
  const card = eng.getFormCard("taobao_detail");
  assert.equal(card?.platform, "淘宝/天猫");
  assert.equal(card?.output.min_params, 2);
  assert.deepEqual(eng.listForms().map((f) => f.id), ["taobao_detail"]);
});

test("fail-fast:文件缺失/无 forms/卡片缺字段/长度约束非法", () => {
  assert.throws(() => loadFormEngine(join(tmpdir(), "no-such-forms.yaml")), /不存在或不可读/);
  assert.throws(() => loadFormEngine(withForms("forms: {}")), /未定义任何 forms/);
  assert.throws(() => loadFormEngine(withForms("forms:\n  bad_id:\n    name: x\n")), /不合法/);
  assert.throws(
    () => loadFormEngine(withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    structure: [s]\n")),
    /缺少 tone/,
  );
  assert.throws(
    () =>
      loadFormEngine(
        withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    length: { body_min: 500, body_max: 100 }\n"),
      ),
    /body_min 不得大于 body_max/,
  );
});

test("fail-fast:extras 封闭集/一致性、min_params、length 数字校验", () => {
  // output 缺失 → 抛错
  assert.throws(
    () => loadFormEngine(withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n")),
    /缺少 output/,
  );
  // extras 拼写错误(不在封闭集)
  assert.throws(
    () =>
      loadFormEngine(
        withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    output: { extras: [shot] }\n"),
      ),
    /output\.extras 含未知项:shot/,
  );
  // 声明 tags 区间但 extras 未含 tags
  assert.throws(
    () =>
      loadFormEngine(
        withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    output: { tags: { min: 1, max: 2 } }\n"),
      ),
    /extras 未包含 tags/,
  );
  // extras 含 tags 但缺少 tags 区间
  assert.throws(
    () =>
      loadFormEngine(
        withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    output: { extras: [tags] }\n"),
      ),
    /缺少 output\.tags 数量区间/,
  );
  // min_params 非数字 / 负数
  assert.throws(
    () =>
      loadFormEngine(
        withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    output: { min_params: 两 }\n"),
      ),
    /min_params 必须是非负数字/,
  );
  assert.throws(
    () =>
      loadFormEngine(
        withForms("forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    output: { min_params: -1 }\n"),
      ),
    /min_params 必须是非负数字/,
  );
  // body_min 存在但非数字
  assert.throws(
    () =>
      loadFormEngine(
        withForms(
          "forms:\n  a_b:\n    name: x\n    platform: p\n    tone: t\n    structure: [s]\n    length: { body_min: 很多 }\n    output: {}\n",
        ),
      ),
    /length\.body_min 必须是数字/,
  );
  // 最小合法卡:可选字段全部缺席
  const eng = loadFormEngine(withForms("forms:\n  minimal:\n    name: 最简\n    platform: 平台\n    tone: 语气\n    structure: [一]\n    output: {}\n"));
  assert.deepEqual([...eng.formIds], ["minimal"]);
  assert.deepEqual(eng.getFormCard("minimal")?.output, {});
});

