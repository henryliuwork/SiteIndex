import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { assertProjectStorageLocal as assertCoreProjectStorageLocal, pathsForProject } from "@siteindex/core";
import {
  PATHS,
  SITEINDEX_SKILLS_DIR,
  type ProjectId,
  type SkillInfo,
  type SkillPlatform,
  type SkillTargetStatus,
  type SiteIndexError,
  pathsFor,
} from "@siteindex/shared";

export interface SkillProject {
  id: ProjectId;
  path: string;
}

export interface SkillService {
  list(): Promise<SkillInfo[]>;
  get(name: string): Promise<{ info: SkillInfo; body: string }>;
  targets(name: string): Promise<SkillTargetStatus[]>;
  install(name: string, targetId: string): Promise<SkillTargetStatus>;
  syncAllProjects(): Promise<void>;
}

export interface SkillServiceOptions {
  sourceDirectory: string;
  homeDirectory?: string;
  listProjects(): Promise<SkillProject[]>;
  getPlatforms(): Promise<SkillPlatform[]>;
  assertProjectStorageLocal?(projectPath: string): Promise<void>;
}

interface SkillDocument {
  info: SkillInfo;
  content: string;
}

type SkillManifest = Record<string, unknown> & {
  skills: Record<string, string> | (Record<string, unknown> & { name: string; version: string })[];
  hashes?: Record<string, string>;
};

interface SkillTarget {
  targetId: string;
  name: string;
  directory: string | null;
  projectPath?: string;
}

const SKILL_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const RESERVED_TARGET_IDS = new Set(["claude-code", "codex", "agents-dir"]);

interface SkillInfoState extends SkillInfo {
  retired?: boolean;
}

interface SkillTargetState extends SkillTargetStatus {
  local_newer?: boolean;
  retired?: boolean;
}

