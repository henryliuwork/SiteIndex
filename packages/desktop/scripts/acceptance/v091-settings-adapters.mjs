import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { waitForObserved } from "./session.mjs";
import { createCategoryScheduleFixture } from "./category-schedule-fixture.mjs";
import { verifyOfflineFonts, verifyPackagedRunJob } from "./release-invariants.mjs";

export const V091_CONFIG_GROUPS = Object.freeze([
  { id: "basic-brand", label: "基本与品牌" },
  { id: "sources-crawl", label: "数据源与抓取" },
  { id: "products-categories", label: "产品与分类" },
  { id: "content-marketing", label: "内容与营销" },
  { id: "integrations", label: "集成" },
  { id: "files", label: "本地文件" },
]);

export const V091_LEGACY_SECTION_GROUPS = Object.freeze([
  ["basic", "basic-brand"],
  ["brand", "basic-brand"],
  ["source", "sources-crawl"],
  ["crawl", "sources-crawl"],
  ["blog-recognition", "sources-crawl"],
  ["sku-grouping", "products-categories"],
  ["watched-categories", "products-categories"],
  ["categories", "products-categories"],
  ["seo", "content-marketing"],
  ["edm", "content-marketing"],
  ["integrations", "integrations"],
  ["files", "files"],
]);

const GROUPS_BY_ID = new Map(V091_CONFIG_GROUPS.map((group) => [group.id, group]));
const SAVE_BUTTON = { name: "保存配置", exact: true };
const PROJECT_WORKSPACE = { enabled: false, platform: "other", esp_presets: [] };

function assertion(message) {
  const error = new Error(message);
  error.acceptanceStatus = "assertion_failed";
  return error;
}

function configType(value) {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

export function configDifferenceFields(actual, expected, prefix = "") {
  if (isDeepStrictEqual(actual, expected)) return [];
  const object = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
  if (object(actual) && object(expected)) {
    const keys = [...new Set([...Object.keys(actual), ...Object.keys(expected)])].sort();
    return keys.flatMap((key) => configDifferenceFields(actual[key], expected[key], prefix ? prefix + "." + key : key));
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return Array.from({ length: Math.max(actual.length, expected.length) }, (_, index) =>
      configDifferenceFields(actual[index], expected[index], prefix + "[" + index + "]")).flat();
  }
  return [(prefix || "$") + " expected " + configType(expected) + ", actual " + configType(actual)];
}

function expectEqual(actual, expected, label) {
  if (isDeepStrictEqual(actual, expected)) return;
  const fields = configDifferenceFields(actual, expected).slice(0, 20);
  throw assertion(label + " differed at " + fields.join("; "));
}

function expectSubset(actual, expected, label, prefix = "") {
  for (const [key, value] of Object.entries(expected)) {
    const field = prefix ? prefix + "." + key : key;
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      if (typeof actual?.[key] !== "object" || actual[key] === null || Array.isArray(actual[key])) {
        throw assertion(label + " differed at " + field + " expected object, actual " + configType(actual?.[key]));
      }
      expectSubset(actual[key], value, label, field);
    } else expectEqual(actual?.[key], value, label + "." + field);
  }
}

async function expectedUiAction(_label, action) {
  return action();
}

function projectConfigFile(profile, projectId) {
  return path.join(profile.layout.projectRoot, projectId, "_site-index", "site.json");
}

async function readConfigFile(profile, projectId) {
  return JSON.parse(await readFile(projectConfigFile(profile, projectId), "utf8"));
}

async function readConfigIpc(page, projectId, noteIpc, itemId, phase) {
  noteIpc({ operation: "projects.get", itemId, phase });
  return (await page.evaluate((id) => window.siteindex.projects.get(id), projectId)).config;
}

