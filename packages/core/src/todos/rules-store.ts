import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  PATHS,
  SEO_RULE_LABELS,
  pathsFor,
  type SaveTodoRulesInput,
  type Severity,
  type TodoRuleConfigItem,
  type TodoRuleModule,
} from "@siteindex/shared";
import { atomicWrite } from "../io/atomic-write";
import { resolveProjectLayout } from "../io/project-layout";

const VALID_MODULES = new Set<TodoRuleModule>(["products", "seo", "blog", "edm", "runs", "custom"]);
const VALID_SEVERITIES = new Set<Severity>(["high", "mid", "low"]);

const SEO_BUILTIN_RULES: readonly TodoRuleConfigItem[] = Object.entries(SEO_RULE_LABELS).map(([rule, label]) => ({
  id: `seo.issue.${rule}`,
  name: `SEO：${label}`,
  module: "seo",
  description: `当页面存在「${label}」问题时生成待办。`,
  condition: `SEO 抓取发现页面存在未解决的「${label}」（规则 ${rule}）且该规则未被全局忽略。`,
  severity: "mid",
  builtin: true,
  enabled: true,
}));

export const BUILTIN_TODO_RULES: readonly TodoRuleConfigItem[] = [
  {
    id: "inventory.unknown_stock",
    name: "库存状态未知",
    module: "products",
    description: "在售 SKU 最新库存状态为未知时生成待办。",
    condition: "在售 SKU（status = active）在最新库存快照中 stock_status = unknown。",
    severity: "mid",
    builtin: true,
    enabled: true,
  },
  {
    id: "inventory.feed_anomaly",
    name: "Feed 缺席但页面仍有货",
    module: "products",
    description: "商品从 Feed 消失但页面仍显示有货时生成高优待办。",
    condition: "库存事件记录到 feed_anomaly（Feed 中缺失该 SKU，但回访商品页仍显示有货），且后续同步尚未恢复。",
    severity: "high",
    builtin: true,
    enabled: true,
  },
  {
    id: "inventory.sku_grouping_collision",
    name: "SKU 分组碰撞",
    module: "products",
    description: "推算出的父 SKU 与现有子 SKU 冲突时提醒核查分组规则。",
    condition: "已启用父子 SKU 分组，且按当前规则推导出的虚拟父 SKU 与 Feed 中已存在的在售 SKU 重名。",
    severity: "mid",
    builtin: true,
    enabled: true,
  },
  {
    id: "catalog_gap",
    name: "产品目录缺口",
    module: "products",
    description: "全站目录与产品源存在未收录或缺失商品时提醒补齐。",
    condition: "Sitemap 或站内商品页存在未出现在商品目录/Feed 中的商品 URL。",
    severity: "mid",
    builtin: true,
    enabled: true,
  },
  ...SEO_BUILTIN_RULES,
  {
    id: "edm.promotable_missing_usable_image",
    name: "可推广商品缺少可用图片",
    module: "edm",
    description: "可参与 EDM 推广的有货商品缺少可用图片 URL 时生成待办。",
    condition: "商品 stock_status = in_stock、未标记 exclude_edm，且既无 Feed 首图也无手动图片 URL。",
    severity: "mid",
    builtin: true,
    enabled: true,
  },
  {
    id: "sync.latest_run_failed",
    name: "同步任务失败",
    module: "runs",
    description: "最近一次每日或每周同步失败或部分失败时生成待办。",
    condition: "每日同步（daily）或每周同步（weekly）最近一次运行状态为 failed 或 partial。",
    severity: "high",
    builtin: true,
    enabled: true,
  },
  {
    id: "sync.data_stale",
    name: "同步数据过期",
    module: "runs",
    description: "每日同步超过 36 小时或每周同步超过 14 天未成功时提醒。",
    condition: "距最近一次成功的 daily 运行超过 36 小时，或距最近一次成功的 weekly 运行超过 14 天。",
    severity: "mid",
    builtin: true,
    enabled: true,
  },
];

const BUILTIN_RULE_IDS = new Set(BUILTIN_TODO_RULES.map((rule) => rule.id));

interface PersistedTodoRulesFile {
  version: 1;
  disabled_builtin_ids: string[];
  custom_rules: Omit<TodoRuleConfigItem, "builtin">[];
}

