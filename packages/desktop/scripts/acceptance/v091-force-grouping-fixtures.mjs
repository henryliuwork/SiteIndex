import { createServer } from "node:http";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const DAY = "2099-01-01";
export const V091_DAILY_FIXTURE = Object.freeze({
  projectId: "synthetic-v091-daily-87",
  baselineDate: DAY,
  guardDate: "2099-01-02",
  forceDate: "2099-01-03",
  restoreDate: "2099-01-04",
  finalGuardDate: "2099-01-05",
  allSkus: Object.freeze(["SYN-ITEM-A", "SYN-ITEM-B", "SYN-ITEM-C", "SYN-ITEM-D"]),
});

const feedParentRule = Object.freeze({
  type: "regex",
  value: "^(.+CP)(.+)$",
  parent_source: "feed",
  case_insensitive: true,
});

function simpleRule({ kind, value, parentSource, caseInsensitive }) {
  return Object.freeze({
    type: "regex",
    value: kind === "letter-suffix" ? `^(.+${value})(.+)$` : `^(.+?)${value}(.+)$`,
    parent_source: parentSource,
    case_insensitive: caseInsensitive,
  });
}

export const V091_SKU_GROUPING_CASES = Object.freeze([
  Object.freeze({
    key: "feed-parent-case-insensitive",
    projectId: "synthetic-v091-sku-feed-parent",
    skus: Object.freeze(["demo123cp", "DEMO123CP01"]),
    setting: Object.freeze({ kind: "letter-suffix", value: "CP", parentSource: "feed", caseInsensitive: true }),
    rule: feedParentRule,
    expected: Object.freeze({ parents: 1, children: 1,
      samples: Object.freeze([Object.freeze({ parent: "demo123cp", children: Object.freeze(["DEMO123CP01"]) })]), unmatched: 0 }),
  }),
  Object.freeze({
    key: "virtual-parent-case-insensitive",
    projectId: "synthetic-v091-sku-virtual-parent",
    skus: Object.freeze(["DEMO123CP01"]),
    setting: Object.freeze({ kind: "letter-suffix", value: "CP", parentSource: "derived", caseInsensitive: true }),
    rule: simpleRule({ kind: "letter-suffix", value: "CP", parentSource: "derived", caseInsensitive: true }),
    expected: Object.freeze({ parents: 1, children: 1,
      samples: Object.freeze([Object.freeze({ parent: "DEMO123CP", children: Object.freeze(["DEMO123CP01"]) })]), unmatched: 0 }),
  }),
  Object.freeze({
    key: "first-delimiter",
    projectId: "synthetic-v091-sku-first-delimiter",
    skus: Object.freeze(["DEMO123-BLACK-XL", "DEMO123-BLACK-RED"]),
    setting: Object.freeze({ kind: "separator", value: "-", parentSource: "derived", caseInsensitive: true }),
    rule: simpleRule({ kind: "separator", value: "-", parentSource: "derived", caseInsensitive: true }),
    expected: Object.freeze({ parents: 1, children: 2,
      samples: Object.freeze([Object.freeze({ parent: "DEMO123", children: Object.freeze(["DEMO123-BLACK-RED", "DEMO123-BLACK-XL"]) })]), unmatched: 0 }),
  }),
  Object.freeze({
    key: "ambiguous-case-parents",
    projectId: "synthetic-v091-sku-ambiguous-parent",
    skus: Object.freeze(["demo123cp", "DEMO123CP", "DEMO123CP01"]),
    setting: Object.freeze({ kind: "letter-suffix", value: "CP", parentSource: "feed", caseInsensitive: true }),
    rule: feedParentRule,
    expected: Object.freeze({ parents: 0, children: 0, samples: Object.freeze([]), unmatched: 3,
      collisions: Object.freeze([
        Object.freeze({ parent: "DEMO123CP", children: Object.freeze(["DEMO123CP01"]) }),
        Object.freeze({ parent: "demo123cp", children: Object.freeze(["DEMO123CP01"]) }),
      ]) }),
  }),
]);
export const V091_GUARD_OUTPUTS = Object.freeze([
  "_site-index/catalog/skus.jsonl",
  "_site-index/inventory/latest.jsonl",
  "_site-index/inventory/daily_summary.csv",
]);