async function createSyntheticSettingsProject({ page, profile, projectId, itemId, noteIpc, seed }) {
  noteIpc({ operation: "settings.set", itemId, fields: ["projects_root", "close_to_tray"] });
  await page.evaluate(
    (root) => window.siteindex.settings.set({ projects_root: root, close_to_tray: false }),
    profile.layout.projectRoot,
  );
  noteIpc({ operation: "projects.createWorkspaceOnly", itemId, synthetic: true });
  const created = await page.evaluate((input) => window.siteindex.projects.createWorkspaceOnly(input), {
    url: "https://settings.example.test",
    brand: { name: "Synthetic Settings Project" },
    markets: ["US"],
    projects_root: profile.layout.projectRoot,
    folder_name: projectId,
    workspace: PROJECT_WORKSPACE,
  });
  if (created.id !== projectId) throw assertion(`Synthetic project ${itemId} was not created`);
  if (seed) {
    noteIpc({ operation: "projects.updateConfig", itemId, mode: "synthetic-baseline-seed" });
    await page.evaluate(({ id, patch }) => window.siteindex.projects.updateConfig(id, patch), {
      id: projectId,
      patch: seed,
    });
  }
  return readConfigIpc(page, projectId, noteIpc, itemId, "baseline-seed");
}

async function navigateToConfig(page, projectId, section) {
  const query = section ? `?section=${encodeURIComponent(section)}` : "";
  await page.evaluate((hash) => {
    window.location.hash = hash;
  }, `#/p/${projectId}/settings/config${query}`);
  await expectedUiAction("Settings page", () => page.getByRole("button", SAVE_BUTTON).waitFor({ state: "visible" }));
}

async function waitForSaved(page, itemId) {
  try {
    await waitForObserved(
      async () =>
        (await page.getByRole("status").allTextContents()).some((message) => message.includes("配置已保存。")),
      { timeoutMs: 20_000, label: `v0.9.1 row ${itemId} config save` },
    );
  } catch (error) {
    if (error?.message === `Timed out waiting for v0.9.1 row ${itemId} config save`) {
      error.acceptanceStatus = "assertion_failed";
    }
    throw error;
  }
}

async function waitForSelectedGroup(page, groupId, label) {
  const group = GROUPS_BY_ID.get(groupId);
  if (!group) throw new Error(`Unknown v0.9.1 settings group ${groupId}`);
  const tab = page.getByRole("tablist", { name: "项目设置分组" }).getByRole("tab", { name: group.label, exact: true });
  try {
    await waitForObserved(async () => (await tab.getAttribute("aria-selected")) === "true", {
      timeoutMs: 15_000,
      label,
    });
  } catch (error) {
    if (error?.message === `Timed out waiting for ${label}`) {
      error.acceptanceStatus = "assertion_failed";
    }
    throw error;
  }
  return tab;
}

async function checkSelectedPanel(page, selectedGroupId) {
  for (const group of V091_CONFIG_GROUPS) {
    const visible = await page.locator(`#config-group-panel-${group.id}`).isVisible();
    if (visible !== (group.id === selectedGroupId)) {
      throw assertion(`Settings panel visibility did not match the selected group ${selectedGroupId}`);
    }
  }
}

const SITEMAP_PROJECT = "synthetic-v091-sitemap-89";
const SITEMAP_OLD = ["https://legacy-sitemap.example.test/sitemap.xml"];
const SITEMAP_NEW = ["https://catalog-a.example.test/sitemap.xml", "https://catalog-b.example.test/sitemap.xml"];
const SITEMAP_BRAND_MARKER = "synthetic-sitemap-preserve";
const SITEMAP_RAW_DRAFT = `${SITEMAP_NEW[0]}\n\n  ${SITEMAP_NEW[1]}  `;

