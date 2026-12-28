# SiteIndex v1.3.0 · 父子 SKU 标题共同识别、多组示例持久化与产品页家族体验优化方案

> 日期：2026-12-28
> 版本目标：`v1.3.0`（Windows 桌面端与 CLI / MCP）
> 范围：仅聚焦父子 SKU 识别准确率（多命名体系 + 标题前缀共同匹配 + 多组示例手动兜底）及项目设置页 / 产品管理页父子家族业务逻辑与交互体验闭环。

---

## 1. 现状问题与根因调研

在 `v1.2.0` 上线四级结构识别与初版示例规则助手后，针对多批次商品命名不统一、缺少结构化变体字段的站点，仍存在以下核心痛点：

1. **示例规则助手最多只支持 2 组示例，且刷新/离开页面即丢失（未持久化）**：
   - 真实电商目录往往跨多个时期上新，同时存在 2～5 种不同 SKU 命名规则（例如 `DEMO001CP` → `DEMO001CP01B`、`HB-100` → `HB-100-RED`、`10025` → `10025-2PK`），甚至包含少量不规则遗留 SKU（如促销装或改款子 SKU 不以父 SKU 为前缀）。
   - `v1.2.0` 前端仅允许添加 1～2 组临时示例，且未写入 `site.json`；同时 `suggestSkuGroupingRule` 在多组示例父项尾部特征不一致时会将公共尾锚点退化为空串，遇到无前缀规律的手动特例则直接报错拒绝。
2. **缺少「商品标题前半段 + SKU/变体特征」共同识别能力**：
   - 许多无 `item_group_id`、各变体使用独立落地页 URL 的站点，同一家族子 SKU 的商品标题前半段完全一致（如 `Solar Metal Bird Feeder - Red` / `Solar Metal Bird Feeder - Green`，或 `Deluxe Platform Feeder Blue` / `Deluxe Platform Feeder Green`）。
   - 若仅靠标题前半段容易误合并同品牌同品类的独立单品；必须提供可开关的**「结合商品标题前缀共同识别」**选项，将标题主干一致性与 SKU 前缀亲和度 / 显式变体后缀及属性共同校验。
3. **分组预览截断且不可检索，手动补齐未归组 SKU 效率低**：
   - Core 预览仅截断返回前 20 条、前端仅展示前 6 组，当站点存在数十上百个未归组 SKU 时，运营无法在预览中搜索目标 SKU、按识别依据筛选核验，也无法从多条未归组 SKU 快速批量加入示例配置。
4. **产品管理页父子家族业务逻辑与层级感知断层**：
   - **虚拟父行标题带子变体后缀**：当虚拟父项聚合不同 URL/标题的子变体时，`parentProductRow` 直接取首个子 SKU 的完整标题（如 `Solar Metal Bird Feeder - Blue`），未提炼公共主标题 `Solar Metal Bird Feeder`。
   - **跨 Handle 家族详情抽屉指标不一致**：当同一父家族下的子 SKU 拥有不同 `handle` 时，点击父行打开产品详情抽屉，`products.get(id, handle)` 的 `product` 摘要仍只反映单个 `handle`（如显示 `变体 1` 而非家族真实变体总数与价格区间）。
   - **父/子/单品视觉层级与筛选缺失**：产品管理表在「仅父 SKU」下难以一眼区分聚合父商品与独立单品，在「显示子 SKU」下未直观标出所属父 SKU，且缺少按分组状态（聚合父商品 / 已归组子 SKU / 未归组单品）快速筛选核查的能力。

---

## 2. 核心技术方案

### 2.1 配置契约扩展（向后兼容，`packages/shared/` & `schemas/site.schema.json`）

在 `SkuGroupingConfig` 中新增两个可选字段，保持既有 `site.json` 零迁移成本、黄金测试零字节变化：

