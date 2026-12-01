import { describe, expect, it } from "vitest";
import { resolveRouteReadinessMode, settingsNavigationGroups } from "../check";

describe("ui:check project settings navigation", () => {
  it("keeps legacy settings and direct table routes on table readiness", () => {
    expect(resolveRouteReadinessMode("project-settings-config", true, false)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-categories", true, false)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-files", true, false)).toBe("data");
  });

  it("uses visible page content for the six-group configuration route", () => {
    expect(resolveRouteReadinessMode("project-settings-config", true, true)).toBe("page");
    expect(resolveRouteReadinessMode("project-settings-categories", true, true)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-files", true, true)).toBe("data");
    expect(resolveRouteReadinessMode("project-settings-runs", false, true)).toBe("page");
  });

  it("covers each settings group and marks the two table-bearing groups", () => {
    expect(settingsNavigationGroups.map(({ id, sectionCount, hasDataTable }) => [id, sectionCount, hasDataTable])).toEqual([
      ["basic-brand", 2, false],
      ["sources-crawl", 3, false],
      ["products-categories", 3, true],
      ["content-marketing", 2, false],
      ["integrations", 1, false],
      ["files", 1, true],
    ]);
  });
});