function xmlEscape(value) {
  return String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&apos;");
}

export function syntheticGmcFeedXml(skus, origin) {
  const items = skus.map((sku, index) => "<item><g:id>" + xmlEscape(sku) + "</g:id><title>Synthetic "
    + xmlEscape(sku) + "</title><link>" + origin + "/products/" + encodeURIComponent(sku)
    + "</link><g:price>" + (10 + index) + ".00 USD</g:price><g:availability>in_stock</g:availability>"
    + "<g:product_type>Synthetic</g:product_type></item>").join("");
  return "<?xml version=\"1.0\" encoding=\"UTF-8\"?>"
    + "<rss xmlns:g=\"https://feed.example.test/ns/g/1.0\" version=\"2.0\"><channel>"
    + "<title>Synthetic SiteIndex acceptance feed</title>" + items + "</channel></rss>";
}
export async function createSyntheticGmcFeedServer(initialSkus = V091_DAILY_FIXTURE.allSkus) {
  let activeSkus = [...initialSkus];
  let requests = 0;
  const server = createServer((request, response) => {
    const host = request.headers.host ?? "";
    if (request.method !== "GET" || !/^127\.0\.0\.1:\d+$/u.test(host)
      || new URL(request.url ?? "/", "http://" + host).pathname !== "/feed.xml") {
      response.writeHead(404).end();
      return;
    }
    requests += 1;
    const origin = "http://" + host.split(":")[0] + ":" + server.address().port;
    response.writeHead(200, { "content-type": "application/rss+xml; charset=utf-8" })
      .end(syntheticGmcFeedXml(activeSkus, origin));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Synthetic feed server did not bind a TCP port");
  const origin = "http://127.0.0.1:" + address.port;
  return {
    origin,
    feedUrl: origin + "/feed.xml",
    setSkus(skus) { activeSkus = [...skus]; },
    requestCount() { return requests; },
    async close() {
      if (!server.listening) return;
      await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    },
  };
}

function scheduleDisabled() {
  return { enabled: false, days: [], time: "00:00" };
}

function skuRecord(sku, index) {
  const handle = "synthetic-" + String(index + 1).padStart(2, "0");
  return {
    sku,
    product_id: "synthetic-product-" + String(index + 1).padStart(2, "0"),
    handle,
    title: "Synthetic " + sku,
    variant_title: null,
    url: "https://products.example.test/" + handle,
    category: "synthetic",
    categories: ["synthetic"],
    category_source: "feed",
    price: 10,
    compare_at_price: null,
    currency: "USD",
    image_url: null,
    status: "active",
    first_seen: DAY,
    last_seen: DAY,
    updated_at: DAY,
  };
}

export async function createSyntheticWorkspaceProject({ profile, projectId, deviceId,
  feedUrl, skus = [], legacyGrouping = true }) {
  if (!/^synthetic-v091-[a-z0-9-]+$/u.test(projectId)) throw new Error("Project fixture ID must be synthetic");
  const projectDir = path.join(profile.layout.projectRoot, projectId);
  const indexDir = path.join(projectDir, "_site-index");
  await mkdir(path.join(indexDir, "catalog"), { recursive: true });
  const disabled = scheduleDisabled();
  const site = {
    schema_version: "1.0",
    domain: feedUrl ? "127.0.0.1" : "products.example.test",
    base_url: feedUrl ? new URL(feedUrl).origin : "https://products.example.test",
    platform: "woocommerce",
    currency: "USD",
    locale: "en-US",
    timezone: "UTC",
    markets: ["US"],
    brand: { name: "Synthetic v0.9.1 acceptance" },
    sitemaps: [],
    crawl: { adapter: "gmc_feed", feed_url: feedUrl ? [feedUrl] : [], sku_field: "id",
      rate_limit_ms: 0, max_pages: 20, max_removed_ratio: 0.1, auto_collect_products: false },
    categories: { mode: "feed" },
    workspace_folders: [],
    schedule: { daily: disabled, validate: disabled, weekly: disabled, readme: disabled,
      monthly: { ...disabled, day_of_month: 1 },
      options: { wake_to_run: false, run_if_missed: false, notify_on_failure: false, validate_after_sync: false } },
    ...(legacyGrouping ? { sku_grouping: { enabled: true,
      rule: { type: "regex", value: "^(.+)-([A-Z]+)$" } } } : {}),
  };
  await writeFile(path.join(indexDir, "site.json"), JSON.stringify(site, null, 2) + "\n", "utf8");
  await writeFile(path.join(indexDir, ".runner.json"), JSON.stringify({ device_id: deviceId,
    device_name: "Synthetic acceptance runner", claimed_at: "2026-12-01T00:00:00.000Z" }) + "\n", "utf8");
  if (skus.length) await writeFile(path.join(indexDir, "catalog", "skus.jsonl"),
    skus.map(skuRecord).map((row) => JSON.stringify(row)).join("\n") + "\n", "utf8");
  return { projectId, projectDir, indexDir,
    siteFile: path.join(indexDir, "site.json"),
    skuFile: path.join(indexDir, "catalog", "skus.jsonl") };
}

export async function registerSyntheticProject(page, profile, projectDir, itemId, noteIpc) {
  noteIpc({ operation: "settings.set/projects.addExisting", itemId, synthetic: true });
  const settings = await page.evaluate(async (root) => {
    await window.siteindex.settings.set({ projects_root: root, close_to_tray: false });
    return window.siteindex.settings.get();
  }, profile.layout.projectRoot);
  const runnerPath = path.join(projectDir, "_site-index", ".runner.json");
  const runner = JSON.parse(await readFile(runnerPath, "utf8"));
  runner.device_id = settings.device_id;
  await writeFile(runnerPath, JSON.stringify(runner) + "\n", "utf8");
  const project = await page.evaluate((projectPath) => window.siteindex.projects.addExisting(projectPath), projectDir);
  return { projectId: project.id, deviceId: settings.device_id };
}

export async function prepareV091SkuFixtures(page, profile, noteIpc) {
  const fixtures = [];
  for (const groupingCase of V091_SKU_GROUPING_CASES) {
    const fixture = await createSyntheticWorkspaceProject({
      profile,
      projectId: groupingCase.projectId,
      deviceId: "synthetic-device-pending",
      skus: groupingCase.skus,
    });
    const site = JSON.parse(await readFile(fixture.siteFile, "utf8"));
    const expectedLegacyGrouping = site.sku_grouping;
    const registration = await registerSyntheticProject(page, profile, fixture.projectDir, 88, noteIpc);
    fixture.projectId = registration.projectId;
    fixture.skuBytes = await readFile(fixture.skuFile);
    noteIpc({ operation: "projects.get", itemId: 88, phase: "legacy-rule-seed-readback", synthetic: true });
    fixture.legacyGrouping = await page.evaluate((id) => window.siteindex.projects.get(id), fixture.projectId)
      .then((project) => project.config.sku_grouping);
    if (JSON.stringify(fixture.legacyGrouping) !== JSON.stringify(expectedLegacyGrouping)) {
      throw assertion("Legacy advanced SKU grouping configuration changed during project registration");
    }
    fixtures.push({ ...fixture, ...groupingCase });
  }
  return fixtures;
}

export async function prepareV091LegacySkuFixture(page, profile, noteIpc) {
  const fixture = await createSyntheticWorkspaceProject({
    profile,
    projectId: "synthetic-v091-sku-legacy-sentinel",
    deviceId: "synthetic-device-pending",
    skus: ["SYN-LEGACY-PARENT-A", "SYN-LEGACY-PARENT-B"],
  });
  const site = JSON.parse(await readFile(fixture.siteFile, "utf8"));
  const expectedLegacyGrouping = site.sku_grouping;
  const registration = await registerSyntheticProject(page, profile, fixture.projectDir, 88, noteIpc);
  fixture.projectId = registration.projectId;
  fixture.skuBytes = await readFile(fixture.skuFile);
  fixture.siteBytes = await readFile(fixture.siteFile);
  noteIpc({ operation: "projects.get", itemId: 88, phase: "legacy-sentinel-seed-readback", synthetic: true });
  fixture.legacyGrouping = (await page.evaluate((id) => window.siteindex.projects.get(id), fixture.projectId))
    .config.sku_grouping;
  if (!isDeepStrictEqual(fixture.legacyGrouping, expectedLegacyGrouping)) {
    throw assertion("Legacy advanced SKU sentinel changed during project registration");
  }
  return { ...fixture, legacyGrouping: fixture.legacyGrouping };
}

export async function runJobViaIpc(page, request, itemId, noteIpc, { timeoutMs = 180_000 } = {}) {
  noteIpc({ operation: "jobs.run", itemId, job: request.job, ...(request.force ? { force: true } : {}) });
  return page.evaluate(async ({ request, timeoutMs }) => {
    const results = [];
    let runId = "";
    let resolveFinished;
    let timer;
    const unsubscribe = window.siteindex.jobs.onFinished((result) => {
      results.push(result);
      if (result.runId === runId) resolveFinished?.(result);
    });
    try {
      const started = await window.siteindex.jobs.run(request);
      runId = started.runId;
      const completed = results.find((result) => result.runId === runId);
      if (completed) return completed;
      return await new Promise((resolve, reject) => {
        resolveFinished = resolve;
        timer = setTimeout(() => reject(new Error("Packaged " + request.job + " did not finish")), timeoutMs);
        const raced = results.find((result) => result.runId === runId);
        if (raced) resolve(raced);
      });
    } finally {
      clearTimeout(timer);
      unsubscribe();
    }
  }, { request, timeoutMs });
}

export async function readHistoryViaIpc(page, projectId, itemId, noteIpc) {
  noteIpc({ operation: "jobs.history", itemId, job: "daily" });
  return page.evaluate((id) => window.siteindex.jobs.history(id, 100), projectId);
}

export async function verifySkuGroupingCasesViaIpc(page, fixtures, itemId, noteIpc) {
  const results = [];
  for (const fixture of fixtures) {
    const before = await readFile(fixture.skuFile);
    const actual = await previewSkuGroupingViaIpc(page, fixture.projectId, fixture.rule, itemId, noteIpc);
    const after = await readFile(fixture.skuFile);
    assertSkuPreviewMatches({ actual, expected: fixture.expected, before, after });
    noteIpc({ operation: "projects.get", itemId, phase: "simple-rule-readback", synthetic: true });
    const config = await page.evaluate((id) => window.siteindex.projects.get(id), fixture.projectId);
    if (!isDeepStrictEqual(config.config.sku_grouping, fixture.expectedGrouping)) {
      throw assertion("Saved simple SKU grouping rule did not match the selected settings");
    }
    results.push({ key: fixture.key, preview: actual });
  }
  return results;
}

export async function verifyDailyGuardAndForceViaIpc({ page, feed, projectId, projectDir, noteIpc }) {
  noteIpc({ operation: "projects.get", itemId: 87, phase: "synthetic-feed-readback" });
  const config = await page.evaluate((id) => window.siteindex.projects.get(id), projectId);
  if (config.config.crawl.feed_url?.[0] !== feed.feedUrl) {
    throw assertion("Daily fixture no longer points to the synthetic loopback Feed");
  }
  feed.setSkus([V091_DAILY_FIXTURE.allSkus[0]]);
  const before = await snapshotGuardOutputs(projectDir);
  const guardResult = await runJobViaIpc(page, { projectPath: projectDir, job: "daily",
    date: V091_DAILY_FIXTURE.guardDate }, 87, noteIpc);
  const guardHistory = await readHistoryViaIpc(page, projectId, 87, noteIpc);
  const guardLog = guardHistory.find((row) => row.run_id === V091_DAILY_FIXTURE.guardDate + "-daily");
  assertGuardAbort({ result: guardResult, runLog: guardLog,
    before, after: await snapshotGuardOutputs(projectDir) });

  const forceResult = await runJobViaIpc(page, { projectPath: projectDir, job: "daily", force: true,
    date: V091_DAILY_FIXTURE.forceDate }, 87, noteIpc);
  const forcedRows = await assertForcedDailyResult({ result: forceResult, projectDir });

  feed.setSkus(V091_DAILY_FIXTURE.allSkus);
  const restored = await runJobViaIpc(page, { projectPath: projectDir, job: "daily",
    date: V091_DAILY_FIXTURE.restoreDate }, 87, noteIpc);
  if (restored.status !== "ok" || restored.exitCode !== 0) {
    throw assertion("Normal daily sync did not restore the full synthetic Feed after force retry");
  }
  feed.setSkus([V091_DAILY_FIXTURE.allSkus[0]]);
  const beforeFinalGuard = await snapshotGuardOutputs(projectDir);
  const finalGuard = await runJobViaIpc(page, { projectPath: projectDir, job: "daily",
    date: V091_DAILY_FIXTURE.finalGuardDate }, 87, noteIpc);
  const finalHistory = await readHistoryViaIpc(page, projectId, 87, noteIpc);
  const finalLog = finalHistory.find((row) => row.run_id === V091_DAILY_FIXTURE.finalGuardDate + "-daily");
  assertGuardAbort({ result: finalGuard, runLog: finalLog,
    before: beforeFinalGuard, after: await snapshotGuardOutputs(projectDir) });

  return { guardExitCode: guardResult.exitCode, forceExitCode: forceResult.exitCode,
    forcedRows, finalGuardExitCode: finalGuard.exitCode };
}

export async function previewSkuGroupingViaIpc(page, projectId, rule, itemId, noteIpc) {
  noteIpc({ operation: "sku.previewGrouping", itemId, synthetic: true });
  return page.evaluate(({ id, groupingRule }) => window.siteindex.sku.previewGrouping(id, groupingRule),
    { id: projectId, groupingRule: rule });
}

export async function readJsonl(file) {
  const text = await readFile(file, "utf8");
  return text.trim() ? text.trim().split(/\r?\n/u).map((line) => JSON.parse(line)) : [];
}

export async function snapshotGuardOutputs(projectDir) {
  return Object.fromEntries(await Promise.all(V091_GUARD_OUTPUTS.map(async (relative) =>
    [relative, await readFile(path.join(projectDir, relative))])));
}

function assertion(message) {
  const error = new Error(message);
  error.acceptanceStatus = "assertion_failed";
  return error;
}

export function assertGuardAbort({ result, runLog, before, after }) {
  if (result?.status !== "failed" || result?.exitCode !== 3) {
    throw assertion("Daily guard refusal did not return failed with exit code 3");
  }
  if (runLog?.job !== "daily" || runLog?.status !== "failed" || runLog?.exit_code !== 3) {
    throw assertion("Daily history did not preserve the guard failure exit code 3");
  }
  for (const relative of V091_GUARD_OUTPUTS) {
    if (!Buffer.isBuffer(before?.[relative]) || !Buffer.isBuffer(after?.[relative])
      || !before[relative].equals(after[relative])) {
      throw assertion("Guard refusal changed protected output " + relative);
    }
  }
}

export async function assertForcedDailyResult({ result, projectDir }) {
  if (result?.status !== "ok" || result?.exitCode !== 0) {
    throw assertion("Confirmed forced daily retry did not complete successfully");
  }
  const rows = await readJsonl(path.join(projectDir, V091_GUARD_OUTPUTS[0]));
  const active = rows.filter((row) => row.status === "active");
  const removed = rows.filter((row) => row.status === "removed");
  if (active.length !== 1 || removed.length !== V091_DAILY_FIXTURE.allSkus.length - 1) {
    throw assertion("Forced daily retry did not keep the feed SKU and remove the missing synthetic SKUs");
  }
  return { active: active.length, removed: removed.length };
}

export function assertSkuPreviewMatches({ actual, expected, before, after }) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw assertion("Real SKU preview did not match the synthetic grouping expectation");
  }
  for (const group of [...(actual.samples ?? []), ...(actual.collisions ?? [])]) {
    if (group.children?.includes(group.parent)) throw assertion("SKU preview included its parent as its own child");
  }
  if (!Buffer.isBuffer(before) || !Buffer.isBuffer(after) || !before.equals(after)) {
    throw assertion("SKU preview changed the source SKU ledger");
  }
}
