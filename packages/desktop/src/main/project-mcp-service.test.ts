import { EventEmitter } from "node:events";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectId } from "@siteindex/shared";
import {
  createProjectMcpService,
  resolveStdioSpawnCommand,
  type ProjectMcpFetcher,
  type ProjectMcpSpawnedProcess,
  type ProjectMcpSpawner,
} from "./project-mcp-service.js";
import type { SafeStorageAdapter } from "./wordpress-credential-vault.js";

const temporaryDirectories: string[] = [];

async function createTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), prefix));
  temporaryDirectories.push(dir);
  return dir;
}

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

function createFakeSafeStorage(available = true): SafeStorageAdapter {
  const xorKey = 0x5a;
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (plainText: string) => {
      if (!available) throw new Error("encryption unavailable");
      const raw = Buffer.from(plainText, "utf8");
      return Buffer.from(raw.map((byte) => byte ^ xorKey));
    },
    decryptStringAsync: async (encrypted: Buffer) => {
      if (!available) throw new Error("encryption unavailable");
      const raw = Buffer.from(encrypted.map((byte) => byte ^ xorKey));
      return { result: raw.toString("utf8"), shouldReEncrypt: false };
    },
  };
}

class FakeChildProcess extends EventEmitter implements ProjectMcpSpawnedProcess {
  pid = 42420;
  exitCode: number | null = null;
  killed = false;
  stdin = new PassThrough();
  stdout = new PassThrough();
  stderr = new PassThrough();

  kill(): boolean {
    if (this.killed) return false;
    this.killed = true;
    this.exitCode = 0;
    this.emit("close", 0, null);
    return true;
  }
}

