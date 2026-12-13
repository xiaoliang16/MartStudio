/**
 * 视觉层。哑管道:图片+指令进、文本出;业务 schema 与校验全在工具层(ingest-tools)。
 * mock=进程内剧本(测试/演示);real=OpenAI 兼容 /chat/completions 直连
 * (不走 pi 的 ModelRuntime——那是 agent 主模型的运行时,视觉是旁路能力)。
 * apiKey 只读环境变量 MINI_OPENCLAW_VISION_API_KEY,不进配置文件。
 */
import type { MiniOpenClawConfig } from "../config.js";

export interface AssetImage {
  /** 文件名(basename,证据引用) */
  name: string;
  /** base64 编码图片字节(不含 data: 前缀) */
  base64: string;
  /** image/jpeg | image/png | image/webp */
  mime: string;
}

export interface VisionLayer {
  readonly mode: "mock" | "real";
  readonly modelId: string;
  /** 哑管道:图片+指令进,文本出;不内置业务 schema(业务校验在工具层) */
  analyze(images: AssetImage[], instruction: string): Promise<string>;
}

/** mock 句柄(对齐 mock-model 的剧本模式) */
export function createVisionMock(): {
  layer: VisionLayer;
  setResponse(text: string): void;
  state: { callCount: number };
} {
  let response: string | undefined;
  const state = { callCount: 0 };
  const layer: VisionLayer = {
    mode: "mock",
    modelId: "mock-vision-1",
    async analyze() {
      if (response === undefined) throw new Error("mock 视觉层未设置剧本(setResponse)");
      state.callCount += 1;
      return response;
    },
  };
  return { layer, setResponse: (t) => void (response = t), state };
}

export interface RealVisionOptions {
  baseUrl: string;
  modelId: string;
  apiKey: string;
  /** 测试注入;缺省用全局 fetch */
  fetchImpl?: typeof fetch;
  /** 缺省 60s */
  timeoutMs?: number;
}

export function createRealVision(opts: RealVisionOptions): VisionLayer {
  const doFetch = opts.fetchImpl ?? fetch;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return {
    mode: "real",
    modelId: opts.modelId,
    async analyze(images, instruction) {
      if (!opts.apiKey) throw new Error("real 视觉层未配置 apiKey(环境变量 MINI_OPENCLAW_VISION_API_KEY)");
      if (!opts.baseUrl) throw new Error("real 视觉层未配置 baseUrl(mini-openclaw.config.ts 的 vision.baseUrl 或环境变量 MINI_OPENCLAW_VISION_BASE_URL)");
      const content: Array<Record<string, unknown>> = [{ type: "text", text: instruction }];
      for (const img of images) {
        content.push({ type: "image_url", image_url: { url: `data:${img.mime};base64,${img.base64}` } });
      }
      let res: Response;
      try {
        res = await doFetch(`${opts.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${opts.apiKey}` },
          body: JSON.stringify({ model: opts.modelId, temperature: 0, messages: [{ role: "user", content }] }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        throw new Error(
          `vision API 请求失败(${opts.modelId} @ ${opts.baseUrl.replace(/\/+$/, "")}):${err instanceof Error ? err.message : String(err)}`,
          { cause: err },
        );
      }
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`vision API ${res.status}:${body.slice(0, 200)}`);
      }
      const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
      const text = data.choices?.[0]?.message?.content;
      if (typeof text !== "string" || !text.trim()) throw new Error("vision API 返回空内容");
      return text;
    },
  };
}

/** 按配置装配视觉层(mock 剧本 / real 直连);供 Gateway 构造器使用 */
export function loadVisionLayer(cfg: MiniOpenClawConfig): VisionLayer {
  if (cfg.vision.mode === "mock") return createVisionMock().layer;
  return createRealVision({
    baseUrl: cfg.vision.baseUrl ?? "",
    modelId: cfg.vision.modelId,
    apiKey: process.env.MINI_OPENCLAW_VISION_API_KEY ?? "",
  });
}
