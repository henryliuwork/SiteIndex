import { describe, expect, it, vi } from "vitest";
import type { Keyword, SeoIssue, SeoLink } from "@siteindex/shared";
import { createMockApi } from "../../mock";
import { buildContentUpdateBrief } from "./update-brief";
import { analyticsForPage } from "../analytics/fixtures";
import { formatDateTime } from "../../components";

describe("内容更新简报", () => {
  it("整理文章、待处理问题、目标关键词、内链来源与本地起草指引", async () => {
    const api = createMockApi();
    const article = (await api.content.listBlog("demo", { page: 1, pageSize: 1, filters: {} })).rows[0]!;
    const issue: SeoIssue = {
      url: article.url, rule: "title_missing", severity: "high", detail: "页面缺少标题。", status: "open",
      first_seen: "2026-10-01", last_seen: "2026-10-08",
    };
    const keyword: Keyword = {
      keyword: "虚构主题指南", target_url: article.url, role: "primary", intent: "informational", cluster: "虚构主题",
      status: "live", updated_at: "2026-10-07",
    };
    const link: SeoLink = {
      from: article.url, to: "https://demo-store.example.test/collections/demo-category-1", anchor: "查看分类",
      to_type: "collection",
    };
    api.seo.listIssues = vi.fn(async () => ({ rows: [issue], total: 1 }));
    api.content.listKeywords = vi.fn(async () => ({ rows: [keyword], total: 1 }));
    api.seo.listLinks = vi.fn(async () => ({ rows: [link], total: 1 }));

    const brief = await buildContentUpdateBrief(api, "demo", article.url, article);

    expect(brief.text).toContain(`页面 URL：${article.url}`);
    expect(brief.text).toContain("Title 缺失");
    expect(brief.text).toContain("虚构主题指南");
    expect(brief.text).toContain("出链：https://demo-store.example.test/collections/demo-category-1（锚文本：查看分类）");
    expect(brief.text).toContain(`最近抓取 ${article.last_crawled}`);
    expect(brief.text).toContain("## 已有分析快照");
    expect(brief.text).not.toContain("当前 UI 接口没有");
    expect(brief.text).not.toContain("_site-index/gsc/history.json");
    expect(brief.text).toContain("GSC 分析快照缺失");
    expect(brief.text).toContain("在本地起草更新稿");
    expect(brief.text).toContain("回到同一 URL 复核");
    expect(brief.missingFields).toContain("GSC 分析快照缺失");
  });

  it("将唯一匹配的 GA4 与 Search Console 页面指标及各自来源时间写入简报", async () => {
    const api = createMockApi();
    const article = (await api.content.listBlog("demo", { page: 1, pageSize: 1, filters: {} })).rows[0]!;
    const analytics = analyticsForPage(article.url);
    const brief = await buildContentUpdateBrief(api, "demo", article.url, article, undefined, analytics);

    expect(brief.text).toContain("会话 17；活跃用户 11；关键事件 2");
    expect(brief.text).toContain("点击 5；展现 82；点击率 6.1%；平均排名 7.6");
    expect(brief.text).toContain(`2026-11-01 至 2026-11-28；更新时间：${formatDateTime("2026-11-29T12:30:00Z")}`);
    expect(brief.text).toContain(`2026-10-31 至 2026-11-27；更新时间：${formatDateTime("2026-11-29T13:45:00Z")}`);
    expect(brief.missingFields).not.toContain("GA4 分析快照缺失");
    expect(brief.missingFields).not.toContain("GSC 分析快照缺失");
  });

  it("读取失败与无结果会作为缺失状态写进简报而不伪装为空数据", async () => {
    const api = createMockApi();
    api.seo.listIssues = vi.fn(async () => { throw new Error("synthetic issue failure"); });
    api.content.listKeywords = vi.fn(async () => ({ rows: [], total: 0 }));
    api.seo.listLinks = vi.fn(async () => { throw new Error("synthetic link failure"); });

    const brief = await buildContentUpdateBrief(api, "demo", "https://demo-store.example.test/blog/synthetic-article", null, "虚构文章标题");

    expect(brief.text).toContain("SEO 问题台账当前不可读取，无法确认问题列表。");
    expect(brief.text).toContain("SEO 内链索引当前不可读取。");
    expect(brief.missingFields).toContain("SEO 问题台账读取失败");
    expect(brief.missingFields).toContain("SEO 内链索引读取失败");
    expect(brief.text).not.toContain("当前问题台账没有该 URL 的待处理 SEO 问题");
  });
});
