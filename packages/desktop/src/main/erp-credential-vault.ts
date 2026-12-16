import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { ErpConnectInput, ErpScope, ErpStatus } from "@siteindex/shared";
import { normalizeErpEndpoint } from "./erp-endpoint.js";
import {
  resolveWordPressCredentialDirectory,
  type SafeStorageAdapter,
} from "./wordpress-credential-vault.js";

export type ErpIdentifier = string | number;

export interface ErpScopeIds {
  brand: ErpIdentifier[];
  shop: ErpIdentifier[];
  country: ErpIdentifier[];
}

export interface StoredErpConnection {
  endpoint: string;
  username: string;
  password: string;
  scope: ErpScope;
  scopeIds: ErpScopeIds;
}

export interface ErpCredentialVaultOptions {
  platform: NodeJS.Platform;
  localAppData?: string;
  homeDirectory: string;
  safeStorage: SafeStorageAdapter;
  directoryOverride?: string;
}

export class ErpCredentialVaultError extends Error {
  constructor(readonly code: "INVALID_INPUT" | "ENCRYPTION_UNAVAILABLE" | "LOCAL_STORAGE_UNAVAILABLE" | "NEEDS_REENTRY") {
    super("ERP 本机连接信息无法安全读取或保存。");
    this.name = "ErpCredentialVaultError";
  }
}

const FORMAT_VERSION = 1;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isMissingFile(error: unknown): boolean {
  return isRecord(error) && error.code === "ENOENT";
}

function isErpIdentifier(value: unknown): value is ErpIdentifier {
  return (typeof value === "string" && Boolean(value.trim()) && value.length <= 256) ||
    (typeof value === "number" && Number.isFinite(value));
}

function isErpIdentifierList(value: unknown): value is ErpIdentifier[] {
  return Array.isArray(value) && value.length > 0 && value.every(isErpIdentifier);
}

function validateEndpoint(value: string): string {
  try {
    return normalizeErpEndpoint(value);
  } catch {
    throw new ErpCredentialVaultError("INVALID_INPUT");
  }
}

function validateScope(value: unknown): ErpScope {
  if (!isRecord(value) || typeof value.brand !== "string" || typeof value.shop !== "string" || typeof value.country !== "string") {
    throw new ErpCredentialVaultError("INVALID_INPUT");
  }
  const values = [value.brand, value.shop, value.country];
  if (values.some((value) => typeof value !== "string" || !value.trim() || value.length > 256)) {
    throw new ErpCredentialVaultError("INVALID_INPUT");
  }
  return { brand: value.brand.trim(), shop: value.shop.trim(), country: value.country.trim() };
}

function validateScopeIds(value: unknown): ErpScopeIds {
  if (!isRecord(value)) {
    throw new ErpCredentialVaultError("INVALID_INPUT");
  }
  if (!isErpIdentifierList(value.brand) || !isErpIdentifierList(value.shop) || !isErpIdentifierList(value.country)) {
    throw new ErpCredentialVaultError("INVALID_INPUT");
  }
  return { brand: value.brand, shop: value.shop, country: value.country };
}

function filePathFor(directory: string, projectId: string): string {
  const fingerprint = createHash("sha256").update(projectId).digest("hex");
  return path.join(directory, `erp-${fingerprint}.vault.json`);
}

