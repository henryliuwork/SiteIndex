import { app, BrowserWindow, ipcMain, screen, session, shell } from "electron";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadAppContent } from "./renderer-loader.js";
import { bindTitleBarOverlayColor } from "./titlebar-overlay.js";

const MIN_WINDOW_WIDTH = 1100;
const MIN_WINDOW_HEIGHT = 720;
const TARGET_RESTORE_WIDTH = 1360;
const TARGET_RESTORE_HEIGHT = 860;
const WORK_AREA_RESTORE_RATIO = 0.85;
const NEARLY_FULL_WORK_AREA_RATIO = 0.95;

export interface DisplayWorkArea {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WindowManagerOptions {
  mainDirectory: string;
  fallbackPath: string;
  devUiUrl: string;
  initiallyHidden: boolean;
  shouldHideOnClose: () => boolean;
  isShuttingDown: () => boolean;
  requestQuit: () => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function centerInWorkArea(width: number, height: number, workArea: DisplayWorkArea): WindowBounds {
  const clampedWidth = Math.min(workArea.width, Math.max(Math.min(MIN_WINDOW_WIDTH, workArea.width), width));
  const clampedHeight = Math.min(workArea.height, Math.max(Math.min(MIN_WINDOW_HEIGHT, workArea.height), height));
  return {
    x: workArea.x + Math.max(0, Math.round((workArea.width - clampedWidth) / 2)),
    y: workArea.y + Math.max(0, Math.round((workArea.height - clampedHeight) / 2)),
    width: clampedWidth,
    height: clampedHeight,
  };
}

export function defaultRestoreBounds(workArea: DisplayWorkArea): WindowBounds {
  const width = Math.min(
    workArea.width,
    Math.max(
      Math.min(MIN_WINDOW_WIDTH, workArea.width),
      Math.min(TARGET_RESTORE_WIDTH, Math.round(workArea.width * WORK_AREA_RESTORE_RATIO)),
    ),
  );
  const height = Math.min(
    workArea.height,
    Math.max(
      Math.min(MIN_WINDOW_HEIGHT, workArea.height),
      Math.min(TARGET_RESTORE_HEIGHT, Math.round(workArea.height * WORK_AREA_RESTORE_RATIO)),
    ),
  );
  return {
    x: workArea.x + Math.max(0, Math.round((workArea.width - width) / 2)),
    y: workArea.y + Math.max(0, Math.round((workArea.height - height) / 2)),
    width,
    height,
  };
}

export function coversNearlyFullWorkArea(
  bounds: Pick<WindowBounds, "width" | "height">,
  workArea: DisplayWorkArea,
): boolean {
  if (workArea.width <= 0 || workArea.height <= 0) return false;
  const widthRatio = bounds.width / workArea.width;
  const heightRatio = bounds.height / workArea.height;
  return (
    (widthRatio >= NEARLY_FULL_WORK_AREA_RATIO && heightRatio >= NEARLY_FULL_WORK_AREA_RATIO) ||
    widthRatio * heightRatio >= NEARLY_FULL_WORK_AREA_RATIO
  );
}

function isVisibleInWorkArea(bounds: WindowBounds, workArea: DisplayWorkArea): boolean {
  return (
    bounds.x < workArea.x + workArea.width - 100 &&
    bounds.x + bounds.width > workArea.x + 100 &&
    bounds.y < workArea.y + workArea.height - 100 &&
    bounds.y + bounds.height > workArea.y + 100
  );
}

function overlapArea(bounds: WindowBounds, workArea: DisplayWorkArea): number {
  const overlapWidth = Math.max(
    0,
    Math.min(bounds.x + bounds.width, workArea.x + workArea.width) - Math.max(bounds.x, workArea.x),
  );
  const overlapHeight = Math.max(
    0,
    Math.min(bounds.y + bounds.height, workArea.y + workArea.height) - Math.max(bounds.y, workArea.y),
  );
  return overlapWidth * overlapHeight;
}

export function resolveRestoreBounds(
  parsed: unknown,
  primaryWorkArea: DisplayWorkArea,
  allWorkAreas: readonly DisplayWorkArea[] = [primaryWorkArea],
): WindowBounds {
  if (
    !isRecord(parsed) ||
    typeof parsed.width !== "number" ||
    !Number.isFinite(parsed.width) ||
    parsed.width <= 0 ||
    typeof parsed.height !== "number" ||
    !Number.isFinite(parsed.height) ||
    parsed.height <= 0
  ) {
    return defaultRestoreBounds(primaryWorkArea);
  }

  const width = Math.max(MIN_WINDOW_WIDTH, Math.round(parsed.width));
  const height = Math.max(MIN_WINDOW_HEIGHT, Math.round(parsed.height));
  const x = typeof parsed.x === "number" && Number.isFinite(parsed.x) ? Math.round(parsed.x) : undefined;
  const y = typeof parsed.y === "number" && Number.isFinite(parsed.y) ? Math.round(parsed.y) : undefined;
  const workAreas = allWorkAreas.length > 0 ? allWorkAreas : [primaryWorkArea];

  if (x !== undefined && y !== undefined) {
    const candidate: WindowBounds = { x, y, width, height };
    let matchedWorkArea: DisplayWorkArea | undefined;
    let bestOverlap = -1;
    for (const workArea of workAreas) {
      if (!isVisibleInWorkArea(candidate, workArea)) continue;
      const area = overlapArea(candidate, workArea);
      if (area > bestOverlap) {
        bestOverlap = area;
        matchedWorkArea = workArea;
      }
    }
    if (matchedWorkArea) {
      return coversNearlyFullWorkArea(candidate, matchedWorkArea)
        ? defaultRestoreBounds(matchedWorkArea)
        : candidate;
    }
  }

  if (coversNearlyFullWorkArea({ width, height }, primaryWorkArea)) {
    return defaultRestoreBounds(primaryWorkArea);
  }
  return centerInWorkArea(width, height, primaryWorkArea);
}

export function createWindowManager(options: WindowManagerOptions) {
  let mainWindow: BrowserWindow | null = null;
  let launchHidden = options.initiallyHidden;
  let maximizedOnFirstShow = false;

  function sendToWindows(channel: string, payload: unknown): void {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
    }
  }

