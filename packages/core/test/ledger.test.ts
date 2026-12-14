import { access, cp, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CSV_HEADERS, PATHS } from "@siteindex/shared";
import { deleteLedger, readCsv, readJsonl, upsertLedger } from "../src";
import { repairProjectFile, validateProjectFiles } from "../src/validate";

const FIXTURE_PROJECT = path.resolve(process.cwd(), "fixtures/expected/project");
const TEMP_DIRS: string[] = [];

async function makeProject(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-ledger-"));
  TEMP_DIRS.push(root);
  const projectPath = path.join(root, "project");
  await cp(FIXTURE_PROJECT, projectPath, { recursive: true });
  return projectPath;
}

afterEach(async () => {
  await Promise.all(TEMP_DIRS.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe("core ledger mutations", () => {
  it.each(["legacy", "workspace"])("rejects invalid keyword batches before writing in %s layout without leaking values", async (layout) => {
    const projectPath = await makeProject();
    if (layout === "workspace") await rename(path.join(projectPath, "index"), path.join(projectPath, "_site-index"));
    const filePath = path.join(projectPath, layout === "workspace" ? "_site-index/content/keywords.jsonl" : PATHS.keywords);
    const original = await readFile(filePath);
    const valid = {
      keyword: "private-keyword-canary", target_url: "https://private.example/canary", role: "secondary",
      intent: "commercial", cluster: "synthetic", status: "planned", updated_at: "2026-10-22",
    };
    for (const invalid of [
      { keyword: valid.keyword, target_url: valid.target_url },
      { ...valid, intent: "private-intent-canary" },
      { ...valid, status: "private-status-canary" },
      { ...valid, role: "private-role-canary" },
      { ...valid, updated_at: "private-date-canary" },
    ]) {
      const result = upsertLedger(projectPath, "keywords", [
        { keyword: "cardinal feeder", note: "must not commit" }, invalid,
      ]);
      await expect(result).rejects.toMatchObject({ code: "CONFIG_INVALID" });
      await expect(result).rejects.toThrow(/role|cluster|intent|status|updated_at/u);
      await result.catch((error: Error) => {
        expect(error.message).not.toMatch(/private-|must not commit/u);
      });
      expect(await readFile(filePath)).toEqual(original);
    }
  }, 15_000);

  it("normalizes keyword and domain keys, merges only supplied fields and fills site-local dates", async () => {
    const projectPath = await makeProject();
    const now = new Date("2026-10-22T01:00:00.000Z");
    const keywords = await upsertLedger(projectPath, "keywords", [
      { keyword: "  CARDINAL FEEDER ", note: "updated" },
      {
        keyword: " New Bird Feeder ", target_url: null, role: "secondary", intent: "commercial",
        cluster: "backyard birds", status: "planned",
      },
    ], { now });
    expect(keywords).toEqual({ added: 1, updated: 1, deleted: 0, total: 3 });
    const keywordRows = await readJsonl(path.join(projectPath, PATHS.keywords));
    expect(keywordRows.find((row) => row.keyword === "cardinal feeder")).toMatchObject({
      note: "updated", role: "secondary", updated_at: "2026-10-21",
    });
    expect(keywordRows.find((row) => row.keyword === "new bird feeder")).toMatchObject({ updated_at: "2026-10-21" });

    const outreach = await upsertLedger(projectPath, "outreach", [
      { domain: " WWW.BackyardBirdingBlog.com ", status: "contacted" },
      { domain: "www.newbirdingblog.com", status: "pushed" },
    ], { now });
    expect(outreach).toMatchObject({ added: 1, updated: 1 });
    const outreachRows = await readJsonl(path.join(projectPath, PATHS.outreach));
    expect(outreachRows.find((row) => row.domain === "backyardbirdingblog.com")).toMatchObject({
      status: "contacted", added_at: "2026-10-21",
    });
    expect(outreachRows.find((row) => row.domain === "newbirdingblog.com")).toMatchObject({ added_at: "2026-10-21" });

    await expect(deleteLedger(projectPath, "outreach", ["newbirdingblog.com", "missing.example"], { now }))
      .resolves.toEqual({ added: 0, updated: 0, deleted: 1, total: outreachRows.length - 1 });

    const campaign = await upsertLedger(projectPath, "edm_campaigns", [{
      campaign_id: "2026-10-23-test-campaign", date: "2026-10-23", theme: "Test campaign",
      status: "draft", handles: ["feeder-0"],
    }], { now });
    expect(campaign.added).toBe(1);
    expect(await deleteLedger(projectPath, "edm_campaigns", ["2026-10-23-test-campaign"], { now }))
      .toMatchObject({ deleted: 1, total: 1 });
  }, 15_000);

  it("writes CSV ledgers in canonical columns, joins list values and supports composite keys", async () => {
    const projectPath = await makeProject();
    const now = new Date("2026-10-22T01:00:00.000Z");
    const result = await upsertLedger(projectPath, "sku_tags", [
      { sku: "KYBF002", tags: ["holiday", "fall"], email_blurb: "Seasonal pick", discount_tier: 25 },
      { sku: "NEW-SKU", tags: ["new", "spring"], priority: 2 },
    ], { now });
    expect(result).toMatchObject({ added: 1, updated: 1 });
    const filePath = path.join(projectPath, PATHS.skuTags);
    const csv = await readFile(filePath, "utf8");
    expect(csv.split("\n", 1)[0]).toBe("sku,tags,priority,exclude_edm,email_blurb,season,note,updated_at,discount_tier");
    const validation = await validateProjectFiles(projectPath, { writeReport: false });
    expect(validation.files.find((check) => check.path === PATHS.skuTags)?.status).toBe("ok");
    expect((await readCsv(filePath)).find((row) => row.sku === "KYBF002")).toMatchObject({
      tags: "holiday;fall", email_blurb: "Seasonal pick", updated_at: "2026-10-21", discount_tier: "25",
    });
    expect((await readCsv(filePath)).find((row) => row.sku === "KYBF008")?.note).toBe("clearance stock");
    await upsertLedger(projectPath, "sku_tags", [{ sku: "KYBF002", email_blurb: "Revised blurb" }], { now });
    await repairProjectFile(projectPath, PATHS.skuTags, "autofix", { runJob: async () => ({ status: "ok", summary: "ok" }) });
    expect((await readCsv(filePath)).find((row) => row.sku === "KYBF002"))
      .toMatchObject({ email_blurb: "Revised blurb", discount_tier: "25" });
    expect((await readCsv(filePath)).find((row) => row.sku === "KYBF008")?.note).toBe("clearance stock");
    expect((await readFile(filePath, "utf8")).split("\n", 1)[0]).toContain(",discount_tier");

    const media = await upsertLedger(projectPath, "sku_media", [
      { sku: "NEW-SKU", image_role: "main", image_url: "https://cdn.example/new.jpg", source: "cdn", alt_text: "Product" },
    ], { now });
    expect(media.added).toBe(1);
    await expect(deleteLedger(projectPath, "sku_media", [["NEW-SKU", "main"]], { now }))
      .resolves.toMatchObject({ deleted: 1, total: expect.any(Number) });
  }, 15_000);

  it("migrates the exact legacy media header and protects unrecognized media columns", async () => {
    const projectPath = await makeProject();
    const filePath = path.join(projectPath, PATHS.skuMedia);
    const legacy = "sku,image_role,image_url,alt_text,source,updated_at\n"
      + "DEMO-KEEP,main,https://example.test/keep.jpg,Keep,cdn,2026-10-22\n";
    await writeFile(filePath, legacy, "utf8");

    await expect(upsertLedger(projectPath, "sku_media", [
      { sku: "DEMO-NEW", image_role: "main", image_url: "https://example.test/new.jpg", source: "cdn" },
    ])).resolves.toMatchObject({ added: 1, total: 2 });
    expect((await readFile(filePath, "utf8")).split("\n", 1)[0]).toBe(CSV_HEADERS.skuMediaV3.join(","));
    expect((await readCsv(filePath)).find((row) => row.sku === "DEMO-KEEP")).toMatchObject({
      image_url: "https://example.test/keep.jpg", source: "cdn",
    });

    const unknown = "sku,image_role,image_url,alt_text,source,updated_at,custom_column\n"
      + "DEMO-KEEP,main,https://example.test/keep.jpg,Keep,cdn,2026-10-22,preserve-me\n";
    await writeFile(filePath, unknown, "utf8");
    await expect(upsertLedger(projectPath, "sku_media", [
      { sku: "DEMO-NEW", image_role: "main", image_url: "https://example.test/new.jpg", source: "cdn" },
    ])).rejects.toMatchObject({ code: "CONFIG_INVALID", message: expect.stringContaining("表头无法识别") });
    expect(await readFile(filePath, "utf8")).toBe(unknown);
  }, 15_000);

  it("refuses to rewrite an unrecognized sku_tags header", async () => {
    const projectPath = await makeProject();
    const filePath = path.join(projectPath, PATHS.skuTags);
    const original = "sku,tags,priority,exclude_edm,email_blurb,season,note,updated_at,private_column\nDEMO-KEEP,tag,,,,,,,keep-me\n";
    await writeFile(filePath, original, "utf8");

    await expect(upsertLedger(projectPath, "sku_tags", [{ sku: "DEMO-NEW", discount_tier: 15 }]))
      .rejects.toMatchObject({ code: "CONFIG_INVALID" });
    await expect(repairProjectFile(projectPath, PATHS.skuTags, "autofix", { runJob: async () => ({ status: "ok", summary: "ok" }) }))
      .rejects.toThrow("CSV 表头无法识别");
    expect(await readFile(filePath, "utf8")).toBe(original);
  }, 15_000);

  it("requires complete primary keys and rejects malformed composite delete keys", async () => {
    const projectPath = await makeProject();
    await expect(upsertLedger(projectPath, "keywords", [{ keyword: "  " }]))
      .rejects.toMatchObject({ code: "CONFIG_INVALID", message: expect.stringContaining("主键") });
    await expect(deleteLedger(projectPath, "sku_media", ["KYBF000-G"]))
      .rejects.toMatchObject({ code: "CONFIG_INVALID", message: expect.stringContaining("删除键") });
  }, 15_000);

  it("writes workspace ledgers under _site-index without creating legacy index paths", async () => {
    const projectPath = await makeProject();
    await rename(path.join(projectPath, "index"), path.join(projectPath, "_site-index"));

    const now = new Date("2026-10-22T01:00:00.000Z");
    await expect(upsertLedger(projectPath, "keywords", [{
      keyword: " workspace keyword ", target_url: null, role: "secondary", intent: "commercial", cluster: "synthetic", status: "planned",
      observation: { clicks: 3 },
    }], { now })).resolves.toMatchObject({ added: 1, total: expect.any(Number) });

    const workspaceKeywords = path.join(projectPath, "_site-index/content/keywords.jsonl");
    expect(await readJsonl(workspaceKeywords)).toContainEqual(expect.objectContaining({
      keyword: "workspace keyword", updated_at: "2026-10-21", observation: { clicks: 3 },
    }));
    const report = await validateProjectFiles(projectPath, { selectedPath: "_site-index/content/keywords.jsonl", writeReport: false });
    expect(report.summary.error).toBe(0);
    await expect(deleteLedger(projectPath, "keywords", ["workspace keyword"], { now }))
      .resolves.toMatchObject({ deleted: 1 });
    await expect(readJsonl(workspaceKeywords)).resolves.not.toContainEqual(expect.objectContaining({ keyword: "workspace keyword" }));
    await expect(access(path.join(projectPath, "index"))).rejects.toMatchObject({ code: "ENOENT" });
  }, 15_000);
});
