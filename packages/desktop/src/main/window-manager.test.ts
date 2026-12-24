import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DisplayWorkArea, WindowBounds } from "./window-manager.js";

interface MockBrowserWindowOptions {
  x?: number;
  y?: number;
  width: number;
  height: number;
  minWidth?: number;
  minHeight?: number;
  show?: boolean;
}

type Listener = (...args: unknown[]) => void;

const state = vi.hoisted(() => ({
  userDataDir: "",
  primaryWorkArea: { x: 0, y: 0, width: 1920, height: 1040 } as DisplayWorkArea,
  displays: [{ workArea: { x: 0, y: 0, width: 1920, height: 1040 } }] as Array<{ workArea: DisplayWorkArea }>,
  windows: [] as MockBrowserWindow[],
}));

class MockBrowserWindow {
  readonly initialOptions: MockBrowserWindowOptions;
  readonly actions: string[] = [];
  readonly webContents = {
    mainFrame: {},
    send: vi.fn(),
    setWindowOpenHandler: vi.fn(),
    on: vi.fn(),
  };

  private bounds: WindowBounds;
  private restoreBounds: WindowBounds;
  private maximized = false;
  private minimized = false;
  private fullScreen = false;
  private visible: boolean;
  private destroyed = false;
  private listeners = new Map<string, Listener[]>();

  constructor(options: MockBrowserWindowOptions) {
    this.initialOptions = { ...options };
    this.bounds = {
      x: options.x ?? 0,
      y: options.y ?? 0,
      width: options.width,
      height: options.height,
    };
    this.restoreBounds = { ...this.bounds };
    this.visible = Boolean(options.show);
    state.windows.push(this);
  }

  static getAllWindows(): MockBrowserWindow[] {
    return state.windows;
  }

  on(event: string, listener: Listener): this {
    const existing = this.listeners.get(event) ?? [];
    existing.push(listener);
    this.listeners.set(event, existing);
    return this;
  }

  once(event: string, listener: Listener): this {
    const wrapper: Listener = (...args) => {
      const existing = this.listeners.get(event) ?? [];
      this.listeners.set(
        event,
        existing.filter((item) => item !== wrapper),
      );
      listener(...args);
    };
    return this.on(event, wrapper);
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) {
      listener(...args);
    }
  }

  maximize(): void {
    if (!this.maximized) {
      this.restoreBounds = { ...this.bounds };
    }
    this.maximized = true;
    this.bounds = { ...state.primaryWorkArea };
    this.actions.push("maximize");
    this.emit("move");
    this.emit("resize");
  }

  unmaximize(): void {
    this.maximized = false;
    this.bounds = { ...this.restoreBounds };
    this.actions.push("unmaximize");
    this.emit("unmaximize");
    this.emit("resize");
  }

  resizeInNormalState(next: WindowBounds): void {
    this.bounds = { ...next };
    this.restoreBounds = { ...next };
    this.emit("move");
    this.emit("resize");
  }

  show(): void {
    this.visible = true;
    this.actions.push("show");
  }

  hide(): void {
    this.visible = false;
    this.actions.push("hide");
  }

  restore(): void {
    this.minimized = false;
    this.actions.push("restore");
  }

  focus(): void {
    this.actions.push("focus");
  }

  setTitleBarOverlay(): void {}

  getBounds(): WindowBounds {
    return { ...this.bounds };
  }

  isMaximized(): boolean {
    return this.maximized;
  }

  isMinimized(): boolean {
    return this.minimized;
  }

  isFullScreen(): boolean {
    return this.fullScreen;
  }

  isVisible(): boolean {
    return this.visible;
  }

  isDestroyed(): boolean {
    return this.destroyed;
  }

  async loadURL(_url: string): Promise<void> {
    this.emit("ready-to-show");
  }

  async loadFile(_filePath: string): Promise<void> {
    this.emit("ready-to-show");
  }
}

