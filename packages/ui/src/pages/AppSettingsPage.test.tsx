// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import type { AppSettings, AppSettingsSnapshot } from "@siteindex/shared";
import { resetTestApiOverrides, setTestApiOverrides } from "../api";
import { createMockApi } from "../mock";
import { AppSettingsPage } from "./AppSettingsPage";
import { ToastProvider } from "../components/overlays";

type CredentialState = "configured" | "not_configured" | "needs_reentry" | "unavailable";
interface CredentialBridgeMock {
  status: ReturnType<typeof vi.fn<(siteUrl: string) => Promise<{ state: CredentialState }>>>;
  save: ReturnType<typeof vi.fn<(input: { siteUrl: string; username: string; applicationPassword: string }) => Promise<void>>>;
  clear: ReturnType<typeof vi.fn<(siteUrl: string) => Promise<void>>>;
  states: Map<string, CredentialState>;
}

function createCredentialBridge(initial: CredentialState = "not_configured"): CredentialBridgeMock {
  const states = new Map<string, CredentialState>();
  const status = vi.fn(async (siteUrl: string) => ({ state: states.get(siteUrl) ?? initial }));
  const save = vi.fn(async ({ siteUrl }: { siteUrl: string; username: string; applicationPassword: string }) => {
    states.set(siteUrl, "configured");
  });
  const clear = vi.fn(async (siteUrl: string) => { states.set(siteUrl, "not_configured"); });
  return { status, save, clear, states };
}

type CredentialBridgeInput = Partial<Pick<CredentialBridgeMock, "status" | "save" | "clear">>;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, "siteindexWindow");
  resetTestApiOverrides();
});

