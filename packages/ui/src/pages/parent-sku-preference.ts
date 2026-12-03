const STORAGE_PREFIX = "siteindex.parentSku.";

export function readParentSkuPreference(projectId: string): boolean | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_PREFIX + projectId);
    if (raw === "true") return true;
    if (raw === "false") return false;
    return null;
  } catch {
    return null;
  }
}

export function writeParentSkuPreference(projectId: string, parentOnly: boolean): void {
  try {
    window.localStorage.setItem(STORAGE_PREFIX + projectId, parentOnly ? "true" : "false");
  } catch {
    // Ignore storage quota or private mode restrictions.
  }
}

export function resolveParentSkuPreference(projectId: string, groupingEnabled: boolean, fallbackWhenUngrouped: boolean): boolean {
  if (!groupingEnabled) return fallbackWhenUngrouped;
  const saved = readParentSkuPreference(projectId);
  return saved ?? true;
}
