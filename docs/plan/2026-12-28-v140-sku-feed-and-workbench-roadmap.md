# SiteIndex v1.4.0 · 父子 SKU 防误并加固、Feed 子变体深度提取、页面发现分流与双栏设置工作台方案

> 日期：2026-12-28
> 版本目标：`v1.4.0`（Windows 桌面端与 CLI / MCP）
> 范围：彻底根治跨型号父品误合并、点击自动生成规则误伤已识别 SKU、Feed 子变体结构信号漏提取、页面发现单品混入未归组噪声及父子 SKU 设置区难用五大问题。

---

## 1. 五大实际问题与代码级根因诊断

1. **跨型号商品被错误合成为虚假父项（如 `DMBF125CP` 与 `DMBF176CP` 被归为 `DMBF1`）**：
   - **根因 A（切断连续数字型号）**：原公共前缀按逐字符截断，`DMBF125CP` 与 `DMBF176CP` 的逐字符前缀为 `DMBF1`（5/9 = 55.6% ≥ 50%），把三位型号数字 `125` 与 `176` 从中间强行劈开（`1|25CP` vs `1|76CP`），造出根本不存在的 `DMBF1`。同时对真实子变体 `DMBF125CP01B` 与 `DMBF125CP02G`，逐字符前缀反而会多留末尾 `0`（`DMBF125CP0`）。
   - **根因 B（无分隔标题未强制校验尾部变体词 + 页面发现父品混入）**：无显式分隔符的标题前缀匹配仅凭前导词相同与 50% 字符前缀就放行，未校验尾部差异词是否属于颜色/尺码/包装/规格等变体特征，也未拦阻两侧后缀同以配置型父品标记 `CP` 结尾的独立主款。
2. **点击「自动生成规则」反而破坏原本已识别适配好的 SKU**：
   - **根因 A（整条覆盖旧规则）**：用户在已有工作规则基础上补充少量未匹配示例并点击「自动生成规则」时，直接用仅针对新示例生成的正则整条替换了原 `rule`，导致原规则已适配的系列失效。
   - **根因 B（自动模式补充规则把独立单品误拆为 1 子虚拟父组 + UI 诱导误触）**：`auto` 模式下 `use_fallback_rule` 允许宽泛正则对无兄弟变体、且推导父项不在目录中的独立单品生成「1 个子 SKU 的虚拟父项」；且 UI 把「自动生成规则」按钮直接放在手动归组输入框正下方，用户在仅需手动绑定特例时极易误点触发全局正则覆盖。
3. **Feed 本身包含的子 SKU 归组信号未被充分提取（调研结论：高度可行）**：
   - 核查 `packages/core/src/crawl/gmc-feed.ts`、`url-identity.ts` 与 `sku-families.ts` 发现四处高价值可提取信号：
     1. **单在售变体 `item_group_id` 被丢弃**：当某款可配置商品当前仅 1 个颜色在售进入 Feed（携带 `<g:item_group_id>DMBF125CP</g:item_group_id>`，即 `product_id !== sku`），或原页面发现父项已被 `daily` 标记为 `superseded_by_feed` 时，原 `item_group` 因要求 `members.length >= 2 || active.has(parent)` 直接丢弃了该父子关系；
     2. **Feed 扩展父级字段与 `<g:canonical_link>` 未解析**：`gmc-feed.ts` 未解析 `<parent_sku>` / `<configurable_sku>` / `<group_id>` / `<parent_id>`、未利用 GMC 标准 `<g:canonical_link>`（多独立落地页子变体指向同一父 canonical URL）及 Shopify `shopify_<国家>_<product_id>_<variant_id>` 复合 ID；
     3. **同商品页变体 URL 参数剥离不全**：`url-identity.ts` 缺少对 `variation_id`、`oid`、`child_id`、`simple_id`、`super_attribute*`、`selected_*` 等平台变体参数的归一化剥离；
     4. **Feed 内可配置子码（`<型号>CP<变体尾码>`）与页面父品自动挂接**：当目录中存在页面发现父项 `DMBF125CP` 或 Feed 存在同系列 `*CP01B` / `*CP02G` 子 SKU，以及同分类携带 Feed `<g:color>`/`<g:size>` 属性且共享完整词界 SKU 主干的变体，可直接通过 Feed 结构归组，同时绝不把无尾码的 `DMBF125CP`、`DMBF176CP` 当作子 SKU。
