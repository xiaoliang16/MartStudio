import test from "node:test";
import assert from "node:assert/strict";
import { createVisionMock, createRealVision } from "../src/agents/vision.js";

const IMG = { name: "01.png", base64: "aGVsbG8=", mime: "image/png" };
const INSTRUCTION = "输出严格 JSON";

test("mock:未设剧本报错;设剧本后返回并计数", async () => {
  const mock = createVisionMock();
  await assert.rejects(() => mock.layer.analyze([IMG], INSTRUCTION), /未设置剧本/);
  mock.setResponse('{"ok":1}');
  assert.equal(await mock.layer.analyze([IMG], INSTRUCTION), '{"ok":1}');
  assert.equal(mock.state.callCount, 1);
  assert.equal(mock.layer.mode, "mock");
});

test("real:请求组装(URL 合并尾斜杠/Bearer 头/text 块在前/image_url 顺序/temperature=0)", async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const layer = createRealVision({
    baseUrl: "https://example.test/v1/",
    modelId: "glm-4v-plus",
    apiKey: "sk-test",
    fetchImpl: (async (...args: Parameters<typeof fetch>) => {
      const [url, init] = args;
      calls.push({ url: String(url), init });
      return new Response(
        JSON.stringify({ choices: [{ message: { content: "抽取结果" } }] }),
        { status: 200 },
      );
    }),
  });
  const out = await layer.analyze([IMG, { ...IMG, name: "02.jpg", mime: "image/jpeg" }], INSTRUCTION);
  assert.equal(out, "抽取结果");
  assert.equal(layer.mode, "real");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.test/v1/chat/completions");
  const init = calls[0].init as { headers: Record<string, string>; body: string; method: string };
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer sk-test");
  assert.equal(init.headers["Content-Type"], "application/json");
  assert.ok((init as { signal?: unknown }).signal, "应有超时 signal");
  const body = JSON.parse(init.body);
  assert.equal(body.model, "glm-4v-plus");
  assert.equal(body.temperature, 0);
  const content = body.messages[0].content;
  assert.equal(content[0].type, "text");
  assert.equal(content[0].text, INSTRUCTION);
  assert.equal(content[1].type, "image_url");
  assert.equal(content[1].image_url.url, "data:image/png;base64,aGVsbG8=");
  assert.equal(content[2].image_url.url.startsWith("data:image/jpeg;base64,"), true);
});

test("real:缺 apiKey/baseUrl 在调用点报错;非 2xx 带状态码;空内容报错", async () => {
  const okFetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "x" } }] }), { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => createRealVision({ baseUrl: "https://e.test/v1", modelId: "m", apiKey: "", fetchImpl: okFetch }).analyze([IMG], "i"),
    /MINI_OPENCLAW_VISION_API_KEY/,
  );
  await assert.rejects(
    () => createRealVision({ baseUrl: "", modelId: "m", apiKey: "k", fetchImpl: okFetch }).analyze([IMG], "i"),
    /baseUrl/,
  );
  const badFetch = (async () => new Response("boom", { status: 401 })) as typeof fetch;
  await assert.rejects(
    () => createRealVision({ baseUrl: "https://e.test/v1", modelId: "m", apiKey: "k", fetchImpl: badFetch }).analyze([IMG], "i"),
    /401/,
  );
  const emptyFetch = (async () => new Response(JSON.stringify({ choices: [{ message: { content: "" } }] }), { status: 200 })) as typeof fetch;
  await assert.rejects(
    () => createRealVision({ baseUrl: "https://e.test/v1", modelId: "m", apiKey: "k", fetchImpl: emptyFetch }).analyze([IMG], "i"),
    /返回空内容/,
  );
});
