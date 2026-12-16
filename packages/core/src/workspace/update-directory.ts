import { lstat, mkdir, open, readdir, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PATHS, SITEINDEX_SKILLS_DIR, pathsFor, type WorkspaceImportCheckResult, type WorkspaceImportIssue } from "@siteindex/shared";
import { compareKeys } from "../io/compare";
import { hashSkillContent } from "../io/skill-hash";

interface WorkspaceSection {
  id: string;
  dir: string;
}

interface WorkspaceManifest {
  version: string;
  layout: "workspace";
  sections: WorkspaceSection[];
  paths: Record<string, string>;
  esp_presets: string[];
}

interface SkillEntry {
  name: string;
  version: string;
  hash: string;
}

interface UpdateOptions {
  apply?: boolean;
  templateDir?: string;
}

interface Plan {
  directories: Set<string>;
  files: Map<string, { source?: string; contents?: string }>;
  issues: Map<string, WorkspaceImportIssue>;
}

type PathKind = "missing" | "directory" | "file" | "symlink" | "other";
interface PathState {
  kind: PathKind;
  path: string;
}

const WORKSPACE_PATHS = pathsFor("workspace");
const LEGACY_SKILLS_DIR = pathsFor("legacy").skillsDir;
const SECTION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  brand: ["品牌", "品牌资料"],
  products: ["产品", "商品"],
  seo: ["搜索优化", "SEO"],
  edm: ["业务", "营销", "邮件", "email", "business"],
  affiliate: ["合作", "外链"],
  "site-updates": ["网站更新", "页面更新"],
  reports: ["报告", "报表"],
};
const PATH_ALIASES: Readonly<Record<string, readonly string[]>> = {
  outputs: ["_outputs", "_outputs(todo)", "待审", "待审核", "审核", "pending", "review", "business", "业务"],
  archive: ["归档"],
  tmp: ["临时", "temp", "temporary"],
};

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0;
}

function safeRelative(value: string): string | null {
  if (!value || value.includes("\\") || path.posix.isAbsolute(value)) return null;
  const parts = value.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return null;
  return parts.join("/");
}

function isWorkspaceManifest(value: unknown): value is WorkspaceManifest {
  if (!record(value)
    || !nonEmptyString(value.version)
    || value.layout !== "workspace"
    || !Array.isArray(value.sections)
    || !value.sections.every((section) => record(section) && nonEmptyString(section.id) && nonEmptyString(section.dir))
    || !record(value.paths)
    || !Object.values(value.paths).every(nonEmptyString)
    || !Array.isArray(value.esp_presets)
    || !value.esp_presets.every(nonEmptyString)) return false;
  const sections = value.sections as WorkspaceSection[];
  const ids = sections.map((section) => section.id);
  const dirs = sections.map((section) => section.dir);
  return new Set(ids).size === ids.length
    && new Set(dirs).size === dirs.length
    && new Set(value.esp_presets).size === value.esp_presets.length;
}

function emptyPlan(): Plan {
  return { directories: new Set(), files: new Map(), issues: new Map() };
}

function issue(plan: Plan, value: WorkspaceImportIssue): void {
  plan.issues.set(`${value.path}\0${value.code}`, value);
}

function label(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase().replace(/^\d+[-_.\s]*/u, "").replace(/[._\s-]+/gu, "");
}

async function pathState(root: string, relative: string): Promise<PathState> {
  const safe = safeRelative(relative);
  if (!safe) return { kind: "other", path: relative };
  const parts = safe.split("/");
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]!);
    const currentRelative = parts.slice(0, index + 1).join("/");
    let info;
    try { info = await lstat(current); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { kind: "missing", path: currentRelative };
      throw error;
    }
    if (info.isSymbolicLink()) return { kind: "symlink", path: currentRelative };
    if (index < parts.length - 1 && !info.isDirectory()) return { kind: "file", path: currentRelative };
    if (index === parts.length - 1) {
      return { kind: info.isDirectory() ? "directory" : info.isFile() ? "file" : "other", path: currentRelative };
    }
  }
  return { kind: "other", path: safe };
}

