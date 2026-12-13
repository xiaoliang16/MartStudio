# MartStudio

电商运营内容 Agent：素材建档 → 文案生成 → 批量生产 → 审核修订的内容生产线。事实有护栏、产出有契约、全程可追溯。

## 功能

**生成引擎** —— 三维正交卡体系，数据文件驱动（运营改数据不改代码）：

| 维度 | 数据文件 | 管什么 |
|---|---|---|
| 品类卡 | `data/styles.yaml` | 说什么：语气/结构/禁用词（6 品类） |
| 场景卡 | `data/styles.yaml` | 为什么说：10 个销售场景（大促/清仓/礼赠…） |
| 形态卡 | `data/forms.yaml` | 在哪说、怎么说：5 个平台形态（详情页/标题/抖音脚本/小红书/直播话术） |

- **事实护栏**：`get_product` 是唯一事实入口，目录没有的信息不编造、缺卡缺 SKU 显式上报不静默降级
- **产出契约**：`save_copy` 七层校验（字数/卖点条数/分镜标签/双层禁用词/参数最低体现）+ 卖点与参数覆盖率
- **爆款范文库**：`data/hits/` 同品类优先检索，只学结构语感、事实零污染

**批量生产** —— `npm run batch -- tasks/<清单>.yaml [--force]`：SKU × 形态 × 版本矩阵展开，多版本角度轮换，幂等重跑，汇总报告（低覆盖警示 + 需人工确认清单），失败非零退出码供调度器判断。

**审核修订** —— 存档自带审核状态机，审核记录跟着稿件走：

```
pending ──通过──→ approved（终态）
   └──打回+批注──→ revision_requested ──修订──→ 新存档(pending, v2) 回队列
                                            （原稿标记 supersededBy，内容永不改写）
```

`npm run review` 交互式审核台（队列/详情/通过/打回批注/版本链查看，`--sku/--form` 过滤）；`npm run revise -- <文件>` agent 定向修订——只改批注涉及部分，口径（SKU/场景/形态）锁定，全套校验无豁免。

**素材建档** —— 对话里给素材图路径 → `parse_product_assets` 视觉抽取**带证据草稿**（哪张图、OCR 原文还是推断；无据字段标待补充、价格一律需确认）→ 运营对话修正 → `save_product` 落库（自动备份 `.bak`、SKU 自动建议与重复拦截、`source` 溯源、内存目录即时可查）。

## 架构

```
┌──────────┐  消息   ┌────────────────────────────────────┐
│  渠道层   │ ──────→ │  Gateway：会话键/内置命令/按会话串行  │
│  CLI 渠道 │ ←────── │  装配 prompt+工具+会话;headless 批量·修订│
└──────────┘  回传   └──────────────┬─────────────────────┘
                              嵌入式调用│（非子进程）
                     ┌────────────────▼────────────────────┐
                     │  pi runner：AgentSession·工具循环·流式 │
                     └────────┬──────────────────┬──────────┘
                       工具调用│                  │模型
             ┌───────────────▼───────┐  ┌────────▼──────────────┐
             │ 业务工具：get_product   │  │ ModelLayer 文本主模型   │
             │ select_scenario/form  │  │ (pi 运行时,mock/real)  │
             │ get_hits / save_copy  │  │ VisionLayer 视觉旁路   │
             │ parse_product_assets  │  │ (OpenAI 兼容直连,      │
             │ save_product          │  │  mock/real,哑管道)    │
             └───────────┬───────────┘  └───────────────────────┘
                     读写 │
             ┌───────────▼────────────────────────────┐
             │ data/ 数据文件（品类/场景/形态/目录/范文）  │
             │ .mini-openclaw/ 状态（会话/文案库/报告）   │
             └────────────────────────────────────────┘
```

- **渠道与 Agent 解耦**：加飞书/企微/Web 只是新增一个 Channel 实现
- **纯逻辑与编排分离**：批量/审核/修订/视觉均为可单测的纯逻辑层，CLI 与 Gateway 只做编排
- **零 key 可开发**：mock 文本模型 + mock 视觉层支撑全部测试含端到端，换真实模型只改环境变量

```
src/channels/    渠道接口 + CLI/录制渠道
src/gateway/     Gateway / RunQueue / 批量·修订·审核纯逻辑与渲染
src/agents/      pi runner / 模型层·视觉层 / system prompt / 业务工具 / 会话存储
src/config.ts    配置：默认值 → mini-openclaw.config.ts → 环境变量
data/            运营维护：styles.yaml forms.yaml products.json hits/
```

## 快速开始

```bash
npm install
npm run dev        # 默认 mock 模型，无需 API key
# 试试：给 SKU-1001 写一篇月底促销文案 / 把 D:/assets/sku1005 这批图建档
npm test           # 111 个测试
```

接真实模型（或在 `mini-openclaw.config.ts` 配置，环境变量优先）：

```bash
export MINI_OPENCLAW_MODEL_MODE=real MINI_OPENCLAW_MODEL_PROVIDER=<p> MINI_OPENCLAW_MODEL_ID=<m>
export MINI_OPENCLAW_VISION_MODE=real
export MINI_OPENCLAW_VISION_BASE_URL=https://open.bigmodel.cn/api/paas/v4
export MINI_OPENCLAW_VISION_MODEL_ID=glm-4v-plus
export MINI_OPENCLAW_VISION_API_KEY=<key>
```

| 命令 | 用途 |
|---|---|
| `npm run dev` | 对话式 Agent |
| `npm run batch -- tasks/<清单>.yaml [--force]` | 批量生成（幂等，报告+非零退出码） |
| `npm run review` | 交互式审核台 |
| `npm run revise -- <存档文件名>` | 定向修订打回稿 |
| `npm run eval:scenario` | 场景识别回归（需真实模型） |
| `npm test` / `npm run typecheck` | 测试 / 类型检查 |