vi.mock("electron", () => ({
  app: {
    isPackaged: false,
    getPath: (name: string) => (name === "userData" ? state.userDataDir : "/app"),
    getAppPath: () => "/app",
  },
  BrowserWindow: MockBrowserWindow,
  ipcMain: {
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  screen: {
    getPrimaryDisplay: () => ({ workArea: state.primaryWorkArea }),
    getAllDisplays: () => state.displays,
  },
  session: {
    defaultSession: {
      webRequest: {
        onHeadersReceived: vi.fn(),
      },
    },
  },
  shell: {
    openExternal: vi.fn(),
  },
}));

beforeEach(() => {
  state.userDataDir = mkdtempSync(join(tmpdir(), "siteindex-window-manager-"));
  state.primaryWorkArea = { x: 0, y: 0, width: 1920, height: 1040 };
  state.displays = [{ workArea: state.primaryWorkArea }];
  state.windows = [];
  process.env.ELECTRON_RENDERER_URL = "http://localhost:5173";
});

afterEach(() => {
  delete process.env.ELECTRON_RENDERER_URL;
  if (state.userDataDir) {
    rmSync(state.userDataDir, { recursive: true, force: true });
    state.userDataDir = "";
  }
  vi.clearAllMocks();
});

function createOptions(overrides: { initiallyHidden?: boolean; shouldHideOnClose?: () => boolean } = {}) {
  return {
    mainDirectory: "/app/out/main",
    fallbackPath: "/app/out/renderer/fallback.html",
    devUiUrl: "http://localhost:5173",
    initiallyHidden: overrides.initiallyHidden ?? false,
    shouldHideOnClose: overrides.shouldHideOnClose ?? (() => false),
    isShuttingDown: () => false,
    requestQuit: vi.fn(),
  };
}

describe("window manager default maximize and restore bounds", () => {
  it("computes centered 1360x860 restore bounds on 1080p and scales down to 85% (>= 1100x720) on smaller displays", async () => {
    const { defaultRestoreBounds } = await import("./window-manager.js");

    expect(defaultRestoreBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({
      x: 280,
      y: 90,
      width: 1360,
      height: 860,
    });

    expect(defaultRestoreBounds({ x: 0, y: 0, width: 1536, height: 816 })).toEqual({
      x: 115,
      y: 48,
      width: 1306,
      height: 720,
    });
  });

  it("falls back to comfortable default restore bounds when window-state.json covers >= 95% of workArea", async () => {
    const { createWindowManager, resolveRestoreBounds } = await import("./window-manager.js");
    const workArea: DisplayWorkArea = { x: 0, y: 0, width: 1920, height: 1040 };

    expect(resolveRestoreBounds({ x: 0, y: 0, width: 1920, height: 1040 }, workArea)).toEqual({
      x: 280,
      y: 90,
      width: 1360,
      height: 860,
    });
    expect(resolveRestoreBounds({ x: 48, y: 26, width: 1824, height: 988 }, workArea)).toEqual({
      x: 280,
      y: 90,
      width: 1360,
      height: 860,
    });

    expect(resolveRestoreBounds({ x: 140, y: 80, width: 1280, height: 780 }, workArea)).toEqual({
      x: 140,
      y: 80,
      width: 1280,
      height: 780,
    });

    writeFileSync(
      join(state.userDataDir, "window-state.json"),
      JSON.stringify({ x: 0, y: 0, width: 1920, height: 1040 }),
      "utf8",
    );
    const manager = createWindowManager(createOptions({ initiallyHidden: false }));
    await manager.createMainWindow();
    expect(state.windows[0]?.initialOptions).toMatchObject({
      x: 280,
      y: 90,
      width: 1360,
      height: 860,
    });
  });

  it("creates window with restore bounds, maximizes before showing on normal launch, and preserves restore bounds when closed maximized", async () => {
    const { createWindowManager } = await import("./window-manager.js");
    const options = createOptions({ initiallyHidden: false });
    const manager = createWindowManager(options);

    await manager.createMainWindow();
    const created = state.windows[0];
    expect(created).toBeDefined();
    expect(created?.initialOptions).toMatchObject({
      x: 280,
      y: 90,
      width: 1360,
      height: 860,
      minWidth: 1100,
      minHeight: 720,
      show: false,
    });
    expect(created?.actions).toEqual(["maximize", "show"]);
    expect(created?.isMaximized()).toBe(true);

    created?.emit("close", { preventDefault: vi.fn() });
    const savedOnMaximizedClose = JSON.parse(
      readFileSync(join(state.userDataDir, "window-state.json"), "utf8"),
    ) as WindowBounds;
    expect(savedOnMaximizedClose).toEqual({
      x: 280,
      y: 90,
      width: 1360,
      height: 860,
    });

    created?.unmaximize();
    created?.resizeInNormalState({ x: 180, y: 110, width: 1260, height: 760 });
    created?.maximize();
    created?.emit("close", { preventDefault: vi.fn() });

    const savedAfterResizeAndRemaximize = JSON.parse(
      readFileSync(join(state.userDataDir, "window-state.json"), "utf8"),
    ) as WindowBounds;
    expect(savedAfterResizeAndRemaximize).toEqual({
      x: 180,
      y: 110,
      width: 1260,
      height: 760,
    });
  });

  it("keeps hidden launch hidden without maximizing until the first showMainWindow call", async () => {
    const { createWindowManager } = await import("./window-manager.js");
    const options = createOptions({ initiallyHidden: true, shouldHideOnClose: () => true });
    const manager = createWindowManager(options);

    await manager.createMainWindow();
    const created = state.windows[0];
    expect(created).toBeDefined();
    expect(created?.actions).toEqual(["hide"]);
    expect(created?.isMaximized()).toBe(false);
    expect(created?.isVisible()).toBe(false);

    manager.showMainWindow();
    expect(created?.actions).toEqual(["hide", "maximize", "show", "focus"]);
    expect(created?.isMaximized()).toBe(true);
    expect(created?.isVisible()).toBe(true);

    created?.unmaximize();
    created?.emit("close", { preventDefault: vi.fn() });
    expect(created?.isVisible()).toBe(false);
    expect(created?.isMaximized()).toBe(false);

    manager.showMainWindow();
    expect(created?.isMaximized()).toBe(false);
    expect(created?.isVisible()).toBe(true);
  });
});