async function siblingConflict(
  root: string,
  relative: string,
  aliases: readonly string[],
): Promise<string | null> {
  const parts = relative.split("/");
  const parentRelative = parts.slice(0, -1).join("/");
  if (parentRelative) {
    const parent = await pathState(root, parentRelative);
    if (parent.kind !== "directory") return null;
  }
  const parentAbsolute = parentRelative ? path.join(root, parentRelative) : root;
  const targetName = parts.at(-1)!;
  let entries;
  try { entries = await readdir(parentAbsolute, { withFileTypes: true }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  const normalizedAliases = new Set(aliases.map(label));
  const match = entries.find((entry) => entry.name.toLocaleLowerCase() !== targetName.toLocaleLowerCase()
    && (label(entry.name) === label(targetName) || normalizedAliases.has(label(entry.name))));
  return match ? (parentRelative ? `${parentRelative}/${match.name}` : match.name) : null;
}

async function ensurePlannedDirectory(
  root: string,
  relative: string,
  plan: Plan,
  aliases: readonly string[] = [],
): Promise<boolean> {
  const safe = safeRelative(relative);
  if (!safe) {
    issue(plan, { path: relative, code: "path_invalid", message: "工作区清单中的路径不是安全的项目相对路径，请人工检查映射。", auto_fixable: false });
    return false;
  }
  const parts = safe.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const prefix = parts.slice(0, index + 1).join("/");
    const component = parts[index]!;
    const atFinalComponent = index === parts.length - 1;
    const atAliasRoot = index === 0
      && (label(component) === label("_outputs") || aliases.some((alias) => label(component) === label(alias)));
    const checkAliases = aliases.length > 0 && (atFinalComponent || atAliasRoot);
    const conflict = await siblingConflict(root, prefix, checkAliases ? aliases : []);
    if (conflict) {
      issue(plan, {
        path: prefix,
        code: "directory_conflict",
        message: `发现可能对应同一板块的目录「${conflict}」，未创建平行目录。请确认目录映射后再更新。`,
        auto_fixable: false,
      });
      return false;
    }
    const state = await pathState(root, prefix);
    if (state.kind === "directory") continue;
    if (state.kind === "missing") {
      plan.directories.add(prefix);
      issue(plan, { path: prefix, code: "directory_missing", message: `缺少目录「${prefix}」，可安全从工作区模板补建。`, auto_fixable: true });
      continue;
    }
    issue(plan, {
      path: state.path,
      code: "path_conflict",
      message: `路径「${state.path}」不是普通目录或包含符号链接；为避免覆盖或越界访问，未继续处理。请人工检查。`,
      auto_fixable: false,
    });
    return false;
  }
  return true;
}

async function planTree(
  templateRoot: string,
  projectRoot: string,
  sourceRelative: string,
  targetRelative: string,
  plan: Plan,
  aliases: readonly string[] = [],
  inspectExistingFiles = false,
): Promise<void> {
  const sourceSafe = safeRelative(sourceRelative);
  const targetSafe = safeRelative(targetRelative);
  if (!sourceSafe || !targetSafe) {
    issue(plan, { path: targetRelative, code: "path_invalid", message: "模板或项目清单路径无效，未执行更新。", auto_fixable: false });
    return;
  }
  const sourceDirectory = path.join(templateRoot, sourceSafe);
  let sourceInfo;
  try { sourceInfo = await lstat(sourceDirectory); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) {
    issue(plan, { path: targetSafe, code: "template_path_invalid", message: "模板路径不是普通目录，未复制任何内容。", auto_fixable: false });
    return;
  }
  if (!await ensurePlannedDirectory(projectRoot, targetSafe, plan, aliases)) return;

  const entries = await readdir(sourceDirectory, { withFileTypes: true });
  entries.sort((left, right) => compareKeys(left.name, right.name));
  for (const entry of entries) {
    const sourceRelativeChild = path.posix.join(sourceSafe, entry.name);
    const targetRelativeChild = path.posix.join(targetSafe, entry.name);
    if (entry.isSymbolicLink()) {
      issue(plan, { path: targetRelativeChild, code: "template_link_skipped", message: "模板包含符号链接；为避免访问模板根目录外的内容，未复制。", auto_fixable: false });
    } else if (entry.isDirectory()) {
      await planTree(templateRoot, projectRoot, sourceRelativeChild, targetRelativeChild, plan, [], inspectExistingFiles);
    } else if (entry.isFile()) {
      const state = await pathState(projectRoot, targetRelativeChild);
      if (state.kind === "missing") {
        plan.files.set(targetRelativeChild, { source: path.join(templateRoot, sourceRelativeChild) });
        issue(plan, { path: targetRelativeChild, code: "template_file_missing", message: `缺少模板文件「${targetRelativeChild}」，可安全补入。`, auto_fixable: true });
      } else if (state.kind === "file" && inspectExistingFiles) {
        const [sourceBytes, targetBytes] = await Promise.all([
          readFile(path.join(templateRoot, sourceRelativeChild)),
          readFile(path.join(projectRoot, targetRelativeChild)),
        ]);
        if (!sourceBytes.equals(targetBytes)) {
          issue(plan, { path: targetRelativeChild, code: "skill_file_preserved", message: "现有 Skill 文件「" + targetRelativeChild + "」与内置版本不同，已保留原文件；如需升级，请先人工审核差异。", auto_fixable: false });
        }
      } else if (state.kind !== "file") {
        issue(plan, {
          path: state.path,
          code: "path_conflict",
          message: `路径「${state.path}」已有不同类型的内容或符号链接；为避免覆盖，未补入模板文件。请人工检查。`,
          auto_fixable: false,
        });
      }
    }
  }
}

function aliasesForSection(id: string): readonly string[] {
  return SECTION_ALIASES[id] ?? [];
}

function aliasesForPath(key: string): readonly string[] {
  return PATH_ALIASES[key] ?? [];
}

function isPrivateTree(relative: string): boolean {
  return relative === PATHS.index
    || relative.startsWith(`${PATHS.index}/`)
    || relative === WORKSPACE_PATHS.index
    || relative.startsWith(WORKSPACE_PATHS.index + "/")
    || relative === SITEINDEX_SKILLS_DIR
    || relative.startsWith(`${SITEINDEX_SKILLS_DIR}/`)
    || relative === pathsFor("workspace").skillsDir
    || relative.startsWith(`${pathsFor("workspace").skillsDir}/`);
}

async function directoryPairConflict(
  projectRoot: string,
  sourceRelative: string,
  targetRelative: string,
  plan: Plan,
): Promise<boolean> {
  if (sourceRelative === targetRelative) return false;
  const oldLocation = await pathState(projectRoot, sourceRelative);
  const newLocation = await pathState(projectRoot, targetRelative);
  if (oldLocation.kind === "missing") return false;
  if (newLocation.kind === "missing" || newLocation.kind === "directory") {
    issue(plan, {
      path: targetRelative,
      code: "directory_mapping_conflict",
      message: `现有目录「${sourceRelative}」与清单映射「${targetRelative}」不一致；为避免创建平行目录或更改映射，请人工确认。`,
      auto_fixable: false,
    });
    return true;
  }
  return false;
}

async function planProjectDirectories(
  projectRoot: string,
  templateRoot: string,
  projectManifest: WorkspaceManifest,
  templateManifest: WorkspaceManifest,
  plan: Plan,
): Promise<void> {
  const templateSections = new Map(templateManifest.sections.map((section) => [section.id, section]));
  const configuredSectionIds = new Set(projectManifest.sections.map((section) => section.id));
  for (const section of projectManifest.sections) {
    const templateSection = templateSections.get(section.id);
    if (!templateSection) continue;
    const source = safeRelative(templateSection.dir);
    const target = safeRelative(section.dir);
    if (!source || !target) {
      issue(plan, { path: section.dir, code: "path_invalid", message: "板块路径无效，未执行更新；请人工确认现有目录映射。", auto_fixable: false });
      continue;
    }
    if (await directoryPairConflict(projectRoot, source, target, plan)) continue;
    await planTree(templateRoot, projectRoot, source, target, plan, aliasesForSection(section.id));
  }

  for (const section of templateManifest.sections) {
    if (configuredSectionIds.has(section.id)) continue;
    const target = safeRelative(section.dir);
    if (!target) {
      issue(plan, { path: section.dir, code: "path_invalid", message: "新增板块的模板路径无效，未执行更新；请人工检查清单。", auto_fixable: false });
      continue;
    }
    issue(plan, { path: target, code: "section_mapping_missing", message: "项目 workspace.json 未登记新增板块「" + section.id + "」。仅在默认路径明确且没有同类目录时补齐目录与模板文件；映射本身保留原样，请人工确认是否登记。", auto_fixable: false });
    await planTree(templateRoot, projectRoot, target, target, plan, aliasesForSection(section.id));
  }

  const projectPathKeys = new Set(Object.keys(projectManifest.paths));
  for (const key of Object.keys(templateManifest.paths).sort(compareKeys)) {
    const sourceValue = templateManifest.paths[key];
    if (!sourceValue || isPrivateTree(sourceValue)) continue;
    const isNewMapping = !projectPathKeys.has(key);
    const targetValue = isNewMapping ? sourceValue : projectManifest.paths[key];
    if (!targetValue || isPrivateTree(targetValue)) continue;
    const source = safeRelative(sourceValue);
    const target = safeRelative(targetValue);
    if (!source || !target) {
      issue(plan, { path: targetValue, code: "path_invalid", message: `清单路径「${targetValue}」无效，未执行更新。`, auto_fixable: false });
      continue;
    }
    let sourceInfo;
    try { sourceInfo = await lstat(path.join(templateRoot, source)); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw error;
    }
    if (!sourceInfo.isDirectory() || sourceInfo.isSymbolicLink()) continue;
    if (isNewMapping) {
      issue(plan, { path: target, code: "path_mapping_missing", message: "项目 workspace.json 未登记新增路径「" + key + "」。仅在默认路径明确且没有同类目录时补齐模板；映射本身保留原样，请人工确认是否登记。", auto_fixable: false });
    }
    if (await directoryPairConflict(projectRoot, source, target, plan)) continue;
    await planTree(templateRoot, projectRoot, source, target, plan, aliasesForPath(key));
  }
}

async function findWorkspaceTemplate(templateDir?: string): Promise<string | null> {
  const moduleDirectory = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    templateDir ? path.resolve(templateDir, "../workspace") : undefined,
    path.resolve(process.cwd(), "templates/workspace"),
    path.resolve(moduleDirectory, "../../../../templates/workspace"),
    path.resolve(moduleDirectory, "../../../../../templates/workspace"),
  ].filter((candidate): candidate is string => Boolean(candidate));
  for (const candidate of candidates) {
    try {
      await readFile(path.join(candidate, "_site-index", "workspace.json"), "utf8");
      return candidate;
    } catch { /* 检查下一个内置模板位置。 */ }
  }
  return null;
}

