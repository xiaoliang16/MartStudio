/**
 * 形态引擎。加载 data/forms.yaml,提供内容形态卡查询。
 *
 * 形态 = "在哪个平台以什么结构说话"(详情页/标题/短视频脚本/种草笔记/直播话术),
 * 与场景(为什么说)、品类卡(说什么)正交。加载即校验 fail-fast,对齐 style-engine。
 */
import { readFileSync } from "node:fs";
import { parse } from "yaml";

export interface FormLengthConstraint {
  body_min?: number;
  body_max?: number;
}

export interface FormOutputContract {
  /** 卖点列表条数区间;min=max=0 表示该形态不需要卖点列表(如纯标题) */
  bullets?: { min: number; max: number };
  /** 声明必需的额外字段名,目前支持 "shots"(分镜) 与 "tags"(话题标签) */
  extras?: string[];
  /** tags 数量区间(仅 extras 含 tags 时有意义) */
  tags?: { min: number; max: number };
  /** 成稿至少体现的关键参数项数(save_copy 硬校验) */
  min_params?: number;
}

export interface FormCard {
  name: string;
  platform: string;
  tone: string;
  structure: string[];
  length?: FormLengthConstraint;
  vocabulary?: { avoid: string[] };
  output: FormOutputContract;
  /** 多版本角度轮换池:第 N 版取 angles[(N-1) % len] */
  angles?: string[];
  example?: string;
}

interface FormsFile {
  forms?: Record<string, FormCard>;
}

export interface FormEngine {
  readonly formIds: readonly string[];
  getFormCard(id: string): FormCard | undefined;
  listForms(): Array<{ id: string; name: string; platform: string; tone: string }>;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function loadFormEngine(formsPath: string): FormEngine {
  let raw: string;
  try {
    raw = readFileSync(formsPath, "utf8");
  } catch {
    throw new Error(`形态配置文件不存在或不可读:${formsPath}`);
  }
  let parsed: FormsFile;
  try {
    parsed = parse(raw) as FormsFile;
  } catch (err) {
    throw new Error(`${formsPath} 解析失败:${err instanceof Error ? err.message : String(err)}`);
  }
  if (!isPlainObject(parsed)) throw new Error("forms.yaml 内容为空或不是映射");

  const forms = (parsed.forms ?? {}) as Record<string, FormCard>;
  const ids = Object.keys(forms);
  if (ids.length === 0) throw new Error("forms.yaml 未定义任何 forms(至少 1 个)");
  for (const id of ids) {
    if (!/^[a-z][a-z0-9_]*$/.test(id)) {
      throw new Error(`形态 id 不合法:${id}(仅允许小写字母开头,含小写字母/数字/下划线)`);
    }
    const card = forms[id];
    if (!isPlainObject(card)) throw new Error(`形态卡 ${id} 不是映射`);
    if (typeof card.name !== "string" || !card.name) throw new Error(`形态卡 ${id} 不合法:缺少 name`);
    if (typeof card.platform !== "string" || !card.platform) throw new Error(`形态卡 ${id} 不合法:缺少 platform`);
    if (typeof card.tone !== "string" || !card.tone) throw new Error(`形态卡 ${id} 不合法:缺少 tone`);
    if (!Array.isArray(card.structure) || !card.structure.every((s) => typeof s === "string")) {
      throw new Error(`形态卡 ${id} 不合法:缺少 structure 或不是字符串数组`);
    }
    const len = card.length;
    if (len !== undefined) {
      if (!isPlainObject(len)) throw new Error(`形态卡 ${id} 的 length 不是映射`);
      for (const k of ["body_min", "body_max"] as const) {
        if (len[k] !== undefined && typeof len[k] !== "number") {
          throw new Error(`形态卡 ${id} 的 length.${k} 必须是数字`);
        }
      }
      const { body_min, body_max } = len;
      if (typeof body_min === "number" && typeof body_max === "number" && body_min > body_max) {
        throw new Error(`形态卡 ${id} 的 body_min 不得大于 body_max`);
      }
    }
    if (!isPlainObject(card.output)) throw new Error(`形态卡 ${id} 缺少 output(产出契约声明)`);
    const out = card.output as Record<string, unknown>;
    for (const key of ["bullets", "tags"] as const) {
      const rng = out[key];
      if (rng !== undefined && (!isPlainObject(rng) || typeof rng.min !== "number" || typeof rng.max !== "number" || rng.min > rng.max)) {
        throw new Error(`形态卡 ${id} 的 output.${key} 必须是 {min,max} 且 min<=max`);
      }
    }
    if (out.extras !== undefined) {
      if (!Array.isArray(out.extras) || !out.extras.every((e) => typeof e === "string")) {
        throw new Error(`形态卡 ${id} 的 output.extras 必须是字符串数组`);
      }
      for (const e of out.extras) {
        if (e !== "shots" && e !== "tags") {
          throw new Error(`形态卡 ${id} 的 output.extras 含未知项:${e}(仅允许 shots/tags)`);
        }
      }
    }
    const extrasHasTags = Array.isArray(out.extras) && out.extras.includes("tags");
    if (out.tags !== undefined && !extrasHasTags) {
      throw new Error(`形态卡 ${id} 声明了 output.tags 但 output.extras 未包含 tags`);
    }
    if (extrasHasTags && out.tags === undefined) {
      throw new Error(`形态卡 ${id} 的 output.extras 包含 tags 但缺少 output.tags 数量区间`);
    }
    if (out.min_params !== undefined && (typeof out.min_params !== "number" || out.min_params < 0)) {
      throw new Error(`形态卡 ${id} 的 output.min_params 必须是非负数字`);
    }
    if (card.angles !== undefined && (!Array.isArray(card.angles) || !card.angles.every((a) => typeof a === "string"))) {
      throw new Error(`形态卡 ${id} 的 angles 必须是字符串数组`);
    }
  }

  return {
    formIds: ids,
    getFormCard: (id) => forms[id],
    listForms: () => ids.map((id) => ({ id, name: forms[id].name, platform: forms[id].platform, tone: forms[id].tone })),
  };
}