function sitemapAdapter() {
  let baselineConfig;
  let expectedConfig;
  let baselineRawConfig;
  let expectedRawConfig;
  let baselineBytes;
  let candidateIpcVerified = false;
  let candidateFileVerified = false;
  return {
    reportEvidence: () => ({ sitemap_entry_count: SITEMAP_NEW.length,
      candidate_ipc_readback: candidateIpcVerified, candidate_raw_file_readback: candidateFileVerified }),
    async baselineUi({ page, profile, noteIpc }) {
      baselineConfig = await createSyntheticSettingsProject({
        page,
        profile,
        projectId: SITEMAP_PROJECT,
        itemId: 89,
        noteIpc,
        seed: { sitemaps: SITEMAP_OLD, brand: { tagline: SITEMAP_BRAND_MARKER } },
      });
      await navigateToConfig(page, SITEMAP_PROJECT);
    },
    async verifyBaselineIpc({ page, noteIpc }) {
      const config = await readConfigIpc(page, SITEMAP_PROJECT, noteIpc, 89, "compatibility-baseline");
      expectEqual(config.sitemaps, SITEMAP_OLD, "Baseline Sitemap values");
      expectEqual(config.brand.tagline, SITEMAP_BRAND_MARKER, "Baseline brand marker");
    },
    async verifyBaselineFile({ profile }) {
      const config = await readConfigFile(profile, SITEMAP_PROJECT);
      expectEqual(config.sitemaps, SITEMAP_OLD, "Baseline file Sitemap values");
      expectEqual(config.brand.tagline, SITEMAP_BRAND_MARKER, "Baseline file brand marker");
      baselineRawConfig = config;
      baselineBytes = await readFile(projectConfigFile(profile, SITEMAP_PROJECT));
    },
    async candidateUi({ page, profile, noteIpc }) {
      if (!baselineConfig || !baselineBytes) throw new Error("v0.9.1 row 89 compatibility snapshot is missing");
      if (!(await readFile(projectConfigFile(profile, SITEMAP_PROJECT))).equals(baselineBytes)) {
        throw assertion("Candidate startup rewrote the Sitemap compatibility fixture");
      }
      await navigateToConfig(page, SITEMAP_PROJECT, "crawl");
      const groupTab = page
        .getByRole("tablist", { name: "项目设置分组" })
        .getByRole("tab", { name: "数据源与抓取", exact: true });
      await expectedUiAction("Data source settings tab", () => groupTab.waitFor({ state: "visible" }));
      await waitForSelectedGroup(page, "sources-crawl", "data source settings group");
      const sitemap = page.getByRole("textbox", { name: "站点地图（每行一个地址）", exact: true });
      await expectedUiAction("Multiline Sitemap input", () => sitemap.waitFor({ state: "visible" }));
      const rows = Number(await sitemap.getAttribute("rows"));
      if (!Number.isInteger(rows) || rows < 3) throw assertion("Sitemap input is not a multiline text area");
      await expectedUiAction("Sitemap draft entry", () => sitemap.fill(SITEMAP_RAW_DRAFT));
      if ((await sitemap.inputValue()) !== SITEMAP_RAW_DRAFT) {
        throw assertion("Sitemap draft changed before it was saved");
      }
      noteIpc({ operation: "projects.updateConfig", itemId: 89, fields: ["sitemaps"], saveWhileFocused: true });
      await expectedUiAction("Sitemap save", () => page.getByRole("button", SAVE_BUTTON).click());
      await waitForSaved(page, 89);
      expectedConfig = structuredClone(baselineConfig);
      expectedConfig.sitemaps = SITEMAP_NEW;
      expectedRawConfig = structuredClone(baselineRawConfig);
      expectedRawConfig.sitemaps = SITEMAP_NEW;
      const current = await readConfigIpc(page, SITEMAP_PROJECT, noteIpc, 89, "multiline-save-readback");
      expectEqual(current, expectedConfig, "Saved Sitemap configuration");
    },
    async verifyCandidateIpc({ page, noteIpc }) {
      const current = await readConfigIpc(page, SITEMAP_PROJECT, noteIpc, 89, "candidate-readback");
      expectEqual(current, expectedConfig, "Candidate IPC Sitemap readback");
      candidateIpcVerified = true;
    },
    async verifyCandidateFile({ profile }) {
      const current = await readConfigFile(profile, SITEMAP_PROJECT);
      expectEqual(current, expectedRawConfig, "Candidate file Sitemap readback");
      candidateFileVerified = true;
    },
  };
}

const SETTINGS_PROJECT = "synthetic-v091-settings-90";
const SETTINGS_SEED = Object.freeze({
  brand: { tagline: "synthetic-settings-preserve" },
  sitemaps: ["https://catalog.example.test/sitemap.xml"],
  crawl: { feed_url: ["https://feeds.example.test/catalog.xml"], max_pages: 37 },
  sku_grouping: { enabled: false, rule: { type: "regex", value: "^(.+)-[A-Z]+$" } },
  content: { blog_sitemaps: ["https://blog.example.test/sitemap.xml"] },
  seo: { core_keywords: ["synthetic-keyword"] },
  edm: { platform: "other", max_products: 11 },
  integrations: { linkflow: { project: "synthetic-project" } },
});
const EDITED_BRAND_NAME = "Synthetic Cross Group Draft";
const EDITED_RATE_LIMIT = 247;

