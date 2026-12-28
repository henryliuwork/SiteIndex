---
name: siteindex-sku-media-enrich
version: 2.0.0
description: 统一维护商品标签、EDM 优先级与折扣档位，并通过 SiteIndex CLI 排查图片缺口/待转换与设置 SKU 手动首图。
reads:
  - README.md
  - DATA_ROOT/catalog/skus.jsonl
  - DATA_ROOT/catalog/product_details.jsonl
  - DATA_ROOT/ledgers/sku_tags.csv
  - DATA_ROOT/ledgers/sku_media.csv
  - DATA_ROOT/views/products.jsonl
writes:
  - DATA_ROOT/ledgers/sku_tags.csv
  - DATA_ROOT/ledgers/sku_media.csv
---

# siteindex-sku-media-enrich

先读当前项目 `README.md`，遵循 `siteindex-data` 解析 `DATA_ROOT` 与不编造规则。本 Skill（v2.0+）统一负责两类商品台账维护：**商品标签/EDM 优先级/折扣档位（`sku_tags.csv`）**，以及 **EDM 图片缺口（「待转换」）排查与 SKU 手动首图设置（`sku_media.csv`）**。

## 商品定位规则（两类操作共用）

1. 严格按 **用户明确给出的 SKU → 明确给出的 handle → 产品名称唯一匹配** 的顺序，在当前项目 `DATA_ROOT/catalog/skus.jsonl`、`DATA_ROOT/catalog/product_details.jsonl` 与 `DATA_ROOT/views/products.jsonl` 中定位目标商品。
2. 若一个名称或描述命中多个商品、在当前项目数据中匹配不到、或父子变体关系不明确，立即将该条列为「待确认」并停止写入该条，请用户确认具体 SKU，绝不猜测或用相似商品替代。

## 一、商品标签、优先级与折扣档位（`DATA_ROOT/ledgers/sku_tags.csv`）

- 按 SKU 合并维护以下字段：
  - `tags`：小写主题/场景标签，多值用分号 `;` 分隔；
  - `priority`：EDM 与选品优先级整数 `1`–`5`；
  - `exclude_edm`：`0` 或 `1`（是否排除出 EDM 自动推荐）；
  - `email_blurb`：邮件用简短卖点摘要（必须基于真实商品事实，不编造参数）；
  - `season`、`note`：季节标记与人工备注；
  - `discount_tier`：商品预设折扣百分比档位（仅记录档位标记，不改写原价）。
- 按产品级（handle / 父商品）打标签或设优先级时，可同步其全部 `active` 变体 SKU，同时完整保留未涉及列及其他既有值。
- 优先执行 `siteindex ledger upsert <project> sku_tags --rows <file|-> --json` 合并写入；CLI 不可用时严格按 DATA_SPEC 固定列顺序、UTF-8 无 BOM、LF 换行与主键 `sku` 升序原子合并。完成后向用户报告新增、更新、未匹配与待确认条目数。

## 二、EDM 图片缺口/「待转换」排查与手动首图设置（`DATA_ROOT/ledgers/sku_media.csv`）

### 1. 排查缺图与「待转换」源图
- 可先运行 `siteindex query <project> edm-media-gaps --stock in_stock --json`（或调用 stdio MCP `edm_media_gaps`）排查当前在售商品中缺失首图，或源图为 `.webp` 等非直接邮件兼容格式（界面标为「待转换」）的 SKU 清单，向用户汇报待处理 SKU 与原因。

### 2. 手动图片 URL 安全校验
- 手动首图 URL 必须由用户明确提供或从 SiteIndex「EDM」页面交接复制，且为有效的 `http` 或 `https` 直链（例如邮件平台 File Manager 托管直链或 CDN 上的合规 JPG/PNG 地址，不强制转存 WordPress）。
- **严禁接受临时或带凭据链接**：拒绝包含用户名或密码、Cookie、访问令牌（token）、签名（signature / X-Amz-* / X-Goog-*）或到期时间（expires）参数的临时链接；绝不根据商品标题、SKU 或文件名自行拼接或构造图片 URL。

### 3. 通过 CLI 写入与父子变体边界（严禁直接手改 CSV）
- 对每条已确认的记录通过 CLI 执行：
  ```bash
  siteindex edm set-image <项目路径> --sku <sku> --url <用户提供的链接> [--only-child]
  ```
- **父子分组扩展警告**：当传入的 `<sku>` 属于某个父子商品分组时，CLI 在不带 `--only-child` 的默认情况下会扩展写入该分组下的子 SKU！因此：
  - **仅修改单个子变体首图时，必须显式传入 `--only-child`**，绝不因用户选中某变体或父 SKU 就隐式覆盖同组其他子变体；
  - **用户明确要求为整个父子分组统一设置首图时**，必须先向用户列出将受影响的全部子 SKU 清单并取得确认后，再执行不带 `--only-child` 的命令。
- **严禁直接手改 `DATA_ROOT/ledgers/sku_media.csv`**：必须经过 `siteindex edm set-image` 写入，以确保完整保留 V2/V3 台账中的 `media_id`、`source_hash` 与 `image_source_preference` 并刷新关联查询。

### 4. 图片来源偏好与 WordPress 可选上传
- **来源偏好与 URL 分离**：`image_source_preference` 支持逐 SKU 选择 `feed` 或 `manual`。通过 CLI 设置有效手动 URL 会自动将该 SKU 的来源偏好切换为 `manual`，在 EDM 页与产品页优先展示；切回 `feed` 不会删除已保存的手动 URL，清空手动 URL 则恢复 `feed`；父 SKU 的图片或来源偏好不隐式传播给子 SKU。仅切换来源偏好时请在软件「EDM」页逐 SKU 操作，不直接手改台账。
- **WordPress 上传仅按需可选执行**：仅当用户明确要求转换格式或上传图片至 WordPress 媒体库时才执行上传流程；普通保存手动 URL、复制链接和生成草稿无需 WordPress REST 配置或应用程序密码。若缺少配置，说明「WordPress 上传未启用」并停止上传，不主动索要凭据，也不阻断普通手动 URL 保存。

### 5. 回读核对与视图重建
- 每次执行 `siteindex edm set-image` 后核对返回的 `written_skus`、`unchanged_skus` 与 `previous`；若覆盖了已有手动首图，向用户明确说明「旧值 → 新值」。命令失败或返回不完整时立即停止该条，不宣称成功。
- 本轮写入全部完成后，执行 `siteindex views <项目路径>` 重建聚合视图，并回读 `DATA_ROOT/views/products.jsonl` 核对 `image_url` 与 `image_source`，汇总汇报写入 SKU 数、替换数、未匹配与待确认条目。不在台账、命令日志或公开仓库写入任何凭据、Cookie 或带签名的临时链接。
