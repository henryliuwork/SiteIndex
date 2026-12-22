import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { configGroupForSection, configSectionGroups, configSectionIds, isConfigSectionId, scrollToConfigSection } from "./section-navigation";

describe("项目配置区块导航", () => {
  it("接受配置页的十三个稳定区块 ID（含合并后的 README）", () => {
    expect(configSectionIds).toHaveLength(13);
    expect(configSectionGroups).toHaveLength(5);
    expect(configGroupForSection("readme")).toBe("basic-brand");
    expect(configGroupForSection("blog-recognition")).toBe("sources-crawl");
    expect(configGroupForSection("categories")).toBe("products-categories");
    expect(configGroupForSection("integrations")).toBe("content-integrations");
    expect(configGroupForSection("files")).toBe("files");
    expect(isConfigSectionId("watched-categories")).toBe(true);
    expect(isConfigSectionId("categories")).toBe(true);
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

  it("页面用按钮导航并从路由查询参数处理库存页入口", () => {
    const source = readFileSync(new URL("../ProjectSettingsConfigPage.tsx", import.meta.url), "utf8");
    const inventorySource = readFileSync(new URL("../ProductsPage.tsx", import.meta.url), "utf8");
    const categoriesRoute = readFileSync(new URL("../project-settings-categories/route.tsx", import.meta.url), "utf8");
    const filesRoute = readFileSync(new URL("../project-settings-files/route.tsx", import.meta.url), "utf8");

    expect(source).toContain("useSearchParams");
    expect(source).toContain('searchParams.get("section")');
    expect(source).toContain('aria-label="项目设置分组"');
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
    expect(source).toContain("未单独选择时优先使用有效手动首图，再使用抓取首图");
  });
});
