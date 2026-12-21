// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { createMockApi } from "../../mock";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { ToastProvider } from "../../components";
import { SeoTodosPanel } from "./seo-todos-panel";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe(target: Element) { this.callback([{ target, contentRect: { width: 1000, height: 400 } } as ResizeObserverEntry], this as unknown as ResizeObserver); }
    unobserve() {} disconnect() {}
  });
  localStorage.clear();
});
afterEach(() => { cleanup(); resetTestApiOverrides(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it("SEO 待办先排序后分页，第 51 项可排入第一页", async () => {
  const api = createMockApi();
  const source = await api.todos!.list("demo");
  const sample = source.items.find((item) => item.finding.rule_id.startsWith("seo."))!;
  api.todos!.list = vi.fn(async () => ({ ...source, scan: { status: "complete" as const, evaluated_at: source.scan.evaluated_at }, items: Array.from({ length: 51 }, (_, index) => ({ ...sample, finding: { ...sample.finding, dedupe_key: `seo:${index}`, title: index === 50 ? "Alpha 待办" : `Zulu 待办 ${String(index).padStart(2, "0")}` } })) }));
  setTestApiOverrides({ api, apiErrorMessage: (_error, fallback) => fallback });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><MemoryRouter><SeoTodosPanel id="demo" /></MemoryRouter></ToastProvider></QueryClientProvider>);
  const table = await screen.findByRole("table");
  fireEvent.click(within(table).getByRole("button", { name: "SEO 待办" }));
  await waitFor(() => expect(table.querySelector("tbody tr[data-row-id] strong")?.textContent).toBe("Alpha 待办"));
  fireEvent.click(within(table).getByRole("button", { name: "SEO 待办" }));
  await waitFor(() => expect(table.querySelector("tbody tr[data-row-id] strong")?.textContent).toBe("Zulu 待办 49"));
});

it("SEO 未完成筛选排除暂缓项，并可单独查看其保存日期", async () => {
  const api = createMockApi();
  const source = await api.todos!.list("demo");
  const sample = source.items.find((item) => item.finding.rule_id.startsWith("seo."))!;
  api.todos!.list = vi.fn(async () => ({
    ...source,
    scan: { status: "complete" as const, evaluated_at: source.scan.evaluated_at },
    items: [
      { ...sample, finding: { ...sample.finding, dedupe_key: "seo:active", title: "可处理问题" }, state: { ...sample.state, status: "open" as const, deferred_until: undefined, defer_reason: undefined } },
      { ...sample, finding: { ...sample.finding, dedupe_key: "seo:deferred", title: "暂缓问题" }, state: { ...sample.state, status: "open" as const, deferred_until: "2030-01-15" as const, defer_reason: "等待资料" } },
    ],
  }));
  setTestApiOverrides({ api, apiErrorMessage: (_error, fallback) => fallback });
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider><MemoryRouter><SeoTodosPanel id="demo" /></MemoryRouter></ToastProvider></QueryClientProvider>);
  const table = await screen.findByRole("table");
  expect(within(table).getByText("可处理问题")).toBeTruthy();
  expect(within(table).queryByText("暂缓问题")).toBeNull();
  fireEvent.click(screen.getByRole("combobox", { name: "SEO 待办状态筛选" }));
  fireEvent.click(await screen.findByRole("option", { name: "暂缓中" }));
  expect(await within(table).findByText("暂缓问题")).toBeTruthy();
  expect(within(table).getByText("暂缓至 2030-01-15")).toBeTruthy();
});