function settingsGroupsAdapter() {
  let baselineConfig;
  let expectedConfig;
  let baselineRawConfig;
  let expectedRawConfig;
  let baselineBytes;
  let deviceId;
  let fontEvidence;
  let runJobEvidence;
  let settingsGroupsVerified = false;
  let legacySectionLinksVerified = 0;
  let legacyRoutesVerified = 0;
  let crossGroupApiReadback = false;
  return {
    reportEvidence: () => ({ settings_group_count: settingsGroupsVerified ? V091_CONFIG_GROUPS.length : 0,
      legacy_section_links: legacySectionLinksVerified, legacy_routes: legacyRoutesVerified,
      cross_group_api_readback: crossGroupApiReadback, packaged_fonts: fontEvidence, packaged_run_job: runJobEvidence }),
    async baselineUi({ page, profile, noteIpc }) {
      baselineConfig = await createSyntheticSettingsProject({
        page,
        profile,
        projectId: SETTINGS_PROJECT,
        itemId: 90,
        noteIpc,
        seed: SETTINGS_SEED,
      });
      await navigateToConfig(page, SETTINGS_PROJECT);
    },
    async verifyBaselineIpc({ page, noteIpc }) {
      const config = await readConfigIpc(page, SETTINGS_PROJECT, noteIpc, 90, "compatibility-baseline");
      expectEqual(config, baselineConfig, "Baseline project config");
    },
    async verifyBaselineFile({ profile }) {
      const config = await readConfigFile(profile, SETTINGS_PROJECT);
      expectSubset(config, SETTINGS_SEED, "Baseline raw project config");
      baselineRawConfig = config;
      baselineBytes = await readFile(projectConfigFile(profile, SETTINGS_PROJECT));
    },
    async candidateUi({ page, profile, noteIpc }) {
      if (!baselineConfig || !baselineRawConfig || !baselineBytes) throw new Error("v0.9.1 row 90 compatibility snapshot is missing");
      noteIpc({ operation: "settings.get", itemId: 90, purpose: "synthetic-runner-device-id" });
      deviceId = await page.evaluate(async () => (await window.siteindex.settings.get()).device_id);
      if (typeof deviceId !== "string" || !deviceId.trim()) throw assertion("Candidate profile has no device ID");
      fontEvidence = await verifyOfflineFonts(page, path.join(profile.layout.installDir, "SiteIndex.exe"));
      if (!(await readFile(projectConfigFile(profile, SETTINGS_PROJECT))).equals(baselineBytes)) {
        throw assertion("Candidate startup rewrote the settings compatibility fixture");
      }
      await navigateToConfig(page, SETTINGS_PROJECT);
      const tablist = page.getByRole("tablist", { name: "项目设置分组" });
      const tabLabels = (await tablist.getByRole("tab").allTextContents()).map((label) => label.trim());
      expectEqual(
        tabLabels,
        V091_CONFIG_GROUPS.map(({ label }) => label),
        "Six settings group labels",
      );

      for (const group of V091_CONFIG_GROUPS) {
        const tab = tablist.getByRole("tab", { name: group.label, exact: true });
        await expectedUiAction(`${group.label} tab`, () => tab.click());
        await waitForSelectedGroup(page, group.id, `${group.id} group selection`);
        await checkSelectedPanel(page, group.id);
      }
      settingsGroupsVerified = true;

      await expectedUiAction("Basic and brand settings tab", () =>
        tablist.getByRole("tab", { name: "基本与品牌", exact: true }).click(),
      );
      const brandName = page.getByRole("textbox", { name: "品牌名", exact: true });
      await expectedUiAction("Brand name draft", () => brandName.fill(EDITED_BRAND_NAME));
      await expectedUiAction("Data source settings tab", () =>
        tablist.getByRole("tab", { name: "数据源与抓取", exact: true }).click(),
      );
      const rateLimit = page.getByRole("spinbutton", { name: "请求间隔（毫秒）", exact: true });
      await expectedUiAction("Crawl rate limit draft", () => rateLimit.fill(String(EDITED_RATE_LIMIT)));
      await expectedUiAction("Basic and brand settings tab", () =>
        tablist.getByRole("tab", { name: "基本与品牌", exact: true }).click(),
      );
      if ((await brandName.inputValue()) !== EDITED_BRAND_NAME) {
        throw assertion("Brand draft was lost after switching settings groups");
      }
      await expectedUiAction("Data source settings tab", () =>
        tablist.getByRole("tab", { name: "数据源与抓取", exact: true }).click(),
      );
      if ((await rateLimit.inputValue()) !== String(EDITED_RATE_LIMIT)) {
        throw assertion("Crawl draft was lost after switching settings groups");
      }
      noteIpc({
        operation: "projects.updateConfig",
        itemId: 90,
        fields: ["brand.name", "crawl.rate_limit_ms"],
        crossGroup: true,
      });
      await expectedUiAction("Cross-group settings save", () => page.getByRole("button", SAVE_BUTTON).click());
      await waitForSaved(page, 90);
      expectedConfig = structuredClone(baselineConfig);
      expectedConfig.brand.name = EDITED_BRAND_NAME;
      expectedConfig.crawl.rate_limit_ms = EDITED_RATE_LIMIT;
      expectedRawConfig = structuredClone(baselineRawConfig);
      expectedRawConfig.brand.name = EDITED_BRAND_NAME;
      expectedRawConfig.crawl.rate_limit_ms = EDITED_RATE_LIMIT;
      expectEqual(
        await readConfigIpc(page, SETTINGS_PROJECT, noteIpc, 90, "cross-group-save-readback"),
        expectedConfig,
        "Cross-group configuration readback",
      );
      crossGroupApiReadback = true;

      for (const [section, groupId] of V091_LEGACY_SECTION_GROUPS) {
        await page.evaluate(
          ({ project, value }) => {
            window.location.hash = `#/p/${project}/settings/config?section=${encodeURIComponent(value)}`;
          },
          { project: SETTINGS_PROJECT, value: section },
        );
        await waitForSelectedGroup(page, groupId, `legacy section ${section} group mapping`);
        try {
          await waitForObserved(() => page.locator(`#${section}`).isVisible(), {
            timeoutMs: 10_000,
            label: `legacy section ${section} visibility`,
          });
        } catch (error) {
          if (error?.message === `Timed out waiting for legacy section ${section} visibility`) {
            error.acceptanceStatus = "assertion_failed";
          }
          throw error;
        }
        legacySectionLinksVerified += 1;
      }

      for (const [route, groupId, section] of [
        ["categories", "products-categories", "categories"],
        ["files", "files", "files"],
      ]) {
        await page.evaluate(
          ({ project, target }) => {
            window.location.hash = `#/p/${project}/settings/${target}`;
          },
          { project: SETTINGS_PROJECT, target: route },
        );
        await waitForSelectedGroup(page, groupId, `legacy settings route ${route}`);
        if (!(await page.locator(`#${section}`).isVisible()))
          throw assertion(`Legacy settings route ${route} did not open its section`);
        legacyRoutesVerified += 1;
      }
    },
    async verifyCandidateIpc({ page, noteIpc }) {
      const current = await readConfigIpc(page, SETTINGS_PROJECT, noteIpc, 90, "candidate-readback");
      expectEqual(current, expectedConfig, "Candidate project config readback");
    },
    async verifyCandidateFile({ profile }) {
      const current = await readConfigFile(profile, SETTINGS_PROJECT);
      expectEqual(current, expectedRawConfig, "Candidate project file readback");
      const fixture = await createCategoryScheduleFixture(profile, 84, deviceId);
      runJobEvidence = await verifyPackagedRunJob(path.join(profile.layout.installDir, "SiteIndex.exe"),
        profile, fixture.projectDir);
    },
  };
}

export function v091SettingsHandlers(ids) {
  return Object.fromEntries(
    ids
      .filter((id) => id === 89 || id === 90)
      .map((id) => [id, id === 89 ? sitemapAdapter() : settingsGroupsAdapter()]),
  );
}