- `use_title_prefix?: boolean`：是否启用「商品标题前半段 + SKU/变体特征」共同识别（新建项目与点击「切换为自动识别」默认设为 `true`；既有配置缺省视为 `false`，不静默改写旧项目行为）。
- `examples?: SkuRuleExample[]`：持久化的多组父子示例列表（无 2 组上限，支持多组与单行多子 SKU 展开保存，上限 500 条）。
  - **双重作用**：
    1. **显式绑定兜底（`reason: "manual"`）**：`mode !== "off"` 时，`examples` 中每一对合法 `{ parent, child }` 直接作为高优先级子→父显式归组生效，即使子 SKU 完全不遵循前缀或正则规律，也可通过添加示例 100% 准确归入目标父 SKU。
    2. **多命名体系规则合成（`suggestSkuGroupingRule`）**：点击「自动生成规则」时，自动提取所有满足前缀派生关系的示例对，按「父项尾部特征 + 后缀段形态」分簇生成多分支正则 `^(?:(父锚点1)后缀1|(父锚点2)后缀2|...)$`，同时保留非前缀特例通过 `examples` 直接绑定，不再因混入特例而整批失败。

扩展识别依据枚举 `SkuFamilyReason`：
`"parent_sku" | "manual" | "item_group" | "same_page" | "title_prefix" | "rule"`。

### 2.2 六级确定性家族解析流水线（`packages/core/src/inventory/sku-families.ts`）

仅处理 `status === "active"` 的在售 SKU；每个子 SKU 归入首个命中的层级，后续层级不覆盖已确定的归属：

| 优先级 | 识别依据 `reason` | 生效条件 | 判定与父键规则 |
|---|---|---|---|
| E1 | `parent_sku`（父 SKU 字段） | `auto` / `legacy_off` | 记录显式携带非空且不同于自身的 `parent_sku` |
| E2 | `manual`（示例指定） | `auto` / `rule` 且配置了 `examples` | 用户在 `sku_grouping.examples` 中配置的 `{ parent, child }` 显式绑定，优先保障人工修正 100% 命中 |
| E3 | `item_group`（Feed 变体组） | `auto` | Feed `item_group_id`（`product_id`）至少聚合 2 个未归组 SKU，或命中同名在售真实父 SKU |
| E4 | `same_page`（同商品页） | `auto` | `productPageUrlKey(url)` 标准化商品页相同的 ≥ 2 个未归组 SKU |
| E5 | `title_prefix`（标题前缀） | `use_title_prefix === true`（`auto` 在补充规则前执行；`rule` 在命名规则后对剩余未归组 SKU 补充执行） | **共同匹配门禁**（见 §2.3）：标题主干一致 +（公共 SKU 前缀亲和度 **或** 显式分隔变体后缀与同分类/变体属性佐证） |
| E6 | `rule`（命名规则） | `rule` 模式，或 `auto` 且 `use_fallback_rule === true` | `deriveParentSku` 支持多分支正则首个非空捕获组（`match.slice(1).find(Boolean)`），与旧单捕获组完全兼容 |

### 2.3 标题前缀「共同匹配」算法与防误并护栏

为避免把同品牌/同系列名称开头的不同独立单品（如 `Brand Metal Feeder Classic` 与 `Brand Metal Feeder Pro`）误并为父子变体，`title_prefix` 必须同时满足**标题主干提取**与**联合佐证条件**：

1. **标题主干提取**：
   - **显式分隔主干**：识别标题末尾括号 `(...)` / `[...]` / `（...）` 或分隔符 ` - `、` – `、` — `、` | `、` / `、` : `、`, ` 之前的商品主标题（主干长度 ≥ 6 字符且英文 ≥ 2 词或中文 ≥ 4 字，占原题长度 ≥ 55%，后缀 ≤ 36 字符且 ≤ 5 词），同时允许无后缀的同名主标题在售 SKU 作为真实父项归入同簇；
   - **无分隔词级公共前缀**：对仍未命中的 SKU，按词边界提取 ≥ 3 个词（或中文 ≥ 6 字）、长度 ≥ 12 字符且覆盖各成员标题长度 ≥ 65% 的公共前缀（剩余尾部词 ≤ 3 个）。
2. **共同匹配护栏（至少满足其一才成组）**：
   - **护栏 A（SKU 前缀亲和）**：簇内子 SKU 拥有长度 ≥ 3 字符（去除末尾 `-_./ ` 后）且占最短 SKU 长度 ≥ 50% 的公共 SKU 前缀（例如 `DEMO205BL` 与 `DEMO205GR` 公共前缀 `DEMO205` 占 77% 通过；而 `DEMO101` 与 `DEMO308` 公共前缀仅 `DEMO` 无法达到区分度或数字模型完全不同则拦截）；
   - **护栏 B（显式分隔变体特征 + 同分类佐证）**：来自显式分隔主干（主干英文 ≥ 3 词或中文 ≥ 6 字）、同一商品分类，且各成员具备不同的 `variant_title`、`attributes`（颜色/尺码/材质/款式）或标准变体描述词（颜色、尺码、包装数量如 `2 Pack`、规格容量尺寸如 `16 oz` / `76 Inch`），同时 SKU 具备同源前缀家族。
