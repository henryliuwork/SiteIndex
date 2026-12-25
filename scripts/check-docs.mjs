#!/usr/bin/env node
/**
 * 校验项目模板、README 数据指南与代码 PATHS 契约的一致性，防止版本演进后文档漂移。
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel) => readFileSync(path.join(root, rel), "utf8");

const failures = [];

function assertContains(file, content, needle, reason) {
  if (!content.includes(needle)) {
    failures.push(`[${file}] 缺少 "${needle}"（${reason}）`);
  }
}

function assertNotContains(file, content, pattern, reason) {
  if (pattern.test(content)) {
    failures.push(`[${file}] 包含过时/错误路径匹配 ${pattern}（${reason}）`);
  }
}

// 1. 校验 readme.ts 的 dataGuide 覆盖核心 PATHS 与关键机制
const readmeTs = read("packages/core/src/readme.ts");
for (const [key, label] of [
  ["paths.productsView", "产品合并视图"],
  ["paths.skuStockView", "SKU 库存视图"],
  ["paths.inventoryLatest", "最新库存状态"],
  ["paths.seoPages", "SEO 页面"],
  ["paths.seoIssues", "SEO 问题"],
  ["paths.seoLinks", "站内链接"],
  ["paths.seoIndexHistory", "Google 收录历史"],
  ["paths.blogIndex", "博客索引"],
  ["paths.skuMedia", "手动产品图片"],
  ["paths.edmCampaigns", "EDM 活动记录"],
  ["paths.designTokens", "设计规范 tokens"],
  ["paths.designBrand", "品牌视觉手册"],
  ["paths.agentActivity", "Agent 活动上报记录"],
  ["_backup/<job>/", "任务写入前自动备份目录"],
  ['".env"', "项目根路径本地凭据说明"],
]) {
  assertContains("packages/core/src/readme.ts", readmeTs, key, `dataGuide 应包含 ${label}`);
}

// 2. 校验项目模板 AGENTS.md 与 README.md
const templateAgents = [
  "templates/project/AGENTS.md",
  "templates/workspace/AGENTS.md",
];

for (const file of templateAgents) {
  const text = read(file);
  assertContains(file, text, "inventory/latest.jsonl", "应指向最新库存 .jsonl 文件");
  assertContains(file, text, "seo/index_history.jsonl", "应包含 Google 收录历史路径");
  assertContains(file, text, "content/blog_index.jsonl", "应指向博客索引 blog_index.jsonl");
  assertContains(file, text, "ledgers/sku_media.csv", "应指向手动首图台账 ledgers/sku_media.csv");
  assertContains(file, text, "logs/agent_activity.jsonl", "应包含 Agent 活动上报日志路径");
  assertContains(file, text, "siteindex agent log", "应包含 agent log 上报命令");
  assertContains(file, text, "_backup/<job>/", "应说明任务自动备份机制");
  assertContains(file, text, ".env", "应说明根目录 .env 密钥保护规则");

  assertNotContains(file, text, /inventory\/latest\.json(?!l)/, "应为 inventory/latest.jsonl");
  assertNotContains(file, text, /content\/blog\.jsonl/, "应为 content/blog_index.jsonl");
  assertNotContains(file, text, /edm\/sku_images\.jsonl/, "应为 ledgers/sku_media.csv");
}

for (const file of ["templates/project/README.md", "templates/workspace/README.md"]) {
  const text = read(file);
  assertContains(file, text, ".env", "README 模板应说明根目录 .env 凭据用途与安全边界");
}

// 3. Skill 路由、布局路径与文档中的 CLI/MCP 引用必须指向当前实现。
const skillDir = "skills";
const skillFiles = readdirSync(path.join(root, skillDir), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => `${skillDir}/${entry.name}/SKILL.md`)
  .filter((file) => {
    try { read(file); return true; } catch { return false; }
  });
const skillNames = skillFiles.map((file) => read(file).match(/^name:\s*([^\s]+)/m)?.[1]).filter(Boolean);
if (skillNames.length !== skillFiles.length) failures.push("[skills] 每个内置 Skill 都须声明 name");
const dataSkill = read("skills/siteindex-data/SKILL.md");
const routeSection = dataSkill.match(/## 任务路由([\s\S]*?)(?=\n## |$)/)?.[1] ?? "";
const routedSkills = new Set([...routeSection.matchAll(/`([a-z][a-z0-9-]+)`/g)].map((match) => match[1]));
for (const name of skillNames) {
  if (!routedSkills.has(name)) failures.push(`[skills/siteindex-data/SKILL.md] 任务路由缺少 Skill：${name}`);
}
for (const name of routedSkills) {
  if (!skillNames.includes(name)) failures.push(`[skills/siteindex-data/SKILL.md] 任务路由引用不存在的 Skill：${name}`);
}

const docsFiles = [
  ...skillFiles,
  "templates/project/AGENTS.md",
  "templates/project/README.md",
  "templates/workspace/AGENTS.md",
  "templates/workspace/README.md",
  ...readdirSync(path.join(root, "templates/workspace"), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && /^0\d-/.test(entry.name))
    .map((entry) => `templates/workspace/${entry.name}/README.md`),
];
const docsText = docsFiles.map((file) => `${file}\n${read(file)}`).join("\n");
for (const file of skillFiles) {
  const text = read(file);
  for (const [pattern, reason] of [
    [/workspace\.json` 中的逻辑路径/, "逻辑路径占位文字应改为实际 manifest key"],
    [/邮件或平台服务|mcp__maton__api|\[站点地址已省略\]|\[色值已省略\]|\[字体名已省略\]/, "不得保留错误占位或固定外部连接"],
  ]) assertNotContains(file, text, pattern, reason);
  if (file !== "skills/siteindex-data/SKILL.md") assertNotContains(file, text, /(?:^|[\s`])index\//, "数据表路径应使用 DATA_ROOT 解析");
}

const dataSpec = read("docs/DATA_SPEC.md");
const pathConstants = read("packages/shared/src/paths.ts");
const knownDataFiles = new Set([
  ...[...pathConstants.matchAll(/:\s*"(?:index|_site-index)\/([^"]+)"/g)].map((match) => match[1]),
  ...[...dataSpec.matchAll(/`((?:analytics|catalog|inventory|seo|content|ledgers|views|logs|design|site|gsc|todos|reports|archive)\/[A-Za-z0-9_.<>*-]+(?:\/[A-Za-z0-9_.<>*-]+)*)`/g)].map((match) => match[1]),
]);
const knownDataDirs = new Set([
  ...[...knownDataFiles].flatMap((file) => {
    const parts = file.split("/");
    return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"));
  }),
  ...[...pathConstants.matchAll(/(\w+Dir):\s*"(?:index|_site-index)\/([^"]+)"/g)].map((match) => match[2]),
]);
for (const match of docsText.matchAll(/DATA_ROOT\/([A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.<>*-]+)*)/g)) {
  const suffix = match[1].replace(/[.,;:`，。；）)]+$/g, "");
  if (!suffix || suffix.includes("<") || suffix.includes("*")) continue;
  const isDirectory = knownDataDirs.has(suffix);
  const isTemplatedFile = /(?:YYYY|\*|<)/.test(suffix);
  const parent = suffix.includes("/") ? suffix.slice(0, suffix.lastIndexOf("/")) : "";
  if (isDirectory && !knownDataDirs.has(suffix) && ![...knownDataFiles].some((file) => file.startsWith(`${suffix}/`))) {
    failures.push(`[docs] DATA_ROOT 目录未见于 DATA_SPEC/PATHS：${suffix}`);
  } else if (!isDirectory && !knownDataFiles.has(suffix) && !(isTemplatedFile && knownDataDirs.has(parent))) {
    failures.push(`[docs] DATA_ROOT 文件未精确见于 DATA_SPEC/PATHS：${suffix}`);
  }
}

const criticalFields = new Map([
  ["catalog/skus.jsonl", ["sku", "parent_sku", "title", "url", "price", "currency", "image_url", "status"]],
  ["catalog/product_details.jsonl", ["handle", "short_description", "highlights", "specs", "gallery", "last_crawled"]],
  ["catalog/categories.json", ["slug", "name", "url", "price_min", "price_max", "top_handles"]],
  ["inventory/latest.jsonl", ["sku", "stock_status", "qty", "checked_at"]],
  ["inventory/events/YYYY-MM.jsonl", ["date", "sku", "type", "from", "to"]],
  ["inventory/daily_summary.csv", ["date", "category", "total", "in_stock", "out_of_stock", "preorder", "unknown"]],
  ["analytics/ga4.json", ["version", "source", "site_url", "from", "to", "updated_at", "totals", "pages", "url", "sessions", "active_users", "key_events"]],
  ["analytics/gsc.json", ["version", "source", "site_url", "from", "to", "updated_at", "totals", "pages", "url", "clicks", "impressions", "ctr", "position"]],
  ["seo/pages.jsonl", ["url", "page_type", "status_code", "indexable", "in_sitemap", "last_crawled"]],
  ["seo/issues.jsonl", ["url", "rule", "severity", "detail", "status", "first_seen", "last_seen"]],
  ["seo/links.jsonl", ["from", "to", "anchor"]],
  ["views/products.jsonl", ["handle", "title", "url", "price_min", "price_max", "currency", "image_url", "image_source", "stock_status"]],
]);
for (const [file, fields] of criticalFields) {
  const row = dataSkill.split("\n").find((line) => line.includes(`DATA_ROOT/${file} |`)) ?? "";
  for (const field of fields) {
    if (!new RegExp(`(?:^|[^A-Za-z0-9_])${field}(?:$|[^A-Za-z0-9_])`).test(row)) {
      failures.push(`[skills/siteindex-data/SKILL.md] ${file} 缺少关键字段：${field}`);
    }
  }
}
for (const [file, value] of [
  ["analytics/ga4.json", "source=`ga4`"],
  ["analytics/gsc.json", "source=`gsc`"],
]) {
  const row = dataSkill.split("\n").find((line) => line.includes(`DATA_ROOT/${file} |`)) ?? "";
  assertContains("skills/siteindex-data/SKILL.md", row, value, `${file} 的来源标记应与文件一致`);
}

const workspaceManifest = JSON.parse(read("templates/workspace/_site-index/workspace.json"));
const workspacePaths = workspaceManifest.paths ?? {};
for (const [, group, name] of docsText.matchAll(/workspace\.paths\.([a-z-]+)\.([a-z_]+)/g)) {
  const key = `${group}.${name}`;
  if (!(key in workspacePaths)) failures.push(`[docs] 未知 workspace 路径逻辑键：${key}`);
}
if (workspacePaths["skills.dir"] !== ".siteindex-skills" || workspacePaths["skills.manifest"] !== ".siteindex-skills/manifest.json") {
  failures.push("[templates/workspace] Skill 路径映射未指向 .siteindex-skills");
}
for (const file of ["templates/project/AGENTS.md", "templates/workspace/AGENTS.md", "templates/workspace/README.md", "skills/siteindex-data/SKILL.md"]) {
  const text = read(file);
  if (!text.includes(".siteindex-skills") || !text.includes("_agent/skills") || !text.includes("_site-index/skills")) {
    failures.push(`[${file}] 应说明新 Skill 根目录与两个旧目录的只读兼容规则`);
  }
}
for (const file of docsFiles.filter((entry) => /^templates\/workspace\/0\d-/.test(entry))) {
  const text = read(file);
  for (const heading of ["任务：", "Skill：", "读取：", "产出："]) assertContains(file, text, heading, "板块 README 应说明任务、Skill、读取和产出");
  for (const [, name] of text.matchAll(/\b(siteindex-[a-z0-9-]+|blog-writer|link-prospect|page-design|project-readme|seo-audit|sku-media-enrich|stock-report)\b/g)) {
    if (!skillNames.includes(name)) failures.push(`[${file}] Skill 路由不存在：${name}`);
  }
}

const cliSource = read("packages/cli/src/index.ts");
const mcpSource = read("packages/cli/src/mcp.ts");
for (const [, command, subcommand] of docsText.matchAll(/\bsiteindex\s+([a-z-]+)(?:\s+([a-z][a-z0-9-]*))?/g)) {
  if (!cliSource.includes(`command === "${command}"`) && !(command === "views" && cliSource.includes('command === "views"'))) {
    failures.push(`[docs] CLI 命令未在实现中注册：${command}`);
  }
  if (subcommand && !["project", "p"].includes(subcommand) && !cliSource.includes(`"${subcommand}"`)) {
    failures.push(`[docs] CLI 子命令/目标未在实现中找到：${command} ${subcommand}`);
  }
}
const registeredMcpTools = new Set([...mcpSource.matchAll(/registerTool\("([a-z][a-z0-9_]+)"/g)].map((match) => match[1]));
const mcpSection = dataSkill.match(/### MCP 工具映射([\s\S]*?)(?=\n## |\n### |$)/)?.[1] ?? "";
const documentedMcpTools = new Set([...mcpSection.matchAll(/`([a-z][a-z0-9_]+)`/g)].map((match) => match[1]));
for (const name of registeredMcpTools) {
  if (!documentedMcpTools.has(name)) failures.push(`[skills/siteindex-data/SKILL.md] MCP 工具映射缺少：${name}`);
}
for (const name of documentedMcpTools) {
  if (!registeredMcpTools.has(name)) failures.push(`[skills/siteindex-data/SKILL.md] MCP 工具未在实现中注册：${name}`);
}

if (failures.length > 0) {
  console.error("check:docs failed:");
  for (const item of failures) console.error(`  - ${item}`);
  process.exit(1);
}

console.log("check:docs passed: readme.ts dataGuide and project/workspace templates are aligned with PATHS.");
