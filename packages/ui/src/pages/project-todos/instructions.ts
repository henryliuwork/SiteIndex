import type { ProjectTodo, TodoManualHistoryEntry, TodoManualStatus } from "@siteindex/shared";
import { projectTaskIdentity, type ProjectTaskContext } from "../task-instructions";

const savedStatusLabels: Record<TodoManualStatus, string> = {
  open: "待处理",
  in_progress: "进行中",
  pending_review: "待复核",
  done: "已完成",
  ignored: "已忽略",
};

function oneLine(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim() || "未提供";
}

function briefCommand(context: ProjectTaskContext, period: "daily" | "weekly"): string {
  const projectPath = oneLine(context.projectPath).replace(/"/g, '\\"');
  return `siteindex todo brief "${projectPath}" --period ${period} --json`;
}

export function buildDailyOperationsInstruction(context: ProjectTaskContext): string {
  return [
    "# 每日经营简报任务",
    projectTaskIdentity(context),
    "先读取当前项目已安装的 siteindex-data Skill。若项目有 _site-index/workspace.json，按其映射解析 DATA_ROOT；旧项目没有该文件时，按项目 README 与现有 index/ 布局读取。只访问上述项目。",
    `若当前安装版本提供该命令，运行只读简报命令：\`${briefCommand(context, "daily")}\`。若命令尚不可用，明确报告“简报命令暂不可用”，按本项目 siteindex-data Skill、README 与 workspace/index 映射只读整理；不得把命令缺失当成零条待办。基于全项目结果工作，不受待办页面当前筛选或分页影响。`,
    "整理今天需要人工处理、可交给 Agent 准备、待复核三类事项。结合命令提供的同步状态、库存、EDM、SEO，以及本项目存在的 GA4 / GSC 快照和范围匹配的 ERP 快照；每个数字注明来源、实际时间窗和更新时间。单独标明 scan.evaluated_at，不把简报生成时刻当作数据采集时间。只有单日数据或明确的昨日分日明细才称为昨日；多日汇总按原窗口报告。缺失、过期、部分扫描或来源失败要明确标记，不补 0，也不把不完整结果说成没有待办。",
    "开始前核对当前项目的 todo list 与相关 history，并按 dedupe_key 和原 URL 对应已保存决定。尊重每项待办已保存的暂缓日期和原因；Core 尚未转成待复核的暂缓项不进入今日处理或 Agent 派发，到期证据不足或扫描不完整时继续保留暂缓决定，不推断已解决。待复核项单独列出。同一页面可将多项可执行问题合并为一条建议，但逐项保留稳定键、已保存状态与来源证据；某一项暂缓不阻挡同页其他问题。",
    "沿用当前项目指定的简报/待审位置；未指定时遵循 siteindex-data 与 workspace 映射。只生成本地简报，不改待办状态、备注或后台数据，不写站点、不发送、不排期、不发布，也不访问 Magento。",
  ].join("\n\n");
}

export function buildWeeklyTasksInstruction(context: ProjectTaskContext): string {
  return [
    "# 本周经营任务",
    projectTaskIdentity(context),
    "读取当前项目的 siteindex-data Skill。若项目有 _site-index/workspace.json，按其映射解析 DATA_ROOT；旧项目没有该文件时，按项目 README 与现有 index/ 布局读取。",
    `若当前安装版本提供该命令，运行只读简报命令：\`${briefCommand(context, "weekly")}\`。若命令尚不可用，明确报告“简报命令暂不可用”，按本项目 siteindex-data Skill、README 与 workspace/index 映射只读整理；不得把命令缺失当成空结果。以全项目结果为输入，不受待办页面筛选、搜索或分页限制。`,
    "开始前核对当前项目的 todo list 与相关 history，并按 dedupe_key 和原 URL 对应已保存决定。从 attention 选择最多 5 项本周优先任务，保留稳定 dedupe_key、来源证据、对象、next_step 和 verification_hint。先按 dedupe_key 去重，再按命令的稳定顺序截取 5 项。pending_review 独立成列，不占 5 项名额；done / ignored 只计数，不重新派发。尊重已保存的暂缓日期和原因，不重新加入暂缓项；到期但缺少同一 finding 的新来源证据或扫描不完整时继续保留暂缓，不推断已解决。同一页面可合并多项可执行问题为一条建议，但逐项保留稳定键、状态和来源证据；某一项暂缓不阻挡同页其他问题。不要按 UI 当前列表内容重新分页。",
    "EDM 与 SEO 任务遵循本项目已批准的计划和现有 Skill；没有证据或批准依据时少列或注明阻塞，不凑数。来源扫描失败、不完整或数据过期时如实说明，不据此判定相关事项已解决。",
    "结果按用户或项目 README 指定的待审位置输出，否则遵循 siteindex-data 与 workspace 映射。只写本地任务草案，不改待办状态/备注，不操作站点后台，不发送、排期或发布。",
  ].join("\n\n");
}

export function buildTodoItemInstruction(
  context: ProjectTaskContext,
  todo: ProjectTodo,
  mode: "execute" | "review" | "deferred",
  history: readonly TodoManualHistoryEntry[] = [],
): string {
  const { finding, state } = todo;
  const review = mode === "review";
  const deferred = mode === "deferred" && Boolean(state.deferred_until);
  const sources = finding.sources.map((source) =>
    `- ${oneLine(source.path)} / ${oneLine(source.record_key)}；采集时间：${oneLine(source.collected_at)}`,
  );
  const latestDeferralEvent = [...history].reverse().find((entry) => entry.action === "defer_changed" || entry.action === "defer_reviewed");
  return [
    deferred ? "# 已暂缓待办说明" : review ? "# 单条待办复核" : "# 单条待办执行准备",
    projectTaskIdentity(context),
    `稳定键：${oneLine(finding.dedupe_key)}`,
    `规则：${oneLine(finding.rule_id)} · ${oneLine(finding.title)}`,
    `原始对象：${oneLine(finding.subject.kind)} / ${oneLine(finding.subject.key)}`,
    `已保存状态：${oneLine(state.status)}（${savedStatusLabels[state.status]}）。本指令只使用已保存状态，不包含编辑中的状态或备注。`,
    deferred
      ? `已保存决定：暂缓至 ${state.deferred_until}；原因：${oneLine(state.defer_reason ?? "未提供")}。此项目前不派发、不执行。`
      : latestDeferralEvent?.action === "defer_reviewed"
        ? `已保存决定：暂缓至 ${latestDeferralEvent.deferred_until}；原因：${oneLine(latestDeferralEvent.defer_reason)}。Core 已在 ${oneLine(latestDeferralEvent.evidence.observed_at)} 的完整扫描中基于以下到期来源证据转入待复核：${latestDeferralEvent.evidence.sources.map((source) => `${oneLine(source.path)}/${oneLine(source.record_key)}（${oneLine(source.collected_at)}）`).join("；")}`
        : latestDeferralEvent?.action === "defer_changed" && latestDeferralEvent.to_deferred_until === null
          ? `已保存决定：暂缓已于 ${oneLine(latestDeferralEvent.changed_at)} 取消（原因为：${oneLine(latestDeferralEvent.from_defer_reason ?? "未提供")}）。`
          : "",
    `首次发现：${oneLine(finding.first_seen_at)}；最近发现：${oneLine(finding.last_seen_at)}`,
    `问题描述：${oneLine(finding.detail ?? "无额外描述")}`,
    `来源记录：\n${sources.join("\n")}`,
    deferred
      ? "下一步：保持这条记录为暂缓，不纳入当前任务分发；只有 Core 在完整扫描中确认同一 finding 仍存在且来源日期达到暂缓日后，才会转为待复核。扫描不完整、缺来源或证据日期不足时不清除暂缓决定、不判完成。"
      : review
      ? "下一步：针对同一个原始 URL / SKU / 任务和上述来源，核对人工执行之后的新证据；不能换成相似对象。验收边界：缺少更新后证据、找不到原记录、项目未刷新或扫描不完整时不得建议标记完成，说明缺口并保持当前状态。"
      : "下一步：只基于上述对象与来源整理可执行的本地核查/处理步骤及所需证据；涉及站点后台或外部系统的实际变更，列为用户手动步骤，不代为写入。验收边界：结果必须能回到同一个稳定键和原始对象核验；无新证据时不能宣称完成。",
    "输出指令与本地分析，不自动更新待办状态或备注，不读取未保存备注，不操作后台、不发送、不排期、不发布。",
  ].join("\n\n");
}