async function renderSettings(options: { route?: string; settings?: AppSettings; wordpress?: boolean; bridge?: CredentialBridgeInput | null } = {}) {
  const mockApi = createMockApi({ wordpressImageHostDemo: options.wordpress ?? false });
  const defaultSettings = await mockApi.settings.get();
  let revision = 1;
  let savedSettings: AppSettingsSnapshot = { ...(options.settings ?? defaultSettings), revision: String(revision) };
  vi.spyOn(mockApi.settings, "get").mockImplementation(async () => savedSettings);
  const save = vi.spyOn(mockApi.settings, "set").mockImplementation(async (patch, config) => {
    if (config?.revision && config.revision !== String(revision))
      throw { code: "CONFIG_INVALID", message: "配置已在别处更新，请刷新后重试。" };
    savedSettings = {
      ...savedSettings,
      ...patch,
      browser: { ...savedSettings.browser, ...patch.browser },
      notify: { ...savedSettings.notify, ...patch.notify },
      revision: String(++revision),
    };
    return savedSettings;
  });
  if (options.bridge) {
    Object.defineProperty(window, "siteindexWindow", { configurable: true, value: { wordpressCredentials: options.bridge } });
  }
  setTestApiOverrides({
    api: mockApi,
    isMockApi: true,
    apiErrorMessage: (error: unknown, fallback: string) => typeof error === "object" && error !== null && "message" in error ? String(error.message) : fallback,
    apiErrorDetails: (error: unknown) => {
      if (typeof error !== "object" || error === null || typeof (error as { message?: unknown }).message !== "string") return null;
      const value = error as { message: string; code?: unknown };
      return { message: value.message, ...(typeof value.code === "string" ? { code: value.code } : {}) };
    },
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <MemoryRouter initialEntries={[options.route ?? "/settings"]}><AppSettingsPage /></MemoryRouter>
      </ToastProvider>
    </QueryClientProvider>,
  );
  return { mockApi, save, queryClient, externalUpdate: (patch: Partial<AppSettings>) => {
    savedSettings = { ...savedSettings, ...patch, notify: { ...savedSettings.notify, ...patch.notify }, revision: String(++revision) };
  } };
}

describe("AppSettingsPage background options", () => {
  it("queues blur saves, merges repeated fields, and preserves input newer than the old response", async () => {
    const { mockApi, save } = await renderSettings();
    const original = save.getMockImplementation()!;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    save.mockImplementationOnce(async (...args) => { await gate; return original(...args); });
    const device = await screen.findByLabelText("本机设备名") as HTMLInputElement;
    const cache = screen.getByLabelText("本机缓存目录") as HTMLInputElement;
    fireEvent.change(device, { target: { value: "First" } }); fireEvent.blur(device);
    fireEvent.change(cache, { target: { value: "C:/NewCache" } }); fireEvent.blur(cache);
    fireEvent.change(device, { target: { value: "Second" } }); fireEvent.blur(device);
    fireEvent.change(device, { target: { value: "Still typing" } });
    expect(save).toHaveBeenCalledTimes(1);
    expect(screen.getByText("保存中…")).toBeTruthy();
    await act(async () => { release(); });
    await waitFor(async () => expect(await mockApi.settings.get()).toMatchObject({ device_name: "Second", cache_dir: "C:/NewCache" }));
    expect(device.value).toBe("Still typing");
    expect(screen.getByText("未保存")).toBeTruthy();
    expect(save.mock.calls[1]).toEqual([{ device_name: "Second", cache_dir: "C:/NewCache" }, { revision: "2", dirty_paths: ["cache_dir", "device_name"], clear: [] }]);
    fireEvent.blur(device);
    await waitFor(async () => expect((await mockApi.settings.get()).device_name).toBe("Still typing"));
  });

  it("keeps a queued revert to the original value and retries failures without losing the draft", async () => {
    const { mockApi, save } = await renderSettings();
    const original = save.getMockImplementation()!;
    const device = await screen.findByLabelText("本机设备名") as HTMLInputElement;
    const before = device.value;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    save.mockImplementationOnce(async (...args) => { await gate; return original(...args); });
    fireEvent.change(device, { target: { value: "Temporary" } }); fireEvent.blur(device);
    fireEvent.change(device, { target: { value: before } }); fireEvent.blur(device);
    await act(async () => { release(); });
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    await waitFor(async () => expect((await mockApi.settings.get()).device_name).toBe(before));
    expect(device.value).toBe(before);
    save.mockRejectedValueOnce(new Error("disk busy"));
    fireEvent.change(device, { target: { value: "Retry draft" } }); fireEvent.blur(device);
    fireEvent.click(await screen.findByRole("button", { name: "重试保存" }));
    await waitFor(async () => expect((await mockApi.settings.get()).device_name).toBe("Retry draft"));
  });

  it("opens the skills deep link and edits only custom directories when no overrides exist", async () => {
    const settings = { ...await createMockApi().settings.get(), skill_platforms: [] };
    const { mockApi } = await renderSettings({ settings, route: "/settings?tab=skills" });
    expect((await screen.findByRole("button", { name: "Agent 平台" })).getAttribute("aria-pressed")).toBe("true");
    for (const dir of ["~/.claude/skills", "~/.codex/skills", "~/.agents/skills"]) expect(screen.getByText(dir)).toBeTruthy();
    vi.spyOn(mockApi.settings, "chooseDirectory").mockResolvedValue("D:/Fixture/skills");
    fireEvent.click(screen.getByRole("button", { name: "添加平台目录" }));
    const name = screen.getByLabelText("新平台 平台名称");
    fireEvent.change(name, { target: { value: "示例平台" } });
    fireEvent.blur(name);
    fireEvent.click(screen.getByRole("button", { name: "选择 示例平台 目录" }));
    await waitFor(async () => expect((await mockApi.settings.get()).skill_platforms).toEqual([
      expect.objectContaining({ name: "示例平台", dir: "D:/Fixture/skills" }),
    ]));
    fireEvent.click(screen.getByRole("button", { name: "移除 示例平台" }));
    await waitFor(async () => expect((await mockApi.settings.get()).skill_platforms).toEqual([]));
  });

  it("selects a cache directory and supports reinstalling the command line tool", async () => {
    const { mockApi } = await renderSettings();
    vi.spyOn(mockApi.settings, "chooseDirectory").mockResolvedValue("D:/Fixture/cache");
    const install = vi.spyOn(mockApi.settings, "installCli");
    fireEvent.click(await screen.findByRole("button", { name: "选择本机缓存目录" }));
    await waitFor(async () => expect((await mockApi.settings.get()).cache_dir).toBe("D:/Fixture/cache"));
    fireEvent.click(screen.getByRole("button", { name: "浏览器与命令行" }));
    fireEvent.click(await screen.findByRole("button", { name: "安装到 PATH" }));
    fireEvent.click(await screen.findByRole("button", { name: "重新安装" }));
    await waitFor(() => expect(install).toHaveBeenCalledTimes(2));
  });

  it("invalidates Skill lists, details and targets after saving the Codex directory", async () => {
    const { queryClient } = await renderSettings();
    const invalidate = vi.spyOn(queryClient, "invalidateQueries");
    fireEvent.click(await screen.findByRole("button", { name: "Agent 平台" }));
    const codex = await screen.findByLabelText(/Codex Skill 目录/);
    fireEvent.change(codex, { target: { value: "C:/CustomCodex/skills" } });
    fireEvent.click(within(codex.closest(".si-app-setting-row") as HTMLElement).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(invalidate).toHaveBeenCalledWith({ queryKey: ["skills"] }));
  });

  it("exposes stable selectors for WordPress password fields and hides the removed notifications tab", async () => {
    const bridge = createCredentialBridge();
    await renderSettings({ wordpress: true, bridge });

    fireEvent.click(await screen.findByRole("button", { name: "配置凭据" }));
    expect(await screen.findByTestId("app-settings-wordpress-application-password")).toBe(screen.getByLabelText("应用程序密码"));
    fireEvent.change(screen.getByLabelText("WordPress 用户名"), { target: { value: "fixture" } });
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    fireEvent.click(await screen.findByRole("button", { name: "放弃修改" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.queryByRole("button", { name: "通知" })).toBeNull();
  });

  it("opens the optional MCP Host area from software settings", async () => {
    await renderSettings();
    fireEvent.click(await screen.findByRole("button", { name: "MCP 服务" }));
    expect(await screen.findByRole("heading", { name: "局域网与 VPN MCP 服务" })).toBeTruthy();
    expect(await screen.findByText("已停止")).toBeTruthy();
  });

  it("keeps another session's setting change and retries only the edited field after refresh", async () => {
    const { mockApi, save, externalUpdate } = await renderSettings();
    const closeToTray = await screen.findByRole("checkbox", { name: /关闭窗口时最小化到托盘/ });
    externalUpdate({ launch_at_login: true });
    fireEvent.click(closeToTray);

    await screen.findByText("配置已在别处更新");
    expect(save).toHaveBeenLastCalledWith({ close_to_tray: false }, {
      revision: "1", dirty_paths: ["close_to_tray"], clear: [],
    });
    expect(await mockApi.settings.get()).toMatchObject({ launch_at_login: true, close_to_tray: true });

    fireEvent.click(screen.getByRole("button", { name: "刷新设置" }));
    await waitFor(() => expect(screen.queryByText("配置已在别处更新")).toBeNull());
    fireEvent.click(screen.getByRole("checkbox", { name: /关闭窗口时最小化到托盘/ }));
    await waitFor(async () => expect(await mockApi.settings.get()).toMatchObject({ launch_at_login: true, close_to_tray: false }));
    expect(save).toHaveBeenLastCalledWith({ close_to_tray: false }, {
      revision: "2", dirty_paths: ["close_to_tray"], clear: [],
    });
  });

  it("skips unchanged inputs and marks an intentional cleared browser path", async () => {
    const { save } = await renderSettings();
    fireEvent.blur(await screen.findByLabelText("本机设备名"));
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "浏览器与命令行" }));
    const browserInput = screen.getByLabelText("自定义路径");
    fireEvent.change(browserInput, { target: { value: "C:/Custom/chrome.exe" } });
    fireEvent.blur(browserInput);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    fireEvent.change(browserInput, { target: { value: "" } });
    fireEvent.blur(browserInput);
    await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
    expect(save).toHaveBeenLastCalledWith({ browser: { channel: "chrome", executable_path: null } }, {
      revision: "2", dirty_paths: ["browser.channel", "browser.executable_path"], clear: ["browser.executable_path"],
    });
  });

  it("keeps another unsaved field in the draft after a checkbox save", async () => {
    const { mockApi } = await renderSettings();
    const deviceInput = await screen.findByLabelText("本机设备名") as HTMLInputElement;
    fireEvent.change(deviceInput, { target: { value: "Office-PC-Draft" } });
    fireEvent.click(screen.getByRole("checkbox", { name: /开机时启动 SiteIndex/ }));
    await waitFor(async () => expect((await mockApi.settings.get()).launch_at_login).toBe(true));
    expect(deviceInput.value).toBe("Office-PC-Draft");
    fireEvent.blur(deviceInput);
    await waitFor(async () => expect((await mockApi.settings.get()).device_name).toBe("Office-PC-Draft"));
  });

  it("keeps untouched browser and notification fields when a nested patch is saved", async () => {
    const { mockApi, save } = await renderSettings();
    const before = await mockApi.settings.get();
    const updated = await mockApi.settings.set({
      browser: { executable_path: "C:/Fixture/browser.exe" } as AppSettings["browser"],
      notify: { on_failure: !before.notify.on_failure } as AppSettings["notify"],
    });

    expect(save).toHaveBeenCalledOnce();
    expect(updated.browser).toEqual({ ...before.browser, executable_path: "C:/Fixture/browser.exe" });
    expect(updated.notify).toEqual({ ...before.notify, on_failure: !before.notify.on_failure });
  });

  it("explains per-device local project storage and keeps the root chooser available", async () => {
    await renderSettings();

    const storageHelp = await screen.findByRole("button", { name: "项目根目录说明" });
    for (const name of ["本机设备名说明", "本机缓存目录说明", "开机时启动 SiteIndex 说明"]) {
      expect(screen.getByRole("button", { name })).toBeTruthy();
    }
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    fireEvent.focus(storageHelp);
    expect((await screen.findByRole("tooltip")).textContent).toContain("自动扫描此目录中的项目");
    expect((screen.getByLabelText("项目根目录") as HTMLInputElement).value).toBe("D:/SiteIndex/projects");
    expect(screen.getByRole("button", { name: "选择…" })).toBeTruthy();
  });

  it("shows and persists the tray and launch-at-login options", async () => {
    const { save } = await renderSettings();
    const closeToTray = await screen.findByRole("checkbox", { name: /关闭窗口时最小化到托盘/ });
    const launchAtLogin = screen.getByRole("checkbox", { name: /开机时启动 SiteIndex/ });

    expect((closeToTray as HTMLInputElement).checked).toBe(true);
    expect((launchAtLogin as HTMLInputElement).checked).toBe(false);
    expect(screen.queryByText("该功能将在后续版本提供。")).toBeNull();

    fireEvent.click(closeToTray);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ close_to_tray: false }, expect.objectContaining({ dirty_paths: ["close_to_tray"] })));
    fireEvent.click(launchAtLogin);
    await waitFor(() => expect(save).toHaveBeenCalledWith({ launch_at_login: true }, expect.objectContaining({ dirty_paths: ["launch_at_login"] })));
  });

  it("hides background options when the optional settings are not supplied", async () => {
    const defaults = await createMockApi().settings.get();
    const { close_to_tray: _closeToTray, launch_at_login: _launchAtLogin, ...legacySettings } = defaults;
    await renderSettings({ settings: legacySettings });

    await screen.findByRole("heading", { name: "常规" });
    expect(screen.queryByRole("checkbox", { name: /关闭窗口时最小化到托盘/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: /开机时启动 SiteIndex/ })).toBeNull();
  });

  it("loads only projects configured for WordPress image hosting and shows local-only mock disclosure", async () => {
    await renderSettings({ wordpress: true, bridge: createCredentialBridge() });
    await screen.findByRole("heading", { name: "WordPress 图片托管凭据" });
    expect(await screen.findByText("https://demo-store.example.test")).toBeTruthy();
    expect(screen.getByText("尚未配置")).toBeTruthy();
    expect(screen.getByText(/输入不会保存到本机或项目文件/)).toBeTruthy();
    expect(screen.queryByText(/图片上传尚未开放|媒体准备任务尚未就绪/)).toBeNull();
    expect(screen.queryByText("https://demo-catalog.example.test")).toBeNull();
  });

  it("configures and replaces credentials, then rereads status without echoing the password", async () => {
    const bridge = createCredentialBridge();
    await renderSettings({ wordpress: true, bridge });
    const origin = "https://demo-store.example.test";
    await screen.findByRole("button", { name: "配置凭据" });
    expect(bridge.status).toHaveBeenCalledWith(origin);

    fireEvent.click(screen.getByRole("button", { name: "配置凭据" }));
    fireEvent.change(await screen.findByLabelText("WordPress 用户名"), { target: { value: "fictional-user" } });
    fireEvent.change(screen.getByLabelText("应用程序密码"), { target: { value: "not-a-real-password" } });
    fireEvent.click(screen.getByRole("button", { name: "保存到本机" }));

    await screen.findByText(/本机凭据已保存。此状态不代表 WordPress 已验证/);
    expect(bridge.save).toHaveBeenCalledWith({ siteUrl: origin, username: "fictional-user", applicationPassword: "not-a-real-password" });
    await waitFor(() => expect(bridge.status.mock.calls.length).toBeGreaterThanOrEqual(2));
    expect(document.querySelector('input[type="password"]')).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: "替换凭据" }));
    expect((await screen.findByLabelText("WordPress 用户名") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("应用程序密码") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByLabelText("WordPress 用户名"), { target: { value: "replacement-user" } });
    fireEvent.change(screen.getByLabelText("应用程序密码"), { target: { value: "another-fake-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存到本机" }));
    await waitFor(() => expect(bridge.save).toHaveBeenCalledTimes(2));
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it("deletes one origin from the local vault and refreshes its status", async () => {
    const bridge = createCredentialBridge("configured");
    await renderSettings({ wordpress: true, bridge });
    fireEvent.click(await screen.findByRole("button", { name: "删除本机凭据" }));
    expect(await screen.findByText(/不会更改项目文件或其他网站的凭据/)).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "删除本机凭据" }).at(-1)!);
    await waitFor(() => expect(bridge.clear).toHaveBeenCalledWith("https://demo-store.example.test"));
    expect(await screen.findByText("尚未配置")).toBeTruthy();
  });

  it("keeps configure, replace, and delete actions scoped to the selected origin", async () => {
    const bridge = createCredentialBridge("configured");
    const { mockApi, queryClient } = await renderSettings({ wordpress: true, bridge });
    const firstOrigin = "https://demo-store.example.test";
    const secondOrigin = "https://second-store.example.test";
    const secondId = "demo-wordpress-secondary";
    await screen.findByRole("region", { name: `凭据：${firstOrigin}` });
    const originalList = mockApi.projects.list.bind(mockApi.projects);
    const originalGet = mockApi.projects.get.bind(mockApi.projects);
    const originalProjects = await originalList();
    const firstProject = originalProjects.find((project) => project.id === "demo");
    expect(firstProject).toBeDefined();
    const firstDetail = await originalGet("demo");
    const secondProject = {
      ...firstProject!,
      id: secondId,
      name: "Secondary WordPress Demo",
      path: "D:/Synthetic/Secondary WordPress Demo",
      domain: "second-store.example.test",
    };
    const secondDetail = {
      ...firstDetail,
      summary: secondProject,
      config: { ...firstDetail.config, base_url: secondOrigin },
    };
    vi.spyOn(mockApi.projects, "list").mockImplementation(async () => [...originalProjects, secondProject]);
    vi.spyOn(mockApi.projects, "get").mockImplementation(async (id) => id === secondId ? secondDetail : originalGet(id));
    bridge.states.set(firstOrigin, "configured");
    bridge.states.set(secondOrigin, "not_configured");
    await queryClient.invalidateQueries({ queryKey: ["settings", "wordpress-targets"] });

    const first = await screen.findByRole("region", { name: `凭据：${firstOrigin}` });
    const second = await screen.findByRole("region", { name: `凭据：${secondOrigin}` });
    expect(within(first).getByText("本机凭据已保存")).toBeTruthy();
    expect(within(second).getByText("尚未配置")).toBeTruthy();

    fireEvent.click(within(second).getByRole("button", { name: "配置凭据" }));
    fireEvent.change(await screen.findByLabelText("WordPress 用户名"), { target: { value: "second-fictional-user" } });
    fireEvent.change(screen.getByLabelText("应用程序密码"), { target: { value: "second-fictional-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存到本机" }));
    expect(await screen.findByText(/本机凭据已保存。此状态不代表 WordPress 已验证/)).toBeTruthy();
    expect(bridge.save).toHaveBeenLastCalledWith({ siteUrl: secondOrigin, username: "second-fictional-user", applicationPassword: "second-fictional-secret" });
    expect(bridge.states.get(firstOrigin)).toBe("configured");
    expect(within(first).getByText("本机凭据已保存")).toBeTruthy();

    fireEvent.click(within(second).getByRole("button", { name: "替换凭据" }));
    fireEvent.change(await screen.findByLabelText("WordPress 用户名"), { target: { value: "second-replacement-user" } });
    fireEvent.change(screen.getByLabelText("应用程序密码"), { target: { value: "second-replacement-secret" } });
    fireEvent.click(screen.getByRole("button", { name: "保存到本机" }));
    await waitFor(() => expect(bridge.save).toHaveBeenLastCalledWith({ siteUrl: secondOrigin, username: "second-replacement-user", applicationPassword: "second-replacement-secret" }));
    expect(bridge.states.get(firstOrigin)).toBe("configured");

    fireEvent.click(within(second).getByRole("button", { name: "删除本机凭据" }));
    const confirmation = screen.getByRole("dialog", { name: "删除本机凭据？" });
    expect(within(confirmation).getByText(new RegExp(secondOrigin))).toBeTruthy();
    fireEvent.click(within(confirmation).getByRole("button", { name: "删除本机凭据" }));
    await waitFor(() => expect(bridge.clear).toHaveBeenLastCalledWith(secondOrigin));
    expect(bridge.states.get(firstOrigin)).toBe("configured");
    expect(bridge.states.get(secondOrigin)).toBe("not_configured");
    expect(within(first).getByText("本机凭据已保存")).toBeTruthy();
    expect(within(second).getByText("尚未配置")).toBeTruthy();
  });

  it("keeps both origins configured and shows a safe error when deleting one origin fails", async () => {
    const bridge = createCredentialBridge("configured");
    const { mockApi, queryClient } = await renderSettings({ wordpress: true, bridge });
    const firstOrigin = "https://demo-store.example.test";
    const secondOrigin = "https://second-store.example.test";
    const secondId = "demo-wordpress-delete-failure";
    await screen.findByRole("region", { name: `凭据：${firstOrigin}` });
    const originalList = mockApi.projects.list.bind(mockApi.projects);
    const originalGet = mockApi.projects.get.bind(mockApi.projects);
    const originalProjects = await originalList();
    const firstProject = originalProjects.find((project) => project.id === "demo");
    expect(firstProject).toBeDefined();
    const firstDetail = await originalGet("demo");
    const secondProject = {
      ...firstProject!,
      id: secondId,
      name: "Secondary WordPress Demo",
      path: "D:/Synthetic/Secondary WordPress Demo",
      domain: "second-store.example.test",
    };
    const secondDetail = {
      ...firstDetail,
      summary: secondProject,
      config: { ...firstDetail.config, base_url: secondOrigin },
    };
    vi.spyOn(mockApi.projects, "list").mockImplementation(async () => [...originalProjects, secondProject]);
    vi.spyOn(mockApi.projects, "get").mockImplementation(async (id) => id === secondId ? secondDetail : originalGet(id));
    bridge.states.set(firstOrigin, "configured");
    bridge.states.set(secondOrigin, "configured");
    await queryClient.invalidateQueries({ queryKey: ["settings", "wordpress-targets"] });

    const first = await screen.findByRole("region", { name: `凭据：${firstOrigin}` });
    const second = await screen.findByRole("region", { name: `凭据：${secondOrigin}` });
    expect(within(first).getByText("本机凭据已保存")).toBeTruthy();
    expect(within(second).getByText("本机凭据已保存")).toBeTruthy();
    const statusCallsBeforeDelete = bridge.status.mock.calls.length;
    const syntheticUsername = "fictional-delete-user-must-not-leak";
    const syntheticSecret = "synthetic-delete-secret-must-not-leak";
    const deleteError = Object.assign(new Error("本机安全存储删除失败。"), {
      code: "VAULT_CLEAR_FAILED",
      username: syntheticUsername,
      applicationPassword: syntheticSecret,
      toString: () => `本机安全存储删除失败。 ${syntheticUsername} ${syntheticSecret}`,
    });
    bridge.clear.mockRejectedValueOnce(deleteError);

    fireEvent.click(within(second).getByRole("button", { name: "删除本机凭据" }));
    const confirmation = screen.getByRole("dialog", { name: "删除本机凭据？" });
    fireEvent.click(within(confirmation).getByRole("button", { name: "删除本机凭据" }));

    expect(await screen.findByText("删除本机凭据失败：本机安全存储删除失败。（VAULT_CLEAR_FAILED）")).toBeTruthy();
    expect(bridge.clear).toHaveBeenCalledWith(secondOrigin);
    expect(bridge.clear).toHaveBeenCalledTimes(1);
    expect(bridge.status).toHaveBeenCalledTimes(statusCallsBeforeDelete);
    expect(bridge.states.get(firstOrigin)).toBe("configured");
    expect(bridge.states.get(secondOrigin)).toBe("configured");
    expect(within(first).getByText("本机凭据已保存")).toBeTruthy();
    expect(within(second).getByText("本机凭据已保存")).toBeTruthy();
    expect(document.body.textContent).not.toContain(syntheticUsername);
    expect(document.body.textContent).not.toContain(syntheticSecret);
    expect(document.querySelector('input[type="password"]')).toBeNull();
  });

  it("shows state read errors with their code and allows retry", async () => {
    const bridge = createCredentialBridge();
    bridge.status.mockRejectedValueOnce({ code: "VAULT_READ_FAILED", message: "安全存储读取失败。" });
    await renderSettings({ wordpress: true, bridge });
    expect(await screen.findByText(/读取凭据状态失败：安全存储读取失败。（VAULT_READ_FAILED）/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    expect(await screen.findByText("尚未配置")).toBeTruthy();
  });

  it("clears both inputs after a failed save and keeps the error separate from the secret", async () => {
    const bridge = createCredentialBridge();
    bridge.save.mockRejectedValueOnce({ code: "VAULT_WRITE_FAILED", message: "本机安全存储写入失败。" });
    await renderSettings({ wordpress: true, bridge });
    fireEvent.click(await screen.findByRole("button", { name: "配置凭据" }));
    fireEvent.change(await screen.findByLabelText("WordPress 用户名"), { target: { value: "fictional-user" } });
    fireEvent.change(screen.getByLabelText("应用程序密码"), { target: { value: "must-not-be-echoed" } });
    fireEvent.click(screen.getByRole("button", { name: "保存到本机" }));
    expect(await screen.findByText(/本机安全存储写入失败。（VAULT_WRITE_FAILED）/)).toBeTruthy();
    expect((screen.getByLabelText("WordPress 用户名") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("应用程序密码") as HTMLInputElement).value).toBe("");
    expect(document.body.textContent).not.toContain("must-not-be-echoed");
  });

  it("hides credential actions when secure storage is unavailable", async () => {
    const bridge = createCredentialBridge("unavailable");
    await renderSettings({ wordpress: true, bridge });
    expect(await screen.findByText("安全存储不可用")).toBeTruthy();
    expect(screen.getByText(/本机安全存储不可用/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "配置凭据" })).toBeNull();
    const callsBeforeRetry = bridge.status.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));
    await waitFor(() => expect(bridge.status.mock.calls.length).toBeGreaterThan(callsBeforeRetry));
  });

  it("updates credential controls when secure storage recovers after retry", async () => {
    const bridge = createCredentialBridge("unavailable");
    bridge.status
      .mockResolvedValueOnce({ state: "unavailable" })
      .mockResolvedValueOnce({ state: "not_configured" });
    await renderSettings({ wordpress: true, bridge });

    expect(await screen.findByText("安全存储不可用")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重新检查" }));

    expect(await screen.findByRole("button", { name: "配置凭据" })).toBeTruthy();
    expect(screen.queryByText("安全存储不可用")).toBeNull();
    expect(screen.queryByRole("button", { name: "重新检查" })).toBeNull();
  });

  it("identifies a missing desktop credential bridge without a no-op retry or credential actions", async () => {
    await renderSettings({ wordpress: true, bridge: null });
    expect(await screen.findByText("桌面接口不可用")).toBeTruthy();
    expect(screen.getByText(/当前桌面版本未提供完整的本机凭据管理接口/)).toBeTruthy();
    expect(screen.queryByText("安全存储不可用")).toBeNull();
    expect(screen.queryByRole("button", { name: "重新检查" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "配置凭据" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除本机凭据" })).toBeNull();
  });

  it("treats a partially implemented desktop credential bridge as unavailable", async () => {
    const status = vi.fn(async () => ({ state: "configured" as const }));
    const clear = vi.fn(async () => undefined);
    await renderSettings({ wordpress: true, bridge: { status, clear } });

    expect(await screen.findByText("桌面接口不可用")).toBeTruthy();
    expect(screen.queryByText("本机凭据已保存")).toBeNull();
    expect(screen.queryByRole("button", { name: "重试" })).toBeNull();
    expect(screen.queryByRole("button", { name: "重新检查" })).toBeNull();
    expect(screen.queryByRole("button", { name: "配置凭据" })).toBeNull();
    expect(screen.queryByRole("button", { name: "替换凭据" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除本机凭据" })).toBeNull();
    expect(status).not.toHaveBeenCalled();
    expect(clear).not.toHaveBeenCalled();
  });
});
