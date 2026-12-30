# SiteIndex v1.8.0 · 父子 SKU 识别模板、保存即同步与列宽优化计划

日期：2026-12-30  
适用版本：`v1.8.0`

## 1. 背景与目标

针对实际电商项目父子 SKU 识别与产品页联动的三类痛点：
1. **设置页修改示例或规则后产品页未更新（重跑每日同步亦不生效）**：
   - 默认自动模式下补充规则未启用，填写示例仅做单条字面绑定，不会推广到同规律 SKU；
   - Core 自动识别中 `parent_sku` 先于手动 `examples` 执行且 `examples` 区分大小写，导致部分手动覆盖被静默忽略；
   - `projects.updateConfig` 保存 `sku_grouping` 后未即时执行 `buildViews` 更新磁盘视图文件；前端产品页/EDM 页查询键未硬绑定 `config_revision`。
2. **两大主流站点 SKU 编码规律缺少一键确定性模板**：
   - **固定字母结尾父 SKU（如 `CP` 结尾）**：父 SKU 以 `CP` 结尾（如 `DEMO1223CP`、`DEMO102CP`），子 SKU 后缀可为 `01`、`02`、`01L`、`02M`、`2S01` 等多种字母数字组合；旧版内置正则漏掉了 `2S01` 形态与单变体纯数字后缀，且 `safeCommonSkuStem` 在 `...CP01L`/`...CP01M` 或 `...CP2S01`/`...CP2S02` 上会误截出 `...CP01` / `...CP2S`。
   - **父无连字符 + 子加 `-变体`（如 `PROD1001` / `PROD1001-Red`）**：旧版 `separator: "-"` 使用 `lastIndexOf("-")` 且硬编码 `parentSource = "derived"`，当父 SKU 本身同时存在于 Feed 中时会误判为「父 SKU 同名跳过」，多段后缀 `-Dark-Red` 也会拆错位置。
3. **产品页与抽屉/EDM 表 `SKU` 列宽偏窄**：14–18 位长母子 SKU 易被截断为省略号。

## 2. 工作流分工与改动范围

### 2.1 `[A]` Core（`packages/core/`）
- **`packages/core/src/inventory/sku-families.ts` & `sku-family-title.ts`**：
  1. **手动特例最高优先级 + 忽略大小写对齐**：在 `auto` 与 `rule` 模式下均优先应用 `config.examples`（`manual`），覆盖错误的 Feed `parent_sku` / `item_group` / `same_page`；对 `child` 与已知 `parent` 做大小写不敏感匹配并归一化为在售目录标准大小写。
  2. **内置 `CP` 锚点规则升级**：`configurableChild` 扩展支持 `^([A-Za-z]{2,8}\d{2,6}CP)[-_]?([A-Za-z0-9]{1,12})$`（排除后缀自身以 `CP` 结尾的情况），覆盖 `01`、`02`、`01L`、`02M`、`2S01`、`12S01`、`-01` 等全部变体后缀，且单在售子变体也可直接还原 `...CP` 父项；`safeCommonSkuStem` 在全体成员共享 `<型号+CP>` 前缀时强制回退至该 `...CP` 锚点。
  3. **自动模式下高置信度锚点补充规则**：当 `mode === "auto"` 且启用补充规则（如固定字母结尾锚点 `^(.+CP)...` 或首连字符 `^([^-]+)-(.+)$`）时，固定结尾锚点（如 `CP`）允许单变体归组；首连字符规则使用 `parent_source: "auto"`，当真实父项存在于目录时合并、不存在时按≥2同族子项聚合。
  4. **修复 `suggestSkuGroupingRule` 过度拟合**：首连字符 + 变体示例（如 `PROD1001` → `PROD1001-Red`）泛化为 `^([^-]+)-[A-Za-z0-9][A-Za-z0-9_-]*$`（不再锁死 3 个字母）；固定字母结尾示例（如 `...CP`）泛化为弹性字母数字变体后缀。
- **`packages/core/src/service/index.ts`**：
  - `projects.updateConfig` 在写入 `site.json` 后，若本次变更涉及 `sku_grouping` 且项目存在商品目录文件（`PATHS.skus`），在项目锁内立即重建视图（或无锁复用内部视图构建写入 `views/products.jsonl` 与 `views/sku_stock.jsonl`）并 `invalidate(projectPath)`，确保磁盘视图与内存快照同步刷新。

### 2.2 `[D]` UI 项目页（`packages/ui/src/pages/` & `packages/ui/src/mock/`）
- **`SkuGroupingEditor`（`project-settings-config/sku-grouping-editor.tsx` & `sku-grouping-presets.ts`）**：
  1. 顶部提供直观的 **编码规则快捷模板**：
     - **自动结构 + 父 SKU 固定结尾（如 `CP`）**：支持编辑结尾字母（默认 `CP`），自动设置 `use_fallback_rule: true` 与 `parent_source: "auto"`；
     - **自动结构 + 首连字符 `-` 变体（如 `PROD1001` / `PROD1001-Red`）**：生成 `^([^-]+)-(.+)$`（`parent_source: "auto"`, `case_insensitive: true`），兼容父项同时在售与多段连字符后缀；
     - **仅自动结构识别 / 高级自定义规则**。
  2. 将手动映射区明确为 **「手动指定父子映射（最高优先级特例）」**；在 `auto` 模式下点击「自动生成规则」时自动开启 `use_fallback_rule: true`。
  3. 卡片头部新增未保存状态提示与就地 **「保存并应用到产品页」** 主按钮（调用项目设置保存逻辑），保存成功后提供一键「前往产品页查看」入口。
- **`ProductsPage.tsx`、`EdmPage.tsx`、`products/sku-grouping-drawer.tsx` 及 `mock/{products,inventory}.ts`**：
  1. `ProductsPage` 与 `EdmPage` 的商品/库存查询键纳入 `config_revision`（及 `sku_grouping` 序列化签名），确保规则或特例保存后切回页面 100% 重新拉取最新归组结果；
  2. 当 `sku_grouping` 从未启用变为启用并保存时，自动将 `writeParentSkuPreference(id, true)` 设为聚合父 SKU 视角；
  3. `SkuGroupingRuleDrawer` 展示当前命中的快捷规则模板名称；同步升级 `mock/products.ts` 与 `mock/inventory.ts` 使其动态响应 `sku_grouping`（含 `examples` 与 `rule`）修改；
  4. **加宽 `SKU` 列**：
     - `ProductsPage` 主表 `SKU` 列：`width: 196, minWidth: 160`（`产品名称` 初始基准宽微调为 `246, minWidth: 210, grow: 2` 以保持 1280 视口平衡）；
     - `ProductsPage` 抽屉变体表 `SKU` 列：`width: 168, minWidth: 144`；
     - `EdmPage` 主表 `SKU` 列：`width: 176, minWidth: 148`。

### 2.3 `[C]` 桌面发版（`v1.8.0`）
- 同步升级 CLI 与 Desktop 版本号至 `1.8.0`，全量 Windows CI 通过后打标 `v1.8.0` 并发布 `SiteIndex-Setup-1.8.0.exe`。

## 3. 验收红线
- `fixtures/expected/` 黄金文件逐字节不变；
- 公开仓库严禁出现任何真实客户域名、品牌名或真实业务 SKU（测试与文案统一使用 `DEMO1223CP` / `PROD1001` 等合成编码）；
- `pnpm check:docs`、`d-notification-coverage.test.ts`、4 视口 `ui:check` 与 Windows CI 全部通过。