4. **页面发现的 SKU（`source === "page"`）混入「未归组」造成干扰**：
   - `weekly` 从站点页面补充发现的商品（`source: "page"`）本身只能提取页面级主 SKU、无法抓取子变体。此前将其混入变体识别池与 `unmatched` 计数，既虚增了未归组数量，又诱发误匹配。应将其独立分流展示为 **「页面发现产品，暂不处理」**（仅允许作为 Feed 子 SKU 的父项或显式手动指定目标，不再作为子项参与自动规则或计入 Feed 未归组）。
5. **父子 SKU 设置区域垂直堆叠冗长、标签重复、操作路径难用**：
   - 单列上下堆叠导致改配置与看结果需反复滚动；每行重复渲染「第 N 组父/子 SKU 示例」标签；未归组与冲突藏在多层 `<details>` 折叠块内；手动指定归组与正则生成混杂。需重构为清晰的**左配置 / 右实时结果双栏工作台**。

---

## 2. 技术方案设计

### 2.1 共享契约纯加法扩展（`packages/shared/`）

- `SkuUnmatchedKind = SkuUnmatchedReason | "page_discovered"`；
- `SkuGroupingPreview` 新增可选字段：
  - `page_discovered?: number`（页面发现且无子变体的商品数，不计入 `unmatched` Feed 未归组数）；
  - `page_discovered_samples?: { sku: string; title?: string }[]`（最多 200 条页面发现暂不处理清单）；
  - `unmatched_samples` 元素新增可选 `kind?: SkuUnmatchedKind`、`source?: "feed" | "page"`；
- 新增 `SkuRuleSuggestionOptions`（`mode?: SkuGroupingMode`、`existing_rule?: SkuGroupingRule`、`use_title_prefix?: boolean`），`sku.suggestRule(id, examples, options?)` 支持传入当前已有规则做分支增量合并保护，并在 `SkuRuleSuggestionResult` 返回 `preserved_existing_rule?: boolean`、`added_children?: number`。

### 2.2 核心层：词界安全前缀、Feed 深度变体识别、页面发现分流与增量规则保护（`packages/core/`）

1. **词界安全公共 SKU 主干 `safeCommonSkuStem` 与防误并三重护栏**：
   - **禁止劈开连续数字段**：若逐字符公共前缀以数字结尾，且任一成员紧随其后的字符仍是数字（如 `DMBF125CP` 与 `DMBF176CP` 在 `1` 后分别为 `2`、`7`；或 `DMBF125CP01B` 与 `DMBF125CP02G` 在 `0` 后分别为 `1`、`2`），自动回退整个被截断的数字段（前者退至 `DMBF`，后者精确退至真实父 SKU `DMBF125CP`！）。
   - **型号与父标记护栏 `isPlausibleVariantStem`**：
     - 公共主干去尾分隔符后长度须 ≥ 3 且 ≥ 最短子 SKU 长度的 50%；
     - 若主干仅为纯字母品牌/品类前缀（`^[A-Za-z]+$`，如 `DMBF`）而剩余部分以数字型号开头（`^\d`），一律拒绝合并；
     - 若两个及以上成员的剩余后缀均以可配置父品标记 `CP` 结尾（如 `25CP` vs `76CP`），一律拒绝合并。
   - **标题前缀严格变体词护栏**：显式分隔与无分隔共享前导词标题均强制要求 `variantEvidence` 为真（同分类，且具备互异的 `variant_title`、`attributes` 颜色/尺码/材质/款式，或所有成员的标题差异尾段均命中真实变体词如颜色、尺码、包装数量 `2 Pack`、容量尺寸 `16 oz` / `76 in`），彻底杜绝同产品线不同功能单品被标题误并。
