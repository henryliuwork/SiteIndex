import { describe, expect, it } from "vitest";
import { buildContentOpportunityInstruction, buildContentReviewInstruction, buildStockReportInstruction, projectTaskIdentity } from "./task-instructions";

const project = {
  projectId: "demo",
  projectName: "Synthetic demo",
  projectPath: "C:/synthetic/demo-project",
  domain: "demo-store.example.test",
  baseUrl: "https://demo-store.example.test",
};

describe("项目任务指令", () => {
  it("携带当前项目路径和站点身份，并提醒核对项目", () => {
    const instruction = projectTaskIdentity(project);
    expect(instruction).toContain("C:/synthetic/demo-project");
    expect(instruction).toContain("demo-store.example.test");
    expect(instruction).toContain("https://demo-store.example.test");
    expect(instruction).toContain("不得读取其他项目");
  });

  it("内容机会只用有证据的项目记录和快照日期，不凑数、不发布", () => {
    const instruction = buildContentOpportunityInstruction(project);
    expect(instruction).toContain("siteindex-seo-audit");
    expect(instruction).toContain("siteindex-blog-writer");
    expect(instruction).not.toMatch(/(?<![\w-])(?:seo-audit|blog-writer)(?![\w-])/);
    expect(instruction).toContain("workspace.paths.seo.audit");
    expect(instruction).toContain("workspace.paths.seo.blog");
    expect(instruction).toContain("DATA_ROOT");
    expect(instruction).toContain("优先列出 3–5 项");
    expect(instruction).toContain("from、to、updated_at");
    expect(instruction).toContain("先核对当前项目的 todo list 与对应 history");
    expect(instruction).toContain("按 dedupe_key 和原文 URL 将 SEO 机会关联到已保存待办决定");
    expect(instruction).toContain("某一项暂缓不得阻止同页其他问题继续处理");
    expect(instruction).toContain("分别保留每个 dedupe_key、已保存状态与来源证据");
    expect(instruction).toContain("不覆盖原文或既有文件，不发布");
    expect(instruction).toContain("本次用户或项目 README 指定的待审位置优先");
  });

  it("未指定 URL 时仅处理已记录的 pending_review 条目", () => {
    const instruction = buildContentReviewInstruction(project);
    expect(instruction).toContain("siteindex-seo-audit");
    expect(instruction).toContain("siteindex-blog-writer");
    expect(instruction).not.toMatch(/(?<![\w-])(?:seo-audit|blog-writer)(?![\w-])/);
    expect(instruction).toContain("workspace.paths.seo.audit");
    expect(instruction).toContain("workspace.paths.seo.blog");
    expect(instruction).toContain("siteindex todo list demo --status pending_review");
    expect(instruction).toContain("不得全站扫描");
    expect(instruction).toContain("只筛选与 SEO / 内容更新复核相关且带原文 URL 的条目");
    expect(instruction).toContain("忽略其他类型待办");
  });

  it("指定 URL 时只复核该 URL 并保留单页简报入口", () => {
    const url = "https://demo-store.example.test/blog/synthetic-guide";
    const instruction = buildContentReviewInstruction(project, url);
    expect(instruction).toContain("siteindex-seo-audit");
    expect(instruction).toContain("siteindex-blog-writer");
    expect(instruction).not.toMatch(/(?<![\w-])(?:seo-audit|blog-writer)(?![\w-])/);
    expect(instruction).toContain("workspace.paths.seo.audit");
    expect(instruction).toContain(`本次唯一目标 URL：${url}`);
    expect(instruction).toContain("复制内容更新简报");
    expect(instruction).not.toContain("siteindex todo list");
  });

  it("ERP 运营建议指令绑定当前范围与快照窗口，并保留缺失数据和口径边界", () => {
    const instruction = buildStockReportInstruction(project, {
      scope: { brand: "合成品牌", shop: "合成门店", country: "US" },
      synced_at: "2026-12-20T08:00:00.000Z",
      from: "2026-11-21T00:00:00.000Z",
      to: "2026-12-20T00:00:00.000Z",
      rows: [],
    });
    expect(instruction).toContain("C:/synthetic/demo-project");
    expect(instruction).toContain("siteindex-stock-report Skill");
    expect(instruction).not.toMatch(/(?<![\w-])stock-report(?![\w-])/);
    expect(instruction).toContain("合成品牌");
    expect(instruction).toContain("2026-11-21T00:00:00.000Z 至 2026-12-20T00:00:00.000Z");
    expect(instruction).toContain("库存核查、分类排序、推广风险和选品建议");
    expect(instruction).toContain("shared、unmatched、ambiguous 或销量缺失不得补值或分摊");
    expect(instruction).toContain("status=sent");
    expect(instruction).toContain("缺失、冲突、过期或不可核实的来源逐项列出");
    expect(instruction).toContain("直接在回复中交付可审核建议，不写入文件或台账");
  });
});
