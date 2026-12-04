#!/usr/bin/env node
/**
 * 校验项目模板、README 数据指南与代码 PATHS 契约的一致性，防止版本演进后文档漂移。
 */
import { readFileSync } from "node:fs";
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

if (failures.length > 0) {
  console.error("check:docs failed:");
  for (const item of failures) console.error(`  - ${item}`);
  process.exit(1);
}

console.log("check:docs passed: readme.ts dataGuide and project/workspace templates are aligned with PATHS.");
