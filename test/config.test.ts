import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { defaultConfig, loadConfig } from "../src/config.js";

test("默认配置包含数据目录与文案目录", () => {
  const cfg = defaultConfig("D:/demo");
  assert.equal(cfg.dataDir, join("D:/demo", "data"));
  assert.equal(cfg.copiesDir, join(cfg.stateDir, "copies"));
});

test("loadConfig:stateDir 环境变量联动重算 copiesDir", async () => {
  const prev = process.env.MINI_OPENCLAW_STATE_DIR;
  const tmp = mkdtempSync(join(tmpdir(), "cfg-"));
  process.env.MINI_OPENCLAW_STATE_DIR = tmp;
  try {
    const cfg = await loadConfig(process.cwd());
    assert.equal(cfg.stateDir, tmp);
    assert.equal(cfg.copiesDir, join(tmp, "copies"));
    assert.equal(cfg.sessionDir, join(tmp, "sessions"));
    assert.equal(cfg.agentDir, join(tmp, "agent"));
  } finally {
    if (prev === undefined) delete process.env.MINI_OPENCLAW_STATE_DIR;
    else process.env.MINI_OPENCLAW_STATE_DIR = prev;
  }
});

test("vision 配置:默认 mock;环境变量覆盖 mode/baseUrl/modelId", async () => {
  const cfg = await loadConfig(process.cwd());
  assert.equal(cfg.vision.mode, "mock");
  assert.equal(cfg.vision.modelId, "mock-vision-1");
  assert.equal(cfg.vision.baseUrl, undefined);

  const prevMode = process.env.MINI_OPENCLAW_VISION_MODE;
  const prevUrl = process.env.MINI_OPENCLAW_VISION_BASE_URL;
  const prevModel = process.env.MINI_OPENCLAW_VISION_MODEL_ID;
  process.env.MINI_OPENCLAW_VISION_MODE = "real";
  process.env.MINI_OPENCLAW_VISION_BASE_URL = "https://example.test/v1";
  process.env.MINI_OPENCLAW_VISION_MODEL_ID = "glm-4v-plus";
  try {
    const cfg2 = await loadConfig(process.cwd());
    assert.equal(cfg2.vision.mode, "real");
    assert.equal(cfg2.vision.baseUrl, "https://example.test/v1");
    assert.equal(cfg2.vision.modelId, "glm-4v-plus");
  } finally {
    for (const [k, v] of [
      ["MINI_OPENCLAW_VISION_MODE", prevMode],
      ["MINI_OPENCLAW_VISION_BASE_URL", prevUrl],
      ["MINI_OPENCLAW_VISION_MODEL_ID", prevModel],
    ] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