const RETIRED_SKILLS: Record<string, Omit<SkillInfoState, "retired" | "has_update">> = {
  "edm-builder": {
    name: "edm-builder",
    version: "1.1.0",
    description: "此 EDM Skill 已退役；已安装的副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
};

function skillError(code: SiteIndexError["code"], message: string, detail?: string): SiteIndexError {
  return { code, message, ...(detail ? { detail } : {}) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseFrontmatter(content: string, filePath: string): SkillDocument {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(content);
  if (!match) throw skillError("CONFIG_INVALID", "内置 skill 缺少有效的 frontmatter。", filePath);

  const fields = new Map<string, string | string[]>();
  const lines = match[1]!.split(/\r?\n/);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const field = /^([a-z_]+):(?:\s*(.*))?$/.exec(line);
    if (!field) continue;
    const key = field[1]!;
    const value = field[2] ?? "";
    if (key === "reads" || key === "writes") {
      const entries: string[] = [];
      if (value && value !== "[]") entries.push(value.replace(/^['"]|['"]$/g, ""));
      while (index + 1 < lines.length && /^\s+-\s+/.test(lines[index + 1]!)) {
        entries.push(lines[index + 1]!.replace(/^\s+-\s+/, "").replace(/^['"]|['"]$/g, ""));
        index += 1;
      }
      fields.set(key, entries);
    } else {
      fields.set(key, value);
    }
  }

  const name = fields.get("name");
  const version = fields.get("version");
  const description = fields.get("description");
  if (
    typeof name !== "string" ||
    !SKILL_NAME_PATTERN.test(name) ||
    typeof version !== "string" ||
    !/^\d+\.\d+\.\d+(?:[-+][a-zA-Z0-9.-]+)?$/.test(version) ||
    typeof description !== "string" ||
    !description.trim()
  ) {
    throw skillError("CONFIG_INVALID", "内置 skill 的名称、版本或说明无效。", filePath);
  }

  const listField = (key: "reads" | "writes"): string[] => {
    const value = fields.get(key);
    return Array.isArray(value) ? value.map((item) => item.trim()).filter(Boolean) : [];
  };

  return {
    info: {
      name,
      version,
      description: description.trim(),
      has_update: false,
      reads: listField("reads"),
      writes: listField("writes"),
    },
    content,
  };
}

function compareVersions(left: string, right: string): number | null {
  const parse = (value: string): number[] | null => {
    const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+][a-zA-Z0-9.-]+)?$/.exec(value);
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
  };
  const leftParts = parse(left);
  const rightParts = parse(right);
  if (!leftParts || !rightParts) return null;
  for (let index = 0; index < leftParts.length; index += 1) {
    if (leftParts[index] !== rightParts[index]) return leftParts[index]! < rightParts[index]! ? -1 : 1;
  }
  return 0;
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

async function projectSkillsDirectory(projectPath: string): Promise<string> {
  const projectRoot = path.resolve(projectPath);
  const projectPaths = await pathsForProject(projectRoot);
  const workspaceIndex = pathsFor("workspace").index;
  let mappedDirectory: string | undefined;

  if (projectPaths.index === workspaceIndex) {
    const manifestPath = path.join(projectRoot, workspaceIndex, "workspace.json");
    let manifest: unknown;
    try {
      manifest = JSON.parse(await readFile(manifestPath, "utf8")) as unknown;
    } catch (error) {
      if (!isMissingFile(error)) {
        if (error instanceof SyntaxError) {
          throw skillError("CONFIG_INVALID", "项目 workspace.json 无法解析，未选择 Skill 写入目录。", "_site-index/workspace.json");
        }
        throw error;
      }
    }
    if (manifest !== undefined) {
      if (!isRecord(manifest) || (manifest.paths !== undefined && !isRecord(manifest.paths))) {
        throw skillError("CONFIG_INVALID", "项目 workspace.json 的路径映射无效，未选择 Skill 写入目录。", "_site-index/workspace.json");
      }
      const configured = isRecord(manifest.paths) ? manifest.paths["skills.dir"] : undefined;
      if (configured !== undefined) {
        if (typeof configured !== "string" || !configured.trim() || configured.includes("\\")
          || path.posix.isAbsolute(configured)
          || configured.split("/").some((part) => !part || part === "." || part === "..")) {
          throw skillError("CONFIG_INVALID", "项目 workspace.json 中的 Skill 目录不是安全的项目相对路径。", "_site-index/workspace.json");
        }
        mappedDirectory = configured;
      }
    }
  }

  const candidates = [...new Set([
    mappedDirectory,
    SITEINDEX_SKILLS_DIR,
    pathsFor("workspace").skillsDir,
    pathsFor("legacy").skillsDir,
  ].filter((candidate): candidate is string => Boolean(candidate)))];
  const existing: string[] = [];
  for (const relative of candidates) {
    const absolute = path.resolve(projectRoot, ...relative.split("/"));
    const fromRoot = path.relative(projectRoot, absolute);
    if (!fromRoot || fromRoot === ".." || fromRoot.startsWith(`..${path.sep}`) || path.isAbsolute(fromRoot)) {
      throw skillError("CONFIG_INVALID", "Skill 目录映射必须位于项目根目录内。", relative);
    }
    try {
      const entry = await lstat(absolute);
      if (entry.isSymbolicLink() || !entry.isDirectory()) {
        throw skillError("CONFIG_INVALID", "Skill 目录路径已被其他类型内容占用，未写入文件。", relative);
      }
      existing.push(relative);
    } catch (error) {
      if (!isMissingFile(error)) throw error;
    }
  }

  if (existing.length > 1) {
    throw skillError("CONFIG_INVALID", `发现多套 Skill 目录（${existing.join("、")}），已停止写入以避免产生重复副本。`);
  }
  return path.resolve(projectRoot, ...(existing[0] ?? mappedDirectory ?? SITEINDEX_SKILLS_DIR).split("/"));
}

async function atomicWrite(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
  try {
    await writeFile(temporaryPath, content, { encoding: "utf8", mode: 0o600 });
    await rename(temporaryPath, filePath);
  } finally {
    await unlink(temporaryPath).catch(() => undefined);
  }
}

function validateSkillName(value: unknown): string {
  if (typeof value !== "string" || !SKILL_NAME_PATTERN.test(value)) {
    throw skillError("CONFIG_INVALID", "skill 名称无效。", String(value));
  }
  return value;
}

function customTargetId(value: string): boolean {
  return value.length > 0 && !value.includes(":") && !RESERVED_TARGET_IDS.has(value);
}

function resolveCustomDirectory(value: string, homeDirectory: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed === "~") return homeDirectory;
  if (/^~[\\/]/.test(trimmed)) return path.resolve(homeDirectory, trimmed.slice(2));
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : null;
}

function hashContent(content: string): string {
  return createHash("sha256").update(content).digest("hex");
}

async function readManifest(filePath: string): Promise<SkillManifest> {
  let value: unknown;
  try {
    value = JSON.parse(await readFile(filePath, "utf8"));
  } catch (error) {
    if (isMissingFile(error)) return { version: 1, skills: {} };
    throw skillError("CONFIG_INVALID", "无法读取 skill manifest，未修改 Skill 文件。", filePath);
  }
  if (isRecord(value)) {
    const validSkills = value.version === 1 && isRecord(value.skills)
      ? Object.values(value.skills).every((version) => typeof version === "string")
      : [1, "1", "1.0"].includes(value.schema_version as string | number) && Array.isArray(value.skills)
        && value.skills.every((entry) => isRecord(entry) && typeof entry.name === "string" && typeof entry.version === "string");
    const validHashes = value.hashes === undefined || (isRecord(value.hashes)
      && Object.values(value.hashes).every((hash) => typeof hash === "string" && /^[a-f0-9]{64}$/.test(hash)));
    if (validSkills && validHashes) return value as SkillManifest;
  }
  throw skillError("CONFIG_INVALID", "skill manifest 格式无效，未修改 Skill 文件。", filePath);
}

export function createSkillService(options: SkillServiceOptions): SkillService {
  const homeDirectory = options.homeDirectory ?? homedir();
  const assertProjectStorageLocal = options.assertProjectStorageLocal ?? assertCoreProjectStorageLocal;
  const manifestLocks = new Map<string, Promise<void>>();

  async function readSkill(nameValue: unknown): Promise<SkillDocument> {
    const name = validateSkillName(nameValue);
    const filePath = path.join(options.sourceDirectory, name, "SKILL.md");
    try {
      return parseFrontmatter(await readFile(filePath, "utf8"), filePath);
    } catch (error) {
      if (isMissingFile(error)) throw skillError("CONFIG_INVALID", "找不到内置 skill。", name);
      throw error;
    }
  }

  async function readSkills(): Promise<SkillDocument[]> {
    const entries = await readdir(options.sourceDirectory, { withFileTypes: true });
    const names = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    return Promise.all(names.map((name) => readSkill(name)));
  }

  async function installedVersion(directory: string, name: string): Promise<string | null> {
    try {
      const filePath = path.join(directory, name, "SKILL.md");
      const content = await readFile(filePath, "utf8");
      return parseFrontmatter(content, filePath).info.version;
    } catch (error) {
      if (isMissingFile(error)) return null;
      if (isRecord(error) && error.code === "CONFIG_INVALID") return "";
      const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
      if (code === "EACCES" || code === "ENOTDIR") return null;
      throw error;
    }
  }

  async function projectEntries(): Promise<SkillProject[]> {
    return (await options.listProjects()).sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
  }

  async function infoWithUpdate(document: SkillDocument, projects: SkillProject[]): Promise<SkillInfo> {
    let hasUpdate = false;
    for (const project of projects) {
      const installed = await installedVersion(await projectSkillsDirectory(project.path), document.info.name);
      if (
        installed === null ||
        (compareVersions(installed, document.info.version) === -1 ||
          compareVersions(installed, document.info.version) === null)
      ) {
        hasUpdate = true;
        break;
      }
    }
    return { ...document.info, has_update: hasUpdate };
  }

  async function targetsFor(name: string): Promise<SkillTarget[]> {
    const projects = await projectEntries();
    const customPlatforms = await options.getPlatforms();
    const projectTargets: SkillTarget[] = await Promise.all(projects.map(async (project) => ({
      targetId: `project:${project.id}`,
      name: `${project.id} 项目`,
      directory: await projectSkillsDirectory(project.path),
      projectPath: project.path,
    })));
    const defaultTargets: SkillTarget[] = [
      {
        targetId: "claude-code",
        name: "Claude Code",
        directory: path.join(homeDirectory, ".claude", "skills"),
      },
      {
        targetId: "codex",
        name: "Codex",
        directory: path.join(homeDirectory, ".codex", "skills"),
      },
      {
        targetId: "agents-dir",
        name: "Agents 通用目录",
        directory: path.join(homeDirectory, ".agents", "skills"),
      },
    ];
    for (const target of defaultTargets) {
      const configured = customPlatforms.find((platform) => platform.id === target.targetId
        && resolveCustomDirectory(platform.dir, homeDirectory));
      if (configured) target.directory = resolveCustomDirectory(configured.dir, homeDirectory);
    }
    const seenCustomTargetIds = new Set<string>();
    const configuredTargets: SkillTarget[] = customPlatforms
      .filter((platform) => {
        if (!customTargetId(platform.id) || seenCustomTargetIds.has(platform.id)) return false;
        seenCustomTargetIds.add(platform.id);
        return true;
      })
      .map((platform) => ({
        targetId: platform.id,
        name: platform.name,
        directory: resolveCustomDirectory(platform.dir, homeDirectory),
      }));
    return [...projectTargets, ...defaultTargets, ...configuredTargets].map((target) => ({
      ...target,
      directory: target.directory ? path.join(target.directory, name) : null,
    }));
  }

  async function statusFor(name: string, version: string, target: SkillTarget): Promise<SkillTargetState> {
    const targetDirectory = target.directory;
    if (!targetDirectory) {
      return { target_id: target.targetId, name: target.name, dir: targetDirectory, status: "unknown_path" };
    }
    const currentVersion = await installedVersion(path.dirname(targetDirectory), name);
    if (currentVersion === null) {
      return { target_id: target.targetId, name: target.name, dir: targetDirectory, status: "not_installed" };
    }
    const comparison = compareVersions(currentVersion, version);
    return {
      target_id: target.targetId,
      name: target.name,
      dir: targetDirectory,
      status: comparison !== null && comparison >= 0 ? "latest" : "outdated",
      ...(comparison !== null && comparison > 0 ? { local_newer: true } : {}),
    };
  }

  async function retiredStatuses(name: string): Promise<SkillTargetState[]> {
    const metadata = RETIRED_SKILLS[name];
    if (!metadata) return [];
    const statuses = await Promise.all(
      (await targetsFor(name)).map(async (target) => ({
        ...(await statusFor(name, metadata.version, target)),
        retired: true,
      })),
    );
    return statuses.filter((status) => status.status !== "not_installed" && status.status !== "unknown_path");
  }

  async function resolveTarget(targetId: string, name: string): Promise<SkillTarget> {
    const targets = await targetsFor(name);
    const target = targets.find((entry) => entry.targetId === targetId);
    if (!target) throw skillError("CONFIG_INVALID", "skill 安装位置无效。", targetId);
    if (!target.directory) throw skillError("CONFIG_INVALID", "自定义 skill 目录必须是绝对路径。", targetId);
    if (target.targetId.startsWith("project:") && !target.projectPath) {
      throw skillError("PROJECT_NOT_FOUND", "找不到 skill 安装目标项目。", targetId);
    }
    return target;
  }

  async function installDocument(document: SkillDocument, target: SkillTarget): Promise<SkillTargetStatus> {
    const targetDirectory = target.directory;
    if (!targetDirectory) throw skillError("CONFIG_INVALID", "skill 安装位置无效。", target.targetId);
    if (target.projectPath) await assertProjectStorageLocal(target.projectPath);
    const filePath = path.join(path.dirname(targetDirectory), path.basename(PATHS.skillsManifest));
    const previous = manifestLocks.get(filePath) ?? Promise.resolve();
    let release!: () => void;
    const lock = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    manifestLocks.set(filePath, lock);
    await previous;
    try {
      // 校验和文件写入共用锁，避免并发安装丢失 hash 或 manifest 条目。
      const manifest = await readManifest(filePath);
      const skillPath = path.join(targetDirectory, "SKILL.md");
      let content: string | null = null;
      try {
        content = await readFile(skillPath, "utf8");
      } catch (error) {
        if (!isMissingFile(error)) throw error;
      }
      const name = document.info.name;
      const currentVersion = await installedVersion(path.dirname(targetDirectory), name);
      if (currentVersion && compareVersions(currentVersion, document.info.version) === 1) {
        return statusFor(name, document.info.version, target);
      }
      const managedVersion = Array.isArray(manifest.skills)
        ? manifest.skills.find((entry) => entry.name === name)?.version : manifest.skills[name];
      if (content !== null && content !== document.content
        && (!managedVersion || !manifest.hashes?.[name] || manifest.hashes[name] !== hashContent(content))) {
        throw { ...skillError("CONFIG_INVALID", `已跳过 ${target.name} 的 ${name}：文件存在本地修改或缺少受管 hash，已保留本地副本。`),
          local_modified: true };
      }
      if (Array.isArray(manifest.skills)) {
        const entry = manifest.skills.find((entry) => entry.name === name);
        if (entry) entry.version = document.info.version;
        else manifest.skills.push({ name, version: document.info.version });
      } else manifest.skills[name] = document.info.version;
      manifest.hashes = { ...manifest.hashes, [name]: hashContent(document.content) };
      if (content !== document.content) await atomicWrite(skillPath, document.content);
      await atomicWrite(filePath, `${JSON.stringify(manifest, null, 2)}\n`);
      return statusFor(name, document.info.version, target);
    } finally {
      release();
      if (manifestLocks.get(filePath) === lock) manifestLocks.delete(filePath);
    }
  }

  return {
    async list() {
      const [documents, projects] = await Promise.all([readSkills(), projectEntries()]);
      const activeSkills = await Promise.all(documents.map((document) => infoWithUpdate(document, projects)));
      const retiredSkills: SkillInfoState[] = [];
      for (const [name, metadata] of Object.entries(RETIRED_SKILLS)) {
        if ((await retiredStatuses(name)).length === 0) continue;
        retiredSkills.push({ ...metadata, has_update: false, retired: true });
      }
      return [...activeSkills, ...retiredSkills].sort((left, right) =>
        left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
      );
    },
    async get(nameValue) {
      const name = validateSkillName(nameValue);
      if (RETIRED_SKILLS[name]) {
        if ((await retiredStatuses(name)).length === 0) {
          throw skillError("CONFIG_INVALID", "此 Skill 已退役且没有已安装副本。", name);
        }
        return {
          info: { ...RETIRED_SKILLS[name], has_update: false, retired: true },
          body: "此 Skill 已退役。SiteIndex 不会删除或改写已安装的副本；如需继续使用，请由用户自行管理该目录。",
        };
      }
      const document = await readSkill(nameValue);
      const info = await infoWithUpdate(document, await projectEntries());
      return { info, body: document.content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "") };
    },
    async targets(nameValue) {
      const name = validateSkillName(nameValue);
      if (RETIRED_SKILLS[name]) return retiredStatuses(name);
      const document = await readSkill(nameValue);
      return Promise.all(
        (await targetsFor(document.info.name)).map((target) =>
          statusFor(document.info.name, document.info.version, target),
        ),
      );
    },
    async install(nameValue, targetIdValue) {
      const name = validateSkillName(nameValue);
      if (RETIRED_SKILLS[name]) throw skillError("CONFIG_INVALID", "此 Skill 已退役，不能重新安装。", name);
      const document = await readSkill(nameValue);
      if (typeof targetIdValue !== "string" || !targetIdValue.trim()) {
        throw skillError("CONFIG_INVALID", "请选择 skill 安装位置。", String(targetIdValue));
      }
      const target = await resolveTarget(targetIdValue, document.info.name);
      return installDocument(document, target);
    },
    async syncAllProjects() {
      const [documents, projects] = await Promise.all([readSkills(), projectEntries()]);
      // Preflight every project before writing any target so a cloud project cannot
      // leave a partially synchronized batch behind.
      await Promise.all(projects.map(({ path: projectPath }) => assertProjectStorageLocal(projectPath)));
      const directories = await Promise.all(projects.map(async (project) =>
        projectSkillsDirectory(project.path)));
      for (const directory of directories) await readManifest(path.join(directory, path.basename(PATHS.skillsManifest)));
      const skipped: string[] = [];
      for (const project of projects) {
        for (const document of documents) {
          const target: SkillTarget = {
            targetId: `project:${project.id}`,
            name: `${project.id} 项目`,
            directory: path.join(directories[projects.indexOf(project)]!, document.info.name),
            projectPath: project.path,
          };
          try {
            await installDocument(document, target);
          } catch (error) {
            if (!isRecord(error) || error.local_modified !== true) throw error;
            skipped.push(`${project.id}/${document.info.name}`);
          }
        }
      }
      if (skipped.length) throw skillError("CONFIG_INVALID", "同步已跳过本地修改或无法确认受管状态的 Skill，其余副本已同步。", skipped.join("、"));
    },
  };
}