  function trackMainWindow(window: BrowserWindow): void {
    window.on("closed", () => {
      if (mainWindow === window) mainWindow = null;
    });
  }

  function showMainWindow(): void {
    launchHidden = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!maximizedOnFirstShow) {
        maximizedOnFirstShow = true;
        mainWindow.maximize();
      }
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
      return;
    }
    void createMainWindow().then((window) => {
      if (window.isDestroyed()) return;
      if (!maximizedOnFirstShow) {
        maximizedOnFirstShow = true;
        window.maximize();
      }
      if (!window.isVisible()) window.show();
      window.focus();
    });
  }

  function readWindowBounds(): WindowBounds {
    const primaryWorkArea = screen.getPrimaryDisplay().workArea;
    const allWorkAreas = screen.getAllDisplays().map((display) => display.workArea);
    const stateFile = join(app.getPath("userData"), "window-state.json");
    try {
      const parsed: unknown = JSON.parse(readFileSync(stateFile, "utf8"));
      return resolveRestoreBounds(parsed, primaryWorkArea, allWorkAreas);
    } catch {
      return defaultRestoreBounds(primaryWorkArea);
    }
  }

  function saveWindowBounds(bounds: WindowBounds): void {
    const userDataDir = app.getPath("userData");
    mkdirSync(userDataDir, { recursive: true });
    const { x, y, width, height } = bounds;
    writeFileSync(join(userDataDir, "window-state.json"), JSON.stringify({ x, y, width, height }), "utf8");
  }

  function registerContentSecurityPolicy(): void {
    let parsedDevUrl: URL;
    try {
      const candidate = new URL(options.devUiUrl);
      parsedDevUrl =
        candidate.protocol === "http:" || candidate.protocol === "https:" ? candidate : new URL("http://localhost:5173");
    } catch {
      parsedDevUrl = new URL("http://localhost:5173");
    }
    const websocketOrigin = parsedDevUrl.origin.replace(/^http/, "ws");
    const policy = [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: http: https:",
      "font-src 'self' data:",
      `connect-src 'self' ${parsedDevUrl.origin} ${websocketOrigin}`,
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; ");

    session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
      callback({ responseHeaders: { ...details.responseHeaders, "Content-Security-Policy": [policy] } });
    });
  }

  function isHttpUrl(value: string): boolean {
    try {
      const { protocol } = new URL(value);
      return protocol === "http:" || protocol === "https:";
    } catch {
      return false;
    }
  }

  function isAppUrl(value: string): boolean {
    try {
      const target = new URL(value);
      if (target.protocol !== "file:") {
        return !app.isPackaged && target.origin === new URL(options.devUiUrl).origin;
      }
      const uiIndexes = app.isPackaged
        ? [
            join(process.resourcesPath, "ui", "index.html"),
            join(app.getAppPath(), "build-resources", "ui", "index.html"),
          ]
        : [resolve(options.mainDirectory, "../../../ui/dist/index.html")];
      return uiIndexes.some((uiIndex) => fileURLToPath(target).toLowerCase() === uiIndex.toLowerCase());
    } catch {
      return false;
    }
  }

  async function createMainWindow(): Promise<BrowserWindow> {
    let normalBounds = readWindowBounds();
    maximizedOnFirstShow = false;

    const iconPath = process.platform === "win32"
      ? (app.isPackaged ? join(process.resourcesPath, "icon.ico") : join(app.getAppPath(), "build", "icon.ico"))
      : undefined;
    const window = new BrowserWindow({
      ...(iconPath && existsSync(iconPath) ? { icon: iconPath } : {}),
      ...normalBounds,
      minWidth: MIN_WINDOW_WIDTH,
      minHeight: MIN_WINDOW_HEIGHT,
      show: false,
      title: "SiteIndex",
      backgroundColor: "#FFFFFF",
      titleBarStyle: process.platform === "win32" ? "hidden" : "hiddenInset",
      ...(process.platform === "win32"
        ? { titleBarOverlay: { color: "#FFFFFF", symbolColor: "#1B1F24", height: 38 } }
        : {}),
      webPreferences: {
        preload: join(options.mainDirectory, "../preload/index.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    mainWindow = window;
    trackMainWindow(window);
    bindTitleBarOverlayColor(ipcMain, window);

    const syncNormalBounds = (): void => {
      if (window.isDestroyed()) return;
      if (!window.isMaximized() && !window.isMinimized() && !window.isFullScreen()) {
        normalBounds = window.getBounds();
      }
    };
    window.on("resize", syncNormalBounds);
    window.on("move", syncNormalBounds);
    window.on("unmaximize", syncNormalBounds);

    const readyToShow = new Promise<void>((resolveReadyToShow) => {
      window.once("ready-to-show", () => {
        if (launchHidden) {
          window.hide();
        } else {
          if (!maximizedOnFirstShow) {
            maximizedOnFirstShow = true;
            window.maximize();
          }
          window.show();
        }
        resolveReadyToShow();
      });
    });
    window.on("close", (event) => {
      syncNormalBounds();
      saveWindowBounds(normalBounds);
      if (options.isShuttingDown()) return;
      event.preventDefault();
      if (options.shouldHideOnClose()) window.hide();
      else options.requestQuit();
    });
    window.webContents.setWindowOpenHandler(({ url }) => {
      if (isHttpUrl(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    window.webContents.on("will-navigate", (event, url) => {
      if (isAppUrl(url)) return;
      event.preventDefault();
      if (isHttpUrl(url)) void shell.openExternal(url);
    });

    await loadAppContent(window, options, {
      isPackaged: app.isPackaged,
      rendererUrl: process.env.ELECTRON_RENDERER_URL,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
    });
    await readyToShow;
    return window;
  }

  return {
    createMainWindow,
    getMainWindow: () => mainWindow,
    registerContentSecurityPolicy,
    sendToWindows,
    showMainWindow,
  };
}
