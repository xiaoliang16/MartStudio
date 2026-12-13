/**
 * 零 key 端到端:运营发素材目录 → mock 模型剧本调 parse_product_assets
 * (mock 视觉层返回抽取 JSON)→ 「确认」后剧本调 save_product → 落盘断言。
 */
import test from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMockModel, scriptedToolCallScenario } from "../src/agents/mock-model.js";
import { createModelLayer } from "../src/agents/model.js";
import { createVisionMock } from "../src/agents/vision.js";
import { defaultConfig } from "../src/config.js";
import { Gateway } from "../src/gateway/gateway.js";
import { loadCatalog } from "../src/agents/catalog.js";
import { RecordingChannel } from "../src/channels/recording.js";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

const EXTRACTION = JSON.stringify({
  name: { value: "测试婴儿枕 A款", evidence: { file: "01.png", kind: "ocr" } },
  category: { value: "母婴-纸尿裤", evidence: { file: "01.png", kind: "ocr" } },
  brand: { value: null, evidence: null },
  price: { value: 59.9, evidence: { file: "01.png", kind: "ocr" }, needsConfirm: true },
  originalPrice: { value: null, evidence: null, needsConfirm: true },
  params: [{ key: "材质", value: "棉", evidence: { file: "01.png", kind: "ocr" } }],
  sellingPoints: [{ value: "可水洗", evidence: { file: "01.png", kind: "inferred" }, needsConfirm: true }],
});

test("e2e:素材建档两步流(解析草稿 → 确认落库)", async (t) => {
  const root = process.cwd();
  const tmp = mkdtempSync(join(tmpdir(), "ingest-e2e-"));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));

  // 临时 dataDir:真实 styles/forms + 种子 products + 空 hits + 素材图
  const dataDir = join(tmp, "data");
  const assetsDir = join(tmp, "assets");
  mkdirSync(dataDir, { recursive: true });
  mkdirSync(join(dataDir, "hits"), { recursive: true });
  mkdirSync(assetsDir, { recursive: true });
  copyFileSync(join(root, "data", "styles.yaml"), join(dataDir, "styles.yaml"));
  copyFileSync(join(root, "data", "forms.yaml"), join(dataDir, "forms.yaml"));
  writeFileSync(join(assetsDir, "01.png"), TINY_PNG);
  const productsPath = join(dataDir, "products.json");
  writeFileSync(
    productsPath,
    JSON.stringify({
      products: [
        { sku: "SKU-1001", name: "云柔纸尿裤", category: "母婴-纸尿裤", params: {}, sellingPoints: [] },
      ],
    }),
    "utf8",
  );

  const cfg = defaultConfig(process.cwd());
  cfg.dataDir = dataDir;
  cfg.stateDir = join(tmp, "state");
  cfg.agentDir = join(cfg.stateDir, "agent");
  cfg.sessionDir = join(cfg.stateDir, "sessions");
  cfg.copiesDir = join(cfg.stateDir, "copies");

  const mock = createMockModel({ tokensPerSecond: 0 });
  const vision = createVisionMock();
  vision.setResponse(EXTRACTION);
  const modelLayer = await createModelLayer(cfg, mock);
  const gateway = new Gateway({ cfg, modelLayer, modelLabel: "faux/mock-1", visionLayer: vision.layer });

  // 剧本①:建档请求 → 调 parse_product_assets
  mock.setResponses(
    scriptedToolCallScenario("parse_product_assets", { paths: [assetsDir] }, "以上是建档草稿,等待运营确认。"),
  );
  // 剧本②:确认 → 调 save_product
  mock.appendResponses(
    scriptedToolCallScenario(
      "save_product",
      {
        sku: "SKU-1002",
        name: "测试婴儿枕 A款",
        category: "母婴-纸尿裤",
        params: { 材质: "棉" },
        sellingPoints: ["可水洗"],
        price: 59.9,
        source_files: ["01.png"],
      },
      "已按确认信息入目录。",
    ),
  );

  // 渠道须在 start() 前注册,start() 才会把入站 handler 接到渠道上
  const channel = new RecordingChannel({ conversationId: "ingest" });
  gateway.registerChannel(channel);
  await gateway.start();
  t.after(async () => {
    await gateway.stop();
  });

  await channel.inject(`把 ${assetsDir} 这批图建档`);
  assert.ok(channel.statuses().join("\n").includes("parse_product_assets"), "应调 parse");
  assert.equal(vision.state.callCount, 1, "视觉层应被调用一次");

  // 草稿落入会话转录(toolResult),证明 parse→renderDraft 真实成功(而非仅工具被调)
  const sessionFiles = readdirSync(cfg.sessionDir).filter((n) => n.endsWith(".jsonl"));
  assert.equal(sessionFiles.length, 1, "应有会话文件");
  const transcript = sessionFiles.map((n) => readFileSync(join(cfg.sessionDir, n), "utf8")).join("\n");
  assert.ok(transcript.includes("建档草稿"), "转录应含草稿标题");
  assert.ok(transcript.includes("建议 SKU:SKU-1002"), "转录应含建议 SKU(基于种子 SKU-1001)");

  await channel.inject("确认,SKU-1002");
  assert.ok(channel.statuses().join("\n").includes("save_product"), "应调 save");
  assert.equal(channel.errors().length, 0, "不应有渠道错误");

  // 落盘断言:文件 + 备份 + 重新加载可查
  const disk = JSON.parse(readFileSync(productsPath, "utf8"));
  const entry = disk.products.find((p: { sku: string }) => p.sku === "SKU-1002");
  assert.ok(entry, "应写入 SKU-1002");
  assert.equal(entry.source.files[0], "01.png");
  assert.equal(entry.price, 59.9);
  assert.ok(readFileSync(productsPath + ".bak", "utf8").includes("SKU-1001"), "备份为旧内容");
  assert.equal(loadCatalog(productsPath).findBySku("SKU-1002")!.name, "测试婴儿枕 A款");
});
