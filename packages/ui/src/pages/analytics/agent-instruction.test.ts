import { describe, expect, it } from "vitest";
import { buildAnalyticsAgentInstruction } from "./agent-instruction";

const project = {
  id: "demo-project",
  name: "虚构项目",
  domain: "demo.example.test",
  path: "C:/synthetic/site-index/demo-project",
};

describe("分析快照 Agent 指令", () => {
  it("为 GA4 指明项目、默认日期窗口、可用范围和唯一目标文件", () => {
    const instruction = buildAnalyticsAgentInstruction("ga4", project, {
      from: "2026-11-01",
      to: "2026-11-28",
    });

    expect(instruction).toContain("项目 ID：demo-project");
    expect(instruction).toContain("最近 28 个完整自然日");
    expect(instruction).toContain("上次快照日期范围：2026-11-01 至 2026-11-28");
    expect(instruction).toContain("只写入 DATA_ROOT/analytics/ga4.json");
    expect(instruction).toContain("sessions、active_users、key_events");
    expect(instruction).toContain('version 必须为 1，source 必须为 "ga4"');
    expect(instruction).toContain("updated_at 使用带时区的 ISO 8601 时间");
    expect(instruction).toContain("pages 为页面明细数组且每项必须有 url");
    expect(instruction).toContain("不得覆盖已有文件");
    expect(instruction).toContain("siteindex-data 指引");
    expect(instruction).not.toContain("DATA_ROOT/analytics/gsc.json");
  });

  it("为 GSC 标明日期未知时不得推测，并限定只写 GSC 快照", () => {
    const instruction = buildAnalyticsAgentInstruction("gsc", project);

    expect(instruction).toContain("Google Search Console");
    expect(instruction).toContain("没有可用的上次快照日期范围");
    expect(instruction).toContain("只写入 DATA_ROOT/analytics/gsc.json");
    expect(instruction).toContain("clicks、impressions、ctr、position");
    expect(instruction).toContain('source 必须为 "gsc"');
    expect(instruction).toContain("ctr 使用 0–1 比例值");
    expect(instruction).toContain("不要猜测路径");
    expect(instruction).not.toContain("DATA_ROOT/analytics/ga4.json");
  });
});