3. **父键选择**：优先簇内真实父 SKU → 其次未与其他外部在售单品冲突的公共 SKU 前缀（≥ 3 字符且 ≥ 50%）→ 回退首个成员 `handle` / `product_id`。

### 2.4 多命名体系规则合成（`suggestSkuGroupingRule` + 多分支捕获）

1. `sku-grouping.ts` 中 `deriveParentSku` 对 `regex` 提取 `match?.slice(1).find((group) => Boolean(group?.trim()))`，天然兼容单捕获组 `^(.+)-[A-Z]+$` 与多分支捕获组 `^(?:(.+CP)\d{2}[A-Za-z]|([A-Za-z]+-\d+)-[A-Za-z]{2,5})$`。
2. `suggestSkuGroupingRule(records, examples)`：
   - 支持任意组数（1～500 组），校验非空、`parent !== child`、同一 `child` 不得指向不同 `parent`；
   - 将示例拆分为「前缀可派生对」与「非前缀手动特例对」：
     - 若全部为非前缀特例对：返回 `ok: true, manual_only: true`，提示保存后直接按示例显式归组，不覆盖现有通用规则；
     - 对前缀可派生对：按「父项尾部形态（字母尾缀 / 分隔符 / 数字型）+ 子后缀段结构」聚类，每个簇独立保留最优父锚点，再拼接为单条联合正则（单簇保持简洁单捕获正则，多簇生成 `^(?:分支1|分支2|...)$`），确保所有前缀示例 100% 精确还原父 SKU 且全库冲突最小。

### 2.5 设置页与产品管理页业务逻辑及交互优化

1. **项目设置 → 内容处理 → 父子 SKU（`SkuGroupingEditor`）**：
   - **识别方式与协同开关**：
     - 单选组：`自动识别（推荐）` / `按 SKU 规则` / `不分组`（严禁新增第三层 `tablist`）。
     - `自动识别` 下提供两个清晰勾选项：`结合商品标题前缀共同识别`（`use_title_prefix`）与 `启用补充命名规则`（`use_fallback_rule`）；`按 SKU 规则` 下同样可勾选 `结合商品标题前缀补充识别`。
   - **可检索、可按依据筛选的实时分组预览**：
     - Core 预览返回上限提升至 200 组家族（附干净父标题 `title`）与 200 条未归组 SKU（附智能推荐父项 `suggested_parent`）。
     - 预览区支持点击识别依据筛选胶囊（全部 / 父 SKU 字段 / 示例指定 / Feed 变体组 / 同商品页 / 标题前缀 / 命名规则）、支持按 SKU 或商品标题实时搜索，并支持「展开更多」查看超出首屏的分组。
     - 未归组列表支持搜索与原因筛选，每行提供「加入示例」按钮（若检测到 `suggested_parent` 自动预填父 SKU，若已有同父项空位或列表则智能追加）。
   - **多组持久化父子示例工作台（无 2 组限制）**：
     - 在 `自动识别` 与 `按 SKU 规则` 下均展示「父子示例与手动归组」区域，与 `config.examples` 双向同步并随配置保存落盘（带回读一致性校验）。
     - 支持无限点击「+ 添加示例」、单行子 SKU 支持逗号/空格分隔快速填入多个子 SKU 自动拆行、支持「批量粘贴」（每行 `父SKU 子SKU` 或 `父SKU,子SKU1,子SKU2` 一键导入）、逐行删除与清空。
     - 编辑示例后上方实时预览立即体现 `示例指定` 归组结果；点击「自动生成规则」可一键合成覆盖多命名系列的通用规则（自动模式下自动勾选 `启用补充命名规则`）。
