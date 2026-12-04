import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  pathsFor,
  type AgentActivityEntry,
  type AppendAgentActivityInput,
  type SiteIndexError,
} from "@siteindex/shared";
import { atomicWrite } from "./io/atomic-write";
import { compareKeys } from "./io/compare";
import { resolveProjectLayout } from "./io/project-layout";
import { withLock } from "./io/runner-lock";

function makeError(code: SiteIndexError["code"], message: string, detail?: string): SiteIndexError {
  return detail !== undefined ? { code, message, detail } : { code, message };
}

/**
 * Normalizes a project-relative output path and rejects any absolute path or
 * traversal that would escape `projectRoot`.
 */
export function normalizeProjectRelativeOutput(projectRoot: string, rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!trimmed) {
    throw makeError("PATH_OUTSIDE_PROJECT", "产出路径不能为空。", rawPath);
  }
  const slashNormalized = trimmed.replaceAll("\\", "/");
  if (
    path.posix.isAbsolute(slashNormalized)
    || path.win32.isAbsolute(trimmed)
    || /^[a-zA-Z]:/.test(trimmed)
    || slashNormalized.startsWith("//")
  ) {
    throw makeError("PATH_OUTSIDE_PROJECT", "产出路径必须是项目内相对路径。", rawPath);
  }
  const stripped = slashNormalized.replace(/^(?:\.\/)+/, "");
  if (!stripped || stripped === ".") {
    throw makeError("PATH_OUTSIDE_PROJECT", "产出路径不能指向项目根目录本身。", rawPath);
  }
  const rootResolved = path.resolve(projectRoot);
  const targetResolved = path.resolve(rootResolved, stripped);
  const rel = path.relative(rootResolved, targetResolved);
  if (!rel || rel === "." || rel.startsWith("..") || path.isAbsolute(rel)) {
    throw makeError("PATH_OUTSIDE_PROJECT", "产出路径不得越出项目目录。", rawPath);
  }
  return rel.replaceAll("\\", "/");
}

function parseActivityEntry(raw: unknown): AgentActivityEntry | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (
    typeof obj.id !== "string" || !obj.id.trim()
    || typeof obj.recorded_at !== "string" || !obj.recorded_at.trim()
    || typeof obj.agent !== "string" || !obj.agent.trim()
    || typeof obj.task !== "string" || !obj.task.trim()
    || !Array.isArray(obj.outputs)
  ) {
    return null;
  }
  const outputs = obj.outputs.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  return {
    id: obj.id,
    recorded_at: obj.recorded_at,
    agent: obj.agent,
    task: obj.task,
    outputs,
  };
}

/**
 * Reads recorded agent activities from `index/logs/agent_activity.jsonl`
 * (or `_site-index/logs/agent_activity.jsonl`), sorted newest-first.
 */
export async function readAgentActivity(projectRoot: string, limit?: number): Promise<AgentActivityEntry[]> {
  const layout = await resolveProjectLayout(projectRoot);
  const paths = pathsFor(layout);
  const filePath = path.join(projectRoot, paths.agentActivity);
  let raw: string;
  try {
    raw = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  const entries: AgentActivityEntry[] = [];
  for (const line of raw.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = parseActivityEntry(JSON.parse(trimmed));
      if (parsed) entries.push(parsed);
    } catch {
      // Ignore malformed lines when reading; validateProjectFiles reports them.
    }
  }
  entries.sort((a, b) => compareKeys(b.recorded_at, a.recorded_at) || compareKeys(b.id, a.id));
  if (typeof limit === "number" && Number.isInteger(limit) && limit > 0) {
    return entries.slice(0, limit);
  }
  return entries;
}

export interface AppendAgentActivityOptions {
  now?: Date;
  deviceId?: string;
  deviceName?: string;
}

/**
 * Appends a single agent activity record to `logs/agent_activity.jsonl`.
 * Software only writes inside `index/` (or `_site-index/`); never reads or writes user output folders.
 */
export async function appendAgentActivity(
  projectRoot: string,
  input: AppendAgentActivityInput,
  options: AppendAgentActivityOptions = {},
): Promise<AgentActivityEntry> {
  const agent = input.agent?.trim();
  const task = input.task?.trim();
  if (!agent) throw makeError("CONFIG_INVALID", "agent 名称不能为空。");
  if (!task) throw makeError("CONFIG_INVALID", "task 说明不能为空。");

  const normalizedOutputs: string[] = [];
  const seen = new Set<string>();
  for (const rawOutput of input.outputs ?? []) {
    const normalized = normalizeProjectRelativeOutput(projectRoot, rawOutput);
    if (!seen.has(normalized)) {
      seen.add(normalized);
      normalizedOutputs.push(normalized);
    }
  }

  const entry: AgentActivityEntry = {
    id: randomUUID(),
    recorded_at: (options.now ?? new Date()).toISOString(),
    agent,
    task,
    outputs: normalizedOutputs,
  };

  const layout = await resolveProjectLayout(projectRoot);
  const paths = pathsFor(layout);
  const filePath = path.join(projectRoot, paths.agentActivity);

  await withLock(projectRoot, async () => {
    let existing = "";
    try {
      existing = await readFile(filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const prefix = existing && !existing.endsWith("\n") ? `${existing}\n` : existing;
    await atomicWrite(filePath, `${prefix}${JSON.stringify(entry)}\n`);
  }, {
    deviceId: options.deviceId ?? "cli",
    deviceName: options.deviceName ?? "cli",
    job: "agent-log",
  });

  return entry;
}
