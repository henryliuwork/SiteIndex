# 父子 SKU 识别优化方案（建议版本 v1.2.0）

> 范围：**本轮只解决父子 SKU 识别与配置**，不顺带修其他问题。执行者：本地 Codex；Lead 负责审查与验收。
> 仓库公开：测试、文档、提交、PR 中不得出现真实项目名、域名、设备名、真实 SKU。一律用 `demo` / `shop.example.test` / `DEMO001CP` 之类的合成数据。

## 1. 现状与问题（均已对照代码核实）

当前入口：`packages/core/src/inventory/sku-grouping.ts` 的 `groupSkuIds(skus: string[], rule)`；配置界面在「内容处理」的父子 SKU 卡片（`ProjectSettingsConfigPage.tsx` + `project-settings-config/sku-grouping-presets.ts`）。

| # | 问题 | 依据 |
|---|---|---|
| P1 | **只看 SKU 字符串，不用现成的结构信息。** GMC Feed 的 `item_group_id` 已存入 `product_id`，同组商品共享 `handle`、商品页 URL；Shopify / Woo 采集还会写 `parent_sku`。这些最可靠的依据，规则分组一概不用。 | `gmc-feed.ts` 的 `toSnapshot`（`product_id = groupId`）；`shopify-store-api.ts` / `woo-*.ts` 写 `parent_sku`；`groupSkuIds` 入参只有 `string[]` |
| P2 | **整个项目只有一条规则。** 同一站点混用多种 SKU 命名时，不匹配的 SKU 静默变成「未匹配」，没有任何诊断。 | `normalizeRule` 单规则；预览只给 `unmatched` 计数 |
| P3 | **配置太绕。** 6 个预设 + 简单/高级两种编辑方式 + 3 种父项来源 + 大小写开关 + 正则；预设如 `^(.+[A-Za-z])\d{2}[A-Za-z]{0,3}$` 用户无法理解。 | `skuGroupingPresetOptions`、`simpleSkuParentSourceOptions` |
| P4 | **「分隔符」语义不一致。** `separator` 类型取**最后一个**分隔符；界面「简单规则」的分隔符生成 `^(.+?)sep(.+)$`，取**第一个**。同样叫分隔符，结果不同。 | `deriveParentSku` vs `simpleSkuGroupingRuleForSetting` |
| P5 | **默认关闭，且分散成两条路径。** 必须手动启用才分组；规则路径与「显式 `parent_sku`」路径（仅 `auto_collect_products` 且有 `parent_sku` 时）在 `service/index.ts` 分开处理。有 `item_group_id` 的 Feed 默认就是一堆平铺的子 SKU。 | `products.list` 的两个分支 |
| P6 | **十余处各自推导。** `edm/families`、`views/build`、`products/*`、`jobs/media`、`todos/rule-generation` 等都直接调 `groupSkuIds`，没有统一的「家族」解析结果，也没有记录判定依据。 | 引用统计：core 10 个文件、desktop 1、ui 9 |

## 2. 目标

1. **大多数项目零配置即可正确分组**（优先利用 Feed / 采集已有的结构信息）。
2. 需要规则时，**不写正则也能配**（给两个例子，系统推断规则并预览）。
3. 每个分组都**可解释**：显示依据，未归组的 SKU 给出原因与样例。
4. 全站只有**一个解析入口**，所有消费方共用，行为一致。
5. **已有项目的显示与导出不被悄悄改变**（见 §6 兼容）。

非目标（本轮不做，列入 backlog）：逐个 SKU 手动指定父子关系的界面；把分组结果回写到 `skus.jsonl`；修改 Skill 内容。

## 3. 识别方案：结构优先，规则兜底

新增统一解析器 `resolveSkuFamilies(records, groupingConfig)`，输入是完整的 SKU 记录（不再只是字符串）。对每个在售 SKU，按下列证据**依次**判定，命中即停：

