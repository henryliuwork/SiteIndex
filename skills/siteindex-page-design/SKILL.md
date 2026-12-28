---
name: siteindex-page-design
version: 1.2.0
description: 基于项目三平台设计规范（Token v2、品牌视觉手册、双视口截图与邮件安全样式）制作专题页、Banner 或初始化邮件模板视觉稿。
reads:
  - README.md
  - _site-index/workspace.json
  - DATA_ROOT/context-brief.md
  - DATA_ROOT/design/brand.md
  - DATA_ROOT/design/tokens.json
  - DATA_ROOT/design/screenshots/
  - DATA_ROOT/site/tech.json
  - DATA_ROOT/catalog/categories.json
  - DATA_ROOT/catalog/product_details.jsonl
  - DATA_ROOT/views/products.jsonl
writes: []
---

# siteindex-page-design

先读 `README.md` 与 `_site-index/workspace.json` 解析 `DATA_ROOT` 及工作区逻辑路径，遵循 `siteindex-data` 的数据格式与不编造规则。本 Skill 对接 Shopify、Magento、WooCommerce 三平台统一的 Token v2 设计规范，只输出待审视觉与代码副本，不改写 `DATA_ROOT/design/` 或其他索引数据。

## 读哪些数据与新鲜度检查

1. **品牌视觉与 Token v2 全量字段**：读取 `DATA_ROOT/design/brand.md` 与 `DATA_ROOT/design/tokens.json`：
   - `color.roles`：9 项语义色（`primary`、`secondary`、`text`、`text_muted`、`background`、`surface`、`border`、`sale`、`link`）的色值、提取来源与置信度；当某一语义角色为 `null` 时，参考 `color.palette` 高频调色板选取候选并在说明中提示用户确认；
   - `typography`：`font_families`（标题/正文/等宽字体栈）与 `scale`（`h1`–`h6`、`body`、`small`、`caption` 字号、行高与字重阶梯）；
   - `buttons`：`primary`、`secondary`、`outline` 三态按钮的背景、文字、边框、圆角、内边距及 `hover_background`；
   - `spacing`、`radius`、`shadow`、`assets`（`logo`、`favicon`）以及 `email_safe`（EDM 邮件安全回退字体栈与主按钮内联样式速查）。
2. **双视口页面截图**：对照 `DATA_ROOT/design/screenshots/` 下 `home`、`category`、`product` 三类页面的 `1440px`（桌面端）与 `390px`（移动端）双视口截图，把握站点既有版式密度、卡片留白与移动端折行节奏。
3. **新鲜度与页面覆盖提醒**：检查 `tokens.json` 的 `extracted_at` 与 `source_pages`；若提取时间超过 60 天，或 `source_pages` 覆盖少于 3 类页面（首页/分类页/产品页不全），先提醒用户设计规范可能过期或不完整，建议在 SiteIndex「设计」页点击「重新抓取设计规范」。
4. **真实商品、分类与政策背书**：页面涉及商品卡片或卖点对比时，从 `DATA_ROOT/views/products.jsonl` 与 `DATA_ROOT/catalog/product_details.jsonl` 读取在售商品的 `short_description`、`highlights`、`specs`、`faqs`、真实价格与图片 URL；涉及分类导览时读取 `DATA_ROOT/catalog/categories.json`；涉及免邮门槛、退换货、保修或客服信任徽章时读取 `DATA_ROOT/site/tech.json` 或 `DATA_ROOT/context-brief.md`。绝不从截图反推或编造 SKU、库存、价格、折扣与图片地址。

## 三类核心产出与设计边界

- **1. 专题落地页 / 分类活动页视觉与 HTML/CSS 原型**：CSS 自定义属性与 `tokens.json` 的语义色、字号阶梯、圆角及阴影严格对应；桌面（`1440px`）与移动（`390px`）响应式断点清晰；如需新增项目未定义的视觉 token，须在交付说明中列出理由并请用户确认。
- **2. Banner / 视觉组件规范稿**：按品牌语义色、排版层级与按钮样式输出活动横幅、信任条或卖点对比模块的多尺寸布局规范与可复用片段。
- **3. 按品牌规范初始化邮件基础模板草案**：当新项目的 `workspace.paths.edm.templates` 尚无现成邮件模板，且用户明确要求按品牌初始化基础邮件模板时，依据 `DATA_ROOT/design/tokens.json` 与 `DATA_ROOT/design/brand.md` 的 `email_safe` 规范（安全字体回退、表格单栏响应式容器、VML/内联主按钮样式、真实 `assets.logo`），生成以 `-draft.html` 结尾的邮件基础模板草案供人工审阅；审阅通过前不直接写入或覆盖 `workspace.paths.edm.templates` 中的正式模板，后续具体期数选品出稿交给 `siteindex-edm-build`。

## 输出位置与写哪些台账

- **写哪些台账**：无（`writes: []`）。设计产物不属于 SiteIndex 数据台账，禁止修改 `DATA_ROOT/design/` 或任何 `DATA_ROOT` 文件。
- **交付位置**：优先写入用户当次指定位置，其次 `README.md`「工作规则与偏好」约定的待审目录，否则使用 `workspace.paths.outputs` 或 `workspace.paths.brand.facts` / 对应板块下的待审副本路径；遇到同名文件冲突时立即停止并报告相对路径，不覆盖现行页面或原始品牌素材。
