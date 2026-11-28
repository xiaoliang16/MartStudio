import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadHitStore } from "../src/agents/hits.js";
import { createHitTools, NO_HITS_MARKER, CROSS_CATEGORY_MARKER } from "../src/agents/hit-tools.js";

function store(files: Record<string, string>) {
  const dir = mkdtempSync(join(tmpdir(), "htt-"));
  for (const [n, c] of Object.entries(files)) writeFileSync(join(dir, n), c, "utf8");
  return loadHitStore(dir);
}

const YAML = `
hits:
  - source: 小红书
    category: 母婴-纸尿裤
    text: 深夜喂奶第3次。
    why: { hook: 深夜痛点 }
  - source: 小红书
    category: 3C-蓝牙耳机
    text: 世界终于安静了。
    why: { hook: 场景反差 }
`;

test("get_hits:同品类命中 / 跨品类显式上报 / 无库显式提示", async () => {
  const tool = createHitTools(store({ "xhs_note.yaml": YAML }))[0];

  const same = await tool.execute({ form_id: "xhs_note", category: "母婴-纸尿裤" });
  assert.ok(same.includes("深夜喂奶"));
  assert.ok(!same.includes(CROSS_CATEGORY_MARKER));
  assert.ok(same.includes("禁止搬运"));

  const cross = await tool.execute({ form_id: "xhs_note", category: "家居-香薰" });
  assert.ok(cross.includes(CROSS_CATEGORY_MARKER));
  assert.ok(cross.includes("禁止搬运"));

  const none = await tool.execute({ form_id: "taobao_detail", category: "母婴-纸尿裤" });
  assert.ok(none.includes(NO_HITS_MARKER));

  const blank = await tool.execute({ form_id: "xhs_note", category: "  " });
  assert.ok(blank.includes("category 为空"));
});
