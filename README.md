# MartStudio
An e-commerce operations agent for all your ops content: copy, images, videos, and more.

## 内容形态体系（一期）

- **形态卡** `data/forms.yaml`：详情页 / 商品标题 / 抖音脚本 / 小红书笔记 / 直播话术，与场景正交（场景管为什么说，形态管在哪说、怎么说）
- **爆款范文库** `data/hits/<form>.yaml`：同品类优先检索，只学结构与语感，事实零污染（硬规则 + 校验）
- **形态感知存档**：save_copy 校验字数 / 卖点条数 / extras（分镜、标签）/ 双层禁用词 / 参数最低体现，并记录卖点与参数覆盖率
- **批量生产**：`npm run batch -- tasks/<清单>.yaml [--force]`，矩阵展开（SKU × 形态 × 版本）+ 版本角度轮换 + 幂等重跑，报告落 `.mini-openclaw/copies/reports/`（stateDir 下的文案库）；批次失败时进程退出码非 0，供调度器判断
