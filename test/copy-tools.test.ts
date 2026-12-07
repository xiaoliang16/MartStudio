import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCopyTool } from "../src/agents/copy-tools.js";
import { loadFormEngine } from "../src/agents/form-engine.js";
import { loadStyleEngine } from "../src/agents/style-engine.js";
import { loadCatalog } from "../src/agents/catalog.js";

function env() {
  const root = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "copy2-"));
  const forms = loadFormEngine(join(root, "data", "forms.yaml"));
  const styles = loadStyleEngine(join(root, "data", "styles.yaml"));
  const catalog = loadCatalog(join(root, "data", "products.json"));
  const tool = createCopyTool(dir, { styles, forms, catalog }).find((t) => t.name === "save_copy")!;
  return { dir, tool, forms };
}

function detailArgs() {
  // 426 字,落在 taobao_detail 的 300-800 区间;含 3/3 卖点与 9-14kg、2mm 参数
  const body =
    "夜里换纸尿裤不吵醒宝宝,瞬时吸收不反渗表层干爽。全域透气腰围不勒小肚肚。适用体重 9-14kg,厚度仅 2mm。0荧光剂0香精,敏肌宝宝也安心。".repeat(6);
  return {
    sku: "SKU-1001",
    scenario_id: "everyday",
    form_id: "taobao_detail",
    title: "云柔纸尿裤 整夜干爽",
    body,
    bullets: ["瞬时吸收不反渗", "全域透气腰围", "9-14kg 服帖"],
  };
}

test("save_copy:形态感知落盘,含 formId/coverage,文件名含形态", async () => {
  const { dir, tool } = env();
  const out = await tool.execute(detailArgs());
  assert.ok(out.includes("__1.json"), out);
  assert.ok(out.includes("卖点覆盖 3/3"), out);
  const file = readdirSync(dir).find((f) => f.endsWith("__1.json"))!;
  assert.ok(file.includes("taobao_detail"));
  const record = JSON.parse(readFileSync(join(dir, file), "utf8"));
  assert.equal(record.formId, "taobao_detail");
  assert.equal(record.coverage.sellingPointRatio, 1);
  assert.ok(record.coverage.params.some((p: { key: string; hit: boolean }) => p.key === "厚度" && p.hit));
});

test("校验链:未知形态/超长超短/bullets 越界/缺 extras/禁用词/参数不足 各自拒绝且不落盘", async () => {
  const { dir, tool } = env();
  const cases: Array<{ mutate: (a: ReturnType<typeof detailArgs>) => void; match: RegExp }> = [
    { mutate: (a) => { a.form_id = "nope"; }, match: /未知形态/ },
    { mutate: (a) => { a.body = "太短"; }, match: /字数/ },
    { mutate: (a) => { a.form_id = "taobao_title"; }, match: /卖点列表|字数/ },
    { mutate: (a) => { a.form_id = "xhs_note"; }, match: /缺少必填额外字段 tags/ },
    { mutate: (a) => { a.title = "全网第一好用的纸尿裤"; }, match: /禁用词.*第一/ },
    {
      mutate: (a) => {
        a.body = a.body
          .replace(/9-14kg/g, "宝宝")
          .replace(/2mm/g, "很薄")
          .replace(/瞬时吸收不反渗/g, "吸得快")
          .replace(/全域透气腰围/g, "腰围舒服")
          .replace(/44片/g, "");
        a.title = "云柔纸尿裤 干爽之夜";
        a.bullets = ["柔软亲肤", "便宜大碗", "囤货装"];
      },
      match: /关键参数/,
    },
  ];
  for (const c of cases) {
    const args = detailArgs();
    c.mutate(args);
    const out = await tool.execute(args);
    assert.match(out, c.match, `用例 ${c.match} 应拒绝:${out}`);
  }
  assert.equal(readdirSync(dir).length, 0, "全部拒绝,目录应为空");
});

