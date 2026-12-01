import { readFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import {
  prepareV091LegacySkuFixture,
  prepareV091SkuFixtures,
  verifySkuGroupingCasesViaIpc,
} from "./v091-force-grouping-fixtures.mjs";

const SAVE_BUTTON = { name: "保存配置", exact: true };

function assertion(message) {
  const error = new Error(message);
  error.acceptanceStatus = "assertion_failed";
  return error;
}

function expectEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) throw assertion(`${label} did not match the synthetic expectation`);
}

async function waitForVisible(locator, _label) {
  await locator.waitFor({ state: "visible", timeout: 20_000 });
}

async function navigateToSkuGrouping(page, projectId) {
  await page.evaluate((id) => {
    window.location.hash = `#/p/${id}/settings/config?section=sku-grouping`;
  }, projectId);
  await waitForVisible(page.getByRole("button", SAVE_BUTTON), "Project settings save action");
}

function projectConfigFile(profile, projectId) {
  return path.join(profile.layout.projectRoot, projectId, "_site-index", "site.json");
}

async function readProjectConfig(page, projectId, noteIpc, phase) {
  noteIpc({ operation: "projects.get", itemId: 88, phase, synthetic: true });
  return page.evaluate((id) => window.siteindex.projects.get(id), projectId);
}

async function waitForSaved(page) {
  await waitForVisible(page.getByRole("status").filter({ hasText: "配置已保存。" }), "SKU grouping save status");
}

async function verifyPreviewRendered(page, fixture) {
  await waitForVisible(page.getByText("实时分组预览", { exact: true }), "SKU grouping preview heading");
  for (const [label, value] of [
    [`${fixture.expected.parents} 个父 SKU`, "parent count"],
    [`已匹配 ${fixture.expected.children} 个子 SKU`, "child count"],
    [`未匹配 ${fixture.expected.unmatched} 个`, "unmatched count"],
  ]) {
    await waitForVisible(page.getByText(label, { exact: true }), `SKU preview ${value}`);
  }
  for (const group of fixture.expected.samples ?? []) {
    await waitForSampleRow(page, group);
  }
  if (fixture.expected.collisions?.length) {
    const summary = `有 ${fixture.expected.collisions.length} 个父 SKU 本身也是在售 SKU，已跳过分组`;
    await waitForVisible(page.getByText(summary, { exact: true }), "SKU preview collision summary");
  }
}

async function waitForSampleRow(page, group) {
  const row = page.getByText(group.parent, { exact: true }).locator("xpath=..");
  const deadline = Date.now() + 20_000;
  let observed = "";
  do {
    if (await row.count()) {
      observed = await row.innerText();
      try {
        assertSkuSampleRowText(observed, group);
        return;
      } catch (error) {
        if (error?.acceptanceStatus !== "assertion_failed") throw error;
      }
    }
    if (Date.now() >= deadline) throw assertion("SKU preview sample row did not render its expected children");
    await pause(200);
  } while (true);
}

export function assertSkuSampleRowText(text, group) {
  const visibleChildren = group.children.slice(0, 4).join("、") + (group.children.length > 4 ? " …" : "");
  const expectedSummary = `${group.children.length} 个：${visibleChildren}`;
  if (!text.includes(expectedSummary) || group.children.some((child) => !text.includes(child))) {
    throw assertion("Rendered SKU preview sample row did not contain every expected child SKU");
  }
}

async function configureSimpleGrouping(page, fixture, noteIpc) {
  const setting = fixture.setting;
  const editorMode = page.getByRole("combobox", { name: "规则编辑方式", exact: true });
  await waitForVisible(editorMode, "Simple grouping editor mode");
  await editorMode.selectOption("simple");
  await page.getByRole("combobox", { name: "分组方式", exact: true }).selectOption(setting.kind);
  const valueLabel = setting.kind === "letter-suffix" ? "父 SKU 字母后缀" : "分隔符";
  await page.getByRole("textbox", { name: valueLabel, exact: true }).fill(setting.value);
  await page.getByRole("combobox", { name: "父项来源", exact: true }).selectOption(setting.parentSource);
  await page.getByRole("checkbox", { name: "大小写不敏感", exact: true }).setChecked(setting.caseInsensitive);

  fixture.expectedGrouping = { enabled: true, rule: fixture.rule };
  fixture.expectedSite = structuredClone(fixture.baselineSite);
  fixture.expectedSite.sku_grouping = fixture.expectedGrouping;
  await verifyPreviewRendered(page, fixture);

  const save = page.getByRole("button", SAVE_BUTTON);
  if (!(await save.isEnabled())) throw assertion("Simple SKU grouping changes did not enable Save");
  noteIpc({ operation: "projects.updateConfig", itemId: 88,
    fields: ["sku_grouping.enabled", "sku_grouping.rule"], synthetic: true });
  await save.click();
  await waitForSaved(page);
  const project = await readProjectConfig(page, fixture.projectId, noteIpc, "simple-grouping-save-readback");
  expectEqual(project.config.sku_grouping, fixture.expectedGrouping, "Saved simple SKU grouping settings");
}

