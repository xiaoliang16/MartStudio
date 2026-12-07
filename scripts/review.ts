// scripts/review.ts
/**
 * 审核工作台 CLI:npm run review -- [--sku SKU-1001] [--form xhs_note](npm 传参需额外一个 --)
 * 待审队列(纯数据,不碰模型)→ 详情 → 通过 / 打回+批注 / 全部通过。
 */
import * as readline from "node:readline/promises";
import { loadConfig } from "../src/config.js";
import { approve, listQueue, loadCopy, requestRevision, type ReviewItem } from "../src/agents/review-store.js";
import { renderDetail, renderQueueTable, type ChainEntry } from "../src/gateway/review-view.js";

const KNOWN_FLAGS = new Set(["sku", "form"]);

function flag(name: string): string | undefined {
  const args = process.argv.slice(2);
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] && !args[i + 1].startsWith("--") ? args[i + 1] : undefined;
}

function warnBadFlags(): void {
  const args = process.argv.slice(2);
  for (const a of args) {
    if (!a.startsWith("--")) continue;
    const eq = a.indexOf("=");
    const name = (eq >= 0 ? a.slice(2, eq) : a.slice(2)).toLowerCase();
    if (KNOWN_FLAGS.has(name) && eq >= 0) {
      console.warn(`⚠️ 忽略 ${a}:请用空格形式 --${name} 值(注意 npm 需要额外一个 --,如 npm run review -- --${name} 值)`);
    } else if (!KNOWN_FLAGS.has(name)) {
      console.warn(`⚠️ 忽略未知参数 ${a}(可用:--sku <SKU> / --form <形态id>)`);
    }
  }
}

/** 多行批注:逐行输入,空行结束;全空白返回 null(取消打回) */
async function readNotes(rl: readline.Interface): Promise<string | null> {
  console.log("输入打回批注(多行,空行结束):");
  const lines: string[] = [];
  for (;;) {
    const line = await rl.question("> ");
    if (line === "") break;
    lines.push(line);
  }
  const notes = lines.join("\n").trim();
  return notes.length > 0 ? notes : null;
}

/** 沿 revisionOf 回溯版本链(根 → 父);断链即止 */
function ancestorsOf(copiesDir: string, item: ReviewItem): ChainEntry[] {
  const chain: ChainEntry[] = [];
  const seen = new Set<string>([item.file]);
  let cur = item.record;
  while (cur.revisionOf && !seen.has(cur.revisionOf)) {
    seen.add(cur.revisionOf);
    const loaded = loadCopy(copiesDir, cur.revisionOf);
    if ("error" in loaded) break;
    chain.unshift({ file: cur.revisionOf, record: loaded.record });
    cur = loaded.record;
  }
  return chain;
}

async function main(): Promise<void> {
  warnBadFlags();
  const cfg = await loadConfig();
  const filter = { sku: flag("sku"), formId: flag("form") };
  const filterText = [filter.sku ? `--sku ${filter.sku}` : "", filter.formId ? `--form ${filter.formId}` : ""]
    .filter(Boolean)
    .join(" ");
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  const reviewer = (await rl.question("审核人署名(直接回车跳过): ")).trim() || undefined;

  for (;;) {
    const items = listQueue(cfg.copiesDir, filter);
    if (items.length === 0) {
      console.log(filterText ? `没有待审文案(过滤:${filterText})。` : "没有待审文案 🎉");
      break;
    }
    console.log(`\n待审队列(共 ${items.length} 篇${filterText ? `;过滤:${filterText}` : ""}):\n`);
    console.log(renderQueueTable(items));
    const ans = (await rl.question("\n选择序号查看详情(a=全部通过 q=退出): ")).trim();
    if (ans === "q") break;
    if (ans === "a") {
      const sure = (await rl.question(`将全部通过 ${items.length} 篇(approved 为终态),确定?(y/N): `)).trim().toLowerCase();
      if (sure !== "y") continue;
      let ok = 0;
      for (const it of items) {
        const r = approve(cfg.copiesDir, it.file, reviewer);
        if (r.ok) ok += 1;
        else console.log(`✗ ${it.file}:${r.error}`);
      }
      console.log(`全部通过:成功 ${ok}/${items.length}`);
      continue;
    }
    const idx = Number.parseInt(ans, 10);
    if (!Number.isInteger(idx) || idx < 1 || idx > items.length) {
      console.log("无效输入。");
      continue;
    }
    const item = items[idx - 1];
    console.log(`\n${renderDetail(item, ancestorsOf(cfg.copiesDir, item))}`);
    const act = (await rl.question("\n动作:a=通过 r=打回 s=跳过 q=退出: ")).trim();
    if (act === "q") break;
    if (act === "s") continue;
    if (act === "a") {
      const sure = (await rl.question("通过后为终态,确定?(y/N): ")).trim().toLowerCase();
      if (sure !== "y") continue;
      const r = approve(cfg.copiesDir, item.file, reviewer);
      console.log(r.ok ? `✅ 已通过:${item.file}` : `❌ ${r.error}`);
    } else if (act === "r") {
      const notes = await readNotes(rl);
      if (!notes) {
        console.log("批注为空,已取消打回。");
        continue;
      }
      const sure = (await rl.question("确定打回?(y/N): ")).trim().toLowerCase();
      if (sure !== "y") continue;
      const r = requestRevision(cfg.copiesDir, item.file, notes, reviewer);
      console.log(r.ok ? `↩️ 已打回:${item.file}(修订:npm run revise -- ${item.file})` : `❌ ${r.error}`);
    } else {
      console.log("无效输入。");
    }
  }
  rl.close();
}

main().catch((err) => {
  console.error("审核 CLI 失败:", err);
  process.exit(1);
});