| 优先级 | 证据 | 父 SKU 的确定方式 | 记录的依据 `reason` |
|---|---|---|---|
| E1 | SKU 记录自带 `parent_sku` | 该值；若 Feed 中存在同名真实 SKU 则用真实的，否则为虚拟父项 | `parent_sku` |
| E2 | 同一 `product_id`（即 `item_group_id`）下有 ≥ 2 个 SKU | 与 group id 同名的真实 SKU；没有则以 group id 为虚拟父 SKU | `item_group` |
| E3 | 同一标准化商品页 URL（复用 `productPageUrlKey`）下有 ≥ 2 个不同 SKU | 虚拟父 SKU：组内 SKU 的最长公共前缀（去掉尾部分隔符，≥ 3 字符），否则退化为 `handle` | `same_page` |
| E4 | 用户补充规则（现有 regex / suffix / separator 机制，保持现有语义） | 沿用现有 `parent_source`（auto / feed / derived）逻辑 | `rule` |

规则：
- 一个 SKU 只归入第一个命中的证据；**证据之间不互相改写**。E1–E3 命中的 SKU 不再参与 E4。
- 若 E4 规则对同一 SKU 给出与 E1–E3 不同的父项，以前者为准，并在预览里列为「冲突」。
- 现有 `collisions`（父 SKU 本身也是在售 SKU）的语义保持不变。
- 返回值在现有 `SkuGroupingResult` 基础上**新增** `reasonByChild: Map<string, Reason>` 与 `conflicts`，原字段（`groups` / `collisions` / `unmatched` / `parentByChild`）形状不变，这样十余个调用方可以分批迁移。
- `groupSkuIds(skus, rule)` 保留，作为「只有规则」的薄封装，旧测试和黄金文件不动。

## 4. 配置模型与界面

### 4.1 配置（`SiteConfig.sku_grouping`，只做加法）

```ts
sku_grouping?: {
  enabled: boolean;            // 旧字段，保留
  rule: SkuGroupingRule;       // 旧字段，保留
  mode?: "auto" | "rule" | "off";   // 新增
  use_fallback_rule?: boolean; // 自动识别时是否启用补充规则
};
```

**新建项目**默认写入 `mode: "auto", enabled: true`，同时保留必填的 `rule` 字段。

**磁盘既有项目**由 `resolveGroupingMode` 按以下规则解析，读取时不补写配置。

1. 已有 `mode` 时按该模式执行。
2. 无 `mode` 且 `enabled === true` 时解析为 `"rule"`，输出与 v1.1.0 逐字节一致。
3. 无 `mode` 且 `enabled === false`，或旧文件完全没有 `sku_grouping` 时，沿用旧行为。仅在原有条件下保留显式 `parent_sku` 关系，不自动启用 E2–E4。设置页检测到结构化变体时，提示可一键切换到 `"auto"`，由用户确认后保存。

既有项目不得因升级隐式改变持久化快照。`fixtures/expected/` 保持逐字节不变，历史黄金测试必须原样通过。

`auto` 按 E1 → E2 → E3 识别，仅在 `use_fallback_rule === true` 时追加 E4。`rule` 只用 E4。显式 `off` 不分组。

### 4.2 界面（「内容处理」父子 SKU 卡片，替换现有预设体系）

- 顶部一个「识别方式」单选：**自动识别（推荐）** / 按 SKU 规则 / 不分组。不新增 Tab 层级。
- **自动识别**：无需填写。下方直接显示结果摘要：`N 个父 SKU · M 个子 SKU`，依据分布（Feed 分组 a · 父 SKU 字段 b · 同一商品页 c · 规则 d），以及「未归组 K 个」，点开可看样例与原因。
- **补充规则（可选，折叠）**：
  - **规则助手**：选或填一组「父 SKU 示例 + 子 SKU 示例」（可从未归组样例里一键带入），系统推断规则，立即给出匹配数与样例，确认后保存。
  - 「高级：自定义正则」放在助手下方，仅作进阶入口。
