import { describe, expect, it } from "vitest";
import { resolveRouteReadinessMode, settingsNavigationGroups } from "../check";
import { configSectionGroups } from "../../src/pages/project-settings-config/section-navigation";

describe("ui:check project settings navigation", () => {
  it("waits for page content on config and tables on direct table routes before tabs are visible", () => {
    expect(resolveRouteReadinessMode("project-settings-config", true, false)).toBe("page");
    expect(resolveRouteReadinessMode("project-settings-categories", true, false)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-files", true, false)).toBe("data");
  });

  it("uses visible page content for the seven-group configuration route", () => {
    expect(resolveRouteReadinessMode("project-settings-config", true, true)).toBe("page");
    expect(resolveRouteReadinessMode("project-settings-categories", true, true)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-files", true, true)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-runs", false, true)).toBe("page");
  });

  it("covers each settings group and marks the two table-bearing groups", () => {
    expect(settingsNavigationGroups.map(({ id, label }) => [id, label]))
      .toEqual(configSectionGroups.map(({ id, label }) => [id, label]));
    expect(settingsNavigationGroups.map(({ id, hasDataTable }, index) => [id, configSectionGroups[index]?.sections.length, hasDataTable])).toEqual([
      ["brand-info", 3, false],
      ["data-crawl", 2, false],
      ["content-processing", 4, true],
      ["seo-config", 1, false],
      ["edm-config", 1, false],
      ["mcp-config", 2, false],
      ["files", 1, true],
    ]);
  });
});
