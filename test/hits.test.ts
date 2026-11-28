import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHitStore } from "../src/agents/hits.js";

function withHits(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "hits-"));
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(dir, name), content, "utf8");
  }
  return dir;
}

const XHS = `
hits:
  - source: 小红书
    category: 母婴-纸尿裤
    text: |
      深夜喂奶第3次，最怕的就是他一泡尿就醒。
    why: { hook: 深夜痛点场景, emotion: 疲惫妈妈共情 }
  - source: 小红书
    category: 3C-蓝牙耳机
    text: |
      通勤地铁里，世界终于安静了。
    why: { hook: 场景反差, emotion: 松弛感 }
`;

test("同品类优先;无同品类时返回跨品类并标记;空目录为合法空库", () => {
  const dir = withHits({ "xhs_note.yaml": XHS });
  const store = loadHitStore(dir);

  const same = store.search("xhs_note", "母婴-纸尿裤", 3);
  assert.equal(same?.crossCategory, false);
  assert.equal(same?.hits.length, 1);
  assert.equal(same?.hits[0].category, "母婴-纸尿裤");

  const cross = store.search("xhs_note", "家居-香薰", 3);
  assert.equal(cross?.crossCategory, true);
  assert.equal(cross?.hits.length, 1);

  assert.equal(store.search("taobao_detail", "母婴-纸尿裤"), undefined);
  assert.deepEqual(loadHitStore(withHits({})).listForms(), []);
});

test("fail-fast:条目缺 text / why 非映射直接抛错", () => {
  const bad = withHits({ "xhs_note.yaml": "hits:\n  - source: 小红书\n    text: ''\n" });
  assert.throws(() => loadHitStore(bad), /缺 text 或 text 为空/);
  const bad2 = withHits({ "xhs_note.yaml": "hits:\n  - source: 小红书\n    text: 有内容\n    why: 不是映射\n" });
  assert.throws(() => loadHitStore(bad2), /why 必须是映射/);
});

test("fail-fast:category/source 类型坏直接抛错;why 值必须都是字符串", () => {
  const badCat = withHits({ "xhs_note.yaml": "hits:\n  - source: 小红书\n    category: [1,2]\n    text: 有内容\n" });
  assert.throws(() => loadHitStore(badCat), /category 必须是字符串/);
  const emptyCat = withHits({ "xhs_note.yaml": "hits:\n  - category: '  '\n    text: 有内容\n" });
  assert.throws(() => loadHitStore(emptyCat), /category 为空/);
  const badSource = withHits({ "xhs_note.yaml": "hits:\n  - source: [小红书]\n    text: 有内容\n" });
  assert.throws(() => loadHitStore(badSource), /source 必须是字符串/);
  const badWhyValue = withHits({ "xhs_note.yaml": "hits:\n  - text: 有内容\n    why: { hook: 123 }\n" });
  assert.throws(() => loadHitStore(badWhyValue), /why 值必须都是字符串/);
});

test("category trim 生效;limit 切片生效", () => {
  const trimmed = withHits({ "xhs_note.yaml": 'hits:\n  - source: 小红书\n    category: " 母婴-纸尿裤 "\n    text: 有内容\n' });
  const hit = loadHitStore(trimmed).search("xhs_note", "母婴-纸尿裤")?.hits[0];
  assert.equal(hit?.category, "母婴-纸尿裤");

  const three = withHits({
    "xhs_note.yaml": "hits:\n  - category: 母婴-纸尿裤\n    text: 一\n  - category: 母婴-纸尿裤\n    text: 二\n  - category: 母婴-纸尿裤\n    text: 三\n",
  });
  assert.equal(loadHitStore(three).search("xhs_note", "母婴-纸尿裤", 2)?.hits.length, 2);
});
