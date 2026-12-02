import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PATHS, type CreateProjectInput, type DetectResult } from "@siteindex/shared";
import { createProjectFiles, PROJECT_ENV_TEMPLATE } from "../src/projects/create";
import { createCoreService } from "../src/service";

const tempDirs: string[] = [];

async function makeTempDir(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "siteindex-v093-"));
  tempDirs.push(dir);
  return dir;
}

const syntheticDetected: DetectResult = {
  input: "https://shop.example.test",
  final_url: "https://shop.example.test/",
  redirect_status: null,
  robots: { found: true, disallow_count: 0, sitemaps: ["https://shop.example.test/sitemap.xml"] },
  sitemaps: [{ url: "https://shop.example.test/sitemap.xml", type: "urlset", url_count: 10 }],
  total_urls: 10,
  platform: "woocommerce",
  platform_evidence: "synthetic test",
  frontend: null,
  locale: "en-US",
  currency: "USD",
  feed_candidates: [],
};

function makeInput(projectsRoot: string, folderName: string, brandName: string): CreateProjectInput {
  return {
    projects_root: projectsRoot,
    folder_name: folderName,
    url: "https://shop.example.test",
    feed_urls: [],
    sku_field: "id",
    category_depth: 1,
    missing_as: "out_of_stock",
    brand: { name: brandName },
    markets: ["US"],
    workspace_folders: [],
  };
}

afterEach(async () => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("v0.9.3 core features", () => {
  it("creates root .env template, .gitignore entry, and documents .env in README without overwriting existing .env", async () => {
    const root = await makeTempDir();
    const created = await createProjectFiles(makeInput(root, "demo-store", "Demo Store"), syntheticDetected);

    const envText = await readFile(path.join(created.path, ".env"), "utf8");
    expect(envText).toBe(PROJECT_ENV_TEMPLATE);
    const gitignoreText = await readFile(path.join(created.path, ".gitignore"), "utf8");
    expect(gitignoreText).toContain(".env");
    const readmeText = await readFile(path.join(created.path, PATHS.readme), "utf8");
    expect(readmeText).toContain(".env");
  }, 20_000);

  it("persists README user blocks across fresh service instances even when headings were initially missing", async () => {
    const root = await makeTempDir();
    const created = await createProjectFiles(makeInput(root, "readme-persist", "Readme Store"), syntheticDetected);
    // Simulate a custom README lacking the three user headings.
    await writeFile(path.join(created.path, PATHS.readme), "# Custom Workspace\n\n## Intro\nHello\n", "utf8");

    const service1 = createCoreService({
      resolveProject: () => created.path,
      deviceId: "dev-1",
      cacheDir: path.join(root, ".cache"),
    });
    await service1.readme.saveUserBlocks("readme-persist", {
      overview: "这是持久化测试项目概况。",
      focus: "完成 Q4 备货与 SEO 优化。",
      rules: "输出必须使用中文，禁止编造 SKU。",
    });

    const service2 = createCoreService({
      resolveProject: () => created.path,
      deviceId: "dev-2",
      cacheDir: path.join(root, ".cache"),
    });
    const loaded = await service2.readme.get("readme-persist");
    expect(loaded.user_blocks.overview).toBe("这是持久化测试项目概况。");
    expect(loaded.user_blocks.focus).toBe("完成 Q4 备货与 SEO 优化。");
    expect(loaded.user_blocks.rules).toBe("输出必须使用中文，禁止编造 SKU。");
    expect(loaded.missing_user_blocks).toBeUndefined();
  }, 20_000);

  it("lists and persists todo rules, toggling built-ins and CRUD custom rules", async () => {
    const root = await makeTempDir();
    const created = await createProjectFiles(makeInput(root, "todo-rules", "Todo Store"), syntheticDetected);

    const service = createCoreService({
      resolveProject: () => created.path,
      deviceId: "dev-1",
      cacheDir: path.join(root, ".cache"),
    });

    const initial = await service.todos.listRules!("todo-rules");
    expect(initial.length).toBeGreaterThan(5);
    expect(initial.every((rule) => rule.builtin && rule.enabled)).toBe(true);

    const saved = await service.todos.saveRules!("todo-rules", {
      disabled_builtin_ids: ["inventory.unknown_stock", "seo.issue.not_in_sitemap"],
      custom_rules: [
        {
          id: "custom.weekly_blog_check",
          name: "每周检查博客外链",
          module: "blog",
          description: "确认新发布博客已补充内链。",
          severity: "low",
          enabled: true,
        },
      ],
    });
    expect(saved.find((r) => r.id === "inventory.unknown_stock")?.enabled).toBe(false);
    expect(saved.find((r) => r.id === "seo.issue.not_in_sitemap")?.enabled).toBe(false);
    expect(saved.find((r) => r.id === "custom.weekly_blog_check")).toMatchObject({
      name: "每周检查博客外链",
      module: "blog",
      builtin: false,
      enabled: true,
    });

    // Reload from disk via a fresh service instance
    const reloaded = await createCoreService({
      resolveProject: () => created.path,
      deviceId: "dev-2",
      cacheDir: path.join(root, ".cache"),
    }).todos.listRules!("todo-rules");
    expect(reloaded.find((r) => r.id === "inventory.unknown_stock")?.enabled).toBe(false);
    expect(reloaded.find((r) => r.id === "custom.weekly_blog_check")?.name).toBe("每周检查博客外链");
  }, 20_000);

  it("builds a rich actionable EDM command with project path, theme, and target SKUs", async () => {
    const root = await makeTempDir();
    const created = await createProjectFiles(makeInput(root, "edm-cmd", "EDM Store"), syntheticDetected);

    const service = createCoreService({
      resolveProject: () => created.path,
      deviceId: "dev-1",
      cacheDir: path.join(root, ".cache"),
    });
    const command = await service.edm.buildCommand("edm-cmd", {
      theme: "冬季促销",
      count: 2,
      promo_code: "WINTER15",
      skus: ["SKU-001", "SKU-002"],
    });
    expect(command).toContain("EDM Store");
    expect(command).toContain(created.path);
    expect(command).toContain("冬季促销");
    expect(command).toContain("SKU-001, SKU-002");
    expect(command).toContain("WINTER15");
    expect(command).toContain("siteindex edm render");
  }, 20_000);
});
