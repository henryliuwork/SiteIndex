import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { SITEINDEX_SKILLS_DIR, pathsFor } from "@siteindex/shared";
import { afterEach, describe, expect, it } from "vitest";
import { createCoreService } from "../src/service";
import { updateWorkspaceDirectory } from "../src/workspace/update-directory";

const TEMP_DIRS: string[] = [];
const workspacePaths = pathsFor("workspace");

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

function manifest(
  sections: { id: string; dir: string }[],
  paths: Record<string, string>,
): string {
  return JSON.stringify({ version: "1.0", layout: "workspace", sections, paths, esp_presets: [] }, null, 2) + "\n";
}

async function writeFileUnder(root: string, relative: string, contents: string): Promise<void> {
  const file = path.join(root, relative);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, contents, "utf8");
}

async function makeTemplate(root: string): Promise<{ templateOption: string; templateRoot: string }> {
  const templateRoot = path.join(root, "templates", "workspace");
  const templateOption = path.join(root, "templates", "build");
  await mkdir(templateOption, { recursive: true });
  await writeFileUnder(templateRoot, workspacePaths.index + "/workspace.json", manifest(
    [{ id: "brand", dir: "01-brand" }, { id: "products", dir: "02-products" }],
    {
      outputs: "_outputs",
      archive: "_archive",
      tmp: "_tmp",
      "brand.facts": "01-brand",
    },
  ));
  await writeFileUnder(templateRoot, "01-brand/README.md", "# Brand\n");
  await writeFileUnder(templateRoot, "01-brand/sops/README.md", "# Brand procedures\n");
  await writeFileUnder(templateRoot, "02-products/README.md", "# Products\n");
  await writeFileUnder(templateRoot, "_outputs/README.md", "# Pending\n");
  await writeFileUnder(templateRoot, "_archive/README.md", "# Archive\n");
  await writeFileUnder(templateRoot, "_tmp/README.md", "# Temporary files\n");
  await writeFileUnder(root, "skills/demo-skill/SKILL.md", "---\nversion: 2.0.0\n---\nBuilt in demo skill.\n");
  await writeFileUnder(root, "skills/demo-skill/references/guide.md", "Built in reference.\n");
  await writeFileUnder(root, "skills/second-skill/SKILL.md", "---\nversion: 1.1.0\n---\nSecond built in skill.\n");
  return { templateOption, templateRoot };
}

async function makeProject(root: string, sections = [{ id: "brand", dir: "01-brand" }], paths = {
  outputs: "_outputs",
  "brand.facts": "01-brand",
}): Promise<string> {
  const projectRoot = path.join(root, "project");
  await mkdir(path.join(projectRoot, workspacePaths.index), { recursive: true });
  await writeFile(path.join(projectRoot, workspacePaths.index, "workspace.json"), manifest(sections, paths), "utf8");
  return projectRoot;
}

