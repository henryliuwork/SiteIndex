// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import type { ProjectTodosResult, SiteIndexApi } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../../api";
import { createMockApi } from "../../mock";
import { ProjectTodosPage } from "../ProjectTodosPage";
import { ToastProvider } from "../../components/overlays";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return 400;
  });
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly callback: ResizeObserverCallback) {}
    observe(target: Element): void {
      this.callback([{ target, contentRect: { width: 800, height: 400 } } as ResizeObserverEntry], this as unknown as ResizeObserver);
    }
    unobserve(): void {}
    disconnect(): void {}
  });
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  resetTestApiOverrides();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderTodos(configure?: (todos: NonNullable<SiteIndexApi["todos"]>) => void, omitTodos = false, initialPath = "/p/demo/todos") {
  const mockApi = createMockApi();
  if (configure && mockApi.todos) configure(mockApi.todos);
  if (omitTodos) mockApi.todos = undefined;
  setTestApiOverrides({
    api: mockApi,
    isMockApi: true,
    apiErrorMessage: (_error: unknown, fallback: string) => fallback,
    apiErrorDetails: (error: unknown) => error instanceof Error ? { message: error.message } : null,
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <MemoryRouter initialEntries={[initialPath]}>
          <Routes><Route path="/p/:id/todos" element={<ProjectTodosPage />} /></Routes>
        </MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return Object.assign(mockApi, { testClient: client });
}

describe("ProjectTodosPage", () => {
  it("页头复制每日简报和本周任务指令，分别调用当前项目命令", async () => {
    const mockApi = await renderTodos();
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "每日经营简报" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    expect(copyText.mock.calls[0]?.[0]).toContain("--period daily --json");
    expect(copyText.mock.calls[0]?.[0]).toContain("siteindex-data");
    expect(await screen.findByText("每日经营简报指令已复制。")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "复制指令" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "本周优先任务" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(2));
    expect(copyText.mock.calls[1]?.[0]).toContain("--period weekly --json");
    expect(copyText.mock.calls[1]?.[0]).toContain("最多 5 项");
  });

  it("单条复核指令使用已保存状态和来源，有未保存草稿时不派发", async () => {
    const mockApi = await renderTodos();
    const copyText = vi.spyOn(mockApi.shell, "copyText");
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    fireEvent.change(await screen.findByRole("textbox", { name: "编辑待办备注" }), { target: { value: "未保存的合成备注" } });
    fireEvent.click(screen.getByRole("combobox", { name: "更新待办状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "已完成" }));
    const copyButton = await screen.findByRole("button", { name: "复制复核指令" }) as HTMLButtonElement;
    expect(copyButton.disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "编辑待办备注" }), { target: { value: "等待内容负责人确认新版标题。" } });
    fireEvent.click(screen.getByRole("combobox", { name: "更新待办状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "待复核" }));
    expect(copyButton.disabled).toBe(false);
    fireEvent.click(copyButton);

    await waitFor(() => expect(copyText).toHaveBeenCalledTimes(1));
    const copied = String(copyText.mock.calls[0]?.[0]);
    expect(copied).toContain("demo:seo.title-review:https://demo-store.example.test/products/demo-item-001");
    expect(copied).toContain("已保存状态：pending_review（待复核）");
    expect(copied).toContain("seoPages");
    expect(copied).toContain("2026-11-13T07:40:00.000Z");
    expect(copied).not.toContain("未保存的合成备注");
    expect(copied).not.toContain("已完成");
    expect(await screen.findByText("复核指令已复制。")).toBeTruthy();
  });

  it("待处理单条显示执行指令，复制失败时提示错误", async () => {
    const mockApi = await renderTodos();
    vi.spyOn(mockApi.shell, "copyText").mockRejectedValue(new Error("合成剪贴板故障"));
    fireEvent.click(await screen.findByText("库存状态与 Feed 记录不一致"));
    expect(await screen.findByRole("button", { name: "复制执行指令" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "复制执行指令" }));
    await waitFor(() => expect(document.body.textContent).toContain("执行指令复制失败，剪贴板未更新。"));
  });

  it("待办可单独暂缓和取消，暂缓项不进入未完成派发且未保存决定不能复制执行指令", async () => {
    const targetKey = "demo:inventory.stock-mismatch:DEMO001CP01";
    const updates: unknown[] = [];
    const mockApi = await renderTodos((todos) => {
      const originalList = todos.list.bind(todos);
      const originalUpdate = todos.update.bind(todos);
      let initialized = false;
      todos.list = async (id) => {
        if (!initialized) {
          initialized = true;
          await originalUpdate(id, { dedupe_key: targetKey, deferred_until: "2030-01-15", defer_reason: "等合成来源刷新" });
        }
        return originalList(id);
      };
      todos.update = async (id, input) => {
        updates.push(input);
        return originalUpdate(id, input);
      };
    });
    const copyText = vi.spyOn(mockApi.shell, "copyText");

    fireEvent.click(await screen.findByRole("combobox", { name: "待办状态筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "未完成" }));
    expect(screen.queryByText("库存状态与 Feed 记录不一致")).toBeNull();
    fireEvent.click(screen.getByRole("combobox", { name: "待办状态筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "暂缓中" }));
    expect(await screen.findByText("暂缓至 01-15")).toBeTruthy();
    fireEvent.click(screen.getByText("库存状态与 Feed 记录不一致"));
    expect(await screen.findByText("等合成来源刷新")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "复制暂缓说明" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "复制执行指令" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "复制暂缓说明" }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith(expect.stringContaining("此项目前不派发、不执行")));

    fireEvent.click(screen.getByRole("button", { name: "取消暂缓" }));
    expect(await screen.findByText("暂缓已取消。" )).toBeTruthy();
    expect(await screen.findByText("取消暂缓（原暂缓至 2030-01-15）")).toBeTruthy();
    expect(await screen.findByRole("button", { name: "复制执行指令" })).toBeTruthy();
    expect(updates.at(-1)).toEqual({ dedupe_key: targetKey, deferred_until: null });
  });

  it("按对象打开后一次保存状态、备注和暂缓，摘要可筛选高优项", async () => {
    const mock = await renderTodos(undefined, false, "/p/demo/todos?subject=DEMO001CP01");
    const update = vi.spyOn(mock.todos!, "update");
    fireEvent.click(await screen.findByRole("combobox", { name: "更新待办状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "进行中" }));
    fireEvent.change(screen.getByLabelText("编辑待办备注"), { target: { value: "核查中" } });
    fireEvent.change(screen.getByLabelText("暂缓至"), { target: { value: "2030-02-20" } });
    fireEvent.change(screen.getByLabelText("暂缓原因"), { target: { value: "等待数据" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    await screen.findByText("待办修改已保存。");
    expect(update).toHaveBeenCalledTimes(2);
    expect((await mock.todos!.list("demo")).items[0]?.state).toMatchObject({
      status: "in_progress", note: "核查中", deferred_until: "2030-02-20", defer_reason: "等待数据",
    });
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    fireEvent.click(await screen.findByRole("button", { name: /^高优/ }));
    expect(await screen.findByText("没有匹配的待办")).toBeTruthy();
  });

  it("备注已保存但暂缓失败时显示部分结果，并保留决定供单独重试", async () => {
    const mock = await renderTodos();
    const original = mock.todos!.update;
    const update = vi.spyOn(mock.todos!, "update").mockImplementationOnce(original).mockRejectedValueOnce(new Error("模拟失败"));
    fireEvent.click(await screen.findByText("库存状态与 Feed 记录不一致"));
    fireEvent.change(await screen.findByLabelText("编辑待办备注"), { target: { value: "等待处理" } });
    fireEvent.change(screen.getByLabelText("暂缓至"), { target: { value: "2030-03-20" } });
    fireEvent.change(screen.getByLabelText("暂缓原因"), { target: { value: "等待反馈" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByText(/状态或备注已保存，暂缓未保存/)).toBeTruthy();
    const save = await screen.findByRole("button", { name: "保存修改" });
    expect((screen.getByLabelText("暂缓原因") as HTMLTextAreaElement).value).toBe("等待反馈");
    fireEvent.click(save);
    await screen.findByText("待办修改已保存。");
    expect(update).toHaveBeenCalledTimes(3);
    expect(update.mock.calls[2]).toEqual(update.mock.calls[1]);
  });

  it("人工检查项按项目保存，完成后重读不会重开，停用后隐藏", async () => {
    const todos = createMockApi().todos!;
    const rule = { id: "custom.demo", name: "核对首页横幅", severity: "mid", module: "custom", enabled: true } as const;
    await todos.saveRules!("demo", { disabled_builtin_ids: [], custom_rules: [rule] });
    const manual = async (id: string) => (await todos.list(id)).items.find((item) => item.finding.subject.kind === "manual_check");
    expect((await manual("demo"))?.finding.subject).toEqual({ kind: "manual_check", key: rule.id, label: rule.name });
    expect(await manual("other")).toBeUndefined();
    const dedupe_key = "custom:custom.demo";
    await todos.update("demo", { dedupe_key, deferred_until: "2030-02-20", defer_reason: "等待确认" });
    expect((await manual("demo"))?.state.deferred_until).toBe("2030-02-20");
    await todos.update("demo", { dedupe_key, status: "done", note: "已核对" });
    expect((await manual("demo"))?.state).toMatchObject({ status: "done", note: "已核对" });
    expect((await manual("demo"))?.state.deferred_until).toBeUndefined();
    await todos.saveRules!("demo", { disabled_builtin_ids: [], custom_rules: [{ ...rule, enabled: false }] });
    expect(await manual("demo")).toBeUndefined();
  });

  it("暂缓日期与原因独立保存，未保存的决定会禁用单条派发", async () => {
    const mockApi = await renderTodos();
    const update = vi.spyOn(mockApi.todos!, "update");
    fireEvent.click(await screen.findByText("库存状态与 Feed 记录不一致"));
    const copyButton = await screen.findByRole("button", { name: "复制执行指令" });
    fireEvent.change(screen.getByLabelText("暂缓至"), { target: { value: "2030-02-20" } });
    fireEvent.change(screen.getByRole("textbox", { name: "暂缓原因" }), { target: { value: "等合成证据" } });
    expect((copyButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));
    expect(await screen.findByText("待办修改已保存。")).toBeTruthy();
    expect(await screen.findByText("暂缓至 02-20")).toBeTruthy();
    expect(await screen.findByText("暂缓至 2030-02-20：等合成证据")).toBeTruthy();
    expect(update).toHaveBeenLastCalledWith("demo", {
      dedupe_key: "demo:inventory.stock-mismatch:DEMO001CP01",
      deferred_until: "2030-02-20",
      defer_reason: "等合成证据",
    });
  });

  it("详情从最新 key 派生，刷新保留草稿，关闭需要确认", async () => {
    const api = await renderTodos();
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    const note = await screen.findByRole("textbox", { name: "编辑待办备注" });
    fireEvent.change(note, { target: { value: "未保存草稿" } });
    const current = api.testClient.getQueryData<ProjectTodosResult>(["project-todos", "demo"])!;
    api.testClient.setQueryData(["project-todos", "demo"], { ...current, items: current.items.map((item) => ({ ...item, finding: { ...item.finding, title: "刷新后的待办" } })) });
    expect(await screen.findByRole("heading", { name: "刷新后的待办" })).toBeTruthy();
    expect((note as HTMLTextAreaElement).value).toBe("未保存草稿");
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    expect(await screen.findByRole("dialog", { name: "放弃未保存的修改？" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "继续编辑" }));
    expect((note as HTMLTextAreaElement).value).toBe("未保存草稿");
    api.testClient.setQueryData(["project-todos", "demo"], { ...current, items: [] });
    expect(await screen.findByText("待办已不在最新结果中")).toBeTruthy();
    expect(screen.queryByRole("heading", { name: "刷新后的待办" })).toBeNull();
  });

  it("来源链接带对象定位，自定义规则明确为人工检查项", async () => {
    await renderTodos();
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    const drawer = await screen.findByRole("dialog");
    const source = within(drawer).getByRole("link", { name: "SEO 页面" });
    expect(source.getAttribute("href")).toBe("/p/demo/seo?q=https%3A%2F%2Fdemo-store.example.test%2Fproducts%2Fdemo-item-001");
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    fireEvent.click(screen.getByRole("button", { name: "规则配置" }));
    expect(await screen.findByRole("heading", { name: "新建人工检查项" })).toBeTruthy();
    expect(screen.getByText("跟踪规则需人工核对，不会自动扫描或判定通过。")).toBeTruthy();
  });
  it("待办标题排序后应重排数据行，而不是只更新表头箭头", async () => {
    await renderTodos((todos) => {
      const originalList = todos.list.bind(todos);
      todos.list = async (id) => {
        const result = await originalList(id);
        const [first, second] = result.items;
        return {
          ...result,
          items: [
            { ...first!, finding: { ...first!.finding, title: "Zulu 虚构待办" } },
            { ...second!, finding: { ...second!.finding, title: "Alpha 虚构待办" } },
          ],
        };
      };
    });
    const table = await screen.findByRole("table");
    fireEvent.click(await within(table).findByRole("button", { name: "待办事项" }));

    await waitFor(() => expect(table.querySelector(".si-table tbody tr[data-row-id] .si-todo-finding-cell strong")?.textContent).toBe("Alpha 虚构待办"));
  });

  it("待办先排序再分页，后页的字母最小项能进入第一页", async () => {
    await renderTodos((todos) => {
      const originalList = todos.list.bind(todos);
      todos.list = async (id) => {
        const result = await originalList(id);
        const sample = result.items[0]!;
        return {
          ...result,
          items: Array.from({ length: 51 }, (_, index) => ({
            ...sample,
            finding: {
              ...sample.finding,
              dedupe_key: `demo:sort-${index}`,
              title: index === 50 ? "Alpha 虚构待办" : `Zulu 虚构待办 ${String(index).padStart(2, "0")}`,
            },
          })),
        };
      };
    });
    const table = await screen.findByRole("table");
    fireEvent.click(await within(table).findByRole("button", { name: "待办事项" }));
    await waitFor(() => expect(table.querySelector(".si-table tbody tr[data-row-id] .si-todo-finding-cell strong")?.textContent).toBe("Alpha 虚构待办"));
  });

  it("显示规则状态、来源、备注和操作历史", async () => {
    const mockApi = await renderTodos();
    const history = vi.spyOn(mockApi.todos!, "history");
    const seoTab = await screen.findByRole("tab", { name: "SEO" });
    const todosPanel = await screen.findByRole("tabpanel");
    const frame = document.querySelector(".si-page-frame-project.is-table");
    expect(frame?.querySelector(".si-page-frame-header .si-project-header-single")).toBeTruthy();
    expect(frame?.querySelector(".si-page-frame-body .si-project-todos-page .si-tab-panel")).toBeTruthy();
    expect(seoTab.getAttribute("aria-selected")).toBe("true");
    expect(todosPanel).toBeTruthy();
    expect(screen.queryByText("返回项目概览")).toBeNull();
    expect(screen.queryByText("虚构演示数据")).toBeNull();

    fireEvent.click(await screen.findByText("页面标题需要复核"));

    expect(await screen.findByRole("heading", { name: "状态与备注" })).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "编辑待办备注" }) as HTMLTextAreaElement).value).toBe("等待内容负责人确认新版标题。");
    expect(screen.getByText("SEO 页面")).toBeTruthy();
    expect(screen.queryByText("seoPages")).toBeNull();
    expect(screen.getByText("记录：https://demo-store.example.test/products/demo-item-001")).toBeTruthy();
    expect(await screen.findByText("状态：待处理 → 待复核")).toBeTruthy();
    expect(history).toHaveBeenCalledWith("demo", "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001");
  });

  it("按状态和规则文本筛选虚构待办", async () => {
    await renderTodos();
    fireEvent.click(await screen.findByRole("combobox", { name: "待办状态筛选" }));
    fireEvent.click(await screen.findByRole("option", { name: "已忽略" }));

    expect(await screen.findByText("价格历史存在日期缺口")).toBeTruthy();
    expect(screen.queryByText("库存状态与 Feed 记录不一致")).toBeNull();
    const input = screen.getByRole("searchbox", { name: "搜索项目待办" }) as HTMLInputElement;
    input.focus();
    fireEvent.change(input, { target: { value: "DEMO002CP01" } });
    expect(await screen.findByText("价格历史存在日期缺口")).toBeTruthy();
    expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value: "DEMO002CP01" });
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索项目待办" }), { target: { value: "not-a-demo-sku" } });
    expect(await screen.findByText("没有匹配的待办")).toBeTruthy();
  });

  it("本地筛选每隔 100ms 输入 abc 时保持搜索框焦点和表格行", async () => {
    await renderTodos((todos) => {
      const originalList = todos.list.bind(todos);
      todos.list = async (id) => {
        const result = await originalList(id);
        return { ...result, items: result.items.map((item, index) => index === 0
          ? { ...item, finding: { ...item.finding, title: "abc 虚构待办" } } : item) };
      };
    });
    const table = await screen.findByRole("region", { name: "project.todos 数据表" });
    const input = within(table).getByRole("searchbox", { name: "搜索项目待办" }) as HTMLInputElement;
    await within(table).findByText("abc 虚构待办");
    input.focus();
    for (const value of ["a", "ab", "abc"]) {
      fireEvent.change(input, { target: { value } });
      expect({ mounted: input.isConnected, focused: document.activeElement === input, value: input.value }).toEqual({ mounted: true, focused: true, value });
      expect(within(table).queryByText("正在读取项目待办…")).toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(table.isConnected).toBe(true);
    expect(within(table).getByText("abc 虚构待办")).toBeTruthy();
    expect(within(table).queryByText("正在读取项目待办…")).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("概览深链选中未完成待办并打开对应详情", async () => {
    const key = "demo:inventory.stock-mismatch:DEMO001CP01";
    await renderTodos(undefined, false, `/p/demo/todos?status=active&todo=${encodeURIComponent(key)}`);
    expect(await screen.findByRole("heading", { name: "状态与备注" })).toBeTruthy();
    expect(screen.getByRole("dialog", { name: "库存状态与 Feed 记录不一致" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "关闭抽屉" }));
    await waitFor(() => expect(screen.getByRole("combobox", { name: "待办状态筛选" }).textContent).toContain("未完成"));
    expect(screen.queryByText("价格历史存在日期缺口")).toBeNull();
  });

  it("区分完整空结果与尚未运行的规则检查", async () => {
    await renderTodos((todos) => {
      todos.list = async () => ({ items: [], scan: { status: "complete", evaluated_at: "2026-11-13T08:00:00.000Z" } });
    });
    expect(await screen.findByText("当前没有待办")).toBeTruthy();
    expect(screen.queryByText("规则检查尚未运行")).toBeNull();

  });

  it("尚未运行时明确说明空列表不能证明没有待办", async () => {
    await renderTodos((todos) => {
      todos.list = async () => ({ items: [], scan: { status: "not_run", evaluated_at: null } });
    });
    expect(await screen.findByText("没有可用的检查结果")).toBeTruthy();
    expect(screen.getByText("运行一次规则检查后，可信的结果会显示在这里。")).toBeTruthy();
  });

  it.each([
    ["partial", "检查结果不完整", "暂时没有可确认的待办"],
    ["failed", "规则检查失败", "检查失败，无法确认待办状态"],
  ] as const)("%s 检查空结果显示提醒，而不是已完成状态", async (status, notice, emptyTitle) => {
    await renderTodos((todos) => {
      todos.list = async () => ({ items: [], scan: { status, evaluated_at: "2026-11-13T08:00:00.000Z" } });
    });
    expect(await screen.findByText(notice)).toBeTruthy();
    expect(screen.getByText(emptyTitle)).toBeTruthy();
    expect(screen.queryByText("当前没有待办")).toBeNull();
  });

  it("桌面待办 API 缺失时说明接线状态，不渲染假空数据", async () => {
    await renderTodos(undefined, true);

    expect(await screen.findByText("当前运行环境尚未接入项目待办")).toBeTruthy();
    expect(document.querySelector(".si-page-frame-project.is-content .si-project-todos-page")).toBeTruthy();
    expect(screen.queryByRole("table")).toBeNull();
  });

  it("操作记录 API 缺失时保留待办详情并说明未接入", async () => {
    await renderTodos((todos) => { delete (todos as Partial<typeof todos>).history; });

    fireEvent.click(await screen.findByText("页面标题需要复核"));
    expect(await screen.findByText("操作记录接口尚未接入")).toBeTruthy();
    expect((screen.getByRole("textbox", { name: "编辑待办备注" }) as HTMLTextAreaElement).value).toBe("等待内容负责人确认新版标题。");
  });

  it("保存状态后刷新列表与操作记录并提示成功", async () => {
    const mockApi = await renderTodos();
    const list = vi.spyOn(mockApi.todos!, "list");
    const originalUpdate = mockApi.todos!.update.bind(mockApi.todos);
    let finishUpdate!: () => void;
    const updateGate = new Promise<void>((resolve) => { finishUpdate = resolve; });
    const update = vi.spyOn(mockApi.todos!, "update").mockImplementation(async (projectId, input) => {
      await updateGate;
      return originalUpdate(projectId, input);
    });
    const history = vi.spyOn(mockApi.todos!, "history");
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    const listCallsBeforeSave = list.mock.calls.length;
    const historyCallsBeforeSave = history.mock.calls.length;

    fireEvent.click(await screen.findByRole("combobox", { name: "更新待办状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "已完成" }));
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(await screen.findAllByRole("button", { name: "正在保存…" })).toHaveLength(1);
    finishUpdate();
    expect(await screen.findByText("待办修改已保存。")).toBeTruthy();
    expect(update).toHaveBeenCalledWith("demo", {
      dedupe_key: "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001",
      status: "done",
    });
    expect(await screen.findByText("状态：待复核 → 已完成")).toBeTruthy();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(listCallsBeforeSave));
    await waitFor(() => expect(history.mock.calls.length).toBeGreaterThan(historyCallsBeforeSave));
    expect(screen.getAllByText("已完成").length).toBeGreaterThanOrEqual(2);
  });

  it("保存备注后刷新操作记录并提示成功", async () => {
    const mockApi = await renderTodos();
    const list = vi.spyOn(mockApi.todos!, "list");
    const update = vi.spyOn(mockApi.todos!, "update");
    const history = vi.spyOn(mockApi.todos!, "history");
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    const listCallsBeforeSave = list.mock.calls.length;
    fireEvent.change(screen.getByRole("textbox", { name: "编辑待办备注" }), { target: { value: "复核演示页面的新版标题。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(await screen.findByText("待办修改已保存。")).toBeTruthy();
    expect(update).toHaveBeenCalledWith("demo", {
      dedupe_key: "demo:seo.title-review:https://demo-store.example.test/products/demo-item-001",
      note: "复核演示页面的新版标题。",
    });
    expect(await screen.findByText("更新备注：复核演示页面的新版标题。")).toBeTruthy();
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(listCallsBeforeSave));
    await waitFor(() => expect(history.mock.calls.length).toBeGreaterThanOrEqual(2));
  });

  it("状态保存失败时保留原状态并提供失败反馈", async () => {
    const mockApi = await renderTodos();
    vi.spyOn(mockApi.todos!, "update").mockRejectedValue(new Error("mock save failed"));
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    fireEvent.click(await screen.findByRole("combobox", { name: "更新待办状态" }));
    fireEvent.click(await screen.findByRole("option", { name: "已完成" }));
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(await screen.findByText("待办修改保存失败，请重试。")).toBeTruthy();
    expect(screen.getAllByText("待复核").length).toBeGreaterThan(0);
  });

  it("备注保存失败时保留草稿并提供失败反馈", async () => {
    const mockApi = await renderTodos();
    vi.spyOn(mockApi.todos!, "update").mockRejectedValue(new Error("mock note save failed"));
    fireEvent.click(await screen.findByText("页面标题需要复核"));
    const note = screen.getByRole("textbox", { name: "编辑待办备注" });
    fireEvent.change(note, { target: { value: "保留待重试的虚构备注。" } });
    fireEvent.click(screen.getByRole("button", { name: "保存修改" }));

    expect(await screen.findByText("待办修改保存失败，请重试。")).toBeTruthy();
    expect((note as HTMLTextAreaElement).value).toBe("保留待重试的虚构备注。");
  });

  it("更新 API 缺失时保留只读详情并明确提示", async () => {
    await renderTodos((todos) => { delete (todos as Partial<typeof todos>).update; });
    fireEvent.click(await screen.findByText("页面标题需要复核"));

    expect(await screen.findByText("待办编辑接口尚未接入")).toBeTruthy();
    expect(screen.queryByRole("combobox", { name: "更新待办状态" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "编辑待办备注" })).toBeNull();
  });

  it("列表失败可重试，且失败不显示为无待办", async () => {
    let calls = 0;
    await renderTodos((todos) => {
      const result: ProjectTodosResult = {
        items: [],
        scan: { status: "complete", evaluated_at: "2026-11-13T08:00:00.000Z" },
      };
      todos.list = async () => {
        calls += 1;
        if (calls === 1) throw new Error("演示列表暂不可用");
        return result;
      };
    });

    expect(await screen.findByText("项目待办读取失败")).toBeTruthy();
    expect(document.querySelector(".si-page-frame-project.is-content .si-project-todos-page")).toBeTruthy();
    expect(screen.queryByText("当前没有待办")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("当前没有待办")).toBeTruthy();
  });

  it("操作记录读取失败时提供单独重试入口", async () => {
    let historyCalls = 0;
    await renderTodos((todos) => {
      todos.history = async () => {
        historyCalls += 1;
        if (historyCalls === 1) throw new Error("演示历史暂不可用");
        return [];
      };
    });

    fireEvent.click(await screen.findByText("页面标题需要复核"));
    expect(await screen.findByText("操作记录读取失败")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("暂无操作记录")).toBeTruthy();
  });
});
