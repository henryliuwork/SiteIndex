import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { assertProjectStorageLocal as assertCoreProjectStorageLocal, pathsForProject } from "@siteindex/core";
import {
  PATHS,
  SITEINDEX_SKILLS_DIR,
  type ProjectId,
  type ProjectPaths,
  type SkillInfo,
  type SkillPlatform,
  type SkillRetiredCleanupResult,
  type SkillRetiredCleanupSkipped,
  type SkillTargetStatus,
  type SiteIndexError,
  pathsFor,
} from "@siteindex/shared";

export interface SkillProject {
  id: ProjectId;
  path: string;
  name?: string;
}

export interface SkillService {
  list(): Promise<SkillInfo[]>;
  get(name: string): Promise<{ info: SkillInfo; body: string }>;
  targets(name: string): Promise<SkillTargetStatus[]>;
  install(name: string, targetId: string): Promise<SkillTargetStatus>;
  syncAllProjects(): Promise<void>;
  cleanRetired(): Promise<SkillRetiredCleanupResult>;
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

export const SKILL_BUSINESS_ORDER = [
  "siteindex-data",
  "siteindex-sku-media-enrich",
  "siteindex-stock-report",
  "siteindex-edm-plan",
  "siteindex-edm-build",
  "siteindex-edm-mc-send",
  "siteindex-seo-audit",
  "siteindex-blog-writer",
  "siteindex-link-prospect",
  "siteindex-page-design",
] as const;

const skillRanks = new Map<string, number>(SKILL_BUSINESS_ORDER.map((name, index) => [name, index]));

function skillRank(skill: SkillInfo): number {
  if (skill.retired) return SKILL_BUSINESS_ORDER.length + 1;
  return skillRanks.get(skill.name) ?? SKILL_BUSINESS_ORDER.length;
}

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
  "siteindex-edm-manual-image": {
    name: "siteindex-edm-manual-image",
    version: "1.1.0",
    description: "此手动首图 Skill 已合并至 siteindex-sku-media-enrich（v2.0+）；已安装的旧副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "project-readme": {
    name: "project-readme",
    version: "1.1.0",
    description: "此 README 编辑边界 Skill 已退役并内聚至 siteindex-data（v1.8+）；已安装的旧副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "blog-writer": {
    name: "blog-writer",
    version: "1.5.0",
    description: "此博客写作 Skill 已更名为 siteindex-blog-writer；旧安装副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "seo-audit": {
    name: "seo-audit",
    version: "1.0.0",
    description: "此 SEO 诊断 Skill 已更名为 siteindex-seo-audit；旧安装副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "sku-media-enrich": {
    name: "sku-media-enrich",
    version: "2.0.0",
    description: "此商品标签与首图 Skill 已更名为 siteindex-sku-media-enrich；旧安装副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "stock-report": {
    name: "stock-report",
    version: "1.4.0",
    description: "此库存报告 Skill 已更名为 siteindex-stock-report；旧安装副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "page-design": {
    name: "page-design",
    version: "1.2.0",
    description: "此页面设计 Skill 已更名为 siteindex-page-design；旧安装副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
  "link-prospect": {
    name: "link-prospect",
    version: "1.2.0",
    description: "此外链与合作搜集 Skill 已更名为 siteindex-link-prospect；旧安装副本保留，由用户自行管理。",
    reads: [],
    writes: [],
  },
};

// 从正式 semver tags（含 v0.13.0）的内置 Skill 文件离线生成；只用于识别旧项目缺 hash 的官方副本。
const OFFICIAL_SKILL_HASHES: Readonly<Record<string, readonly string[]>> = {
  "blog-writer@1.1.0": ["dc0c2bd02075b5b26c478130ea93ef95d0b6e556f49d03c3350e62931e0cad16", "de6ae31fca05d9ec4e2875fa811ce3b2d48eedddec4b3506707d78d022c8d5cc"],
  "blog-writer@1.1.1": ["dc0ed58d577e83cd6276b6ca9fe7df4d27651519aa12e8071e296fa26e659a87"],
  "blog-writer@1.2.0": ["38e1241762bbed9c0c92efb7c50405e435fc35d48d6cfcfe5cd2981ed0f4e74f", "6e3d6b53331f2b51c4db0da11f30d640f026758700a48c2c53ff3202dba61ef2"],
  "edm-builder@1.1.0": ["a6cfdd8a29810e4e68228153304f5308174900a0235283c9fe44acff9540f0eb"],
  "link-prospect@1.1.0": ["9ebc66b660f71966a56e5532f4909d5397074c1d583867cd6bf9b22e5c818dde", "e70968f366021d96e645d987974d760602a4491d9570d79d66a2535a3e2723b9"],
  "page-design@1.1.0": ["603900f531ca41070a4608177e49a6871bf5103f8e65b1d86db52a4866299580", "0c8999737135ece86b01c8383b1b05f72f9654984bfbc30eede716fc4a15cbc3", "7f39121ed5d90debc4efb2eff72be16506ec952b2bdb404109af256d14324e80"],
  "project-readme@1.1.0": ["d967f508ff75ba574f38b6ea36d9f79f37542355a4a96a86bafe6d49d3050d5b", "8546b2be73ad4bf817ae1cddcfa406ea11a6740dd898e20f5b7eb297c7e56f1c"],
  "siteindex-data@1.1.0": ["7e5060d62d554c33cd88d60ddaeff42cacdd23166015fd1f6f9d801b8009d981", "d52dfb3f5f8c5d00fb708e9b2b0d123aaf1dbe597df239460ce3cae3b9ab0cee"],
  "siteindex-data@1.1.1": ["9686435280b9588611325387fd95693fadedd33015ded142155743f60a81e0b9"],
  "siteindex-data@1.2.0": ["c5c3e5ba3dfc926d98ff9b5b95a93ba706b5d766204fbbcbb0cef4441b8422d3", "0866cd6348a86e2a3c67ef3868ee9e550dd52e5d91c1676e73a5298b3bfe05d9"],
  "siteindex-edm-build@1.0.0": ["39ba82e26b82f7b3c6d8792fcab0d756bbc9e7345ab8e28427ed7a30080bd50a"],
  "siteindex-edm-build@1.1.0": ["b86c2c6ff55c180128feacfa3ce2c5c1a92d453a950ecd3917c7466e214fb47e"],
  "siteindex-edm-build@1.2.0": ["de6fd5143ed2e89e28e0365ae51fddf1a3f9124ae697f60eff48ed31752cac0e", "c2decfdf4fb6b3a4ba2a5dfbe115bf564a7854dc4090906b2a25f07b53858acf"],
  "siteindex-edm-manual-image@1.0.0": ["88e776558a120590f8840dedb0964e3622eb89023b7c4319808e241fe8ed14dd"],
  "siteindex-edm-manual-image@1.1.0": ["c6e53352da62eeb91f237634dce6a85da7d789df00213d112bf0ad8194c324ca", "2712baefb243e711dd982d1924739132427b740cd31b500be7e222feb555885d"],
  "siteindex-edm-mc-send@1.0.0": ["3d8a3584dc671a7201605ded4b57cae2feab6f976ef39039a4af6f5886888b28", "1ccdaa0ba615dff6c36ff9024cb6622bd1a40d8873a2368f51f6134a213834f3"],
  "siteindex-edm-plan@1.0.0": ["f1441ba79fb5f89c5c77f00fd10ded17f8a7a5554c7be0d8585624c080f6ee31"],
  "siteindex-edm-plan@1.1.0": ["ed7e336902b3047f1f242d79ea21b00aac734d98293760fd91f6b21b823a5426", "8e3c53a97d2f0314567e4caae7afabff2bf80114ae2142b7bb6602fb2d8bc7ae"],
  "sku-media-enrich@1.1.0": ["b27a16720725a317b9316beda7d1070cea68cd5c3d7ac018dcee5b41ac01bcde"],
  "sku-media-enrich@1.2.0": ["eb0351293be082da65501f13d4d2678529046d88589a6690798d3fab4cdf1b84"],
  "sku-media-enrich@1.3.0": ["4ff8d858df4df60dec82090fea771b29f1ae691cdd10747089f8afde95ada2a8", "2734ceb07b04ad63e75dc6a38787c41bbd9d75261de1f2cb7276b8f697800947"],
  "stock-report@1.1.0": ["ff928a5f89d1aac06853929491c821eff863952a8282c558f6521b73ca395aec", "50f691018ff4a369ae235e1c2dc072285a5b67996941b37021ec43532c020753"],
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

async function projectSkillTarget(project: SkillProject) {
  const paths = await pathsForProject(project.path);
  let name = project.name?.trim();
  if (!name) {
    try {
      const site: unknown = JSON.parse(await readFile(path.join(project.path, paths.site), "utf8"));
      if (isRecord(site)) {
        const brand = isRecord(site.brand) ? site.brand.name : undefined;
        name = (typeof brand === "string" && brand.trim()) || (typeof site.name === "string" ? site.name.trim() : "");
      }
    } catch {
      // 显示名不可用时沿用项目 ID，目录解析和写入校验仍按原流程执行。
    }
  }
  return {
    targetId: `project:${project.id}`,
    name: name || `${project.id} 项目`,
    directory: await projectSkillsDirectory(project.path, paths),
    projectPath: project.path,
  };
}

async function projectSkillsDirectory(projectPath: string, paths?: ProjectPaths): Promise<string> {
  const projectRoot = path.resolve(projectPath);
  const projectPaths = paths ?? await pathsForProject(projectRoot);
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

function isOfficialLegacyCopy(name: string, version: string | undefined, content: string): boolean {
  if (!version) return false;
  const hashes = OFFICIAL_SKILL_HASHES[`${name}@${version}`];
  return hashes?.includes(hashContent(content.replace(/\r\n?/g, "\n"))) ?? false;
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

  async function hasBundledSkillFile(name: string): Promise<boolean> {
    const filePath = path.join(options.sourceDirectory, name, "SKILL.md");
    try {
      const entry = await lstat(filePath);
      return entry.isFile();
    } catch (error) {
      if (isMissingFile(error)) return false;
      const code = isRecord(error) && typeof error.code === "string" ? error.code : "";
      if (code === "ENOTDIR") return false;
      throw error;
    }
  }

  async function isRetiredSkill(name: string): Promise<boolean> {
    if (!Object.hasOwn(RETIRED_SKILLS, name)) return false;
    return !(await hasBundledSkillFile(name));
  }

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

  async function infoWithUpdate(
    document: SkillDocument,
    projectSkillDirs: readonly string[],
  ): Promise<SkillInfo> {
    let hasUpdate = false;
    for (const dir of projectSkillDirs) {
      const installed = await installedVersion(dir, document.info.name);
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

  async function baseTargets(): Promise<SkillTarget[]> {
    const [projects, customPlatforms] = await Promise.all([projectEntries(), options.getPlatforms()]);
    const projectTargets = await Promise.all(projects.map(projectSkillTarget));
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
    return [...projectTargets, ...defaultTargets, ...configuredTargets];
  }

  async function targetsFor(name: string, resolvedBase?: readonly SkillTarget[]): Promise<SkillTarget[]> {
    const base = resolvedBase ?? (await baseTargets());
    return base.map((target) => ({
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

  async function retiredStatuses(
    name: string,
    resolvedBase?: readonly SkillTarget[],
  ): Promise<SkillTargetState[]> {
    const metadata = RETIRED_SKILLS[name];
    if (!metadata) return [];
    const statuses = await Promise.all(
      (await targetsFor(name, resolvedBase)).map(async (target) => ({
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

  async function withManifestLock<T>(filePath: string, operation: () => Promise<T>): Promise<T> {
    const previous = manifestLocks.get(filePath) ?? Promise.resolve();
    let release!: () => void;
    const lock = new Promise<void>((resolveLock) => {
      release = resolveLock;
    });
    manifestLocks.set(filePath, lock);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (manifestLocks.get(filePath) === lock) manifestLocks.delete(filePath);
    }
  }

  async function installDocument(
    document: SkillDocument,
    target: SkillTarget,
    storageVerified = false,
  ): Promise<SkillTargetStatus> {
    const targetDirectory = target.directory;
    if (!targetDirectory) throw skillError("CONFIG_INVALID", "skill 安装位置无效。", target.targetId);
    if (target.projectPath && !storageVerified) await assertProjectStorageLocal(target.projectPath);
    const filePath = path.join(path.dirname(targetDirectory), path.basename(PATHS.skillsManifest));
    return withManifestLock(filePath, async () => {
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
      const officialLegacyCopy = Boolean(
        target.projectPath && content !== null && managedVersion === currentVersion
        && manifest.hashes?.[name] === undefined && isOfficialLegacyCopy(name, managedVersion, content),
      );
      if (content !== null && content !== document.content
        && (!managedVersion || !manifest.hashes?.[name] || manifest.hashes[name] !== hashContent(content))
        && !officialLegacyCopy) {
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
    });
  }

  async function pruneRemovedSkills(filePath: string, removed: Set<string>): Promise<void> {
    await withManifestLock(filePath, async () => {
      const manifest = await readManifest(filePath);
      let changed = false;
      if (Array.isArray(manifest.skills)) {
        const kept = manifest.skills.filter(({ name }) => !removed.has(name));
        changed = kept.length !== manifest.skills.length;
        manifest.skills = kept;
      }
      for (const name of removed) {
        if (!Array.isArray(manifest.skills) && Object.hasOwn(manifest.skills, name)) {
          delete manifest.skills[name];
          changed = true;
        }
        if (manifest.hashes && Object.hasOwn(manifest.hashes, name)) {
          delete manifest.hashes[name];
          changed = true;
        }
      }
      if (changed) await atomicWrite(filePath, `${JSON.stringify(manifest, null, 2)}\n`);
    });
  }

  return {
    async cleanRetired(): Promise<SkillRetiredCleanupResult> {
      const activeNames = new Set((await readSkills()).map(({ info }) => info.name));
      const candidates: string[] = [];
      for (const name of Object.keys(RETIRED_SKILLS)) {
        if (SKILL_NAME_PATTERN.test(name) && !activeNames.has(name) && !(await hasBundledSkillFile(name))) {
          candidates.push(name);
        }
      }
      const removedSet = new Set<string>();
      const skipped: SkillRetiredCleanupSkipped[] = [];
      let removedCount = 0;
      // 项目目标先于平台目标，防止同一目录通过平台配置再次进入清理流程。
      const protectedDirs = new Set<string>();
      for (const target of await baseTargets()) {
        if (!target.directory) continue;
        const baseDir = path.resolve(target.directory);
        const key = process.platform === "win32" ? baseDir.toLowerCase() : baseDir;
        if (target.projectPath) {
          try {
            await assertProjectStorageLocal(target.projectPath);
          } catch {
            protectedDirs.add(key);
          }
        }
        const removedInTarget = new Set<string>();
        for (const name of candidates) {
          const dir = path.resolve(baseDir, name);
          if (path.dirname(dir) !== baseDir || path.basename(dir) !== name) continue;
          const skip = (reason: string) => {
            skipped.push({ name, target_id: target.targetId, target_name: target.name, dir, reason });
          };
          try {
            const file = path.join(dir, "SKILL.md");
            if (protectedDirs.has(key)) {
              await lstat(file);
              skip("项目位于云同步只读保护目录，已跳过");
              continue;
            }
            const directory = await lstat(dir);
            if (directory.isSymbolicLink() || !directory.isDirectory()) {
              skip("目标不是普通目录，已跳过");
              continue;
            }
            const entry = await lstat(file);
            if (entry.isSymbolicLink() || !entry.isFile()) {
              skip("缺少有效 SKILL.md 文件，已跳过");
              continue;
            }
            await rm(dir, { recursive: true, force: false });
            removedCount++;
            removedSet.add(name);
            removedInTarget.add(name);
          } catch (error) {
            if (isMissingFile(error)) continue;
            skip("无法访问或删除目录，请检查权限及文件占用情况");
          }
        }
        if (removedInTarget.size) {
          await pruneRemovedSkills(path.join(baseDir, path.basename(PATHS.skillsManifest)), removedInTarget);
        }
      }
      return { removed_count: removedCount, removed_skills: [...removedSet], skipped };
    },

    async list() {
      const [documents, resolvedBase] = await Promise.all([readSkills(), baseTargets()]);
      const projectSkillDirs = resolvedBase
        .filter((target): target is SkillTarget & { directory: string } =>
          Boolean(target.projectPath && target.directory),
        )
        .map((target) => target.directory);
      const activeNames = new Set(documents.map((document) => document.info.name));
      const [activeSkills, retiredCandidates] = await Promise.all([
        Promise.all(documents.map((document) => infoWithUpdate(document, projectSkillDirs))),
        Promise.all(
          Object.entries(RETIRED_SKILLS).map(async ([name, metadata]): Promise<SkillInfoState | null> => {
            if (activeNames.has(name) || (await hasBundledSkillFile(name))) return null;
            if ((await retiredStatuses(name, resolvedBase)).length === 0) return null;
            return { ...metadata, has_update: false, retired: true };
          }),
        ),
      ]);
      const retiredSkills = retiredCandidates.filter((item): item is SkillInfoState => item !== null);
      return [...activeSkills, ...retiredSkills].sort((left, right) => {
        const rankDifference = skillRank(left) - skillRank(right);
        return rankDifference || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0);
      });
    },
    async get(nameValue) {
      const name = validateSkillName(nameValue);
      if (await isRetiredSkill(name)) {
        const metadata = RETIRED_SKILLS[name]!;
        if ((await retiredStatuses(name)).length === 0) {
          throw skillError("CONFIG_INVALID", "此 Skill 已退役且没有已安装副本。", name);
        }
        return {
          info: { ...metadata, has_update: false, retired: true },
          body: metadata.description.includes("已更名为")
            ? `此 Skill 已退役。${metadata.description}SiteIndex 不会删除或改写已安装的副本；如需继续使用，请迁移至新名称或由用户自行管理该目录。`
            : "此 Skill 已退役。SiteIndex 不会删除或改写已安装的副本；如需继续使用，请由用户自行管理该目录。",
        };
      }
      const [document, projects] = await Promise.all([readSkill(nameValue), projectEntries()]);
      const projectSkillDirs = await Promise.all(projects.map((project) => projectSkillsDirectory(project.path)));
      const info = await infoWithUpdate(document, projectSkillDirs);
      return { info, body: document.content.replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "") };
    },
    async targets(nameValue) {
      const name = validateSkillName(nameValue);
      if (await isRetiredSkill(name)) return retiredStatuses(name);
      const document = await readSkill(nameValue);
      return Promise.all(
        (await targetsFor(document.info.name)).map((target) =>
          statusFor(document.info.name, document.info.version, target),
        ),
      );
    },
    async install(nameValue, targetIdValue) {
      const name = validateSkillName(nameValue);
      if (await isRetiredSkill(name)) throw skillError("CONFIG_INVALID", "此 Skill 已退役，不能重新安装。", name);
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
      const targets = await Promise.all(projects.map(projectSkillTarget));
      for (const { directory } of targets) await readManifest(path.join(directory, path.basename(PATHS.skillsManifest)));
      const skipped: string[] = [];
      for (const [index, project] of projects.entries()) {
        const base = targets[index]!;
        for (const document of documents) {
          const target: SkillTarget = {
            ...base,
            directory: path.join(base.directory, document.info.name),
          };
          try {
            await installDocument(document, target, true);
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
