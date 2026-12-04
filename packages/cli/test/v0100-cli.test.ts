import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EXIT, PATHS, type TodoManualState } from "@siteindex/shared";
import { main, type CliIO } from "../src/index";

const tempDirs: string[] = [];

async function makeProject(): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), "siteindex-cli-v0100-"));
  tempDirs.push(dir);
  await mkdir(path.join(dir, "index", "logs"), { recursive: true });
  await mkdir(path.join(dir, "index", "inventory", "events"), { recursive: true });
  await mkdir(path.join(dir, "index", "seo"), { recursive: true });
  await writeFile(
    path.join(dir, PATHS.site),
    JSON.stringify({
      schema_version: "1.0.0",
      domain: "cli.example.test",
      base_url: "https://cli.example.test",
      platform: "shopify",
      currency: "USD",
      locale: "en-US",
      timezone: "UTC",
      brand: { name: "CLI Demo" },
      sitemaps: [],
      crawl: { adapter: "gmc_feed", feed_url: "https://cli.example.test/feed.xml", rate_limit_ms: 200 },
      categories: { mode: "feed" },
      workspace_folders: [],
      schedule: {
        daily: { enabled: false, time: "08:00" },
        validate: { enabled: false, time: "08:30" },
        weekly: { enabled: false, day: "mon", time: "09:00" },
        readme: { enabled: false, day: "mon", time: "09:30" },
        monthly: { enabled: false, day: 1, time: "10:00" },
      },
    }, null, 2) + "\n",
    "utf8",
  );
  await writeFile(
    path.join(dir, PATHS.runs),
    JSON.stringify({
      run_id: "r1",
      job: "daily",
      trigger: "manual",
      started_at: "2026-12-03T08:00:00.000Z",
      finished_at: "2026-12-03T08:01:00.000Z",
      status: "ok",
      duration_ms: 60000,
      summary: "ok",
      counts: {},
    }) + "\n",
    "utf8",
  );
  return dir;
}

afterEach(async () => {
  while (tempDirs.length) {
    await rm(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("v0.10.0 CLI commands (agent log, changes, todo)", () => {
  it("runs agent log and rejects escaping output paths", async () => {
    const project = await makeProject();
    const out: string[] = [];
    const err: string[] = [];
    const io: CliIO = { out: (t) => out.push(t), err: (t) => err.push(t), cwd: project };

    const okCode = await main([
      "agent", "log", project,
      "--agent", "claude-code",
      "--task", "完成周报",
      "--output", "_outputs/weekly/report.md",
      "--json",
    ], io);
    expect(okCode).toBe(EXIT.OK);
    const parsed = JSON.parse(out[0]!) as { ok: boolean; data: { agent: string; outputs: string[] } };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.agent).toBe("claude-code");
    expect(parsed.data.outputs).toEqual(["_outputs/weekly/report.md"]);

    const badCode = await main([
      "agent", "log", project,
      "--agent", "claude-code",
      "--task", "越界路径",
      "--output", "../escape.md",
      "--json",
    ], io);
    expect(badCode).toBe(EXIT.BAD_ARGS);
  });

  it("runs changes --since <runId> and returns JSON payload", async () => {
    const project = await makeProject();
    const out: string[] = [];
    const io: CliIO = { out: (t) => out.push(t), err: vi.fn(), cwd: project };
    const code = await main(["changes", project, "--since", "r1", "--json"], io);
    expect(code).toBe(EXIT.OK);
    const payload = JSON.parse(out[0]!) as { ok: boolean; data: { since_run_id: string } };
    expect(payload.ok).toBe(true);
    expect(payload.data.since_run_id).toBe("r1");
  });

  it("dispatches todo list, update, and history", async () => {
    const updatedState: TodoManualState = {
      dedupe_key: "seo:title_missing:/demo",
      status: "done",
      note: "已修复",
      updated_at: "2026-12-04T09:00:00.000Z",
    };
    const mockTodos = {
      list: vi.fn(async () => ({
        items: [{ finding: { dedupe_key: "seo:title_missing:/demo" }, state: { dedupe_key: "seo:title_missing:/demo", status: "open" } }],
        scan: { status: "complete" as const, evaluated_at: "2026-12-04T08:00:00.000Z" },
      })),
      update: vi.fn(async () => updatedState),
      history: vi.fn(async () => [{ at: "2026-12-04T09:00:00.000Z", event: "manual_update", status: "done" }]),
    };
    const out: string[] = [];
    const io: CliIO = {
      out: (t) => out.push(t),
      err: vi.fn(),
      service: { todos: mockTodos } as unknown as NonNullable<CliIO["service"]>,
    };

    expect(await main(["todo", "list", "demo", "--status", "open", "--json"], io)).toBe(EXIT.OK);
    expect(mockTodos.list).toHaveBeenCalledWith("demo");

    expect(await main(["todo", "update", "demo", "seo:title_missing:/demo", "--status", "done", "--note", "已修复", "--json"], io)).toBe(EXIT.OK);
    expect(mockTodos.update).toHaveBeenCalledWith("demo", {
      dedupe_key: "seo:title_missing:/demo",
      status: "done",
      note: "已修复",
    });

    expect(await main(["todo", "history", "demo", "seo:title_missing:/demo", "--json"], io)).toBe(EXIT.OK);
    expect(mockTodos.history).toHaveBeenCalledWith("demo", "seo:title_missing:/demo");
  });
});