describe("workspace.updateDirectory", () => {
  it("adds only missing templates, preserves customized files, fills the existing legacy skills root, and is idempotent", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-workspace-update-"));
    TEMP_DIRS.push(root);
    const { templateOption } = await makeTemplate(root);
    const projectRoot = await makeProject(root);
    await writeFileUnder(projectRoot, "01-brand/README.md", "# User maintained brand notes\n");
    await writeFileUnder(projectRoot, "01-brand/custom/notes.txt", "Keep this custom file.\n");
    await writeFileUnder(projectRoot, "_outputs(todo)/review.md", "# Keep this pending work\n");
    await writeFileUnder(projectRoot, workspacePaths.skillsDir + "/demo-skill/SKILL.md", "---\nversion: 1.0.0\n---\nCustomized skill content.\n");
    const existingSkillsManifest = JSON.stringify({
      schema_version: "1.0",
      skills: [{ name: "demo-skill", version: "1.0.0" }],
    }, null, 2) + "\n";
    await writeFileUnder(projectRoot, workspacePaths.skillsManifest, existingSkillsManifest);

    const result = await updateWorkspaceDirectory(projectRoot, { apply: true, templateDir: templateOption });

    expect(result.repaired).toContain("01-brand/sops");
    expect(result.repaired).toContain("01-brand/sops/README.md");
    expect(result.repaired).toContain("02-products/README.md");
    expect(result.repaired).toContain("_archive/README.md");
    expect(result.repaired).toContain("_tmp/README.md");
    expect(result.repaired).toContain(workspacePaths.skillsDir + "/demo-skill/references/guide.md");
    expect(result.repaired).toContain(workspacePaths.skillsDir + "/second-skill/SKILL.md");
    expect(result.issues.map((entry) => entry.code)).toContain("directory_conflict");
    expect(result.issues.map((entry) => entry.code)).toContain("section_mapping_missing");
    expect(result.issues.map((entry) => entry.code)).toContain("path_mapping_missing");
    expect(result.issues.map((entry) => entry.code)).toContain("legacy_skills_root");
    expect(result.issues.map((entry) => entry.code)).toContain("skill_version_differs");
    expect(result.issues.map((entry) => entry.code)).toContain("skill_file_preserved");
    expect(await readFile(path.join(projectRoot, "01-brand/README.md"), "utf8")).toBe("# User maintained brand notes\n");
    expect(await readFile(path.join(projectRoot, "01-brand/custom/notes.txt"), "utf8")).toBe("Keep this custom file.\n");
    expect(await readFile(path.join(projectRoot, workspacePaths.skillsDir, "demo-skill/SKILL.md"), "utf8"))
      .toBe("---\nversion: 1.0.0\n---\nCustomized skill content.\n");
    expect(await readFile(path.join(projectRoot, workspacePaths.skillsManifest), "utf8")).toBe(existingSkillsManifest);
    expect(await readFile(path.join(projectRoot, "_outputs(todo)/review.md"), "utf8")).toContain("Keep this pending work");
    await expect(readdir(path.join(projectRoot, "_outputs"))).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readdir(path.join(projectRoot, SITEINDEX_SKILLS_DIR))).rejects.toMatchObject({ code: "ENOENT" });

    const repeated = await updateWorkspaceDirectory(projectRoot, { apply: true, templateDir: templateOption });
    expect(repeated.repaired).toEqual([]);
  });

  it("creates the new skills root when none exists, but reports both roots without changing either", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-workspace-skills-roots-"));
    TEMP_DIRS.push(root);
    const { templateOption } = await makeTemplate(root);
    const freshProject = await makeProject(path.join(root, "fresh"));
    const fresh = await updateWorkspaceDirectory(freshProject, { apply: true, templateDir: templateOption });
    expect(fresh.repaired).toContain(SITEINDEX_SKILLS_DIR);
    const freshManifest = JSON.parse(await readFile(path.join(freshProject, SITEINDEX_SKILLS_DIR, "manifest.json"), "utf8")) as {
      skills: { name: string }[];
      hashes: Record<string, string>;
    };
    const demoSkill = await readFile(path.join(freshProject, SITEINDEX_SKILLS_DIR, "demo-skill/SKILL.md"), "utf8");
    expect(freshManifest.skills.map(({ name }) => name)).toContain("demo-skill");
    expect(freshManifest.hashes["demo-skill"]).toBe(createHash("sha256").update(demoSkill).digest("hex"));
    expect(await readFile(path.join(freshProject, SITEINDEX_SKILLS_DIR, "second-skill/SKILL.md"), "utf8")).toContain("Second built in skill");

    const conflictingProject = await makeProject(path.join(root, "conflicting"));
    await writeFileUnder(conflictingProject, SITEINDEX_SKILLS_DIR + "/private.md", "Preserve new root.\n");
    await writeFileUnder(conflictingProject, workspacePaths.skillsDir + "/legacy.md", "Preserve old root.\n");
    const conflict = await updateWorkspaceDirectory(conflictingProject, { apply: true, templateDir: templateOption });
    expect(conflict.issues.map((entry) => entry.code)).toContain("skills_root_conflict");
    expect(conflict.repaired).not.toContain(SITEINDEX_SKILLS_DIR + "/manifest.json");
    expect(await readFile(path.join(conflictingProject, SITEINDEX_SKILLS_DIR, "private.md"), "utf8")).toBe("Preserve new root.\n");
    expect(await readFile(path.join(conflictingProject, workspacePaths.skillsDir, "legacy.md"), "utf8")).toBe("Preserve old root.\n");
  });

  it("reports a differently numbered section directory instead of creating a parallel default", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-workspace-numbered-conflict-"));
    TEMP_DIRS.push(root);
    const { templateOption } = await makeTemplate(root);
    const projectRoot = await makeProject(root);
    await writeFileUnder(projectRoot, "03-products/custom.txt", "Keep the existing numbered directory.\n");

    const result = await updateWorkspaceDirectory(projectRoot, { apply: true, templateDir: templateOption });

    expect(result.issues).toContainEqual(expect.objectContaining({
      path: "02-products",
      code: "directory_conflict",
      auto_fixable: false,
    }));
    await expect(readdir(path.join(projectRoot, "02-products"))).rejects.toMatchObject({ code: "ENOENT" });
    expect(await readFile(path.join(projectRoot, "03-products/custom.txt"), "utf8")).toBe("Keep the existing numbered directory.\n");
  });

  it("exposes a dry-run through the Core workspace service", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-workspace-update-service-"));
    TEMP_DIRS.push(root);
    const { templateOption } = await makeTemplate(root);
    const projectRoot = await makeProject(root);
    const service = createCoreService({
      resolveProject: () => projectRoot,
      deviceId: "workspace-update-service-test",
      cacheDir: path.join(root, "cache"),
      templateDir: templateOption,
    });

    const result = await service.workspace.updateDirectory("fixture");

    expect(result.repaired).toEqual([]);
    expect(result.issues.map((entry) => entry.code)).toContain("section_mapping_missing");
    await expect(readdir(path.join(projectRoot, "02-products"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
