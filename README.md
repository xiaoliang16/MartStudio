# MartStudio
An e-commerce operations agent for all your ops content: copy, images, videos, and more.

## 内容形态体系（一期）

- **形态卡** `data/forms.yaml`：详情页 / 商品标题 / 抖音脚本 / 小红书笔记 / 直播话术，与场景正交（场景管为什么说，形态管在哪说、怎么说）
- **爆款范文库** `data/hits/<form>.yaml`：同品类优先检索，只学结构与语感，事实零污染（硬规则 + 校验）
- **形态感知存档**：save_copy 校验字数 / 卖点条数 / extras（分镜、标签）/ 双层禁用词 / 参数最低体现，并记录卖点与参数覆盖率
- **批量生产**：`npm run batch -- tasks/<清单>.yaml [--force]`，矩阵展开（SKU × 形态 × 版本）+ 版本角度轮换 + 幂等重跑，报告落 `.mini-openclaw/copies/reports/`（stateDir 下的文案库）；批次失败时进程退出码非 0，供调度器判断

## 审核工作流（二期）

- **状态机**：save_copy 落盘即 `pending`；`npm run review` 交互式审核——通过 → `approved`（终态），打回 → `revision_requested` + 批注永久落档；一期旧档视同 pending 直接可审
- **定向修订**：`npm run revise -- <存档文件名>`，agent 只改批注涉及部分（口径锁定 SKU/场景/形态），修订稿是新存档（`revisionOf` 链式追溯、原稿打 `supersededBy`）并回待审队列；全套校验无豁免
- **动线衔接**：批量报告末尾提示待审数量；审核队列支持 `--sku/--form` 过滤（npm 传参需额外一个 `--`）