2. **Feed 子变体深度提取（`gmc-feed.ts`、`url-identity.ts`、`sku-families.ts`、`service/index.ts`）**：
   - `gmc-feed.ts`：
     - 支持 `<parent_sku>` / `<configurable_sku>` / `<master_sku>` 写入 `parent_sku`（非空且不同于自身 `sku` 时），支持 `group_id` / `parent_id` / `parent_item_id` / `item_groupid` 映射为 `item_group_id`；
     - 当 `item_group_id` 缺失时，支持提取 Shopify `shopify_<country>_<productId>_<variantId>` 中的 `<productId>`，以及按共享 `<g:canonical_link>` 归一化 URL 自动建立 Feed 变体组（对不含这些标签的既有黄金 `day1..4.xml` 保持 100% 零字节变化）；
   - `service/index.ts`：`inspectFeeds` 字段覆盖率列表补充 `item_group_id`；
   - `url-identity.ts`：`productPageUrlKey` 补充剥离 `variation_id`、`child_id`、`simple_id`、`oid`、`v`、`sku`、`selected_*`、`super_attribute*`；
   - `sku-families.ts`（`auto` 模式 Feed 变体识别）：
     - `item_group` 支持单在售子变体识别：当 `row.product_id` 非空且不同于 `row.sku`，只要 `members.length >= 2`、或目录历史（含 `superseded_by_feed`）存在该 `product_id`、或 `row.sku` 以 `product_id` 为合法词界前缀（长度 ≥ 3），即归入该父项；
     - Feed 可配置子 SKU 结构识别：对未归组的 Feed 记录（`source !== "page"`），识别 `<型号前缀>CP<变体尾码>`（`^([A-Za-z]{2,8}\d{2,5}CP)(?:\d{1,3}[A-Za-z]{0,3}|[-_][A-Za-z0-9]{1,6})$`）当存在同名父记录或 ≥ 2 个同父子变体（或标准两位数字+颜色字母变体码 `\d{2}[A-Za-z]`）时归入 `<型号前缀>CP`，而无尾码的 `*CP` 本身绝不作为子项；同时对同分类均携带 Feed 变体属性（`color`/`size`/`material`/`pattern`）且共享合法 `safeCommonSkuStem` 与同源主标题的 ≥ 2 个 Feed SKU 自动归组。
3. **页面发现 SKU（`source === "page"`）独立分流**：
   - `source === "page"` 的在售记录除存在显式 `row.parent_sku`、被用户写入 `examples` 手动指定、或作为 Feed 子 SKU 的父项命中外，**不作为子 SKU 参与 `item_group`、`same_page`、`title_prefix` 和 `rule` 匹配**；
   - 未作为父项的 `source === "page"` 记录单独归入 `pageDiscovered`（预览 `page_discovered` 计数与 `page_discovered_samples` 列表，标记为「页面发现产品，暂不处理」），**不计入 `unmatched`（Feed 未归组）**，在产品管理页仍正常作为独立商品展示。
4. **安全规则合成与补充规则防误伤**：
   - `auto` 模式下 `use_fallback_rule` 过滤掉「推导出的虚拟父项不在目录中、且仅命中 1 个孤立子 SKU」的假分组，确保补充规则只聚合 ≥ 2 个同族变体或挂接已知父 SKU，绝不挟持独立单品（`mode: "rule"` 保持原行为向后兼容）；
   - `suggestSkuGroupingRule` 优先生成基于示例父项真实字符结构的紧锚定捕获（如 `([A-Za-z]{2,8}\d{2,5}CP)`、`([A-Za-z]{2,8}-\d{2,5})`），并且当传入 `options.existing_rule` 时自动保留不冲突的既有有效正则分支进行增量合并，不破坏已适配好的存量 SKU。