2. **产品管理页（`ProductsPage`、`parent-view.ts`、`service/index.ts`、`SkuGroupingRuleDrawer`）**：
   - **虚拟父行主标题提炼**：`parentProductRow` 在无真实父 SKU 记录时，自动从子变体标题提炼干净的公共主标题（剥离末尾 `- Red` / `(2 Pack)` 等变体尾缀），消除父商品行显示单个子变体颜色名的问题（仅作用于查询聚合层，不改写 `views/products.jsonl` 黄金产物）。
   - **跨 Handle 父家族详情抽屉对齐**：`products.get` 在聚合跨 `handle` 父家族时同步汇总家族级 `variant_count`、`skus`、`price_min` / `price_max` 与 `tags`；`ProductsPage` 详情抽屉概况区准确展示父商品标题、完整变体数量与全部子变体库存明细。
   - **父/子层级标识与分组状态筛选**：
     - 「仅父 SKU」视角下，聚合父商品名称旁展示紧凑变体数标记（如 `3 变体`），与独立单品清晰区分；
     - 「显示子 SKU」视角下，已归组子 SKU 展示紧凑所属父项标识（`父: DEMO001CP`）；
     - 工具栏新增「分组状态」筛选（`全部分组` / `聚合父商品` / `已归组子 SKU` / `未归组单品`，在窄视口自动收入「更多筛选」，保持四视口零溢出、零纵向跳动）。
   - **产品页只读预览抽屉（`SkuGroupingRuleDrawer`）**：严格遵守 `DR1–DR8`，同步展示标题共同识别开关状态、已配置示例组数、六类识别依据统计与家族主标题。

---

## 3. 工作流拆分与门禁计划（Codex CLI 执行 + Lead 验收）

| 顺序 | PR / 分支 | 工作流与目录边界 | 核心交付物 |
|---|---|---|---|
| 1 | `PR-0 [contract]` `contract/v130-sku-family` | `packages/shared/` | `SkuFamilyReason`（新增 `manual`、`title_prefix`）、`SkuGroupingConfig`（`use_title_prefix`、`examples`）、`ProductFilters.family_role`、预览 `title`/`suggested_parent` 与契约单测 |
| 2 | `PR-A [A]` `a/v130-sku-title-examples` | `packages/core/`、`schemas/`、`fixtures/` | 六级家族解析、标题前缀共同匹配、多分支规则合成、虚拟父行标题提炼、跨 handle `products.get` 聚合、`site.schema.json` 及 `v130` 专项单测 |
| 3 | `PR-D [D]` `d/v130-sku-family-ux` | `packages/ui/` | 多组示例持久化与批量导入、标题识别开关、可搜索/筛选分组预览、产品页父子层级标签与分组状态筛选、抽屉与 Mock 同步、完整四视口 108 项 `ui:check` |
| 4 | `PR-docs [docs]` `docs/v130-sku-family-docs` | `docs/`、`skills/` | 同步 `docs/DATA_SPEC.md`、`docs/DESIGN.md`、`skills/siteindex-data/SKILL.md` 并通过 `pnpm check:docs` |
| 5 | `Release v1.3.0` `chore/v130-release` | `packages/desktop/`、`packages/cli/` | 版本号统一升至 `1.3.0`，`main` Windows CI 通过后打标 `v1.3.0`，构建校验 `SiteIndex-Setup-1.3.0.exe` 并正式发布 |

### 验收 Gate
- **G1 黄金兼容**：`fixtures/expected/` 与 `fixtures/scenarios-v070/` 零字节变更；`v1.2.0` 既有单测 100% 兼容通过。
- **G2 识别准确率与性能**：覆盖多套不同 SKU 前缀+后缀联合合成、无前缀特例手动绑定、标题前缀共同匹配（正向聚合 + 同品牌独立单品防误并护栏）、10,000 在售 SKU 解析 `< 1000ms`。
- **G3 配置持久化可靠性**：修改 `use_title_prefix` 与多组 `examples`（含清空 `clear: ["sku_grouping.examples"]`）落盘回读逐字段一致，不污染其他配置分区。
- **G4 UI 全视口门禁**：27 路由 × 4 视口 = 108 项 `pnpm --filter @siteindex/ui ui:check` 零失败、零新增样式违规、无第三层 `tablist`、抽屉符合 `DR1–DR8`。
- **G5 安装包与发版**：Windows CI 全绿，`SiteIndex-Setup-1.3.0.exe`、`.blockmap`、`latest.yml` 校验通过并发布为 Latest Release。
