import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ErpConnectInput, ErpScope } from "@siteindex/shared";
import { createErpCredentialVault, type ErpScopeIds } from "./erp-credential-vault.js";
import type { SafeStorageAdapter } from "./wordpress-credential-vault.js";

const roots: string[] = [];

function fakeSafeStorage(available = true): SafeStorageAdapter {
  const encrypted = new Map<string, string>();
  let index = 0;
  return {
    isAsyncEncryptionAvailable: async () => available,
    encryptStringAsync: async (value) => {
      if (!available) throw new Error("synthetic encryption failure");
      const id = `cipher-${++index}`;
      encrypted.set(id, value);
      return Buffer.from(id);
    },
    decryptStringAsync: async (value) => {
      const result = encrypted.get(value.toString());
      if (!result) throw new Error("synthetic decrypt failure");
      return { result, shouldReEncrypt: false };
    },
  };
}

async function newVault() {
  const root = await mkdtemp(path.join(tmpdir(), "siteindex-erp-vault-"));
  roots.push(root);
  return {
    root,
    vault: createErpCredentialVault({
      platform: "win32",
      localAppData: "C:\\Users\\fixture\\AppData\\Local",
      homeDirectory: "C:\\Users\\fixture",
      directoryOverride: path.join(root, "LocalCredentials"),
      safeStorage: fakeSafeStorage(),
    }),
  };
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("ERP credential vault", () => {
  it("encrypts project-scoped credentials and returns only the selected scope from status", async () => {
    const { root, vault } = await newVault();
    const input: ErpConnectInput = {
      endpoint: "http://10.77.0.9:8111/rpc",
      username: "fixture-user",
      password: "fixture-secret-value",
      brand: "Fixture Brand",
      shop: "Fixture Shop",
      country: "Fixture Country",
    };
    const ids: ErpScopeIds = { brand: [101], shop: ["shop-1"], country: [202] };
    await expect(vault.status("fixture-project")).resolves.toEqual({ connected: false });
    await vault.save("fixture-project", input, ids);

    await expect(vault.getForProject("fixture-project")).resolves.toEqual({
      endpoint: input.endpoint,
      username: input.username,
      password: input.password,
      scope: { brand: input.brand, shop: input.shop, country: input.country } satisfies ErpScope,
      scopeIds: ids,
    });
    await expect(vault.status("fixture-project")).resolves.toEqual({
      connected: true,
      scope: { brand: input.brand, shop: input.shop, country: input.country },
    });

    const [file] = await readdir(path.join(root, "LocalCredentials"));
    const persisted = await readFile(path.join(root, "LocalCredentials", file!), "utf8");
    expect(persisted).not.toContain(input.username);
    expect(persisted).not.toContain(input.password);
    expect(JSON.stringify(await vault.status("fixture-project"))).not.toContain(input.password);
    await expect(vault.getForProject("another-project")).resolves.toBeNull();
  });

  it("rejects public HTTP and keeps credentials isolated by project", async () => {
    const { root, vault } = await newVault();
    const input: ErpConnectInput = {
      endpoint: "http://10.77.0.9:8111/rpc",
      username: "fixture-user",
      password: "fixture-secret-value",
      brand: "Fixture Brand",
      shop: "Fixture Shop",
      country: "Fixture Country",
    };
    const ids: ErpScopeIds = { brand: [101], shop: ["shop-1"], country: [202] };
    await expect(vault.save("fixture-project", { ...input, endpoint: "http://mcp.fixture.invalid/rpc" }, ids)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await expect(vault.save("fixture-project", { ...input, endpoint: "http://203.0.113.8/rpc" }, ids)).rejects.toMatchObject({ code: "INVALID_INPUT" });
    await vault.save("fixture-project", input, ids);
    await vault.save("another-project", { ...input, password: "another-fixture-secret" }, ids);
    await vault.save("loopback-project", { ...input, endpoint: "http://127.0.0.1:41873/rpc" }, ids);
    await expect(vault.getForProject("fixture-project")).resolves.toMatchObject({ username: "fixture-user" });
    await expect(vault.getForProject("another-project")).resolves.toMatchObject({ username: "fixture-user" });
    await expect(vault.getForProject("loopback-project")).resolves.toMatchObject({ endpoint: "http://127.0.0.1:41873/rpc" });
    expect(await readdir(path.join(root, "LocalCredentials"))).toHaveLength(3);
  });

  it("does not write plaintext when OS encryption is unavailable", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "siteindex-erp-no-encryption-"));
    roots.push(root);
    const vault = createErpCredentialVault({
      platform: "win32",
      localAppData: "C:\\Users\\fixture\\AppData\\Local",
      homeDirectory: "C:\\Users\\fixture",
      directoryOverride: path.join(root, "LocalCredentials"),
      safeStorage: fakeSafeStorage(false),
    });
    await expect(vault.save("fixture-project", {
      endpoint: "https://mcp.fixture.invalid/rpc", username: "fixture-user", password: "fixture-secret",
      brand: "Fixture Brand", shop: "Fixture Shop", country: "Fixture Country",
    }, { brand: [101], shop: ["shop-1"], country: [202] })).rejects.toMatchObject({ code: "ENCRYPTION_UNAVAILABLE" });
    await expect(readdir(path.join(root, "LocalCredentials"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});