function skuGroupingAdapter() {
  let fixtures;
  let legacyFixture;
  return {
    reportEvidence: () => "Simple SKU rules were configured through the installed UI, previewed through Core, and read back after restart.",
    async baselineUi({ page, profile, noteIpc }) {
      fixtures = await prepareV091SkuFixtures(page, profile, noteIpc);
      legacyFixture = await prepareV091LegacySkuFixture(page, profile, noteIpc);
      for (const fixture of fixtures) {
        fixture.siteBytes = await readFile(fixture.siteFile);
        fixture.baselineSite = JSON.parse(fixture.siteBytes.toString("utf8"));
      }
      await navigateToSkuGrouping(page, fixtures[0].projectId);
    },
    async verifyBaselineIpc({ page, noteIpc }) {
      for (const fixture of [...fixtures, legacyFixture]) {
        const project = await readProjectConfig(page, fixture.projectId, noteIpc, "legacy-rule-readback");
        expectEqual(project.config.sku_grouping, fixture.legacyGrouping, "Baseline advanced SKU grouping rule");
      }
    },
    async verifyBaselineFile() {
      for (const fixture of [...fixtures, legacyFixture]) {
        const siteBytes = await readFile(fixture.siteFile);
        if (!siteBytes.equals(fixture.siteBytes)) throw assertion("Baseline setup changed a synthetic site configuration unexpectedly");
        if (!(await readFile(fixture.skuFile)).equals(fixture.skuBytes)) {
          throw assertion("Baseline setup changed a source SKU ledger");
        }
      }
    },
    async candidateUi({ page, profile, noteIpc }) {
      if (!fixtures?.length || !legacyFixture) throw new Error("v0.9.1 row 88 fixture snapshot is missing");
      for (const fixture of [...fixtures, legacyFixture]) {
        if (!(await readFile(projectConfigFile(profile, fixture.projectId))).equals(fixture.siteBytes)) {
          throw assertion("Candidate startup rewrote a legacy SKU grouping fixture");
        }
        if (!(await readFile(fixture.skuFile)).equals(fixture.skuBytes)) {
          throw assertion("Candidate startup rewrote a source SKU ledger");
        }
      }
      for (const fixture of fixtures) {
        await navigateToSkuGrouping(page, fixture.projectId);
        await configureSimpleGrouping(page, fixture, noteIpc);
      }
    },
    async verifyCandidateIpc({ page, noteIpc }) {
      await verifySkuGroupingCasesViaIpc(page, fixtures, 88, noteIpc);
      const legacy = await readProjectConfig(page, legacyFixture.projectId, noteIpc, "legacy-sentinel-readback");
      expectEqual(legacy.config.sku_grouping, legacyFixture.legacyGrouping, "Unedited legacy advanced SKU rule");
    },
    async verifyCandidateFile({ profile }) {
      for (const fixture of fixtures) {
        const site = JSON.parse(await readFile(projectConfigFile(profile, fixture.projectId), "utf8"));
        expectEqual(site, fixture.expectedSite, "Saved simple SKU grouping project file");
        if (!(await readFile(fixture.skuFile)).equals(fixture.skuBytes)) {
          throw assertion("Saving a grouping rule changed the source SKU ledger");
        }
      }
      if (!(await readFile(projectConfigFile(profile, legacyFixture.projectId))).equals(legacyFixture.siteBytes)) {
        throw assertion("Candidate changed the unedited legacy advanced SKU project file");
      }
      if (!(await readFile(legacyFixture.skuFile)).equals(legacyFixture.skuBytes)) {
        throw assertion("Candidate changed the legacy sentinel SKU ledger");
      }
    },
  };
}

export function v091SkuGroupingHandlers(ids) {
  return Object.fromEntries(ids.filter((id) => id === 88).map((id) => [id, skuGroupingAdapter()]));
}
