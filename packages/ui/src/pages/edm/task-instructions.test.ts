import { describe, expect, it } from "vitest";
import { buildEdmPlanningInstruction, buildEdmReviewInstruction } from "./task-instructions";

const project = {
  projectId: "demo",
  projectName: "Synthetic demo",
  projectPath: "C:/synthetic/demo-project",
  domain: "demo-store.example.test",
  baseUrl: "https://demo-store.example.test",
};

describe("EDM 页面任务指令", () => {
  it("依赖已批准活动与项目映射，并只生成待审草稿", () => {
    const instruction = buildEdmPlanningInstruction(project);
    expect(instruction).toContain("siteindex-edm-plan");
    expect(instruction).toContain("siteindex-edm-build");
    expect(instruction).toContain("workspace.paths.edm.planner");
    expect(instruction).toContain("workspace.paths.edm.emails");
    expect(instruction).toContain("campaign_id");
    expect(instruction).toContain("不得发送、排期、发布");
  });

  it("活动复核只依据已记录的 sent 本地数据，不联外查询", () => {
    const instruction = buildEdmReviewInstruction(project);
    expect(instruction).toContain("状态明确为 sent");
    expect(instruction).toContain("campaign_id");
    expect(instruction).toContain("不查询外部邮件平台");
  });
});
