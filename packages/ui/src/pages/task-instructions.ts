import type { ErpSnapshot } from "@siteindex/shared";

export interface ProjectTaskContext {
  projectId: string;
  projectName: string;
  projectPath: string;
  domain: string;
  baseUrl: string;
}

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim() || "未提供";
}

export function projectTaskIdentity(context: ProjectTaskContext): string {
  return [
    `项目：${oneLine(context.projectName)}（ID：${oneLine(context.projectId)}）`,
    `项目路径：${oneLine(context.projectPath)}`,
    `站点域名：${oneLine(context.domain)}`,
    `站点 URL：${oneLine(context.baseUrl)}`,
    "先核对当前项目 README.md、AGENTS.md 与 site.json 的身份一致；若不一致，停止并报告，不得读取其他项目。",
  ].join("\n");
}

export function buildContentOpportunityInstruction(context: ProjectTaskContext): string {
  return [
    "# 本周 SEO 与内容机会任务",
    projectTaskIdentity(context),
    "读取当前项目已配置的 .siteindex-skills/siteindex-data、siteindex-seo-audit 与 siteindex-blog-writer；旧 Skill 路径只按 siteindex-data 规则只读兼容。根据 _site-index/workspace.json 解析 DATA_ROOT 与工作区路径，不猜测目录。",
    "开始前先核对当前项目的 todo list 与对应 history；按 dedupe_key 和原文 URL 将 SEO 机会关联到已保存待办决定。暂缓项不派发；待复核项单独列出；证据不足或扫描不完整时保留原状态，不推断已解决。同一页面可以把多项可执行问题合并成一条建议，但必须分别保留每个 dedupe_key、已保存状态与来源证据；某一项暂缓不得阻止同页其他问题继续处理。结合本项目有记录的 SEO 问题/页面/内链、博客索引、关键词、相关库存，以及可用 GA4 / Search Console 快照，优先列出 3–5 项有直接证据的机会；不足 3 项时少列，不凑数。每项写明原文 URL、更新理由、关键词、已知内链、来源与采集时间。",
    "只用当前项目数据。分析快照核对 source 与 site_url，保留各自原始 from、to、updated_at；不扩大窗口，不把缺失或过期指标写成 0。",
    "本次用户或项目 README 指定的待审位置优先；否则，机会清单按 siteindex-data 与 workspace.paths.outputs 映射放置。全站技术、分类页与商品落地页 SEO 修复草案遵循 siteindex-seo-audit 与 workspace.paths.seo.audit 映射；已有博客文章改稿与计划关键词新博客草稿遵循 siteindex-blog-writer 与 workspace.paths.seo.blog 映射，生成本地审阅稿（含改前/改后、SEO 标题与描述、内链建议和人工步骤）；保留原文 URL，不覆盖原文或既有文件，不发布。",
  ].join("\n\n");
}

export function buildContentReviewInstruction(context: ProjectTaskContext, targetUrl?: string): string {
  const normalizedUrl = targetUrl?.trim();
  return [
    "# SEO 与内容结果复核任务",
    projectTaskIdentity(context),
    "读取当前项目的 siteindex-data、siteindex-seo-audit 与 siteindex-blog-writer Skill，按 workspace.json 映射解析数据目录。只检查已有记录，不猜测或补造 URL、指标、发布日期或结果。",
    normalizedUrl
      ? `本次唯一目标 URL：${oneLine(normalizedUrl)}。只复核这个 URL；如为博客文章，使用页面详情中现有的“复制内容更新简报”作为上下文。`
      : `没有指定 URL。检查命令 siteindex todo list ${oneLine(context.projectId)} --status pending_review 返回的记录时，只筛选与 SEO / 内容更新复核相关且带原文 URL 的条目；忽略其他类型待办。没有相关记录时报告“无待复核条目”，不得全站扫描或自行新增目标。`,
    "按同一 URL 对照现有 SEO 问题、关键词、内链、博客索引及可用 GA4 / Search Console 快照。标明实际来源与 from、to、updated_at；缺失、来源不一致或窗口不可比时写“无法判断影响”，不推算效果。",
    "本次用户或项目 README 指定的待审位置优先；否则，复核记录按 siteindex-data / siteindex-seo-audit / siteindex-blog-writer 与 workspace.paths.outputs 映射放置。若补充全站技术、分类页或商品落地页 SEO 修复草案，按 siteindex-seo-audit 与 workspace.paths.seo.audit 映射放置；若创建博客更新稿或新博客草稿，按 siteindex-blog-writer 与 workspace.paths.seo.blog 映射放置。保留原文和自动维护数据，不覆盖原文或既有文件，不发布。只有用户确认已人工更新并明确要求后，才按同一 URL 重抓复核。",
  ].join("\n\n");
}

export function buildStockReportInstruction(context: ProjectTaskContext, snapshot: ErpSnapshot): string {
  return [
    "# ERP 与网站库存运营核查任务",
    projectTaskIdentity(context),
    "读取当前项目已安装的 siteindex-stock-report Skill；若不可用，明确报告，按当前项目已有数据只读核查。只使用此项目与下列 ERP 范围，不猜测或扩展范围。",
    `当前 ERP 范围：brand=${oneLine(snapshot.scope.brand)}；shop=${oneLine(snapshot.scope.shop)}；country=${oneLine(snapshot.scope.country)}。快照时间窗：${oneLine(snapshot.from)} 至 ${oneLine(snapshot.to)}；同步时间：${oneLine(snapshot.synced_at)}。`,
    "基于可追溯记录分别整理库存核查、分类排序、推广风险和选品建议。每条结论写清来源文件/记录键和数据时间；区分 ERP 仓库可售状态与网站库存。销量只用唯一且范围一致的 ERP 映射；shared、unmatched、ambiguous 或销量缺失不得补值或分摊。",
    "分类数据只说明商品分类归属和现有分类指标；没有实际货架位、曝光或点击证据时明确标注缺失，不将搜索排名称为货架位置。推广历史只把 status=sent 且有有效发送日期的记录算作已发送，草稿/排期不当作已推广。",
    "缺失、冲突、过期或不可核实的来源逐项列出；不新增评分阈值或自动排序规则，不操作 ERP、网站后台或 Magento，不写入数据，不发送、不排期、不发布。直接在回复中交付可审核建议，不写入文件或台账。",
  ].join("\n\n");
}