describe("project-mcp-service", () => {
  it("encrypts MCP configs per project on disk, redacts list targets/keys, and never leaks secret values", async () => {
    const vaultDir = await createTempDir("siteindex-project-mcp-vault-");
    const canaryEnvSecret = "canary-stdio-env-secret-value";
    const canaryArgSecret = "canary-stdio-arg-secret-value";
    const canaryHeaderSecret = "canary-http-header-secret-value";
    const canaryQuerySecret = "canary-http-query-secret-value";
    const canaryBasicPass = "canary-basic-url-pass";

    const service = createProjectMcpService({
      platform: "win32",
      homeDirectory: vaultDir,
      directoryOverride: vaultDir,
      safeStorage: createFakeSafeStorage(true),
      now: () => new Date("2026-12-28T03:00:00.000Z"),
    });

    const summaries = await service.upsertJson(
      "demo-project" as ProjectId,
      JSON.stringify({
        mcpServers: {
          "zeta-http": {
            url: `https://user:${canaryBasicPass}@mcp.example.test/v1/mcp?api_key=${canaryQuerySecret}&view=summary`,
            headers: {
              Authorization: `Bearer ${canaryHeaderSecret}`,
              "X-Custom-Client": "siteindex",
            },
          },
          "alpha-stdio": {
            command: "npx",
            args: ["-y", "@example/mcp-tool", `--token=${canaryArgSecret}`, "--api-key", "second-canary-arg"],
            env: {
              SERVICE_API_TOKEN: canaryEnvSecret,
              PUBLIC_MODE: "readonly",
            },
          },
        },
      }),
    );

    expect(summaries.map((row) => row.name)).toEqual(["alpha-stdio", "zeta-http"]);
    expect(summaries[0]).toEqual({
      name: "alpha-stdio",
      transport: "stdio",
      target: "npx -y @example/mcp-tool --token=[redacted] --api-key [redacted]",
      env_keys: ["PUBLIC_MODE", "SERVICE_API_TOKEN"],
      header_keys: [],
      updated_at: "2026-12-28T03:00:00.000Z",
      last_test: null,
    });
    expect(summaries[1]).toEqual({
      name: "zeta-http",
      transport: "http",
      target: "https://mcp.example.test/v1/mcp?api_key=[redacted]&view=summary",
      env_keys: [],
      header_keys: ["Authorization", "X-Custom-Client"],
      updated_at: "2026-12-28T03:00:00.000Z",
      last_test: null,
    });

    const serializedSummary = JSON.stringify(summaries);
    for (const secret of [
      canaryEnvSecret,
      canaryArgSecret,
      "second-canary-arg",
      canaryHeaderSecret,
      canaryQuerySecret,
      canaryBasicPass,
    ]) {
      expect(serializedSummary).not.toContain(secret);
    }

    const vaultFiles = await readdir(vaultDir);
    expect(vaultFiles).toHaveLength(1);
    const vaultPath = path.join(vaultDir, vaultFiles[0]!);
    const vaultStat = await stat(vaultPath);
    expect(vaultStat.isFile()).toBe(true);
    const diskText = await readFile(vaultPath, "utf8");
    expect(JSON.parse(diskText)).toMatchObject({
      version: 1,
      ciphertext: expect.any(String),
    });
    for (const secret of [canaryEnvSecret, canaryArgSecret, canaryHeaderSecret, canaryQuerySecret, canaryBasicPass]) {
      expect(diskText).not.toContain(secret);
    }

    // Isolated by projectId
    await expect(service.list("other-project" as ProjectId)).resolves.toEqual([]);
  });

  it("supports unwrapped JSON, getJson round-trip, atomic rename via previousName, and remove", async () => {
    const vaultDir = await createTempDir("siteindex-project-mcp-edit-");
    const service = createProjectMcpService({
      platform: "win32",
      homeDirectory: vaultDir,
      directoryOverride: vaultDir,
      safeStorage: createFakeSafeStorage(true),
    });

    await service.upsertJson(
      "demo" as ProjectId,
      JSON.stringify({
        "legacy-sse": {
          type: "sse",
          url: "https://sse.example.test/events",
          headers: { "X-Team": "ops" },
        },
      }),
    );

    const editableJson = await service.getJson("demo" as ProjectId, "legacy-sse");
    expect(JSON.parse(editableJson)).toEqual({
      mcpServers: {
        "legacy-sse": {
          type: "sse",
          url: "https://sse.example.test/events",
          headers: { "X-Team": "ops" },
        },
      },
    });

    const afterRename = await service.upsertJson(
      "demo" as ProjectId,
      JSON.stringify({
        mcpServers: {
          "renamed-sse": {
            type: "sse",
            url: "https://sse.example.test/v2/events",
            headers: { "X-Team": "ops" },
          },
        },
      }),
      { previousName: "legacy-sse" },
    );

    expect(afterRename.map((item) => item.name)).toEqual(["renamed-sse"]);
    await expect(service.getJson("demo" as ProjectId, "legacy-sse")).rejects.toMatchObject({
      code: "CONFIG_INVALID",
    });

    await expect(
      service.upsertJson(
        "demo" as ProjectId,
        JSON.stringify({
          mcpServers: {
            one: { command: "node", args: ["a.js"] },
            two: { command: "node", args: ["b.js"] },
          },
        }),
        { previousName: "renamed-sse" },
      ),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: expect.stringContaining("只能包含一条"),
    });

    const afterRemove = await service.remove("demo" as ProjectId, "renamed-sse");
    expect(afterRemove).toEqual([]);
    await expect(readdir(vaultDir)).resolves.toEqual([]);
  });

  it("rejects malformed MCP JSON configurations with CONFIG_INVALID", async () => {
    const vaultDir = await createTempDir("siteindex-project-mcp-invalid-");
    const service = createProjectMcpService({
      platform: "win32",
      homeDirectory: vaultDir,
      directoryOverride: vaultDir,
      safeStorage: createFakeSafeStorage(true),
    });

    const invalidPayloads = [
      "{not-json",
      "{}",
      '{"mcpServers":{}}',
      '{"command":"npx","args":["-y","pkg"]}',
      '{"mcpServers":{"bad/name":{"command":"npx"}}}',
      `{"mcpServers":{"${"a".repeat(65)}":{"command":"npx"}}}`,
      '{"mcpServers":{"empty-cmd":{"command":"   "}}}',
      '{"mcpServers":{"bad-args":{"command":"npx","args":[123]}}}',
      '{"mcpServers":{"bad-env":{"command":"npx","env":{"NUM":123}}}}',
      '{"mcpServers":{"ftp-url":{"url":"ftp://files.example.test/mcp"}}}',
      '{"mcpServers":{"both":{"command":"npx","url":"https://mcp.example.test/mcp"}}}',
      '{"mcpServers":{"bad-headers":{"url":"https://mcp.example.test/mcp","headers":{"Bad Header":"val"}}}}',
    ];

    for (const payload of invalidPayloads) {
      await expect(service.upsertJson("demo" as ProjectId, payload)).rejects.toMatchObject({
        code: "CONFIG_INVALID",
      });
    }
  });

  it("tests Streamable HTTP MCP servers returning application/json and persists last_test", async () => {
    const vaultDir = await createTempDir("siteindex-project-mcp-http-json-");
    const calls: Array<{ url: string; method: string; body: unknown; headers: Headers }> = [];
    const fetcher: ProjectMcpFetcher = async (input, init) => {
      const headers = new Headers(init?.headers);
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : null;
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        body: parsedBody,
        headers,
      });

      if (parsedBody?.method === "initialize") {
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            result: {
              protocolVersion: "2025-03-26",
              capabilities: { tools: {} },
              serverInfo: { name: "SyntheticHttpMcp", version: "2.3.1" },
            },
          }),
          {
            status: 200,
            headers: {
              "Content-Type": "application/json",
              "Mcp-Session-Id": "session-xyz",
            },
          },
        );
      }
      if (parsedBody?.method === "notifications/initialized") {
        return new Response(null, { status: 202 });
      }
      if (parsedBody?.method === "tools/list") {
        expect(headers.get("mcp-session-id")).toBe("session-xyz");
        return new Response(
          JSON.stringify({
            jsonrpc: "2.0",
            id: 2,
            result: {
              tools: [{ name: "search_docs" }, { name: "read_item" }, { name: "list_tags" }],
            },
          }),
          {
            status: 200,
            headers: { "Content-Type": "application/json" },
          },
        );
      }
      return new Response("Not Found", { status: 404 });
    };

    const service = createProjectMcpService({
      platform: "win32",
      homeDirectory: vaultDir,
      directoryOverride: vaultDir,
      safeStorage: createFakeSafeStorage(true),
      fetcher,
      now: () => new Date("2026-12-28T04:00:00.000Z"),
    });

    await service.upsertJson(
      "demo" as ProjectId,
      JSON.stringify({
        mcpServers: {
          "docs-http": {
            url: "https://mcp.example.test/mcp",
            headers: { Authorization: "Bearer synthetic-http-secret" },
          },
        },
      }),
    );

    const testResult = await service.test("demo" as ProjectId, "docs-http");
    expect(testResult).toMatchObject({
      name: "docs-http",
      transport: "http",
      ok: true,
      tested_at: "2026-12-28T04:00:00.000Z",
      server_name: "SyntheticHttpMcp",
      server_version: "2.3.1",
      tool_count: 3,
      latency_ms: expect.any(Number),
    });
    expect(calls[0]?.headers.get("accept")).toContain("application/json");
    expect(calls[0]?.headers.get("accept")).toContain("text/event-stream");
    expect(calls[0]?.headers.get("authorization")).toBe("Bearer synthetic-http-secret");
    expect(calls[0]?.body).toMatchObject({
      jsonrpc: "2.0",
      method: "initialize",
      params: {
        protocolVersion: "2025-03-26",
        clientInfo: { name: "SiteIndex", version: "1.10.0" },
      },
    });

    const listAfterTest = await service.list("demo" as ProjectId);
    expect(listAfterTest[0]?.last_test).toMatchObject({
      ok: true,
      server_name: "SyntheticHttpMcp",
      tool_count: 3,
    });
  });

  it("supports Streamable HTTP text/event-stream responses and Legacy SSE event:endpoint fallback on 405", async () => {
    const vaultDir = await createTempDir("siteindex-project-mcp-sse-");
    const encoder = new TextEncoder();
    let sseStreamController: ReadableStreamDefaultController<Uint8Array> | null = null;

    const fetcher: ProjectMcpFetcher = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const body = init?.body ? JSON.parse(String(init.body)) : null;

      if (url === "https://stream.example.test/mcp" && method === "POST") {
        if (body?.method === "initialize") {
          const sseText =
            'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"StreamSseMcp","version":"1.0.0"}}}\n\n';
          return new Response(sseText, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        if (body?.method === "tools/list") {
          const sseText =
            'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"ping"}]}}\n\n';
          return new Response(sseText, {
            status: 200,
            headers: { "Content-Type": "text/event-stream" },
          });
        }
        return new Response(null, { status: 202 });
      }

      // Legacy SSE server: POST /legacy returns 405, GET /legacy opens SSE stream with event: endpoint
      if (url === "https://legacy.example.test/mcp" && method === "POST") {
        return new Response("Method Not Allowed", { status: 405 });
      }
      if (url === "https://legacy.example.test/mcp" && method === "GET") {
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            sseStreamController = controller;
            controller.enqueue(encoder.encode("event: endpoint\ndata: /messages?session=s1\n\n"));
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "Content-Type": "text/event-stream" },
        });
      }
      if (url === "https://legacy.example.test/messages?session=s1" && method === "POST") {
        if (body?.method === "initialize") {
          sseStreamController?.enqueue(
            encoder.encode(
              'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"name":"LegacyEndpointMcp","version":"0.9.0"}}}\n\n',
            ),
          );
          return new Response("Accepted", { status: 202 });
        }
        if (body?.method === "tools/list") {
          sseStreamController?.enqueue(
            encoder.encode(
              'event: message\ndata: {"jsonrpc":"2.0","id":2,"result":{"tools":[{"name":"t1"},{"name":"t2"}]}}\n\n',
            ),
          );
          return new Response("Accepted", { status: 202 });
        }
        return new Response(null, { status: 202 });
      }

      return new Response("Not Found", { status: 404 });
    };

    const service = createProjectMcpService({
      platform: "win32",
      homeDirectory: vaultDir,
      directoryOverride: vaultDir,
      safeStorage: createFakeSafeStorage(true),
      fetcher,
    });

    await service.upsertJson(
      "demo" as ProjectId,
      JSON.stringify({
        mcpServers: {
          "stream-sse": { url: "https://stream.example.test/mcp" },
          "legacy-fallback": { url: "https://legacy.example.test/mcp" },
        },
      }),
    );

    await expect(service.test("demo" as ProjectId, "stream-sse")).resolves.toMatchObject({
      ok: true,
      server_name: "StreamSseMcp",
      tool_count: 1,
    });
    await expect(service.test("demo" as ProjectId, "legacy-fallback")).resolves.toMatchObject({
      ok: true,
      server_name: "LegacyEndpointMcp",
      server_version: "0.9.0",
      tool_count: 2,
    });
  });

  it("tests STDIO MCP servers, cleans up subprocess in finally, and redacts secrets on error or timeout", async () => {
    const vaultDir = await createTempDir("siteindex-project-mcp-stdio-");
    const canaryEnvSecret = "stdio-super-secret-value-999";
    const spawnedProcesses: FakeChildProcess[] = [];

    const spawner: ProjectMcpSpawner = (command, _args, spawnOptions) => {
      const child = new FakeChildProcess();
      spawnedProcesses.push(child);

      if (command === "good-mcp") {
        expect(spawnOptions.windowsHide).toBe(true);
        expect(spawnOptions.env.SECRET_TOKEN).toBe(canaryEnvSecret);
        let inputBuf = "";
        child.stdin.on("data", (chunk: Buffer) => {
          inputBuf += chunk.toString("utf8");
          let nl = inputBuf.indexOf("\n");
          while (nl >= 0) {
            const line = inputBuf.slice(0, nl).trim();
            inputBuf = inputBuf.slice(nl + 1);
            if (line) {
              const msg = JSON.parse(line) as { id?: number; method?: string };
              if (msg.method === "initialize") {
                child.stdout.write(
                  `${JSON.stringify({
                    jsonrpc: "2.0",
                    id: msg.id,
                    result: {
                      protocolVersion: "2025-03-26",
                      serverInfo: { name: "SyntheticStdioMcp", version: "1.2.3" },
                    },
                  })}\n`,
                );
              } else if (msg.method === "tools/list") {
                child.stdout.write(
                  `${JSON.stringify({
                    jsonrpc: "2.0",
                    id: msg.id,
                    result: { tools: [{ name: "alpha" }, { name: "beta" }] },
                  })}\n`,
                );
              }
            }
            nl = inputBuf.indexOf("\n");
          }
        });
      } else if (command === "crashing-mcp") {
        setImmediate(() => {
          child.stderr.write(`Auth rejected for secret ${canaryEnvSecret}\n`);
          child.exitCode = 1;
          child.emit("close", 1, null);
        });
      }
      // "hanging-mcp" intentionally never writes to stdout so timeout fires
      return child;
    };

    const service = createProjectMcpService({
      platform: "win32",
      homeDirectory: vaultDir,
      directoryOverride: vaultDir,
      safeStorage: createFakeSafeStorage(true),
      spawner,
      testTimeoutMs: 120,
    });

    await service.upsertJson(
      "demo" as ProjectId,
      JSON.stringify({
        mcpServers: {
          good: { command: "good-mcp", args: ["--stdio"], env: { SECRET_TOKEN: canaryEnvSecret } },
          crashing: { command: "crashing-mcp", env: { SECRET_TOKEN: canaryEnvSecret } },
          hanging: { command: "hanging-mcp", env: { SECRET_TOKEN: canaryEnvSecret } },
        },
      }),
    );

    const okResult = await service.test("demo" as ProjectId, "good");
    expect(okResult).toMatchObject({
      name: "good",
      transport: "stdio",
      ok: true,
      server_name: "SyntheticStdioMcp",
      server_version: "1.2.3",
      tool_count: 2,
    });
    expect(spawnedProcesses[0]?.killed).toBe(true);

    const crashResult = await service.test("demo" as ProjectId, "crashing");
    expect(crashResult.ok).toBe(false);
    expect(crashResult.message).toContain("[redacted]");
    expect(crashResult.message).not.toContain(canaryEnvSecret);

    const timeoutResult = await service.test("demo" as ProjectId, "hanging");
    expect(timeoutResult.ok).toBe(false);
    expect(timeoutResult.message).toContain("连接超时");
    expect(spawnedProcesses[2]?.killed).toBe(true);

    const list = await service.list("demo" as ProjectId);
    expect(JSON.stringify(list)).not.toContain(canaryEnvSecret);
    expect(list.find((item) => item.name === "crashing")?.last_test?.ok).toBe(false);
  });

  it("resolves Windows npx/.cmd/.bat commands safely and executes real .cmd STDIO handshake on win32", async () => {
    const resolvedNpx = resolveStdioSpawnCommand(
      "npx",
      ["-y", "@example/server", "--label", "space value"],
      { ComSpec: "C:\\Windows\\System32\\cmd.exe", PATH: "" },
      "win32",
    );
    expect(resolvedNpx.usesCmdShell).toBe(true);
    expect(resolvedNpx.windowsVerbatimArguments).toBe(true);
    expect(resolvedNpx.args.slice(0, 3)).toEqual(["/d", "/s", "/c"]);
    expect(resolvedNpx.args[3]).toContain('"space value"');

    const resolvedBat = resolveStdioSpawnCommand(
      "C:\\Tools\\runner.bat",
      ["--port", "3000"],
      { ComSpec: "cmd.exe" },
      "win32",
    );
    expect(resolvedBat.usesCmdShell).toBe(true);

    if (process.platform === "win32") {
      const tempBinDir = await createTempDir("siteindex-mcp-win-cmd-");
      const serverScriptPath = path.join(tempBinDir, "mock-stdio-server.mjs");
      const cmdWrapperPath = path.join(tempBinDir, "synthetic-mcp-wrapper.cmd");

      await writeFile(
        serverScriptPath,
        [
          'import readline from "node:readline";',
          "const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });",
          'rl.on("line", (line) => {',
          "  if (!line.trim()) return;",
          "  const msg = JSON.parse(line);",
          '  if (msg.method === "initialize") {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: "2025-03-26", serverInfo: { name: "WinCmdBatchMcp", version: "1.0.0" } } }) + "\\n");',
          '  } else if (msg.method === "tools/list") {',
          '    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { tools: [{ name: "win_tool" }] } }) + "\\n");',
          "  }",
          "});",
        ].join("\n"),
        "utf8",
      );
      await writeFile(
        cmdWrapperPath,
        `@echo off\r\n"${process.execPath}" "${serverScriptPath}" %*\r\n`,
        "utf8",
      );

      const service = createProjectMcpService({
        platform: "win32",
        homeDirectory: tempBinDir,
        directoryOverride: tempBinDir,
        safeStorage: createFakeSafeStorage(true),
      });

      await service.upsertJson(
        "win-demo" as ProjectId,
        JSON.stringify({
          mcpServers: {
            "cmd-server": {
              command: "synthetic-mcp-wrapper",
              args: ["--flag", "value with spaces"],
              env: {
                PATH: `${tempBinDir};${process.env.PATH ?? ""}`,
              },
            },
          },
        }),
      );

      const realResult = await service.test("win-demo" as ProjectId, "cmd-server");
      expect(realResult).toMatchObject({
        name: "cmd-server",
        transport: "stdio",
        ok: true,
        server_name: "WinCmdBatchMcp",
        server_version: "1.0.0",
        tool_count: 1,
      });
    }
  });
});