test("小红书形态:tags 数量区间校验", async () => {
  const { dir, tool } = env();
  const base = {
    sku: "SKU-1001",
    scenario_id: "seeding",
    form_id: "xhs_note",
    title: "用了三周的真实感受",
    body: "夜里终于不用一小时一换了,9-14kg 穿 L 码很服帖,厚度 2mm 很薄。红屁屁也消下去了。",
    bullets: ["瞬时吸收不反渗", "全域透气腰围"],
    tags: ["#纸尿裤", "#新生儿"],
  };
  const bad = await tool.execute(base);
  assert.match(bad, /tags.*3-5/);
  const ok = await tool.execute({ ...base, tags: ["#纸尿裤", "#新生儿", "#妈妈经验"] });
  assert.ok(ok.includes("__1.json"));
  const file = readdirSync(dir)[0];
  const record = JSON.parse(readFileSync(join(dir, file), "utf8"));
  assert.deepEqual(record.extras.tags.length, 3);
});

test("合规预检:禁用词规范化匹配,全角变体与插空格变体均拒绝(品类卡 avoid: 100%)", async () => {
  const { dir, tool } = env();
  const fullwidth = await tool.execute({ ...detailArgs(), title: "云柔纸尿裤 100％安心" });
  assert.match(fullwidth, /禁用词.*100%/, `全角百分号变体应拒绝:${fullwidth}`);
  const spaced = await tool.execute({ ...detailArgs(), title: "云柔纸尿裤 1 0 0 % 安心" });
  assert.match(spaced, /禁用词/, `插空格变体应拒绝:${spaced}`);
  assert.equal(readdirSync(dir).length, 0, "两个变体都被拒绝,目录应为空");
});

test("未知 SKU:跳过覆盖率与品类禁用词(品类侧词不拒),形态侧禁用词仍生效", async () => {
  const { dir, tool } = env();
  const unknownSku = { ...detailArgs(), sku: "SKU-NOPE" };
  // (a)+(c):品类卡禁用词「第一」在未知 SKU 时不拦截,正常落盘并标记 coverageSkipped
  const ok = await tool.execute({ ...unknownSku, title: "全网第一好用的纸尿裤 整夜干爽" });
  assert.ok(ok.includes("__1.json"), ok);
  assert.ok(ok.includes("SKU 不在目录,跳过覆盖率与品类禁用词检查"), ok);
  const file = readdirSync(dir)[0];
  const record = JSON.parse(readFileSync(join(dir, file), "utf8"));
  assert.ok(record.coverageSkipped);
  assert.equal(record.coverage, undefined);
  // (b):形态卡(taobao_detail)禁用词「私信下单」在未知 SKU 时仍拦截
  const formSide = await tool.execute({ ...unknownSku, title: "私信下单更划算" });
  assert.match(formSide, /禁用词.*私信下单/, formSide);
});

test("校验链顺序:禁用词优先于参数不足;taobao_title 空数组分支;空白条目各自拒绝", async () => {
  const { dir, tool } = env();
  // 同一参数同时违反禁用词(第一)与 min_params(参数值全部替换)→ 禁用词消息优先
  const stripped = detailArgs().body.replace(/9-14kg/g, "宝宝").replace(/2mm/g, "很薄");
  const probe = await tool.execute({ ...detailArgs(), title: "全网第一好用的纸尿裤", body: stripped });
  assert.match(probe, /禁用词/, probe);
  assert.doesNotMatch(probe, /关键参数/, "禁用词应先于参数不足拦截");
  // taobao_title:min=max=0 → bullets 非空数组时提示传空数组
  const noBullets = await tool.execute({
    ...detailArgs(),
    form_id: "taobao_title",
    body: "云柔纸尿裤L码 亲肤透气 9-14kg",
    bullets: ["瞬时吸收不反渗"],
  });
  assert.match(noBullets, /不需要卖点列表,请传空数组/, noBullets);
  // 空白条目:bullets / shots / tags 任一条目 trim 后为空 → 拒绝
  const blankBullet = await tool.execute({ ...detailArgs(), bullets: ["瞬时吸收不反渗", "  ", "全域透气腰围"] });
  assert.match(blankBullet, /卖点列表存在空白条目/, blankBullet);
  const blankShot = await tool.execute({ ...detailArgs(), form_id: "douyin_script", title: "夜用纸尿裤脚本", shots: ["镜1", " "] });
  assert.match(blankShot, /分镜列表存在空白条目/, blankShot);
  const blankTag = await tool.execute({
    ...detailArgs(),
    form_id: "xhs_note",
    title: "用了三周的真实感受",
    tags: ["#纸尿裤", "#新生儿", " "],
  });
  assert.match(blankTag, /标签列表存在空白条目/, blankTag);
  assert.equal(readdirSync(dir).length, 0, "全部拒绝,目录应为空");
});

