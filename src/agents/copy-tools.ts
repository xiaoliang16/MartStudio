/**
 * 文案工具:save_copy(产出契约 + 校验链)。
 *
 * 校验链(全部通过才落盘):
 *   0) 修订前置校验(传 revision_of 时:原稿存在/为待修订状态/未被取代/口径一致)
 *   1) 标题/正文非空
 *   2) form_id 在封闭枚举内
 *   3) 字数区间(形态卡 length,按 Unicode 码点计数)
 *   4) bullets 数量区间(形态卡 output.bullets;min=max=0 表示不需要)
 *   5) extras 必填(shots/tags)+ tags 数量区间
 *   6) 合规预检:品类卡 + 形态卡禁用词,逐字段高亮
 *   7) 关键参数最低体现项数(形态卡 output.min_params,商品在目录时)
 * 覆盖率(软指标)随存档记录,不拦截。SKU 不在目录时跳过 6 的品类侧与 7,记录标记。
 * 修订路径(revision_of)通过校验后双写:先写新稿,再在原稿标记 supersededBy。
 */
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Type } from "typebox";
import { sanitizeFilename, todayStamp } from "../utils/naming.js";
import { computeCoverage, normalize, type CoverageResult } from "./coverage.js";
import { loadCopy, markSuperseded } from "./review-store.js";
import type { CustomTool } from "./tools.js";
import type { Catalog } from "./catalog.js";
import type { StyleEngine } from "./style-engine.js";
import type { FormEngine } from "./form-engine.js";

export interface CopyToolDeps {
  styles: StyleEngine;
  forms: FormEngine;
  catalog: Catalog;
}

/** 文案库存档记录(Task 11/12 的 batch 报告/eval 回归将消费) */
export interface CopyRecord {
  sku: string;
  scenarioId: string;
  formId: string;
  title: string;
  body: string;
  bullets: string[];
  savedAt: string;
  extras?: Record<string, string[]>;
  /** 软指标,只记录不拦截;SKU 不在目录时缺省 */
  coverage?: CoverageResult;
  /** SKU 不在目录时的标记(跳过覆盖率与品类禁用词检查) */
  coverageSkipped?: string;
  /** 审核状态;一期旧档缺省 = 视同 pending */
  status?: "pending" | "approved" | "revision_requested";
  /** 本稿是哪份存档的修订版(存档文件名) */
  revisionOf?: string;
  /** 本稿已被哪份修订版取代(存档文件名) */
  supersededBy?: string;
  /** 审核轨迹(只追加,不改写) */
  review?: {
    history: Array<{
      action: "approved" | "revision_requested";
      reviewer?: string;
      notes?: string;
      at: string;
    }>;
  };
}

/** 同一"日期+SKU+形态+场景"前缀下的下一个序号,避免覆盖历史文案 */
function nextIndex(dir: string, prefix: string): number {
  let max = 0;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(`${prefix}__`) || !name.endsWith(".json")) continue;
      const n = Number.parseInt(name.slice(prefix.length + 2, -".json".length), 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
  } catch {
    /* 目录不存在则从 1 开始 */
  }
  return max + 1;
}

