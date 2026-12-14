---
name: siteindex-edm-manual-image
version: 1.1.0
description: 将用户给出的商品图片链接匹配到 SKU，通过 SiteIndex CLI 设置 EDM 手动首图；WordPress 上传仅按明确请求可选执行。
reads:
  - README.md
  - index/catalog/skus.jsonl
  - index/catalog/product_details.jsonl
  - index/ledgers/sku_media.csv
  - index/views/products.jsonl
writes:
  - index/ledgers/sku_media.csv
---

# siteindex-edm-manual-image

仅处理用户明确提供或从 EDM 页面复制的图片链接。先读当前项目 README 和商品数据；workspace 项目按 `_site-index/workspace.json` 的路径映射定位数据，legacy 项目使用 `index/`。不要把示例路径当成其他项目的实际路径。

## 确认商品与图片

1. 按用户明确给出的 SKU → 明确给出的 handle → 产品名称唯一匹配的顺序定位。一个名称匹配多个商品、匹配不到、或父子关系不明时，停止该条并请用户确认，不猜测相似商品。SKU、handle、名称均须来自当前项目数据。
2. 图片 URL 必须由用户或 EDM 页面交接提供，使用有效的 `http` 或 `https` 地址；邮件平台托管的手工 URL（如 Mailchimp）也可直接使用，不要求转存 WordPress。拒绝含用户名或密码、Cookie、访问令牌、签名或到期参数的临时链接；不从标题、SKU 或文件名构造图片地址。来源标签按 DATA_SPEC 记录；不能确认的来源标为待确认，不编造。
3. 只处理用户明确指定的 SKU。不要因为用户选中父 SKU 就把图片或来源偏好传播给子 SKU；用户要求整个 SKU 组时，先列出将受影响的 SKU 并确认。使用 CLI 时，只有在命令能明确限制到目标 SKU 的情况下才执行；CLI 默认扩展到整组时，不得用它代替逐 SKU 操作。

## 写入并核对

- 对每条已确认的图片执行 `siteindex edm set-image <项目路径> --sku <sku> --url <用户提供的链接>`，前提是命令只写入目标 SKU。设置有效手动 URL 会自动将该 SKU 的来源选择设为 `manual`；随后回读并核对目标 SKU。
- 图片来源选择与手动 URL 存储分开：来源可逐 SKU 选择 `feed` 或 `manual`。切回 `feed` 不删除已保存的手动 URL，清空手动 URL 会恢复 `feed`；父 SKU 的图片或来源选择不隐式传播给子 SKU。需要切换来源时使用 EDM 页面逐 SKU 选择，不直接编辑台账。
- WordPress 上传仅在用户明确要求上传到 WordPress 时执行；普通复制、保存手动 URL 和生成 EDM 草稿不需要 WordPress REST 配置或应用程序密码。缺少任一项时说明上传未启用并停止上传，不影响其他手工 URL 操作，也不主动索要凭据。
- 每次执行后核对 CLI 返回的写入列表。若已有手动首图，向用户说明“旧值 → 新值”；失败或返回不完整时停止该条，不宣称成功，不直接改 `sku_media.csv`。
- 所有成功条目完成后执行 `siteindex views <项目路径>` 重建视图。汇报写入 SKU 数、替换数、未匹配和待确认条目；读取结果只用于核对，不覆盖用户维护的其他图片角色或标签。
- 不在台账、命令日志、报告或公开仓库写入凭据、Cookie、带签名的临时链接或真实运营数据。