export function createErpCredentialVault(options: ErpCredentialVaultOptions) {
  const pendingWrites = new Map<string, Promise<void>>();
  const directory = () => options.directoryOverride ?? resolveWordPressCredentialDirectory(options);
  const ensureEncryption = async () => {
    try {
      if (await options.safeStorage.isAsyncEncryptionAvailable()) return;
    } catch {
      // Surface a stable, secret-free error.
    }
    throw new ErpCredentialVaultError("ENCRYPTION_UNAVAILABLE");
  };
  const serialize = async (filePath: string, operation: () => Promise<void>) => {
    const previous = pendingWrites.get(filePath) ?? Promise.resolve();
    const current = previous.catch(() => undefined).then(operation);
    pendingWrites.set(filePath, current);
    try {
      await current;
    } finally {
      if (pendingWrites.get(filePath) === current) pendingWrites.delete(filePath);
    }
  };
  const writeEncrypted = async (filePath: string, clearText: string) => {
    let encrypted: Buffer;
    try {
      encrypted = await options.safeStorage.encryptStringAsync(clearText);
    } catch {
      throw new ErpCredentialVaultError("ENCRYPTION_UNAVAILABLE");
    }
    const temporaryPath = `${filePath}.tmp-${process.pid}-${randomUUID()}`;
    try {
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      await writeFile(temporaryPath, JSON.stringify({ version: FORMAT_VERSION, ciphertext: encrypted.toString("base64") }), {
        encoding: "utf8",
        flag: "wx",
        mode: 0o600,
      });
      await rename(temporaryPath, filePath);
    } catch {
      try {
        await unlink(temporaryPath);
      } catch {
        // Ciphertext-only temporary cleanup is best effort.
      }
      throw new ErpCredentialVaultError("LOCAL_STORAGE_UNAVAILABLE");
    }
  };
  const validateProjectId = (projectId: string) => {
    if (typeof projectId !== "string" || !projectId.trim() || projectId.length > 256) {
      throw new ErpCredentialVaultError("INVALID_INPUT");
    }
  };

  const getForProject = async (projectId: string): Promise<StoredErpConnection | null> => {
    validateProjectId(projectId);
    const filePath = filePathFor(directory(), projectId);
    let envelopeText: string;
    try {
      envelopeText = await readFile(filePath, "utf8");
    } catch (error) {
      if (isMissingFile(error)) return null;
      throw new ErpCredentialVaultError("NEEDS_REENTRY");
    }
    try {
      const envelope: unknown = JSON.parse(envelopeText);
      if (!isRecord(envelope) || envelope.version !== FORMAT_VERSION || typeof envelope.ciphertext !== "string") {
        throw new Error("invalid envelope");
      }
      await ensureEncryption();
      const decrypted = await options.safeStorage.decryptStringAsync(Buffer.from(envelope.ciphertext, "base64"));
      const payload: unknown = JSON.parse(decrypted.result);
      if (
        !isRecord(payload) || payload.version !== FORMAT_VERSION || payload.projectId !== projectId ||
        typeof payload.endpoint !== "string" || typeof payload.username !== "string" || typeof payload.password !== "string" ||
        !isRecord(payload.scope) || !isRecord(payload.scopeIds)
      ) throw new Error("invalid payload");
      return {
        endpoint: validateEndpoint(payload.endpoint),
        username: payload.username,
        password: payload.password,
        scope: validateScope(payload.scope),
        scopeIds: validateScopeIds(payload.scopeIds),
      };
    } catch (error) {
      if (error instanceof ErpCredentialVaultError && error.code === "ENCRYPTION_UNAVAILABLE") throw error;
      throw new ErpCredentialVaultError("NEEDS_REENTRY");
    }
  };

  return {
    async save(projectId: string, input: ErpConnectInput, scopeIds: ErpScopeIds): Promise<void> {
      validateProjectId(projectId);
      const endpoint = validateEndpoint(input.endpoint);
      const scope = validateScope(input);
      if (!input.username.trim() || !input.password.trim() || input.username.length > 256 || input.password.length > 2048) {
        throw new ErpCredentialVaultError("INVALID_INPUT");
      }
      const ids = validateScopeIds(scopeIds);
      const filePath = filePathFor(directory(), projectId);
      const payload = JSON.stringify({
        version: FORMAT_VERSION,
        projectId,
        endpoint,
        username: input.username.trim(),
        password: input.password,
        scope,
        scopeIds: ids,
      });
      await serialize(filePath, async () => {
        await ensureEncryption();
        await writeEncrypted(filePath, payload);
      });
    },

    /** Main-process-only accessor. Never expose returned credentials through IPC. */
    getForProject,

    async status(projectId: string): Promise<ErpStatus> {
      const credential = await getForProject(projectId);
      return credential ? { connected: true, scope: credential.scope } : { connected: false };
    },

  };
}

export type ErpCredentialVault = ReturnType<typeof createErpCredentialVault>;