- 删除 `recommended-two-digit`、`trailing-number`、`cp-parent-any-suffix`、`suffix`、`separator` 这些**新建入口**；加载旧配置时仍能识别并显示为「自定义规则（旧）」，不丢数据、不强制迁移。
- 旧项目（`mode` 缺失且为 `rule`）在卡片顶部给一条提示：「检测到可用的结构化分组信息，是否切换为自动识别？」并展示切换前后的差异预览；**不自动切换**。
- 产品页的「SKU 分组规则」抽屉同步显示同一份摘要，并提供「去设置」。
- 文案遵守 `AGENTS.md` 的精简原则：说明用 `InfoTooltip`，不写大段描述；共享组件只用现有 `Segmented` / `Select` / `DrawerSection` 等，页面不裸写 px、色值、字重 500/700。

### 4.3 规则助手的推断要求

输入 `(parent, child)` 示例对，输出一条 `regex` 规则（`parent_source` 沿用 `auto`）。要求：
- 必须满足：把示例对代回规则，能得到该父 SKU。
- 把数字段泛化为 `\d{n}`，字母段泛化为 `[A-Za-z]{n}`，分隔符按字面保留；`^(.+?)` 与 `^(.+)` 两种写法都要试，选择在**当前项目全部 SKU** 上「误归组更少且匹配更多」的一种。
- 给 2 对以上示例时，取能同时满足全部示例的最保守规则。
- 推断失败时给出明确原因（例如两个示例不共享前缀），不要静默返回弱规则。
- 先写好测试表再实现，覆盖：`DEMO001CP` → `DEMO001CP01B`；`ABC-RED-L` → 父 `ABC`；`10025` → `10025-1`；大小写混用；父 SKU 本身也是在售 SKU。

## 5. 分阶段交付（每个 PR 独立可合并、Windows CI 全绿）

按 `docs/WORKSTREAMS.md` 的目录归属拆分。**契约 PR 必须最先合并**。

**PR-0 `[contract]`（`packages/shared/`，先合并）**
- `SiteConfig.sku_grouping` 新增可选字段 `mode` 和 `use_fallback_rule`。
- `SkuGroupingPreview` 新增可选字段 `mode`、`by_reason`（各依据的子 SKU 数）、`samples[].reason`、`unmatched_samples`（含原因）、`conflicts`。
- 新增可选 API：`sku.previewFamilies(id, config)`（按给定的 mode+规则预览，不落盘）、`sku.suggestRule(id, examples)`（规则助手）。同步 `ipc-methods.ts`（含 `PENDING_HANDLERS`）。
- **必须同时更新** `packages/shared/test/ipc-methods.test.ts` 中的待接入清单断言——上一版就因漏改这一处，契约 PR 的 CI 先红过一次。

**PR-A `[A]` Core**（`packages/core/`、`schemas/`、`fixtures/`）
1. 新增 `inventory/sku-families.ts`：`resolveSkuFamilies`、`resolveGroupingMode`、`suggestRule`；`groupSkuIds` 改为封装。
2. 迁移调用方，**分两批**：先 `service/index.ts`、`products/parent-view.ts`、`views/build.ts`、`edm/families.ts`；再 `edm/scenario-queries.ts`、`products/scenario-queries.ts`、`jobs/media.ts`、`todos/rule-generation.ts`。每批合并前跑全量 core 测试。
3. 合并 P5 的两条路径：`products.list` 只走统一解析结果。
4. `schemas/site.schema.json` 增加 `sku_grouping.mode`（枚举 `auto|rule|off`）。
5. 新增合成夹具（`fixtures/`，不得含真实数据）：① 带 `item_group_id`、无父行；② 带 `item_group_id` 且有同名父行；③ 带 `parent_sku`（Shopify / Woo 风格）；④ Magento 风格，子商品链接到同一配置商品页；⑤ 同站多种命名混用；⑥ 无任何结构信息、只有规则。

**PR-C `[C]` Desktop**（`packages/desktop/`）：`ipc/sku.ts` 接通 `previewFamilies`、`suggestRule`；更新 `handler-completeness.test.ts`；确认 `pnpm --filter @siteindex/desktop test` 通过。

