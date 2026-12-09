import { access, readdir, realpath, stat } from "node:fs/promises";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import path from "node:path";
import { watch, type FSWatcher } from "chokidar";
import { PATHS, pathsFor, type AppSettings, type ProjectId, type SiteIndexError } from "@siteindex/shared";
import type { AddExistingTimingCallback } from "./add-existing-trace.js";

export interface ProjectPathEntry {
  id: ProjectId;
  path: string;
  load_error?: string;
}

interface ProjectWatch {
  entry: ProjectPathEntry;
  watcher: FSWatcher;
  timer: NodeJS.Timeout | null;
}

export interface ProjectCatalog {
  resolveProject(id: ProjectId): string;
  ensureProject(id: ProjectId, settings: AppSettings, onTiming?: AddExistingTimingCallback): Promise<ProjectPathEntry>;
  refresh(settings: AppSettings, onTiming?: AddExistingTimingCallback): Promise<ProjectPathEntry[]>;
  resolveExistingPath(value: string): Promise<string>;
  close(): Promise<void>;
}

function catalogError(code: SiteIndexError["code"], message: string, detail?: string): SiteIndexError {
  return { code, message, ...(detail ? { detail } : {}) };
}

function pathKey(value: string): string {
  const normalized = path.resolve(value);
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

export function assertProjectNameAvailable(entries: ProjectPathEntry[], projectPath: string): void {
  const id = path.basename(projectPath);
  if (entries.some((entry) =>
    pathKey(path.basename(entry.path)) === pathKey(id) && pathKey(entry.path) !== pathKey(projectPath))) {
    throw catalogError("CONFIG_INVALID", "项目文件夹名称已被其他项目使用，请重命名后再添加。", id);
  }
}

function compareIds(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function isChildPath(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative !== "" && relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

async function readProjectDirectory(value: string): Promise<string | null> {
  let absolutePath: string;
  try {
    absolutePath = await realpath(path.resolve(value));
    if (!(await stat(absolutePath)).isDirectory()) return null;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
    if (code === "ENOENT" || code === "ENOTDIR") return null;
    throw catalogError("PROJECT_UNREADABLE", "无法读取项目目录。", `${value}: ${String(error)}`);
  }

  for (const siteFile of [PATHS.site, pathsFor("workspace").site]) {
    try {
      if ((await stat(path.join(absolutePath, siteFile))).isFile()) {
        await access(path.join(absolutePath, siteFile));
        return absolutePath;
      }
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
      if (code === "ENOENT" || code === "ENOTDIR") continue;
      throw catalogError("PROJECT_UNREADABLE", "无法读取项目目录。", `${value}: ${String(error)}`);
    }
  }
  return null;
}

export function createProjectCatalog(
  invalidate: (projectPath: string) => void,
  onChanged: (id: ProjectId) => void,
): ProjectCatalog {
  const paths = new Map<ProjectId, string>();
  const watches = new Map<string, ProjectWatch>();

  function resolveProject(id: ProjectId): string {
    const projectPath = paths.get(id);
    if (!projectPath) throw catalogError("PROJECT_NOT_FOUND", "找不到指定项目。", id);
    return projectPath;
  }

  function startWatch(entry: ProjectPathEntry): Promise<void> {
    const key = pathKey(entry.path);
    if (watches.has(key)) return Promise.resolve();

    const watcher = watch(
      [
        path.join(entry.path, PATHS.index),
        path.join(entry.path, pathsFor("workspace").index),
        path.join(entry.path, PATHS.readme),
      ],
      {
        ignoreInitial: true,
        atomic: true,
      },
    );
    const projectWatch: ProjectWatch = { entry, watcher, timer: null };
    watches.set(key, projectWatch);

    watcher.on("all", (event, filePath) => {
      if (event !== "add" && event !== "change" && event !== "unlink") return;
      const relativePath = path.relative(entry.path, filePath).replace(/\\/g, "/").toLowerCase();
      const name = path.posix.basename(relativePath);
      if (name === "lock.json" || /\.(?:lock|tmp|part)(?:$|[-.])/.test(name) || name.endsWith("~")) return;
      const internalData = [PATHS, pathsFor("workspace")].some((paths) => {
        const todoDirectory = `${path.posix.dirname(paths.todos)}/`;
        return relativePath === paths.todos
          || relativePath.startsWith(`${paths.index}/runs/logs/`)
          || relativePath.startsWith(`${paths.jobLogsDir}/`)
          || (relativePath.startsWith(todoDirectory) && !name.startsWith("manual")
            && relativePath.slice(todoDirectory.length).includes("scan"));
      });
      // 读盘扫描和原子写入的中间文件不应触发下一轮查询；业务数据仍走原有防抖。
      if (internalData) return;
      if (projectWatch.timer) clearTimeout(projectWatch.timer);
      projectWatch.timer = setTimeout(() => {
        projectWatch.timer = null;
        if (watches.get(key) !== projectWatch) return;
        invalidate(entry.path);
        onChanged(entry.id);
      }, 1_000);
    });
    let ready = false;
    const readyPromise = new Promise<void>((resolveReady) => {
      watcher.once("ready", () => {
        ready = true;
        resolveReady();
      });
      watcher.on("error", (error) => {
        console.warn("SiteIndex 项目文件监听失败。", error instanceof Error ? error.message : String(error));
        if (!ready) {
          ready = true;
          resolveReady();
        }
      });
    });
    return readyPromise;
  }

  async function stopWatch(key: string, projectWatch: ProjectWatch): Promise<void> {
    if (projectWatch.timer) clearTimeout(projectWatch.timer);
    projectWatch.timer = null;
    watches.delete(key);
    await projectWatch.watcher.close();
  }

  async function refresh(settings: AppSettings, onTiming?: AddExistingTimingCallback): Promise<ProjectPathEntry[]> {
    if (!onTiming) return refreshEntries(settings);
    const refreshStartedAt = performance.now();
    let watcherReadyMs = 0;
    try {
      return await refreshEntries(settings, (durationMs) => {
        watcherReadyMs = durationMs;
        onTiming("watcher.ready", durationMs);
      });
    } finally {
      onTiming("catalog.refresh", Math.max(0, performance.now() - refreshStartedAt - watcherReadyMs));
    }
  }

  async function refreshEntries(
    settings: AppSettings,
    onWatcherReady?: (durationMs: number) => void,
  ): Promise<ProjectPathEntry[]> {
    const candidates: string[] = [];
    const hidden = new Set((settings.hidden_projects ?? []).map(pathKey));
    if (settings.projects_root.trim()) {
      try {
        const children = await readdir(settings.projects_root, { withFileTypes: true });
        for (const child of children) {
          if (child.isDirectory()) candidates.push(path.join(settings.projects_root, child.name));
        }
      } catch (error) {
        const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        if (code !== "ENOENT" && code !== "ENOTDIR") {
          throw catalogError(
            "PROJECT_UNREADABLE",
            "无法扫描项目根目录。",
            `${settings.projects_root}: ${String(error)}`,
          );
        }
      }
    }
    candidates.push(...settings.extra_projects);

    const byPath = new Map<string, ProjectPathEntry>();
    const byId = new Map<ProjectId, string>();
    for (const candidate of candidates) {
      let projectPath: string | null;
      let loadError: string | undefined;
      try {
        projectPath = await readProjectDirectory(candidate);
      } catch {
        projectPath = path.resolve(candidate);
        loadError = "无法读取项目目录，请检查目录权限后重试，或移除登记。";
      }
      if (!projectPath && settings.extra_projects.includes(candidate)) {
        projectPath = path.resolve(candidate);
        loadError = "找不到项目配置或目录，请恢复文件后重试，或移除登记。";
      }
      if (!projectPath) continue;
      const key = pathKey(projectPath);
      if (hidden.has(key)) continue;
      if (byPath.has(key)) continue;

      let id = path.basename(projectPath);
      const idKey = process.platform === "win32" ? id.toLowerCase() : id;
      const existingPath = byId.get(idKey);
      if (existingPath && pathKey(existingPath) !== key) {
        // 兼容旧版遗留的重复登记：给隔离条目稳定 ID，仍可按路径移除。
        id = `${id}~${createHash("sha256").update(key).digest("hex")}`;
        loadError = "项目文件夹名称重复，请移除重复登记并重命名后重新添加。";
      }
      byId.set(process.platform === "win32" ? id.toLowerCase() : id, projectPath);
      byPath.set(key, { id, path: projectPath, ...(loadError ? { load_error: loadError } : {}) });
    }

    const entries = [...byPath.values()].sort((left, right) => compareIds(left.id, right.id));
    paths.clear();
    for (const entry of entries) paths.set(entry.id, entry.path);

    const currentKeys = new Set(entries.map((entry) => pathKey(entry.path)));
    await Promise.all(
      [...watches].map(([key, projectWatch]) =>
        currentKeys.has(key) ? Promise.resolve() : stopWatch(key, projectWatch),
      ),
    );
    const watcherStartedAt = onWatcherReady ? performance.now() : 0;
    await Promise.all(entries.map(startWatch));
    if (onWatcherReady) onWatcherReady(performance.now() - watcherStartedAt);
    return entries;
  }

  return {
    resolveProject,
    async ensureProject(id, settings, onTiming) {
      const existingPath = paths.get(id);
      if (existingPath) return { id, path: existingPath };
      await refresh(settings, onTiming);
      const projectPath = paths.get(id);
      if (!projectPath) throw catalogError("PROJECT_NOT_FOUND", "找不到指定项目。", id);
      return { id, path: projectPath };
    },
    refresh,
    async resolveExistingPath(value) {
      if (!value.trim()) throw catalogError("PROJECT_NOT_FOUND", "请选择有效的项目目录。", value);
      const projectPath = await readProjectDirectory(value);
      if (!projectPath) throw catalogError("PROJECT_NOT_FOUND", "所选目录不是有效的 SiteIndex 项目。", value);
      return projectPath;
    },
    async close() {
      await Promise.all([...watches].map(([key, projectWatch]) => stopWatch(key, projectWatch)));
      paths.clear();
    },
  };
}

export async function isProjectInsideRoot(projectsRoot: string, projectPath: string): Promise<boolean> {
  if (!projectsRoot.trim()) return false;
  const root = await realpath(projectsRoot).catch(() => path.resolve(projectsRoot));
  const project = await realpath(projectPath).catch(() => path.resolve(projectPath));
  const relative = path.relative(root, project);
  return isChildPath(root, project) && !relative.includes(path.sep);
}
