import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { configGroupForSection, configSectionGroups, configSectionIds, isConfigSectionId, scrollToConfigSection } from "./section-navigation";

describe("项目配置区块导航", () => {
  it("接受配置页的十四个稳定区块 ID 并映射到七个横向分组", () => {
    expect(configSectionIds).toHaveLength(14);
    expect(configSectionGroups).toHaveLength(7);
    expect(configGroupForSection("basic")).toBe("brand-info");
    expect(configGroupForSection("brand")).toBe("brand-info");
    expect(configGroupForSection("readme")).toBe("brand-info");
    expect(configGroupForSection("source")).toBe("data-crawl");
    expect(configGroupForSection("crawl")).toBe("data-crawl");
    expect(configGroupForSection("sku-grouping")).toBe("content-processing");
    expect(configGroupForSection("blog-recognition")).toBe("content-processing");
    expect(configGroupForSection("watched-categories")).toBe("content-processing");
    expect(configGroupForSection("categories")).toBe("content-processing");
    expect(configGroupForSection("seo")).toBe("seo-config");
    expect(isConfigSectionId("seo-gsc")).toBe(true);
    expect(configGroupForSection("seo-gsc")).toBe("seo-config");
    expect(configGroupForSection("edm")).toBe("edm-config");
    expect(configGroupForSection("mcp")).toBe("mcp-config");
    expect(configGroupForSection("integrations")).toBe("mcp-config");
    expect(configGroupForSection("files")).toBe("files");
    expect(isConfigSectionId("watched-categories")).toBe(true);
    expect(isConfigSectionId("categories")).toBe(true);
    expect(isConfigSectionId("mcp")).toBe(true);
    expect(isConfigSectionId("files")).toBe(true);
    expect(isConfigSectionId("unknown")).toBe(false);
    expect(isConfigSectionId(null)).toBe(false);
  });

  it("将有效目标滚动到视口起点且不依赖 URL hash", () => {
    const scrollIntoView = vi.fn();
    const root = { getElementById: vi.fn(() => ({ scrollIntoView }) as unknown as HTMLElement) };

    expect(scrollToConfigSection("watched-categories", root)).toBe(true);
    expect(root.getElementById).toHaveBeenCalledWith("watched-categories");
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
  });

  it("缺少目标节点时不抛错", () => {
    const root = { getElementById: vi.fn(() => null) };

    expect(scrollToConfigSection("watched-categories", root)).toBe(false);
  });

  it("页面用顶部横向 Segmented 导航并从路由查询参数处理深链入口", () => {
    const source = readFileSync(new URL("../ProjectSettingsConfigPage.tsx", import.meta.url), "utf8");
    const inventorySource = readFileSync(new URL("../ProductsPage.tsx", import.meta.url), "utf8");
    const categoriesRoute = readFileSync(new URL("../project-settings-categories/route.tsx", import.meta.url), "utf8");
    const filesRoute = readFileSync(new URL("../project-settings-files/route.tsx", import.meta.url), "utf8");

    expect(source).toContain("useSearchParams");
    expect(source).toContain('searchParams.get("section")');
    expect(source).toContain('ariaLabel="项目设置分组"');
    expect(source).toContain('tabIdPrefix="config-group-tab"');
    expect(source).toContain('panelIdPrefix="config-group-panel"');
    expect(source).not.toContain("<Tabs");
    expect(source).toContain("setActiveGroup(configGroupForSection(requestedSection))");
    expect(source).toContain("setPendingScrollSection(requestedSection)");
    expect(source).toContain("scrollToConfigSection(pendingScrollSection)");
    expect(source).not.toContain('href={"#" + target}');
    expect(source).not.toContain("window.location.hash");
    expect(categoriesRoute).toContain("ProjectSettingsConfigPage");
    expect(filesRoute).toContain("ProjectSettingsConfigPage");
    expect(inventorySource).toContain("/settings/config?section=watched-categories");
    expect(inventorySource).not.toContain("/settings/config#watched-categories");
    expect(source).toContain("EDM 首图默认优先采用有效手动首图，也可在 EDM 页面按 SKU 单独切换“Agent 使用”来源。");
  });
});
