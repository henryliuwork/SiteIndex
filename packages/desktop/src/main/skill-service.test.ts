import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectId, SkillPlatform } from "@siteindex/shared";
import { createSkillService, SKILL_BUSINESS_ORDER, type SkillProject } from "./skill-service.js";
import { pathsFor, SITEINDEX_SKILLS_DIR, type ProjectLayout } from "@siteindex/shared";

const temporaryDirectories: string[] = [];

async function temporaryDirectory(prefix: string): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryDirectories.push(directory);
  return directory;
}

async function writeSkill(sourceDirectory: string, name: string, version: string, body = "\n# Example\n") {
  const directory = path.join(sourceDirectory, name);
  await mkdir(directory, { recursive: true });
  await writeFile(
    path.join(directory, "SKILL.md"),
    `---\nname: ${name}\nversion: ${version}\ndescription: Skill ${name}\nreads:\n  - README.md\nwrites: []\n---\n${body}`,
    "utf8",
  );
}

async function projectConfig(projectPath: string, layout: ProjectLayout = "legacy") {
  const paths = pathsFor(layout);
  await mkdir(path.join(projectPath, paths.index), { recursive: true });
  await writeFile(path.join(projectPath, paths.site), "{}\n");
}

function skillService(
  sourceDirectory: string,
  homeDirectory: string,
  projects: SkillProject[],
  platforms: SkillPlatform[] = [],
) {
  return createSkillService({
    sourceDirectory,
    homeDirectory,
    listProjects: async () => projects,
    getPlatforms: async () => platforms,
    assertProjectStorageLocal: async () => undefined,
  });
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("desktop skill service", () => {
  it("cleans only retired copies, preserving bundled and custom skills and both manifest formats", async () => {
    const root = await temporaryDirectory("siteindex-clean-");
    const source = path.join(root, "bundled");
    const project = path.join(root, "demo");
    await projectConfig(project);
    await writeSkill(source, "blog-writer", "2.0.0");
    const service = skillService(source, root, [{ id: "demo", path: project }]);
    const bases = [path.join(project, SITEINDEX_SKILLS_DIR), path.join(root, ".codex", "skills")];
    const hashes = { "edm-builder": "a".repeat(64), custom: "b".repeat(64) };
    const kept = { name: "custom", version: "1", extra: true };
    for (const [index, base] of bases.entries()) {
      for (const name of ["edm-builder", "blog-writer", "custom"]) await writeSkill(base, name, "1.0.0");
      await writeFile(path.join(base, "manifest.json"), JSON.stringify(index === 0
        ? { version: 1, skills: { "edm-builder": "1", custom: "1" }, hashes }
        : { schema_version: "1.0", skills: [{ name: "edm-builder", version: "1" }, kept], hashes }));
    }
    expect(await service.cleanRetired()).toEqual({ removed_count: 2, removed_skills: ["edm-builder"], skipped: [] });
    for (const [index, base] of bases.entries()) {
      await expect(readFile(path.join(base, "edm-builder", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
      for (const name of ["blog-writer", "custom"]) {
        expect(await readFile(path.join(base, name, "SKILL.md"), "utf8")).toContain(name);
      }
      const manifest = JSON.parse(await readFile(path.join(base, "manifest.json"), "utf8"));
      expect(manifest.skills).toEqual(index === 0 ? { custom: "1" } : [kept]);
      expect(manifest.hashes).toEqual({ custom: hashes.custom });
    }
    expect(await service.cleanRetired()).toEqual({ removed_count: 0, removed_skills: [], skipped: [] });
  });

  it("skips protected projects, junctions and invalid skill files without following them", async () => {
    const root = await temporaryDirectory("siteindex-clean-protection-");
    const project = path.join(root, "demo");
    const sourceDirectory = path.join(root, "bundled");
    const base = path.join(root, ".agents", "skills");
    const protectedBase = path.join(project, SITEINDEX_SKILLS_DIR);
    await projectConfig(project);
    await mkdir(sourceDirectory);
    await writeSkill(protectedBase, "edm-builder", "1.0.0");
    await mkdir(path.join(base, "blog-writer", "SKILL.md"), { recursive: true });
    await mkdir(path.join(base, "project-readme"));
    await symlink(path.join(protectedBase, "edm-builder"), path.join(base, "edm-builder"), "junction");
    const assertProjectStorageLocal = vi.fn(async () => { throw new Error("protected"); });
    const service = createSkillService({
      sourceDirectory, homeDirectory: root, assertProjectStorageLocal,
      listProjects: async () => [{ id: "demo", path: project }], getPlatforms: async () => [],
    });
    expect(await service.cleanRetired()).toMatchObject({
      removed_count: 0, removed_skills: [], skipped: [
        { target_id: "project:demo", name: "edm-builder", reason: "项目位于云同步只读保护目录，已跳过" },
        { target_id: "agents-dir", name: "edm-builder", reason: "目标不是普通目录，已跳过" },
        { target_id: "agents-dir", name: "blog-writer", reason: "缺少有效 SKILL.md 文件，已跳过" },
      ],
    });
    expect(assertProjectStorageLocal).toHaveBeenCalledTimes(1);
    expect(await readFile(path.join(base, "edm-builder", "SKILL.md"), "utf8")).toContain("edm-builder");
  });

  it("labels project targets by catalog name, site name or project ID in both layouts", async () => {
    const root = await temporaryDirectory("siteindex-skill-names-");
    const source = path.join(root, "bundled");
    await writeSkill(source, "blog-writer", "1.0.0");
    const projects: SkillProject[] = [];
    for (const [id, layout, name, site] of [
      ["a", "legacy", " 示例项目 ", { brand: { name: "配置名称" } }],
      ["b", "workspace", "  ", { brand: { name: " 示例工作区 " } }],
      ["c", "legacy", undefined, { name: "示例目录" }],
      ["d", "workspace", undefined, { brand: { name: " " } }],
    ] as const) {
      const projectPath = path.join(root, id);
      await projectConfig(projectPath, layout);
      await writeFile(path.join(projectPath, pathsFor(layout).site), JSON.stringify(site));
      projects.push({ id, path: projectPath, name });
    }
    const service = skillService(source, path.join(root, "home"), projects);
    const targets = await service.targets("blog-writer");
    expect(targets.filter(({ target_id }) => target_id.startsWith("project:"))).toMatchObject([
      { target_id: "project:a", name: "示例项目" },
      { target_id: "project:b", name: "示例工作区" },
      { target_id: "project:c", name: "示例目录" },
      { target_id: "project:d", name: "d 项目" },
    ]);
  });

  it("upgrades the unchanged official blog-writer v1.1.0 copy from a legacy manifest without a hash", async () => {
    const root = await temporaryDirectory("siteindex-skill-official-legacy-");
    const projectPath = path.join(root, "project");
    const skillsRoot = path.join(projectPath, SITEINDEX_SKILLS_DIR);
    const source = path.join(root, "bundled");
    const legacy = (await readFile(new URL("./fixtures/blog-writer-v1.1.0.md", import.meta.url), "utf8")).replace(/\n/g, "\r\n");
    await projectConfig(projectPath);
    await writeSkill(source, "blog-writer", "1.5.0", "\n# Bundled blog-writer\n");
    await mkdir(path.join(skillsRoot, "blog-writer"), { recursive: true });
    await writeFile(path.join(skillsRoot, "blog-writer", "SKILL.md"), legacy);
    await writeFile(path.join(skillsRoot, "manifest.json"), JSON.stringify({ version: 1, skills: { "blog-writer": "1.1.0" } }));
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);

    await service.install("blog-writer", "project:project");

    const updated = await readFile(path.join(skillsRoot, "blog-writer", "SKILL.md"), "utf8");
    const bundled = await readFile(path.join(source, "blog-writer", "SKILL.md"), "utf8");
    const manifest = JSON.parse(await readFile(path.join(skillsRoot, "manifest.json"), "utf8"));
    expect(updated).toBe(bundled);
    expect(manifest).toMatchObject({ version: 1, skills: { "blog-writer": expect.stringMatching(/^\d+\.\d+\.\d+$/) } });
    expect(manifest.hashes["blog-writer"]).toMatch(/^[a-f0-9]{64}$/);
  });

  it("keeps an edited historical blog-writer copy when its legacy manifest has no hash", async () => {
    const root = await temporaryDirectory("siteindex-skill-edited-legacy-");
    const projectPath = path.join(root, "project");
    const skillsRoot = path.join(projectPath, SITEINDEX_SKILLS_DIR);
    const source = path.join(root, "bundled");
    const legacy = `${await readFile(new URL("./fixtures/blog-writer-v1.1.0.md", import.meta.url), "utf8")}\nLocal note\n`;
    const manifestText = JSON.stringify({ version: 1, skills: { "blog-writer": "1.1.0" } });
    await projectConfig(projectPath);
    await writeSkill(source, "blog-writer", "1.5.0", "\n# Bundled blog-writer\n");
    await mkdir(path.join(skillsRoot, "blog-writer"), { recursive: true });
    await writeFile(path.join(skillsRoot, "blog-writer", "SKILL.md"), legacy);
    await writeFile(path.join(skillsRoot, "manifest.json"), manifestText);
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);

    await expect(service.install("blog-writer", "project:project")).rejects.toMatchObject({
      code: "CONFIG_INVALID", message: expect.stringContaining("已保留本地副本"),
    });
    await expect(readFile(path.join(skillsRoot, "blog-writer", "SKILL.md"), "utf8")).resolves.toBe(legacy);
    await expect(readFile(path.join(skillsRoot, "manifest.json"), "utf8")).resolves.toBe(manifestText);
  });

  it("uses the project-root skills directory for new workspaces", async () => {
    const root = await temporaryDirectory("siteindex-skill-root-");
    const projectPath = path.join(root, "project");
    const source = path.join(root, "bundled");
    await projectConfig(projectPath, "workspace");
    await mkdir(path.join(projectPath, "_site-index"), { recursive: true });
    await writeFile(path.join(projectPath, "_site-index", "workspace.json"), JSON.stringify({
      version: "1.0",
      layout: "workspace",
      paths: { "skills.dir": ".siteindex-skills", "skills.manifest": ".siteindex-skills/manifest.json" },
    }));
    await writeSkill(source, "blog-writer", "1.0.0");
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);

    await expect(service.targets("blog-writer")).resolves.toContainEqual(expect.objectContaining({
      target_id: "project:project",
      dir: path.join(projectPath, ".siteindex-skills", "blog-writer"),
    }));
    await service.install("blog-writer", "project:project");

    await expect(readFile(path.join(projectPath, ".siteindex-skills", "blog-writer", "SKILL.md"), "utf8"))
      .resolves.toContain("name: blog-writer");
    await expect(readFile(path.join(projectPath, ".siteindex-skills", "manifest.json"), "utf8"))
      .resolves.toContain("blog-writer");
    await expect(readFile(path.join(projectPath, "_site-index", "skills", "manifest.json"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("stops instead of writing to parallel skill roots", async () => {
    const root = await temporaryDirectory("siteindex-skill-roots-conflict-");
    const projectPath = path.join(root, "project");
    const source = path.join(root, "bundled");
    await projectConfig(projectPath, "workspace");
    await mkdir(path.join(projectPath, "_site-index"), { recursive: true });
    await writeFile(path.join(projectPath, "_site-index", "workspace.json"), JSON.stringify({
      version: "1.0",
      layout: "workspace",
      paths: { "skills.dir": ".siteindex-skills" },
    }));
    await mkdir(path.join(projectPath, ".siteindex-skills"), { recursive: true });
    await mkdir(path.join(projectPath, "_site-index", "skills"), { recursive: true });
    await writeSkill(source, "blog-writer", "1.0.0");
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);

    await expect(service.install("blog-writer", "project:project")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: expect.stringContaining("多套 Skill 目录"),
    });
    await expect(readFile(path.join(projectPath, ".siteindex-skills", "manifest.json"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(projectPath, "_site-index", "skills", "manifest.json"), "utf8"))
      .rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses the workspace layout, includes missing copies in has_update, and preserves legacy manifest entries", async () => {
    const root = await temporaryDirectory("siteindex-skill-workspace-");
    const projectPath = path.join(root, "project");
    const source = path.join(root, "bundled");
    await projectConfig(projectPath, "workspace");
    await writeSkill(source, "blog-writer", "1.0.0");
    const directory = path.join(projectPath, pathsFor("workspace").skillsDir);
    await mkdir(directory, { recursive: true });
    const legacy = { schema_version: "1.0", skills: [{ name: "user-skill", version: "2.0.0", note: "keep" }] };
    await writeFile(path.join(directory, "manifest.json"), JSON.stringify(legacy));
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);

    await expect(service.list()).resolves.toMatchObject([{ has_update: true }]);
    await service.install("blog-writer", "project:project");
    await writeSkill(source, "blog-writer", "1.1.0");
    await service.syncAllProjects();
    await expect(readFile(path.join(directory, "blog-writer", "SKILL.md"), "utf8")).resolves.toContain("version: 1.1.0");
    const manifest = JSON.parse(await readFile(path.join(directory, "manifest.json"), "utf8"));
    expect(manifest).toMatchObject({ schema_version: "1.0", skills: [legacy.skills[0], { name: "blog-writer", version: "1.1.0" }] });
    await expect(readFile(path.join(projectPath, pathsFor("legacy").skillsManifest))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(service.list()).resolves.toMatchObject([{ has_update: false }]);
  });

  it.each(["codex", "claude-code"])("respects a configured %s directory and falls back for invalid paths", async (id) => {
    const root = await temporaryDirectory("siteindex-skill-custom-");
    const source = path.join(root, "bundled");
    const home = path.join(root, "home");
    await writeSkill(source, "blog-writer", "1.0.0");
    const platforms = [{ id, name: id, dir: "~/custom/skills", detected: false }];
    const service = skillService(source, home, [], platforms);
    await service.install("blog-writer", id);
    await expect(service.targets("blog-writer")).resolves.toContainEqual(expect.objectContaining({
      target_id: id, dir: path.join(home, "custom", "skills", "blog-writer"), status: "latest",
    }));
    await expect(readFile(path.join(home, id === "codex" ? ".codex" : ".claude", "skills", "blog-writer", "SKILL.md")))
      .rejects.toMatchObject({ code: "ENOENT" });
    platforms[0]!.dir = "relative/path";
    await expect(service.targets("blog-writer")).resolves.toContainEqual(expect.objectContaining({
      target_id: id, dir: path.join(home, id === "codex" ? ".codex" : ".claude", "skills", "blog-writer"),
    }));
  });

  it("preserves modified managed files on install and batch sync while syncing other skills", async () => {
    const root = await temporaryDirectory("siteindex-skill-modified-");
    const source = path.join(root, "bundled");
    const projectPath = path.join(root, "project");
    await projectConfig(projectPath);
    await writeSkill(source, "blog-writer", "1.0.0");
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);
    await service.install("blog-writer", "project:project");
    const file = path.join(projectPath, SITEINDEX_SKILLS_DIR, "blog-writer", "SKILL.md");
    const modified = (await readFile(file, "utf8")) + "\nUser edit\n";
    await writeFile(file, modified);
    const manifestFile = path.join(projectPath, SITEINDEX_SKILLS_DIR, "manifest.json");
    const manifest = await readFile(manifestFile, "utf8");
    await expect(service.install("blog-writer", "project:project")).rejects.toMatchObject({
      code: "CONFIG_INVALID", message: expect.stringContaining("本地修改"),
    });
    await expect(readFile(manifestFile, "utf8")).resolves.toBe(manifest);
    await writeSkill(source, "blog-writer", "1.1.0");
    await writeSkill(source, "stock-report", "1.0.0");
    await expect(service.syncAllProjects()).rejects.toMatchObject({ message: expect.stringContaining("跳过"), detail: "project/blog-writer" });
    await expect(readFile(file, "utf8")).resolves.toBe(modified);
    await expect(readFile(path.join(path.dirname(path.dirname(file)), "stock-report", "SKILL.md"), "utf8"))
      .resolves.toContain("stock-report");
  });

  it("does not overwrite untracked global files or legacy copies without a hash", async () => {
    const root = await temporaryDirectory("siteindex-skill-untracked-");
    const source = path.join(root, "bundled");
    const home = path.join(root, "home");
    await writeSkill(source, "blog-writer", "1.1.0");
    const directory = path.join(home, ".codex", "skills");
    await writeSkill(directory, "blog-writer", "1.0.0", "\nUser text\n");
    const service = skillService(source, home, []);
    for (const manifest of [null, { version: 1, skills: { "blog-writer": "1.0.0" } }]) {
      if (manifest) await writeFile(path.join(directory, "manifest.json"), JSON.stringify(manifest));
      await expect(service.install("blog-writer", "codex")).rejects.toMatchObject({ message: expect.stringContaining("保留本地副本") });
    }
    await expect(readFile(path.join(directory, "blog-writer", "SKILL.md"), "utf8")).resolves.toContain("User text");
  });

  it.each(["{broken", '{"version":2,"skills":{}}'])("rejects invalid manifest %s before writing a skill", async (manifest) => {
    const root = await temporaryDirectory("siteindex-skill-manifest-");
    const source = path.join(root, "bundled");
    const projectPath = path.join(root, "project");
    await projectConfig(projectPath);
    await writeSkill(source, "blog-writer", "1.0.0");
    const directory = path.join(projectPath, pathsFor("legacy").skillsDir);
    await mkdir(directory, { recursive: true });
    await writeFile(path.join(directory, "manifest.json"), manifest);
    const service = skillService(source, path.join(root, "home"), [{ id: "project", path: projectPath }]);
    await expect(service.install("blog-writer", "project:project")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(service.syncAllProjects()).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(readFile(path.join(directory, "blog-writer", "SKILL.md"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(path.join(directory, "manifest.json"), "utf8")).resolves.toBe(manifest);
  });

  it("reads the bundled skill metadata and exposes the CLI fallback instructions", async () => {
    const service = skillService(
      fileURLToPath(new URL("../../../../skills/", import.meta.url)),
      await temporaryDirectory("siteindex-skill-home-"),
      [],
    );
    const skills = await service.list();
    expect(skills).toHaveLength(10);
    expect(skills.filter((skill) => !skill.retired).map((skill) => skill.name)).toEqual(SKILL_BUSINESS_ORDER);
    expect(skills.every((skill) => skill.name.startsWith("siteindex-"))).toBe(true);
    expect(skills.every((skill) => skill.reads.length > 0)).toBe(true);
    for (const [name, version] of [
      ["siteindex-data", "1.8.0"],
      ["siteindex-seo-audit", "1.1.0"],
      ["siteindex-blog-writer", "1.6.0"],
      ["siteindex-edm-plan", "1.5.0"],
      ["siteindex-edm-build", "1.6.0"],
      ["siteindex-edm-mc-send", "1.2.0"],
      ["siteindex-sku-media-enrich", "2.0.0"],
      ["siteindex-stock-report", "1.4.0"],
      ["siteindex-page-design", "1.2.0"],
      ["siteindex-link-prospect", "1.3.0"],
    ]) {
      expect(skills.find((skill) => skill.name === name)?.version).toBe(version);
    }
    const seoAudit = await service.get("siteindex-seo-audit");
    expect(seoAudit.info.reads).toContain("DATA_ROOT/seo/issues.jsonl");
    expect(seoAudit.info.writes).toEqual(["DATA_ROOT/content/keywords.jsonl"]);
    expect(seoAudit.body).toContain("DATA_ROOT/seo/issues.jsonl");
    expect(seoAudit.body).toContain("workspace.paths.seo.audit");
    expect(seoAudit.body).toContain("仅远程 MCP 的只读诊断");
    const edmPlan = await service.get("siteindex-edm-plan");
    expect(edmPlan.body).toContain("status=sent");
    expect(edmPlan.body).toContain("send_date");
    expect(edmPlan.body).toContain("不晚于基准日期");
    expect(edmPlan.body).toContain("draft` 与 `scheduled");
    expect(edmPlan.body).toContain("按批准计划中可确认的邮件类型分开比较");
    expect(edmPlan.body).toContain("只读复盘不改台账");
    expect(edmPlan.body).toContain("绝不把 `sent` 或 `scheduled` 降为 `draft`");
    expect(edmPlan.body).toContain("edm-campaign-safety");
    expect(edmPlan.body).toContain("edm-media-gaps");
    const edmBuild = await service.get("siteindex-edm-build");
    expect(edmBuild.info.reads).toContain("DATA_ROOT/site.json");
    expect(edmBuild.body).toContain("按批准的 `campaign_id` 幂等更新");
    expect(edmBuild.info.reads).toContain("DATA_ROOT/design/tokens.json");
    expect(edmBuild.body).toContain("discount_tier");
    expect(edmBuild.body).not.toContain("fall-bird-feeding-guide");
    expect(edmBuild.body).not.toContain("Lora 标题");
    const mcSend = await service.get("siteindex-edm-mc-send");
    expect(mcSend.info.version).toBe("1.2.0");
    expect(mcSend.info.reads).toContain("DATA_ROOT/site.json");
    expect(mcSend.body).toContain("只在确认不存在同活动草稿后");
    expect(mcSend.body).toContain("Maton");
    expect(mcSend.body).toContain("Composio");
    expect(mcSend.body).toContain("再次取得确认");
    expect(mcSend.body).toContain("发送日期必须来自已批准计划");
    expect(mcSend.body).toContain("当地时间和对应 UTC 时间");
    expect(mcSend.body).toContain("绝不调用 `/actions/send` 或 `Send campaign`");
    expect(mcSend.body).toContain("未验证的 `*-draft.html` 不可推送");
    expect(mcSend.body).toContain("placeholder.png");
    expect(mcSend.body).toContain("mcusercontent.com");
    expect(mcSend.body).toContain("siteindex-sku-media-enrich");
    expect(mcSend.body).toContain("平台 `paused` 与本地 `scheduled` 记录的差异");
    expect(mcSend.body).toContain("siteindex ledger upsert <project> edm_campaigns");
    expect(mcSend.body).toContain("才写 `sent`");
    const reliability = mcSend.body.match(/## 可靠性经验（27 条）([\s\S]*?)(?=\n## )/)?.[1] ?? "";
    expect([...reliability.matchAll(/^\d+\.\s/gm)]).toHaveLength(27);
    const blogWriter = await service.get("siteindex-blog-writer");
    expect(blogWriter.body).toContain("3–5 个已有 URL");
    expect(blogWriter.body).toContain("模式二：按计划关键词起草新博客审阅稿");
    expect(blogWriter.body).toContain("workspace.paths.outputs");
    expect(blogWriter.body).toContain("仅远程 MCP 的内容机会分析");
    expect(blogWriter.body).toContain("不抓取网页、不访问本地项目文件");
    const remoteData = await service.get("siteindex-data");
    expect(remoteData.body).toContain("工具只由 Desktop MCP Host 的 operations 授权提供");
    expect(remoteData.body).toContain("不要把远程 operations 工具描述成本机 stdio 能力");
    const stock = await service.get("siteindex-stock-report");
    expect(stock.body).toContain("仅远程 MCP 的只读分析");
    const remoteEdmPlan = await service.get("siteindex-edm-plan");
    expect(remoteEdmPlan.body).toContain("仅远程 MCP 的只读选品");
    const edmBuildBoundary = await service.get("siteindex-edm-build");
    expect(edmBuildBoundary.body).toContain("仅远程 MCP 的边界");
    expect(skills.find((skill) => skill.name === "siteindex-sku-media-enrich")?.version).toBe("2.0.0");
    expect(skills.find((skill) => skill.name === "siteindex-stock-report")?.writes).toEqual([]);
    const stockReport = await service.get("siteindex-stock-report");
    expect(stockReport.info.version).toBe("1.4.0");
    expect(stockReport.info.reads).toContain("DATA_ROOT/views/sku_stock.jsonl");
    expect(stockReport.body).toContain("siteindex changes <project> --since <runId> --json");
    expect(stockReport.body).toContain("四类运营建议");
    expect(stockReport.body).toContain("网站 `stock_status`、数量及核验时间和 ERP `stock_status` 分开呈现");
    expect(stockReport.body).toContain("不得把 GSC `position` 当作店铺分类位置或排序依据");
    expect(stockReport.body).toContain("复用 `siteindex-edm-plan` 的规则");
    expect(stockReport.body).toContain("mapping_confirmation");
    expect(stockReport.body).toContain("DATA_ROOT/erp/confirmed-mappings.json");
    expect(stockReport.body).toContain("同类、同一时间窗的可比销量与可售证据");
    const pageDesign = await service.get("siteindex-page-design");
    expect(pageDesign.info.version).toBe("1.2.0");
    expect(pageDesign.info.writes).toEqual([]);
    expect(pageDesign.body).toContain("color.roles");
    expect(pageDesign.body).toContain("1440px");
    expect(pageDesign.body).toContain("390px");
    const linkProspect = await service.get("siteindex-link-prospect");
    expect(linkProspect.info.version).toBe("1.3.0");
    expect(linkProspect.body).toContain("siteindex ledger upsert <project> outreach");
    for (const retiredName of [
      "edm-builder",
      "siteindex-edm-manual-image",
      "project-readme",
      "blog-writer",
      "seo-audit",
      "sku-media-enrich",
      "stock-report",
      "page-design",
      "link-prospect",
    ]) {
      expect(skills.some((skill) => skill.name === retiredName)).toBe(false);
      await expect(service.get(retiredName)).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    }
    const data = await service.get("siteindex-data");
    expect(data.info.version).toBe("1.8.0");
    expect(data.body).toContain("README 用户维护区块编辑边界");
    expect(data.body).toContain("本月重点与注意事项（兼容旧标题『当前重点』）");
    expect(data.body).toContain("UTF-8 无 BOM、LF 换行");
    expect(data.body).toContain("siteindex todo brief <project> --period daily --json");
    expect(data.body).toContain("siteindex todo brief <project> --period weekly --json");
    expect(data.body).toContain("scan.status/evaluated_at/limitations");
    expect(data.body).toContain("先按 `dedupe_key` 去重，再最多列 5 项");
    expect(data.body).toContain("只有用户明确要求修改时");
    expect(data.body).toContain("不能从未出现某条 finding 推断问题已解决");
    expect(data.body).toContain("跨次接续、暂缓与 ERP 人审");
    expect(data.body).toContain("siteindex agent log <project>");
    expect(data.body).toContain("不得编造 SKU、价格、库存状态或数量、图片 URL");
    const snapshots = [...data.body.matchAll(/```json\s*([\s\S]*?)```/g)].map(([, json]) => JSON.parse(json!));
    expect(snapshots.map((snapshot) => snapshot.source).sort()).toEqual(["ga4", "gsc"]);
    for (const snapshot of snapshots) {
      expect(snapshot.site_url).toBe("https://shop.example.test/");
      for (const page of snapshot.pages) {
        expect(new URL(page.url).hostname.endsWith(".example.test")).toBe(true);
      }
    }
  });

  it("consolidates manual image CLI safety and discount tier tags into siteindex-sku-media-enrich v2.0.0", async () => {
    const service = skillService(
      fileURLToPath(new URL("../../../../skills/", import.meta.url)),
      await temporaryDirectory("siteindex-manual-image-home-"),
      [],
    );
    const enrich = await service.get("siteindex-sku-media-enrich");

    expect(enrich.info.version).toBe("2.0.0");
    expect(enrich.info.reads).toContain("DATA_ROOT/catalog/skus.jsonl");
    expect(enrich.info.reads).toContain("DATA_ROOT/ledgers/sku_tags.csv");
    expect(enrich.info.reads).toContain("DATA_ROOT/ledgers/sku_media.csv");
    expect(enrich.info.writes).toEqual(["DATA_ROOT/ledgers/sku_tags.csv", "DATA_ROOT/ledgers/sku_media.csv"]);
    expect(enrich.body).toContain("discount_tier");
    expect(enrich.body).toContain("edm-media-gaps");
    expect(enrich.body).toContain("siteindex edm set-image <项目路径> --sku <sku> --url");
    expect(enrich.body).toContain("--only-child");
    expect(enrich.body).toContain("siteindex views <项目路径>");
    expect(enrich.body).toContain("多个商品");
    expect(enrich.body).toContain("签名");
  });

  it("installs a project skill, updates its manifest, and reports stale versions", async () => {
    const root = await temporaryDirectory("siteindex-skill-project-");
    const sourceDirectory = path.join(root, "bundled");
    const projectPath = path.join(root, "project");
    const homeDirectory = path.join(root, "home");
    await projectConfig(projectPath);
    await writeSkill(sourceDirectory, "blog-writer", "1.0.0");
    const project = { id: "sample-store" as ProjectId, path: projectPath };
    const service = skillService(sourceDirectory, homeDirectory, [project]);
    await service.install("blog-writer", "project:sample-store");
    await writeSkill(sourceDirectory, "blog-writer", "1.1.0");

    await expect(service.list()).resolves.toMatchObject([{ name: "blog-writer", has_update: true }]);
    await expect(service.targets("blog-writer")).resolves.toContainEqual(
      expect.objectContaining({ target_id: "project:sample-store", status: "outdated" }),
    );

    await expect(service.install("blog-writer", "project:sample-store")).resolves.toMatchObject({
      target_id: "project:sample-store",
      status: "latest",
    });
    const installedContent = await readFile(
      path.join(projectPath, SITEINDEX_SKILLS_DIR, "blog-writer", "SKILL.md"),
      "utf8",
    );
    expect(installedContent).toContain("version: 1.1.0");
    await expect(
      readFile(path.join(projectPath, SITEINDEX_SKILLS_DIR, "manifest.json"), "utf8").then((value) => JSON.parse(value)),
    ).resolves.toMatchObject({ version: 1, skills: { "blog-writer": "1.1.0" },
      hashes: { "blog-writer": expect.stringMatching(/^[a-f0-9]{64}$/) } });
    await expect(service.get("blog-writer")).resolves.toMatchObject({ info: { has_update: false } });
  });

  it("blocks project skill writes to known cloud paths before install or batch sync changes files", async () => {
    const root = await temporaryDirectory("siteindex-skill-cloud-guard-");
    const sourceDirectory = path.join(root, "bundled");
    const localPath = path.join(root, "local-project");
    const cloudPath = path.join(root, "cloud-project");
    const cloudSkills = path.join(cloudPath, "_agent", "skills");
    const cloudSkillFile = path.join(cloudSkills, "blog-writer", "SKILL.md");
    const cloudManifest = path.join(cloudSkills, "manifest.json");
    await projectConfig(localPath);
    await projectConfig(cloudPath);
    await writeSkill(sourceDirectory, "blog-writer", "1.1.0");
    await writeSkill(cloudSkills, "blog-writer", "1.0.0", "\n# Existing cloud copy\n");
    await mkdir(path.dirname(cloudManifest), { recursive: true });
    const manifestContent = '{"version":1,"skills":{"local-note":"2.0.0"}}\n';
    await writeFile(cloudManifest, manifestContent, "utf8");
    const originalSkill = await readFile(cloudSkillFile, "utf8");
    const assertProjectStorageLocal = vi.fn(async (projectPath: string) => {
      if (projectPath === cloudPath) {
        throw Object.assign(new Error("Known cloud location."), { code: "PROJECT_CLOUD_SYNC_UNSUPPORTED" });
      }
    });
    const service = createSkillService({
      sourceDirectory,
      homeDirectory: path.join(root, "home"),
      listProjects: async () => [
        { id: "a-local" as ProjectId, path: localPath },
        { id: "z-cloud" as ProjectId, path: cloudPath },
      ],
      getPlatforms: async () => [],
      assertProjectStorageLocal,
    });

    await expect(service.install("blog-writer", "project:z-cloud")).rejects.toMatchObject({
      code: "PROJECT_CLOUD_SYNC_UNSUPPORTED",
    });
    await expect(service.syncAllProjects()).rejects.toMatchObject({ code: "PROJECT_CLOUD_SYNC_UNSUPPORTED" });

    await expect(readFile(cloudSkillFile, "utf8")).resolves.toBe(originalSkill);
    await expect(readFile(cloudManifest, "utf8")).resolves.toBe(manifestContent);
    await expect(readFile(path.join(localPath, "_agent", "skills", "blog-writer", "SKILL.md"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(readFile(path.join(localPath, "_agent", "skills", "manifest.json"), "utf8")).rejects.toMatchObject({
      code: "ENOENT",
    });
    expect(assertProjectStorageLocal).toHaveBeenCalledWith(cloudPath);
  });

  it("installs to Codex and syncs every bundled skill into every project", async () => {
    const root = await temporaryDirectory("siteindex-skill-sync-");
    const sourceDirectory = path.join(root, "bundled");
    const homeDirectory = path.join(root, "home");
    const firstProject = { id: "first" as ProjectId, path: path.join(root, "first") };
    const secondProject = { id: "second" as ProjectId, path: path.join(root, "second") };
    await projectConfig(firstProject.path);
    await projectConfig(secondProject.path);
    const customPlatform: SkillPlatform = {
      id: "qwenpaw",
      name: "QwenPaw",
      dir: "~/.qwenpaw/skills",
      detected: false,
    };
    await writeSkill(sourceDirectory, "blog-writer", "1.0.0");
    await writeSkill(sourceDirectory, "stock-report", "1.0.0");
    const service = skillService(sourceDirectory, homeDirectory, [firstProject, secondProject], [customPlatform]);

    await expect(service.install("blog-writer", "codex")).resolves.toMatchObject({ status: "latest" });
    await expect(service.install("blog-writer", "agents-dir")).resolves.toMatchObject({
      target_id: "agents-dir",
      status: "latest",
    });
    await expect(service.install("blog-writer", "qwenpaw")).resolves.toMatchObject({ status: "latest" });
    await expect(
      readFile(path.join(homeDirectory, ".codex", "skills", "blog-writer", "SKILL.md"), "utf8"),
    ).resolves.toContain("name: blog-writer");
    await expect(
      readFile(path.join(homeDirectory, ".qwenpaw", "skills", "blog-writer", "SKILL.md"), "utf8"),
    ).resolves.toContain("name: blog-writer");
    await expect(
      readFile(path.join(homeDirectory, ".agents", "skills", "blog-writer", "SKILL.md"), "utf8"),
    ).resolves.toContain("name: blog-writer");
    await service.syncAllProjects();
    for (const project of [firstProject, secondProject]) {
      await expect(
        readFile(path.join(project.path, SITEINDEX_SKILLS_DIR, "stock-report", "SKILL.md"), "utf8"),
      ).resolves.toContain("name: stock-report");
      const manifest = JSON.parse(
        await readFile(path.join(project.path, SITEINDEX_SKILLS_DIR, "manifest.json"), "utf8"),
      ) as {
        version: number;
        skills: Record<string, string>;
      };
      expect(manifest.skills).toEqual({ "blog-writer": "1.0.0", "stock-report": "1.0.0" });
    }
  });

  it("rejects unknown skills and unconfigured install targets", async () => {
    const root = await temporaryDirectory("siteindex-skill-invalid-");
    const sourceDirectory = path.join(root, "bundled");
    await writeSkill(sourceDirectory, "blog-writer", "1.0.0");
    const service = skillService(sourceDirectory, path.join(root, "home"), []);

    await expect(service.get("../blog-writer")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(service.install("blog-writer", "missing-target")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });

  it("keeps newer local copies and reports their version without overwriting them", async () => {
    const root = await temporaryDirectory("siteindex-skill-newer-");
    const sourceDirectory = path.join(root, "bundled");
    const projectPath = path.join(root, "project");
    await projectConfig(projectPath);
    await writeSkill(sourceDirectory, "blog-writer", "1.1.0");
    await writeSkill(path.join(projectPath, "_agent", "skills"), "blog-writer", "2.0.0", "\n# User copy\n");
    const service = skillService(
      sourceDirectory,
      path.join(root, "home"),
      [{ id: "sample-store" as ProjectId, path: projectPath }],
    );

    await service.syncAllProjects();

    await expect(
      readFile(path.join(projectPath, "_agent", "skills", "blog-writer", "SKILL.md"), "utf8"),
    ).resolves.toContain("# User copy");
    await expect(service.targets("blog-writer")).resolves.toContainEqual(
      expect.objectContaining({ target_id: "project:sample-store", status: "latest", local_newer: true }),
    );
  });

  it("shows installed retired skill copies as retired without deleting or reinstalling them", async () => {
    const root = await temporaryDirectory("siteindex-skill-retired-");
    const sourceDirectory = path.join(root, "bundled");
    const homeDirectory = path.join(root, "home");
    const retiredNames = ["edm-builder", "siteindex-edm-manual-image", "project-readme"] as const;
    await writeSkill(sourceDirectory, "siteindex-edm-plan", "1.0.0");
    await writeSkill(sourceDirectory, "z-extra", "1.0.0");
    await writeSkill(sourceDirectory, "a-extra", "1.0.0");
    const originals = new Map<string, string>();
    for (const name of retiredNames) {
      await writeSkill(path.join(homeDirectory, ".agents", "skills"), name, "1.1.0", `\n# Local copy of ${name}\n`);
      const installedPath = path.join(homeDirectory, ".agents", "skills", name, "SKILL.md");
      originals.set(name, await readFile(installedPath, "utf8"));
    }
    const service = skillService(sourceDirectory, homeDirectory, []);

    const listed = await service.list();
    expect(listed.map((skill) => skill.name)).toEqual([
      "siteindex-edm-plan", "a-extra", "z-extra", "edm-builder", "project-readme", "siteindex-edm-manual-image",
    ]);
    for (const name of retiredNames) {
      expect(listed).toContainEqual(expect.objectContaining({ name, retired: true }));
      await expect(service.get(name)).resolves.toMatchObject({
        info: { name, retired: true },
        body: expect.stringContaining("已退役"),
      });
      await expect(service.targets(name)).resolves.toContainEqual(
        expect.objectContaining({ target_id: "agents-dir", retired: true }),
      );
      await expect(service.install(name, "agents-dir")).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    }
    await service.syncAllProjects();
    for (const name of retiredNames) {
      const installedPath = path.join(homeDirectory, ".agents", "skills", name, "SKILL.md");
      await expect(readFile(installedPath, "utf8")).resolves.toBe(originals.get(name));
    }
  });

  it("retires the 6 legacy unprefixed skill names when using bundled skills while preserving existing user copies", async () => {
    const root = await temporaryDirectory("siteindex-skill-renamed-retired-");
    const homeDirectory = path.join(root, "home");
    const projectPath = path.join(root, "project");
    await projectConfig(projectPath);
    const legacyPairs = [
      ["blog-writer", "siteindex-blog-writer"],
      ["seo-audit", "siteindex-seo-audit"],
      ["sku-media-enrich", "siteindex-sku-media-enrich"],
      ["stock-report", "siteindex-stock-report"],
      ["page-design", "siteindex-page-design"],
      ["link-prospect", "siteindex-link-prospect"],
    ] as const;
    const originals = new Map<string, string>();
    for (const [legacyName] of legacyPairs) {
      await writeSkill(path.join(projectPath, SITEINDEX_SKILLS_DIR), legacyName, "1.0.0", `\n# Legacy ${legacyName}\n`);
      const filePath = path.join(projectPath, SITEINDEX_SKILLS_DIR, legacyName, "SKILL.md");
      originals.set(legacyName, await readFile(filePath, "utf8"));
    }

    const service = skillService(
      fileURLToPath(new URL("../../../../skills/", import.meta.url)),
      homeDirectory,
      [{ id: "demo" as ProjectId, path: projectPath }],
    );

    const listed = await service.list();
    expect(listed.filter((item) => !item.retired)).toHaveLength(10);
    for (const [legacyName, replacementName] of legacyPairs) {
      expect(listed).toContainEqual(
        expect.objectContaining({
          name: legacyName,
          retired: true,
          has_update: false,
          description: expect.stringContaining(replacementName),
        }),
      );
      await expect(service.get(legacyName)).resolves.toMatchObject({
        info: {
          name: legacyName,
          retired: true,
          description: expect.stringContaining(replacementName),
        },
        body: expect.stringContaining(replacementName),
      });
      await expect(service.targets(legacyName)).resolves.toContainEqual(
        expect.objectContaining({
          target_id: "project:demo",
          retired: true,
        }),
      );
      await expect(service.install(legacyName, "project:demo")).rejects.toMatchObject({
        code: "CONFIG_INVALID",
      });
    }

    await service.syncAllProjects();
    for (const [legacyName, replacementName] of legacyPairs) {
      const legacyFile = path.join(projectPath, SITEINDEX_SKILLS_DIR, legacyName, "SKILL.md");
      const activeFile = path.join(projectPath, SITEINDEX_SKILLS_DIR, replacementName, "SKILL.md");
      await expect(readFile(legacyFile, "utf8")).resolves.toBe(originals.get(legacyName));
      await expect(readFile(activeFile, "utf8")).resolves.toContain(`name: ${replacementName}`);
    }
  });
});