function normalizeCustomRules(raw: unknown): Omit<TodoRuleConfigItem, "builtin">[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: Omit<TodoRuleConfigItem, "builtin">[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Partial<Omit<TodoRuleConfigItem, "builtin">>;
    const id = typeof item.id === "string" ? item.id.trim() : "";
    const name = typeof item.name === "string" ? item.name.trim() : "";
    if (!id || !name || BUILTIN_RULE_IDS.has(id) || seen.has(id)) continue;
    seen.add(id);
    const module: TodoRuleModule = item.module && VALID_MODULES.has(item.module) ? item.module : "custom";
    const severity: Severity = item.severity && VALID_SEVERITIES.has(item.severity) ? item.severity : "mid";
    const description = typeof item.description === "string" && item.description.trim() ? item.description.trim() : undefined;
    const condition = typeof item.condition === "string" && item.condition.trim() ? item.condition.trim() : undefined;
    result.push({
      id,
      name,
      module,
      ...(description ? { description } : {}),
      ...(condition ? { condition } : {}),
      severity,
      enabled: item.enabled !== false,
    });
  }
  return result;
}

function normalizeDisabledIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((id): id is string => typeof id === "string" && BUILTIN_RULE_IDS.has(id)))].sort();
}

function buildRuleList(disabledIds: readonly string[], customRules: readonly Omit<TodoRuleConfigItem, "builtin">[]): TodoRuleConfigItem[] {
  const disabledSet = new Set(disabledIds);
  const builtins = BUILTIN_TODO_RULES.map((rule) => ({ ...rule, enabled: !disabledSet.has(rule.id) }));
  const customs = customRules.map((rule) => ({ ...rule, builtin: false }));
  return [...builtins, ...customs];
}

async function todoRulesPath(projectPath: string): Promise<string> {
  const layout = await resolveProjectLayout(projectPath);
  const paths = pathsFor(layout);
  return path.join(projectPath, paths.todoRules);
}

export async function readTodoRules(projectPath: string): Promise<{
  rules: TodoRuleConfigItem[];
  disabledIds: Set<string>;
  customRules: TodoRuleConfigItem[];
}> {
  const filePath = await todoRulesPath(projectPath);
  let disabledIds: string[] = [];
  let customRules: Omit<TodoRuleConfigItem, "builtin">[] = [];
  try {
    const raw = JSON.parse(await readFile(filePath, "utf8")) as Partial<PersistedTodoRulesFile>;
    disabledIds = normalizeDisabledIds(raw.disabled_builtin_ids);
    customRules = normalizeCustomRules(raw.custom_rules);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      // Fall back to defaults if file is unreadable/corrupt; saveRules will overwrite cleanly.
      disabledIds = [];
      customRules = [];
    }
  }
  const rules = buildRuleList(disabledIds, customRules);
  return {
    rules,
    disabledIds: new Set(disabledIds),
    customRules: rules.filter((rule) => !rule.builtin),
  };
}

export async function saveTodoRules(projectPath: string, input: SaveTodoRulesInput): Promise<TodoRuleConfigItem[]> {
  const filePath = await todoRulesPath(projectPath);
  const payload: PersistedTodoRulesFile = {
    version: 1,
    disabled_builtin_ids: normalizeDisabledIds(input.disabled_builtin_ids),
    custom_rules: normalizeCustomRules(input.custom_rules),
  };
  await mkdir(path.dirname(filePath), { recursive: true });
  await atomicWrite(filePath, JSON.stringify(payload, null, 2) + "\n");
  // Read-back verification to guarantee persistence on disk.
  const persisted = JSON.parse(await readFile(filePath, "utf8")) as Partial<PersistedTodoRulesFile>;
  const verifiedDisabled = normalizeDisabledIds(persisted.disabled_builtin_ids);
  const verifiedCustom = normalizeCustomRules(persisted.custom_rules);
  if (
    JSON.stringify(verifiedDisabled) !== JSON.stringify(payload.disabled_builtin_ids) ||
    JSON.stringify(verifiedCustom) !== JSON.stringify(payload.custom_rules)
  ) {
    throw new Error("待办规则配置写入后回读校验不一致。");
  }
  return buildRuleList(verifiedDisabled, verifiedCustom);
}