async function readManifest(filePath: string): Promise<WorkspaceManifest | null> {
  try {
    const value: unknown = JSON.parse(await readFile(filePath, "utf8"));
    return isWorkspaceManifest(value) ? value : null;
  } catch {
    return null;
  }
}

async function builtInSkills(templateRoot: string): Promise<{ root: string; entries: SkillEntry[] } | null> {
  const root = path.resolve(templateRoot, "../../skills");
  let children;
  try { children = await readdir(root, { withFileTypes: true }); }
  catch { return null; }
  const entries: SkillEntry[] = [];
  for (const child of children.filter((entry) => entry.isDirectory() && !entry.isSymbolicLink()).sort((a, b) => compareKeys(a.name, b.name))) {
    if (child.name === "edm-builder" || !safeRelative(child.name)) continue;
    try {
      const markdown = await readFile(path.join(root, child.name, "SKILL.md"), "utf8");
      const version = /^version:\s*["']?([^"'\r\n]+)/mu.exec(markdown)?.[1]?.trim() || "0.0.0";
      entries.push({ name: child.name, version, hash: hashSkillContent(markdown) });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }
  return entries.length ? { root, entries } : null;
}

async function planSkills(projectRoot: string, templateRoot: string, plan: Plan): Promise<void> {
  const roots = [SITEINDEX_SKILLS_DIR, WORKSPACE_PATHS.skillsDir, LEGACY_SKILLS_DIR];
  const states = await Promise.all(roots.map((relative) => pathState(projectRoot, relative)));
  const existing = states.flatMap((state, index) => state.kind === "directory" ? [roots[index]!] : []);
  const invalid = states.find((state) => state.kind === "symlink" || state.kind === "file" || state.kind === "other");
  if (invalid) {
    issue(plan, { path: invalid.path, code: "skills_path_conflict", message: "技能目录「" + invalid.path + "」不是普通目录；未读取或跟随该路径，请人工检查。", auto_fixable: false });
    return;
  }
  if (existing.length > 1) {
    issue(plan, { path: SITEINDEX_SKILLS_DIR, code: "skills_root_conflict", message: "同时发现技能目录 " + existing.join("、") + "；为避免平行副本或改写映射，未执行技能更新。请人工确认保留位置。", auto_fixable: false });
    return;
  }

  const skills = await builtInSkills(templateRoot);
  if (!skills) {
    issue(plan, { path: SITEINDEX_SKILLS_DIR, code: "skills_template_missing", message: "找不到有效的内置 Skill 模板；未新增技能文件。请检查安装包模板。", auto_fixable: false });
    return;
  }
  const skillsRoot = existing[0] ?? SITEINDEX_SKILLS_DIR;
  if (skillsRoot !== SITEINDEX_SKILLS_DIR) {
    issue(plan, { path: skillsRoot, code: "legacy_skills_root", message: "检测到旧技能目录「" + skillsRoot + "」。已保留原目录、不迁移且不新建平行技能根目录；只补缺少的内置文件。", auto_fixable: false });
  }
  if (!await ensurePlannedDirectory(projectRoot, skillsRoot, plan)) return;

  const manifestRelative = skillsRoot + "/manifest.json";
  const manifestState = await pathState(projectRoot, manifestRelative);
  const existingSkillVersions = new Map<string, string>();
  const existingSkillFiles = new Set<string>();
  for (const skill of skills.entries) {
    const skillFile = skillsRoot + "/" + skill.name + "/SKILL.md";
    if ((await pathState(projectRoot, skillFile)).kind === "file") existingSkillFiles.add(skill.name);
  }
  if (manifestState.kind === "file") {
    try {
      const manifest: unknown = JSON.parse(await readFile(path.join(projectRoot, manifestRelative), "utf8"));
      if (record(manifest) && Array.isArray(manifest.skills)) {
        for (const value of manifest.skills) {
          if (record(value) && nonEmptyString(value.name) && nonEmptyString(value.version)) {
            existingSkillVersions.set(value.name, value.version);
          }
        }
      }
    } catch {
      issue(plan, { path: manifestRelative, code: "skills_manifest_invalid", message: "现有 Skill 清单无法解析，已保留原文件；请人工检查后再更新。", auto_fixable: false });
    }
  } else if (manifestState.kind === "missing") {
    if (existingSkillFiles.size === 0) {
      const contents = JSON.stringify({
        schema_version: "1.0",
        skills: skills.entries.map(({ name, version }) => ({ name, version })),
        hashes: Object.fromEntries(skills.entries.map(({ name, hash }) => [name, hash])),
      }, null, 2) + "\n";
      plan.files.set(manifestRelative, { contents });
      issue(plan, { path: manifestRelative, code: "skills_manifest_missing", message: "缺少项目 Skill 清单，可安全创建。", auto_fixable: true });
    } else {
      issue(plan, { path: manifestRelative, code: "skills_manifest_missing", message: "缺少 Skill 清单且已有技能文件；为避免把旧内容误标为当前版本，已保留原目录并建议人工核对版本后补建清单。", auto_fixable: false });
    }
  } else {
    issue(plan, { path: manifestState.path, code: "skills_manifest_conflict", message: "Skill 清单路径已被其他类型内容或符号链接占用，未覆盖。请人工检查。", auto_fixable: false });
  }

  for (const skill of skills.entries) {
    let currentVersion = existingSkillVersions.get(skill.name);
    if (!currentVersion && existingSkillFiles.has(skill.name)) {
      const markdown = await readFile(path.join(projectRoot, skillsRoot, skill.name, "SKILL.md"), "utf8");
      currentVersion = /^version:\s*["']?([^"'\r\n]+)/mu.exec(markdown)?.[1]?.trim();
    }
    if (currentVersion && currentVersion !== skill.version) {
      issue(plan, { path: skillsRoot + "/" + skill.name, code: "skill_version_differs", message: "现有 Skill「" + skill.name + "」记录版本 " + currentVersion + "，内置版本为 " + skill.version + "；未覆盖现有内容，请人工审核升级。", auto_fixable: false });
    }
    await planTree(skills.root, projectRoot, skill.name, skillsRoot + "/" + skill.name, plan, [], true);
  }
}
async function createDirectorySafely(root: string, relative: string, repaired: Set<string>, plan: Plan): Promise<void> {
  const parts = relative.split("/");
  for (let index = 0; index < parts.length; index += 1) {
    const prefix = parts.slice(0, index + 1).join("/");
    const state = await pathState(root, prefix);
    if (state.kind === "directory") continue;
    if (state.kind !== "missing") {
      issue(plan, { path: state.path, code: "path_conflict", message: `路径「${state.path}」发生变化，已停止补建后续目录。`, auto_fixable: false });
      return;
    }
    try {
      await mkdir(path.join(root, prefix));
      repaired.add(prefix);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const after = await pathState(root, prefix);
      if (after.kind !== "directory") {
        issue(plan, { path: after.path, code: "path_conflict", message: `路径「${after.path}」在更新时被其他内容占用，已停止补建。`, auto_fixable: false });
        return;
      }
    }
  }
}

async function createFileSafely(root: string, relative: string, entry: { source?: string; contents?: string }, repaired: Set<string>, plan: Plan): Promise<void> {
  const parent = path.posix.dirname(relative);
  if (parent !== ".") await createDirectorySafely(root, parent, repaired, plan);
  const state = await pathState(root, relative);
  if (state.kind === "file") return;
  if (state.kind !== "missing") {
    issue(plan, { path: state.path, code: "path_conflict", message: `文件路径「${state.path}」在更新时发生冲突，未覆盖任何内容。`, auto_fixable: false });
    return;
  }
  const contents = entry.contents ?? (entry.source ? await readFile(entry.source) : "");
  let handle;
  try { handle = await open(path.join(root, relative), "wx"); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return;
    throw error;
  }
  try {
    await handle.writeFile(contents);
    await handle.sync();
    repaired.add(relative);
  } catch (error) {
    await unlink(path.join(root, relative)).catch(() => undefined);
    throw error;
  } finally {
    await handle.close();
  }
}

async function buildPlan(projectRoot: string, templateDir?: string): Promise<Plan> {
  const plan = emptyPlan();
  const templateRoot = await findWorkspaceTemplate(templateDir);
  if (!templateRoot) {
    issue(plan, { path: WORKSPACE_PATHS.index, code: "template_missing", message: "找不到有效的工作区模板，无法安全补充项目目录。请检查安装包或联系支持。", auto_fixable: false });
    return plan;
  }
  const manifestRelative = path.posix.join(WORKSPACE_PATHS.index, "workspace.json");
  const projectManifest = await readManifest(path.join(projectRoot, manifestRelative));
  if (!projectManifest) {
    issue(plan, { path: manifestRelative, code: "workspace_manifest_unavailable", message: "项目工作区清单缺失或无法解析；为避免猜测目录映射，未创建任何平行目录。请人工检查 workspace.json。", auto_fixable: false });
    return plan;
  }
  const templateManifest = await readManifest(path.join(templateRoot, manifestRelative));
  if (!templateManifest) {
    issue(plan, { path: manifestRelative, code: "template_manifest_invalid", message: "内置 workspace.json 格式无效，未执行更新。请检查安装包模板。", auto_fixable: false });
    return plan;
  }
  await planProjectDirectories(projectRoot, templateRoot, projectManifest, templateManifest, plan);
  await planSkills(projectRoot, templateRoot, plan);
  return plan;
}

function sortedIssues(plan: Plan): WorkspaceImportIssue[] {
  return [...plan.issues.values()].sort((left, right) => compareKeys(left.path, right.path) || compareKeys(left.code, right.code));
}

export async function updateWorkspaceDirectory(projectPath: string, options: UpdateOptions = {}): Promise<WorkspaceImportCheckResult> {
  const projectRoot = path.resolve(projectPath);
  let projectInfo;
  try { projectInfo = await lstat(projectRoot); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return { issues: [{ path: ".", code: "project_missing", message: "找不到项目目录；请先确认本机登记路径。", auto_fixable: false }], repaired: [] };
    }
    throw error;
  }
  if (!projectInfo.isDirectory() || projectInfo.isSymbolicLink()) {
    return { issues: [{ path: ".", code: "project_path_invalid", message: "项目路径不是本地普通目录，未读取或跟随符号链接。请检查项目路径。", auto_fixable: false }], repaired: [] };
  }

  const first = await buildPlan(projectRoot, options.templateDir);
  if (!options.apply || !first.files.size && !first.directories.size) {
    return { issues: sortedIssues(first), repaired: [] };
  }
  const repaired = new Set<string>();
  const directories = [...first.directories].sort((left, right) => left.split("/").length - right.split("/").length || compareKeys(left, right));
  for (const relative of directories) await createDirectorySafely(projectRoot, relative, repaired, first);
  for (const [relative, entry] of [...first.files.entries()].sort(([left], [right]) => compareKeys(left, right))) {
    await createFileSafely(projectRoot, relative, entry, repaired, first);
  }
  const final = await buildPlan(projectRoot, options.templateDir);
  return { issues: sortedIssues(final), repaired: [...repaired].sort(compareKeys) };
}
