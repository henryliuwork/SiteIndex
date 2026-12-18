import { describe, expect, it } from "vitest";
import type { ProjectTodo } from "@siteindex/shared";
import { buildDailyOperationsInstruction, buildTodoItemInstruction, buildWeeklyTasksInstruction } from "./instructions";

const project = {
  projectId: "demo",
  projectName: "合成演示项目",
  projectPath: "C:/synthetic/demo-project",
  domain: "demo-shop.example.test",
  baseUrl: "https://demo-shop.example.test",
};

const todo: ProjectTodo = {
  finding: {
    dedupe_key: "demo:seo.title-review:https://demo-shop.example.test/products/demo-item",
    rule_id: "seo.title-review",
    subject: { kind: "url", key: "https://demo-shop.example.test/products/demo-item" },
    title: "合成页面标题需要复核",
    detail: "合成数据：标题与项目关键词记录不一致。",
    severity: "mid",
    sources: [{ path: "seoPages", record_key: "https://demo-shop.example.test/products/demo-item", collected_at: "2026-12-10T08:00:00.000Z" }],
    first_seen_at: "2026-12-09T08:00:00.000Z",
    last_seen_at: "2026-12-10T08:00:00.000Z",
  },
  state: { dedupe_key: "demo:seo.title-review:https://demo-shop.example.test/products/demo-item", status: "pending_review", note: "这条备注不应进入复制文本", updated_at: "2026-12-10T09:00:00.000Z" },
};

describe("项目待办 Agent 指令", () => {
  it("每日简报绑定当前项目并要求全项目来源、时间范围和缺失口径", () => {
    const instruction = buildDailyOperationsInstruction(project);
    expect(instruction).toContain("C:/synthetic/demo-project");
    expect(instruction).toContain("siteindex todo brief \"C:/synthetic/demo-project\" --period daily --json");
    expect(instruction).toContain("命令缺失当成零条待办");
    expect(instruction).toContain("DATA_ROOT");
    expect(instruction).toContain("实际时间窗和更新时间");
    expect(instruction).toContain("缺失、过期、部分扫描或来源失败");
    expect(instruction).toContain("只有单日数据或明确的昨日分日明细才称为昨日；多日汇总按原窗口报告");
    expect(instruction).toContain("不把简报生成时刻当作数据采集时间");
    expect(instruction).toContain("范围匹配的 ERP 快照");
    expect(instruction).toContain("旧项目没有该文件时，按项目 README 与现有 index/ 布局读取");
  });

  it("每周最多 5 项，按稳定键去重且待复核单列", () => {
    const instruction = buildWeeklyTasksInstruction(project);
    expect(instruction).toContain("--period weekly --json");
    expect(instruction).toContain("命令缺失当成空结果");
    expect(instruction).toContain("最多 5 项");
    expect(instruction).toContain("稳定 dedupe_key");
    expect(instruction).toContain("pending_review 独立成列，不占 5 项名额");
    expect(instruction).toContain("done / ignored 只计数，不重新派发");
    expect(instruction).toContain("先按 dedupe_key 去重，再按命令的稳定顺序截取 5 项");
    expect(instruction).toContain("旧项目没有该文件时，按项目 README 与现有 index/ 布局读取");
  });

  it("单条复核携带原对象、稳定键、保存状态和来源时间，不带备注", () => {
    const instruction = buildTodoItemInstruction(project, todo);
    expect(instruction).toContain(todo.finding.dedupe_key);
    expect(instruction).toContain(todo.finding.subject.key);
    expect(instruction).toContain("已保存状态：pending_review（待复核）");
    expect(instruction).toContain("seoPages / https://demo-shop.example.test/products/demo-item");
    expect(instruction).toContain("2026-12-10T08:00:00.000Z");
    expect(instruction).toContain("缺少更新后证据");
    expect(instruction).not.toContain(todo.state.note ?? "");
  });
});
