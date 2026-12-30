import { isSiteIndexError, type SiteIndexApi } from "@siteindex/shared";

let mock: SiteIndexApi | undefined;
const hostApi = typeof window === "undefined" ? undefined : window.siteindex;

if (!hostApi) {
  if (import.meta.env.DEV || import.meta.env.VITE_MOCK === "1") {
    const module = await import("./mock");
    mock = module.createMockApi({ seoIssueStatus: true, wordpressImageHostDemo: true });
    if (typeof window !== "undefined") {
      const { createMockWordPressCredentialsBridge } = await import("./mock/wordpress-credentials");
      const browserWindow = window as Window & { siteindexWindow?: { wordpressCredentials?: ReturnType<typeof createMockWordPressCredentialsBridge> } };
      browserWindow.siteindexWindow ??= {};
      browserWindow.siteindexWindow.wordpressCredentials ??= createMockWordPressCredentialsBridge();
    }
  } else {
    throw new Error("SiteIndex API 不可用：请从桌面应用打开本应用。");
  }
}

const defaultApi: SiteIndexApi = hostApi ?? mock!;
const defaultIsMockApi = Boolean(mock);
export interface ApiErrorDetails {
  message: string;
  code?: string;
  detail?: string;
}

// Only display the first diagnostic line. Never serialize the error, stack or command.
function diagnosticLine(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  const line = value.trim().split(/[\r\n]/, 1)[0]?.trim();
  if (!line || /^at\s|@\S+:\d+:\d+|(?:^|\s)at\s.*:\d+:\d+/i.test(line)) return;
  if (/authorization\s*:|bearer\s+|(?:password|secret|token|api[_-]?key)["']?\s*[:=]|:\/\/[^/\s]+:[^/\s]+@/i.test(line)) return;
  return line.slice(0, 2048);
}

const defaultApiErrorDetails = (error: unknown): ApiErrorDetails | null => {
  if (!isSiteIndexError(error) || typeof error.message !== "string") return null;
  const diagnostic = error.error_detail;
  const reason = [error.detail, diagnostic?.stderr, diagnostic?.cause]
    .map(diagnosticLine).find((line) => line && !error.message.includes(line));
  const exit = Number.isInteger(diagnostic?.exitCode) ? `退出码 ${diagnostic?.exitCode}` : "";
  const detail = [reason, exit && !error.message.includes(exit) && !reason?.includes(exit) ? exit : ""]
    .filter(Boolean).join(" · ");
  return {
    message: error.message,
    ...(typeof error.code === "string" ? { code: error.code } : {}),
    ...(detail ? { detail } : {}),
  };
};

const defaultApiErrorMessage = (error: unknown, fallback: string): string =>
  apiErrorDetails(error)?.message ?? fallback;

let activeApi: SiteIndexApi = defaultApi;
export let isMockApi = defaultIsMockApi;
export let apiErrorDetails = defaultApiErrorDetails;
export let apiErrorMessage = defaultApiErrorMessage;

export const api: SiteIndexApi = new Proxy({} as SiteIndexApi, {
  get(_target, property, receiver) {
    return Reflect.get(activeApi, property, receiver);
  },
  has(_target, property) {
    return Reflect.has(activeApi, property);
  },
  ownKeys() {
    return Reflect.ownKeys(activeApi);
  },
  getOwnPropertyDescriptor(_target, property) {
    return Reflect.getOwnPropertyDescriptor(activeApi, property);
  },
});

export interface TestApiOverrides {
  api?: SiteIndexApi;
  isMockApi?: boolean;
  apiErrorDetails?: (error: unknown) => ApiErrorDetails | null;
  apiErrorMessage?: (error: unknown, fallback: string) => string;
}

export function setTestApiOverrides(overrides: TestApiOverrides): void {
  if (overrides.api !== undefined) activeApi = overrides.api;
  if (overrides.isMockApi !== undefined) isMockApi = overrides.isMockApi;
  if (overrides.apiErrorDetails !== undefined) apiErrorDetails = overrides.apiErrorDetails;
  if (overrides.apiErrorMessage !== undefined) apiErrorMessage = overrides.apiErrorMessage;
}

export function resetTestApiOverrides(): void {
  activeApi = defaultApi;
  isMockApi = defaultIsMockApi;
  apiErrorDetails = defaultApiErrorDetails;
  apiErrorMessage = defaultApiErrorMessage;
}
if (typeof window !== "undefined" && !window.siteindex && mock) window.siteindex = mock;
