import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PATHS } from "@siteindex/shared";
import { createProjectCatalog } from "./project-catalog.js";
import { createSettingsStore } from "./settings-store.js";
import { createProjectsHandlers } from "./ipc/projects.js";
import type { IpcContext } from "./ipc/context.js";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanup.splice(0)) await dispose(); });

async function harness() {
  const root = await mkdtemp(path.join(tmpdir(), "siteindex-project-errors-"));
  const projects = createProjectCatalog(() => undefined, () => undefined);
  cleanup.push(async () => { await projects.close(); await rm(root, { recursive: true, force: true }); });
  const settings = createSettingsStore(path.join(root, "settings"));
  await settings.set({ projects_root: path.join(root, "projects") });
  const coreGet = vi.fn(async (id: string) => {
    const projectPath = projects.resolveProject(id);
    JSON.parse(await readFile(path.join(projectPath, PATHS.site), "utf8"));
    return { summary: { id, path: projectPath } };
  });
  const context = {
    projects, settings, core: { projects: { get: coreGet } },
    assertProjectStorageLocal: vi.fn(async () => undefined),
    settingsChanged: vi.fn(async () => undefined), reconcileSchedules: vi.fn(async () => ({})),
    withProject: async <T>(id: string, run: (id: string) => Promise<T>) => run(id),
  } as unknown as IpcContext;
  async function project(parent: string, name: string, content = "{}") {
    const directory = path.join(root, parent, name);
    await mkdir(path.join(directory, PATHS.index), { recursive: true });
    await writeFile(path.join(directory, PATHS.site), content);
    return realpath(directory);
  }
  return { root, projects, settings, context, coreGet, project, handlers: createProjectsHandlers(context) };
}

describe("project registration and list isolation", () => {
  it("rejects a duplicate folder before writing settings and allows the same path again", async () => {
    const { settings, project, handlers } = await harness();
    const existing = await project("projects", "shop");
    const duplicate = await project("external", "shop");
    const before = await settings.get();
    await expect(handlers["projects.addExisting"]!(duplicate)).rejects.toMatchObject({
      code: "CONFIG_INVALID", message: expect.stringContaining("名称已被"),
    });
    expect(await settings.get()).toEqual(before);
    await expect(handlers["projects.list"]!()).resolves.toEqual([{ id: "shop", path: existing }]);
    await expect(handlers["projects.addExisting"]!(existing)).resolves.toMatchObject({ id: "shop" });
    expect((await settings.get()).extra_projects).toEqual([]);
  });

  it("keeps healthy summaries and removable error entries without leaking parsing contents", async () => {
    const { settings, project, handlers, root, coreGet } = await harness();
    const healthy = await project("projects", "healthy");
    const broken = await project("external", "broken", '{"token":"CANARY_SECRET",');
    const missing = path.join(root, "external", "missing");
    await settings.set({ extra_projects: [broken, missing] });
    const listed = await handlers["projects.list"]!();
    expect(listed).toEqual(expect.arrayContaining([
      { id: "healthy", path: healthy },
      expect.objectContaining({ id: "broken", path: broken, load_error: expect.any(String) }),
      expect.objectContaining({ id: "missing", path: missing, load_error: expect.any(String) }),
    ]));
    expect(JSON.stringify(listed)).not.toContain("CANARY_SECRET");
    expect(coreGet).not.toHaveBeenCalledWith("missing");
    await handlers["projects.remove"]!("broken");
    expect((await settings.get()).extra_projects).toEqual([missing]);
  });

  it("isolates an old duplicate registration with a stable removable id", async () => {
    const { settings, projects, project, handlers } = await harness();
    await project("projects", "shop");
    const duplicate = await project("external", "shop");
    await settings.set({ extra_projects: [duplicate] });
    const entries = await projects.refresh(await settings.get());
    const isolated = entries.find((entry) => entry.path === duplicate)!;
    expect(isolated).toMatchObject({ load_error: expect.stringContaining("重复") });
    expect(isolated.id).not.toBe("shop");
    await expect(handlers["projects.list"]!()).resolves.toHaveLength(2);
    await handlers["projects.remove"]!(isolated.id);
    expect((await settings.get()).extra_projects).toEqual([]);
    expect(await projects.refresh(await settings.get())).toHaveLength(1);
  });
});