### 2.3 桌面端与界面层：双栏父子 SKU 工作台重构（`packages/desktop/` & `packages/ui/`）

1. **Desktop IPC（`packages/desktop/src/main/ipc/sku.ts`）**：透传 `sku.suggestRule` 可选第 3 参数 `options`。
2. **项目设置 → 内容处理 → 父子 SKU 双栏工作台（`SkuGroupingEditor`）**：
   - **宽屏左右双栏（≥ 1120px 双栏并排，窄屏自动单列堆叠，纯语义 token，零第三层 `tablist`）**：
     - **左栏（识别策略与手动归组）**：
       1. **识别方式与自动选项**：清晰展示 `自动识别（推荐）` / `按 SKU 规则` / `不分组`；`自动识别` 下说明内置 Feed 变体结构 + 同商品页识别，并提供 `结合商品标题前缀共同识别` 与 `启用补充命名规则` 开关；
       2. **手动指定归组（保存即生效）**：表头统一一行 `父 SKU` / `子 SKU（支持逗号分隔多个）`，去掉每行重复的文字标签，列表限高内部滚动，支持 `+ 添加一行`、`批量粘贴` 与一键清空；无需点击生成规则即可直接在右侧预览生效；
       3. **补充命名规则（按需展开）**：仅在勾选 `启用补充命名规则` 或处于 `按 SKU 规则` 模式时显示，提供「基于示例增量生成规则」（默认保护已有规则与已归组商品）、**「恢复上一条规则」**一键撤回按钮及折叠的「高级：自定义规则」。
     - **右栏（实时识别结果工作台）**：
       1. **四项核心统计卡**：`父商品`、`已归组子 SKU`、`Feed 未归组`、`页面发现（暂不处理）`；
       2. **结果视图胶囊切换（`aria-pressed` 按钮）+ 即时搜索框**：直接切换查看 `已归组家族`（含六类识别依据筛选胶囊）、`Feed 未归组`（每行一键「指定父 SKU」带入左栏并自动预填推荐父项）、`页面发现暂不处理`（统一标注 `页面发现产品，暂不处理`）及按需显示的 `冲突/同名跳过`，列表固定最大高度内部滚动，告别冗长折叠与全页上下奔波。
3. **产品管理抽屉同步（`SkuGroupingRuleDrawer`）**：遵循 `DR1–DR8`，同步展示 `页面发现（暂不处理）` 统计与说明列表。

---

## 3. 工作流拆分与验收 Gate

| 顺序 | PR / 分支 | 目录边界 | 交付内容 |
|---|---|---|---|
| 1 | `PR-0 [contract]` `contract/v140-sku-feed-workbench` | `packages/shared/` | `SkuUnmatchedKind`、`page_discovered` / `page_discovered_samples`、`SkuRuleSuggestionOptions` |
| 2 | `PR-A [A]` `a/v140-feed-safe-families` | `packages/core/` | 词界安全前缀防误并、Feed 深度变体提取、`source: "page"` 分流、增量规则合成保护与单测 |
| 3 | `PR-C [C]` `c/v140-sku-suggest-options` | `packages/desktop/` | `sku.suggestRule` 第 3 参数 `options` IPC 透传与单测 |
| 4 | `PR-D [D]` `d/v140-sku-workbench-ux` | `packages/ui/` | 父子 SKU 左右双栏工作台重构、页面发现暂不处理视图、一键撤回规则生成、抽屉与 Mock 同步、108 项 `ui:check` |
| 5 | `PR-docs [docs]` `docs/v140-sku-feed-docs` | `docs/`、`skills/` | 同步 `DATA_SPEC.md`、`DESIGN.md`、`SKILL.md` 并通过 `pnpm check:docs` |
| 6 | `Release v1.4.0` `chore/v140-release` | `packages/desktop/`、`packages/cli/` | 版本升级至 `1.4.0`、`main` Windows CI 验证、打标构建 `SiteIndex-Setup-1.4.0.exe` 并正式发版 |