**PR-D `[D]` UI**（`ProjectSettingsConfigPage.tsx`、`project-settings-config/**`、`products/sku-grouping-drawer.tsx`、`mock/sku.ts` 等）：按 §4.2 重做卡片与抽屉；mock 提供各依据与未归组样例；`ProjectSettingsPage.test.tsx` 覆盖模式切换、规则助手、旧配置的显示与提示、保存只提交被修改的字段（`dirty_paths` + `revision`，沿用 v0.8.2 保存可靠性规范，多行/文本草稿保留原始内容）。

**PR-docs `[docs]`**：`docs/DATA_SPEC.md`、`docs/DESIGN.md`、`packages/core/src/readme.ts` 的数据指南、`templates/`、`skills/siteindex-data/SKILL.md` 中关于父子 SKU 的说明同步；通过 `pnpm check:docs`。

## 6. 兼容与风险

| 风险 | 控制 |
|---|---|
| 误将新建项目的 `auto` 默认值应用于未配置的旧项目 | 按 §4.1 区分新建与读取。EDM、产品、库存各加回归用例，`v0104-edm-trustworthiness` 等既有测试必须全绿，发布说明单独写明 |
| 旧项目行为被改 | `enabled: true` + 规则 → 仍为 `rule`，输出与现在**逐字节一致**；以 `fixtures/expected/` 与现有分组测试为准，不得改黄金文件 |
| E3「同页多 SKU」误判（例如不同商品共用落地页） | E3 只在没有 E1/E2 时启用；预览里单独统计并可点开样例；允许用户切到 `rule` 或 `off` |
| 性能 | 1 万 SKU 的解析 < 1 秒，加基准测试；解析结果在一次查询内只算一遍 |
| 回归面大 | 迁移调用方分两批、每批独立合并；先上线解析器与封装，再迁移 |

## 7. 验收标准

1. `fixtures` 的 6 类合成夹具，在 `auto` 模式下父子关系全部正确，预览依据分布与期望一致。
2. 旧配置（`enabled` + 规则）输出与 v1.1.0 逐字节一致；全部既有 core / desktop / ui 测试通过，黄金文件无改动。
3. 规则助手：测试表全部通过；示例对代回规则必得原父 SKU。
4. 界面：自动模式下无任何必填项；未归组样例可见且带原因；旧配置显示正常并出现迁移提示；4 视口 `pnpm --filter @siteindex/ui ui:check` 全部通过，无新增样式 / 间距违例。
5. 同一份 SKU 数据，产品页、库存页、EDM 家族、媒体、待办得到相同的父子划分（一个跨模块一致性测试）。
6. `pnpm check:docs`、`node packages/desktop/scripts/security-scan.mjs` 通过；仓库内无真实数据。

## 8. 默认模式与待确认事项

1. **默认模式已确定。** 仅新建项目默认自动识别，既有项目按 §4.1 保持原行为。
2. **是否需要「手动指定某个父子关系」？** 方案默认：本轮不做，放 backlog；若你有大量命名毫无规律、结构信息又缺失的项目，建议在本方案落地后追加。

## 9. 给执行者的注意事项（上一版的教训）

- 开工前 `git pull --rebase origin main`；每个 PR 基于最新 `main`，标题前缀 `[contract]` / `[A]` / `[C]` / `[D]` / `[docs]`；不要直接 push `main`，不要合并自己的 PR。
- 新增 IPC 方法时，务必同步：`ipc-methods.ts`、`packages/shared/test/ipc-methods.test.ts`、desktop 的 `handler-completeness.test.ts` 与 preload。
- **完整 `ui:check` 要单独跑**：不要与单测并行，也不要在 Vite 首次预构建期间跑（并发会导致路由加载超时，出现与改动无关的假失败）。
- CI 上偶发 `Test timed out in 5000ms`，且每次超时的用例不同时，先重跑失败 job，不要为此改产品代码。
- Windows PowerShell 5.1：不要用 `&&`；`gh` 的 `--jq` 含反斜杠时改用 `ConvertFrom-Json`；多行正文用 here-string 管道给 `--body-file -`。
- 不放宽任何检查阈值，不新增样式例外；未经确认不改共享组件之外的页面。