export function createCopyTool(copiesDir: string, deps: CopyToolDeps): CustomTool[] {
  return [
    {
      name: "save_copy",
      description:
        "保存一篇结构化文案到文案库。每篇调用一次;参数须符合所选形态的契约(select_form 返回的约束):字数、卖点条数、额外字段(shots/tags)、禁用词、参数最低体现项数都会校验。",
      parameters: Type.Object({
        sku: Type.String({ description: "商品 SKU" }),
        scenario_id: Type.String({ description: "本次选定的场景 id(select_scenario 的结果)" }),
        form_id: Type.String({ description: "本次选定的形态 id(select_form 的结果)" }),
        title: Type.String({ description: "文案标题" }),
        body: Type.String({ description: "文案正文" }),
        bullets: Type.Array(Type.String(), { description: "卖点列表,每条一项;无卖点形态传空数组" }),
        shots: Type.Optional(Type.Array(Type.String(), { description: "分镜列表(抖音脚本等形态必填),每镜一条" })),
        tags: Type.Optional(Type.Array(Type.String(), { description: "话题标签(小红书笔记等形态必填),含 # 号" })),
        revision_of: Type.Optional(
          Type.String({ description: "原稿存档文件名:修订被打回的稿件时必传,sku/场景/形态须与原稿一致" }),
        ),
      }),
      async execute(args) {
        const sku = String(args.sku ?? "");
        const scenarioId = String(args.scenario_id ?? "");
        const formId = String(args.form_id ?? "");
        const title = String(args.title ?? "");
        const body = String(args.body ?? "");
        const bullets = Array.isArray(args.bullets) ? args.bullets.map(String) : [];
        const shots = Array.isArray(args.shots) ? args.shots.map(String) : undefined;
        const tags = Array.isArray(args.tags) ? args.tags.map(String) : undefined;
        const revisionOf = typeof args.revision_of === "string" && args.revision_of.trim() ? args.revision_of.trim() : undefined;

        const fail = (msg: string) => `❌ 保存失败:${msg}(修正后重新调用 save_copy)`;

        // 0) 修订路径前置校验(设计文档 §7;在既有七层校验之前)
        if (revisionOf) {
          const loaded = loadCopy(copiesDir, revisionOf);
          if ("error" in loaded) return fail(`原稿不存在或不可读:${loaded.error}`);
          const original = loaded.record;
          const st = original.status ?? "pending";
          if (st !== "revision_requested") {
            return fail(`原稿不是待修订状态(当前:${st});修订对象必须是审核打回的存档`);
          }
          if (original.supersededBy) return fail(`原稿已被 ${original.supersededBy} 取代,请勿重复修订`);
          if (original.sku !== sku || original.formId !== formId || original.scenarioId !== scenarioId) {
            return fail(
              `修订不允许改口径:sku/形态/场景须与原稿一致(原稿:${original.sku}/${original.formId}/${original.scenarioId})`,
            );
          }
        }

        // 1) 标题/正文非空
        if (!title.trim() || !body.trim()) return fail("标题与正文不能为空");

        // 2) 形态封闭枚举
        const card = deps.forms.getFormCard(formId);
        if (!card) return fail(`未知形态「${formId}」。合法形态:${deps.forms.formIds.join("、")}`);

        // 3) 字数区间(按 Unicode 码点计数)
        const len = Array.from(body.trim()).length;
        const { body_min: bodyMin, body_max: bodyMax } = card.length ?? {};
        if (bodyMin !== undefined && len < bodyMin) return fail(`正文字数不足:${len} < 最少 ${bodyMin} 字`);
        if (bodyMax !== undefined && len > bodyMax) return fail(`正文字数超长:${len} > 最多 ${bodyMax} 字`);

        // 4) bullets 数量区间 + 条目非空白
        const br = card.output.bullets;
        if (br && (bullets.length < br.min || bullets.length > br.max)) {
          return fail(
            br.min === 0 && br.max === 0
              ? `形态「${formId}」不需要卖点列表,请传空数组`
              : `卖点列表需 ${br.min}-${br.max} 条,当前 ${bullets.length}`,
          );
        }
        if (bullets.some((b) => !b.trim())) return fail("卖点列表存在空白条目");

        // 5) extras 必填 + tags 数量区间 + 条目非空白
        for (const extra of card.output.extras ?? []) {
          if (extra === "shots" && (!shots || shots.length === 0)) return fail(`缺少必填额外字段 shots(分镜列表)`);
          if (extra === "tags" && (!tags || tags.length === 0)) return fail(`缺少必填额外字段 tags(话题标签)`);
        }
        const tr = card.output.tags;
        if (tr && (!tags || tags.length < tr.min || tags.length > tr.max)) {
          return fail(`tags 数量需 ${tr.min}-${tr.max} 个,当前 ${tags?.length ?? 0}`);
        }
        if (shots?.some((s) => !s.trim())) return fail("分镜列表存在空白条目");
        if (tags?.some((t) => !t.trim())) return fail("标签列表存在空白条目");

        // 6) 合规预检:品类卡 + 形态卡禁用词,逐字段高亮(与覆盖率同一套规范化,变体改写不绕过)
        const product = deps.catalog.findBySku(sku);
        // 数组字段用 "|" 连接:条目间不会拼出跨条目的误报/漏报串
        const fields: Array<[string, string]> = [
          ["标题", title],
          ["正文", body],
          ["卖点", bullets.join("|")],
        ];
        if (shots) fields.push(["分镜", shots.join("|")]);
        if (tags) fields.push(["标签", tags.join("|")]);
        const banned = [
          ...(product ? (deps.styles.getCategoryCard(product.category)?.vocabulary?.avoid ?? []) : []),
          ...(card.vocabulary?.avoid ?? []),
        ];
        const violations: string[] = [];
        for (const word of banned) {
          const w = normalize(word);
          if (!w) continue;
          for (const [fieldName, content] of fields) {
            if (normalize(content).includes(w)) violations.push(`「${word}」出现在${fieldName}`);
          }
        }
        if (violations.length > 0) return fail(`命中禁用词:${violations.join(";")}`);

        // 7) 关键参数最低体现项数(覆盖率本身是软指标,只记录不拦截)
        const allText = [title, body, bullets.join(" "), shots?.join(" ") ?? "", tags?.join(" ") ?? ""].join("\n");
        let coverage: CoverageResult | undefined;
        if (product) {
          coverage = computeCoverage(product, allText);
          const minParams = card.output.min_params ?? 0;
          const covered = coverage.params.filter((p) => p.hit).length;
          if (covered < minParams) {
            return fail(
              `关键参数体现不足:${covered}/${product.params.length} 项命中,形态要求至少 ${minParams} 项(参数值需原文出现,如 9-14kg、2mm)`,
            );
          }
        }

        try {
          mkdirSync(copiesDir, { recursive: true });
          const prefix = `${todayStamp()}-${sanitizeFilename(sku)}-${sanitizeFilename(formId)}-${sanitizeFilename(scenarioId)}`;
          const n = nextIndex(copiesDir, prefix);
          const name = `${prefix}__${n}.json`;
          const file = join(copiesDir, name);
          // 0d 防御:nextIndex 自增保证新名必异于原稿名,此处兜底不可达的自指
          if (revisionOf && name === revisionOf) return fail("revision_of 不能指向本次存档自身");
          const record: CopyRecord = {
            sku,
            scenarioId,
            formId,
            title,
            body,
            bullets,
            savedAt: new Date().toISOString(),
            status: "pending",
          };
          if (revisionOf) record.revisionOf = revisionOf;
          const extras: Record<string, string[]> = {};
          if (shots) extras.shots = shots;
          if (tags) extras.tags = tags;
          if (Object.keys(extras).length > 0) record.extras = extras;
          if (coverage) {
            record.coverage = coverage;
          } else {
            record.coverageSkipped = "SKU 不在目录,跳过覆盖率与品类禁用词检查";
          }
          writeFileSync(file, JSON.stringify(record, null, 2), "utf8");
          // 修订双写顺序:先新稿(上)后取代标记(下)——中间崩溃只会多一版修订,不会丢内容
          if (revisionOf) {
            try {
              markSuperseded(copiesDir, revisionOf, name);
            } catch (err) {
              const why = err instanceof Error ? err.message : String(err);
              return `⚠️ 新稿已保存:${file},但标记原稿被取代失败:${why};原稿仍未被取代,可重新调用 save_copy 重试(会产生一版重复修订)`;
            }
          }
          const sp = coverage
            ? `卖点覆盖 ${coverage.sellingPoints.filter((s) => s.hit).length}/${coverage.sellingPoints.length}`
            : "SKU 不在目录,跳过覆盖率与品类禁用词检查";
          const pp = coverage ? `,参数覆盖 ${coverage.params.filter((p) => p.hit).length}/${coverage.params.length}` : "";
          const reviseNote = revisionOf ? ";修订版,原稿已标记被取代,待审队列见 npm run review" : "";
          return `✅ 已保存文案:${file}(${sp}${pp}${reviseNote})`;
        } catch (err) {
          return `❌ 保存失败:${err instanceof Error ? err.message : String(err)}(文案在对话中仍可见,请告知运营手工留存)`;
        }
      },
    },
  ];
}