/** 手工造一份打回存稿(状态 revision_requested + 批注);file 必须每处不同,避免互相覆盖 */
function seedRejected(dir: string, file: string, over: Record<string, unknown> = {}): string {
  const rec = {
    sku: "SKU-1001",
    scenarioId: "mega_sale",
    formId: "taobao_detail",
    title: "双11囤纸尿裤攻略",
    body: "旧正文",
    bullets: ["瞬时吸收不反渗", "全域透气腰围", "9-14kg 服帖"],
    savedAt: "2026-12-07T02:00:00.000Z",
    status: "revision_requested",
    review: {
      history: [
        { action: "revision_requested", reviewer: "阿禾", notes: "价格改为到手价叙事", at: "2026-12-07T03:00:00.000Z" },
      ],
    },
    ...over,
  };
  writeFileSync(join(dir, file), JSON.stringify(rec), "utf8");
  return file;
}

test("修订路径:revision_of 成功 → 新稿 pending+revisionOf,原稿 supersededBy", async () => {
  const { dir, tool } = env();
  const original = seedRejected(dir, "orig.json");
  const out = await tool.execute({ ...detailArgs(), scenario_id: "mega_sale", revision_of: original });
  assert.ok(out.includes("修订版"), out);
  const files = readdirSync(dir).filter((f) => f.endsWith(".json"));
  assert.equal(files.length, 2);
  const newFile = files.find((f) => f !== original)!;
  const fresh = JSON.parse(readFileSync(join(dir, newFile), "utf8"));
  assert.equal(fresh.status, "pending");
  assert.equal(fresh.revisionOf, original);
  const oldRec = JSON.parse(readFileSync(join(dir, original), "utf8"));
  assert.equal(oldRec.supersededBy, newFile);
  assert.equal(oldRec.status, "revision_requested"); // 原稿状态不变
  assert.equal(oldRec.body, "旧正文"); // 原稿内容不改写
});

test("修订路径:新档显式 status=pending(不传 revision_of 时)", async () => {
  const { dir, tool } = env();
  await tool.execute(detailArgs());
  const file = readdirSync(dir)[0];
  const rec = JSON.parse(readFileSync(join(dir, file), "utf8"));
  assert.equal(rec.status, "pending");
  assert.equal(rec.revisionOf, undefined);
});

test("修订前置校验:原稿不存在/非待修订/已取代/口径不一致 各自拒绝且不落盘", async () => {
  const { dir, tool } = env();
  const original = seedRejected(dir, "orig.json");
  // 原稿不存在
  assert.match(String(await tool.execute({ ...detailArgs(), scenario_id: "mega_sale", revision_of: "ghost.json" })), /原稿不存在/);
  // 原稿 pending(不是打回态)
  const p = seedRejected(dir, "p.json", { status: "pending" });
  assert.match(String(await tool.execute({ ...detailArgs(), scenario_id: "mega_sale", revision_of: p })), /不是待修订状态/);
  // 原稿已被取代
  const s = seedRejected(dir, "s.json", { supersededBy: "x.json" });
  assert.match(String(await tool.execute({ ...detailArgs(), scenario_id: "mega_sale", revision_of: s })), /已被 x\.json 取代/);
  // 口径不一致:场景不同
  assert.match(String(await tool.execute({ ...detailArgs(), revision_of: original })), /口径.*一致/);
  // 口径不一致:形态不同(报口径或未知形态均可)
  assert.match(
    String(await tool.execute({ ...detailArgs(), scenario_id: "mega_sale", form_id: "taobao_title", revision_of: original })),
    /口径.*一致|未知形态/,
  );
  assert.equal(readdirSync(dir).length, 3, "只有 3 份手工 seed(orig/p/s),无新增落盘");
});

test("修订无豁免:修订稿命中禁用词照样拒绝,且原稿不被标记取代", async () => {
  const { dir, tool } = env();
  const original = seedRejected(dir, "orig.json");
  const out = await tool.execute({ ...detailArgs(), scenario_id: "mega_sale", revision_of: original, title: "全网第一好用的纸尿裤" });
  assert.match(out, /禁用词/);
  assert.equal(readdirSync(dir).length, 1, "拒绝,无新档");
  const oldRec = JSON.parse(readFileSync(join(dir, original), "utf8"));
  assert.equal(oldRec.supersededBy, undefined);
});
