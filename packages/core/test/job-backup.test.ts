import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { backupJobOutputs } from "../src/io/job-backup";

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    await rm(dir, { recursive: true, force: true });
  }
});

describe("backupJobOutputs", () => {
  it("keeps strictly 1 latest healthy backup per job and overwrites on subsequent runs", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "siteindex-backup-"));
    tempDirs.push(root);
    await mkdir(path.join(root, "index", "inventory"), { recursive: true });

    // First run: no files exist yet -> no backup created.
    const first = await backupJobOutputs(root, "daily", ["index/inventory/latest.json"]);
    expect(first.backedUpFiles).toEqual([]);

    // Second run: file exists -> backed up to index/_backup/daily/.
    const targetFile = path.join(root, "index", "inventory", "latest.json");
    await writeFile(targetFile, '{"version":1}\n', "utf8");
    const second = await backupJobOutputs(root, "daily", ["index/inventory/latest.json"]);
    expect(second.backedUpFiles).toEqual(["index/inventory/latest.json"]);
    const backupFile = path.join(second.backupDir, "index", "inventory", "latest.json");
    expect(await readFile(backupFile, "utf8")).toBe('{"version":1}\n');

    // Third run: overwrites previous backup with v2 (single-slot, no bloat).
    await writeFile(targetFile, '{"version":2}\n', "utf8");
    const third = await backupJobOutputs(root, "daily", ["index/inventory/latest.json"]);
    expect(third.backedUpFiles).toEqual(["index/inventory/latest.json"]);
    expect(await readFile(backupFile, "utf8")).toBe('{"version":2}\n');

    const manifest = JSON.parse(await readFile(path.join(third.backupDir, "manifest.json"), "utf8")) as {
      job: string;
      files: string[];
    };
    expect(manifest.job).toBe("daily");
    expect(manifest.files).toEqual(["index/inventory/latest.json"]);
  });
});
