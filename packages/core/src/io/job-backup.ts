import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pathsFor } from "@siteindex/shared";
import { atomicWrite } from "./atomic-write";
import { resolveProjectLayoutOrLegacy } from "./project-layout";

export interface JobBackupResult {
  backupDir: string;
  backedUpFiles: string[];
}

/**
 * Create a single-slot automatic backup of existing non-empty output files
 * before a job overwrites them. Stores strictly 1 latest healthy backup per job
 * under `<dataRoot>/_backup/<job>/` via atomic stage-and-replace so disk usage
 * never grows across repeated runs.
 */
export async function backupJobOutputs(
  projectPath: string,
  job: string,
  relativePaths: readonly string[],
): Promise<JobBackupResult> {
  const layout = await resolveProjectLayoutOrLegacy(projectPath);
  const paths = pathsFor(layout);
  const backupRoot = path.join(projectPath, paths.index, "_backup");
  const safeJob = job.replace(/[^a-z0-9_-]/gi, "_");
  const backupDir = path.join(backupRoot, safeJob);

  const existingFiles: string[] = [];
  for (const rel of relativePaths) {
    const normalized = rel.replace(/\\/g, "/");
    const abs = path.join(projectPath, ...normalized.split("/"));
    try {
      const info = await stat(abs);
      if (info.isFile() && info.size > 0) {
        existingFiles.push(normalized);
      }
    } catch {
      // Missing on first run — skip silently.
    }
  }

  if (existingFiles.length === 0) {
    return { backupDir, backedUpFiles: [] };
  }

  const stageDir = path.join(backupRoot, `${safeJob}.tmp-${process.pid}-${Date.now()}`);
  try {
    await mkdir(stageDir, { recursive: true });
    for (const rel of existingFiles) {
      const src = path.join(projectPath, ...rel.split("/"));
      const dest = path.join(stageDir, ...rel.split("/"));
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(src, dest);
    }
    await atomicWrite(
      path.join(stageDir, "manifest.json"),
      JSON.stringify({
        job: safeJob,
        backed_up_at: new Date().toISOString(),
        files: existingFiles,
      }, null, 2) + "\n",
    );
    await rm(backupDir, { recursive: true, force: true });
    await rename(stageDir, backupDir);
    return { backupDir, backedUpFiles: existingFiles };
  } catch {
    await rm(stageDir, { recursive: true, force: true }).catch(() => {});
    return { backupDir, backedUpFiles: [] };
  }
}
