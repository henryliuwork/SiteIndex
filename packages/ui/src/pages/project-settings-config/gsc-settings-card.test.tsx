// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GscSettingsCard } from "./gsc-settings-card";

afterEach(cleanup);

describe("GSC 项目设置", () => {
  it("说明本地只读分析快照来源，不提供连接和同步操作", () => {
    render(<GscSettingsCard />);
    const card = screen.getByRole("region", { name: "分析快照数据源（GSC / GA4）" });
    expect(card.id).toBe("seo-gsc");
    expect(card.textContent).toContain("analytics/gsc.json");
    expect(card.textContent).toContain("analytics/ga4.json");
    expect(card.textContent).toContain("只读");
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });
});
