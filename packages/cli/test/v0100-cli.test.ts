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

    expect(await main([
      "todo", "update", "demo", "seo:title_missing:/demo", "--defer-until", "2026-12-20", "--defer-reason", "等待完整复核", "--json",
    ], io)).toBe(EXIT.OK);
    expect(mockTodos.update).toHaveBeenLastCalledWith("demo", {
      dedupe_key: "seo:title_missing:/demo", deferred_until: "2026-12-20", defer_reason: "等待完整复核",
    });

    expect(await main(["todo", "update", "demo", "seo:title_missing:/demo", "--clear-deferral", "--json"], io)).toBe(EXIT.OK);
    expect(mockTodos.update).toHaveBeenLastCalledWith("demo", {
      dedupe_key: "seo:title_missing:/demo", deferred_until: null,
    });
    expect(await main([
      "todo", "update", "demo", "seo:title_missing:/demo", "--defer-until", "2026-02-30", "--defer-reason", "无效日期", "--json",
    ], io)).toBe(EXIT.BAD_ARGS);
    expect(await main([
      "todo", "update", "demo", "seo:title_missing:/demo", "--status", "done", "--clear-deferral", "--json",
    ], io)).toBe(EXIT.BAD_ARGS);

    expect(await main(["todo", "history", "demo", "seo:title_missing:/demo", "--json"], io)).toBe(EXIT.OK);
    expect(mockTodos.history).toHaveBeenCalledWith("demo", "seo:title_missing:/demo");
  });

  it("dispatches todo brief with the existing project selector and JSON envelope", async () => {
    const out: string[] = [];
    const todosList = vi.fn(async () => ({ items: [], scan: { status: "partial" as const, evaluated_at: "2026-12-04T08:00:00.000Z" } }));
    const listRules = vi.fn(async () => []);
    const overviewGet = vi.fn(async () => ({
      kpis: [{ key: "products", label: "产品", value: "0" }], attention: [],
      readme: { overview: "", focus: "" }, agent_instruction: "", changelog: [],
      analytics: { ga4: { state: "missing" as const }, gsc: { state: "missing" as const } },
    }));
    const io: CliIO = {
      out: (text) => out.push(text), err: vi.fn(),
      cwd: os.tmpdir(), env: { APPDATA: os.tmpdir() },
      service: {
        todos: { list: todosList, listRules },
        overview: { get: overviewGet },
      } as unknown as NonNullable<CliIO["service"]>,
    };

    expect(await main(["todo", "brief", "demo", "--period", "weekly", "--json"], io)).toBe(EXIT.OK);
    expect(todosList).toHaveBeenCalledWith("demo");
    expect(listRules).toHaveBeenCalledWith("demo");
    expect(overviewGet).toHaveBeenCalledWith("demo");
    const response = JSON.parse(out[0]!) as { ok: boolean; exit_code: number; data: { period: string; scan: { status: string }; overview: { analytics: { ga4: { state: string } } } } };
    expect(response).toMatchObject({
      ok: true,
      exit_code: EXIT.OK,
      data: { period: "weekly", scan: { status: "partial" }, overview: { analytics: { ga4: { state: "missing" } } } },
    });

    expect(await main(["todo", "brief", "demo", "--period", "monthly", "--json"], io)).toBe(EXIT.BAD_ARGS);
    out.length = 0;
    listRules.mockRejectedValueOnce(new Error("private rule path"));
    overviewGet.mockRejectedValueOnce(new Error("private analytics path"));
    expect(await main(["todo", "brief", "demo", "--period", "daily", "--json"], io)).toBe(EXIT.OK);
    const fallback = JSON.parse(out[0]!) as { data: { scan: { limitations: string[] }; overview: { state: string } } };
    expect(fallback.data.overview.state).toBe("unavailable");
    expect(fallback.data.scan.limitations).toContain("规则板块映射不可用；未映射的规则归入 unknown。");
    expect(out[0]).not.toContain("private analytics path");
    expect(out[0]).not.toContain("private rule path");
  });

  it("documents the todo brief command in CLI help", async () => {
    const out: string[] = [];
    const io: CliIO = { out: (text) => out.push(text), err: vi.fn() };
    expect(await main(["--help", "--json"], io)).toBe(EXIT.OK);
    const response = JSON.parse(out[0]!) as { data: string };
    expect(response.data).toContain("todo brief <project> --period daily|weekly --json");
    expect(response.data).toContain("--clear-deferral");
  });
});
