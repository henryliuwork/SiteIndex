import type { SiteIndexApi } from "@siteindex/shared";
import { beginRun, clone, delay, mockMode, projectKey, reply, userReadmeBlocks } from "./context";

export function createReadmeMock(): SiteIndexApi["readme"] {
  const revisions = new Map<string, number>();
  let missingFocus = mockMode === "readme-missing";
  return {
    get: (id) => reply(() => ({
      revision: String(revisions.get(projectKey(id)) ?? 0),
      user_blocks: userReadmeBlocks[projectKey(id)],
      auto_blocks: [
        { id: "index-summary", title: "网站数据速览", updated_at: "2026-10-19T05:00:00+08:00", schedule: "每日同步后" },
        { id: "task-routing", title: "任务路由", updated_at: null, schedule: "skill 更新后" },
        { id: "data-guide", title: "数据指南", updated_at: null, schedule: "规范升级后" },
        { id: "design-summary", title: "设计规范速览", updated_at: "2026-10-01T04:00:00+08:00", schedule: "每月" },
        { id: "changelog", title: "变更记录", updated_at: "2026-10-22T05:00:00+08:00", schedule: "每次运行" },
      ],
      folder_map: [],
      ...(missingFocus && id === "demo" ? { missing_user_blocks: ["focus" as const] } : {}),
    })),
    saveUserBlocks: (id, blocks, options) => reply(() => {
      const key = projectKey(id);
      const revision = revisions.get(key) ?? 0;
      if (options?.revision !== undefined && options.revision !== String(revision)) throw new Error("README 已在别处更新，请重新载入后重试。");
      const next = clone(userReadmeBlocks[key]!);
      for (const field of options?.dirty_paths ?? ["overview", "focus", "rules"] as const) {
        if (blocks[field] || options?.clear?.includes(field) || !options) next[field] = blocks[field];
      }
      userReadmeBlocks[key] = next; revisions.set(key, revision + 1); missingFocus = false;
    }),
    refresh: async (id) => { await delay(); return { runId: beginRun("C:/SiteIndex/Projects/" + id, "readme") }; },
  };
}
