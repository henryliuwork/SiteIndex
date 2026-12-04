import type { AgentActivityEntry, AppendAgentActivityInput, ProjectId, SiteIndexApi } from "@siteindex/shared";

const DEFAULT_ENTRIES: AgentActivityEntry[] = [
  {
    id: "act-demo-002",
    recorded_at: "2026-12-04T09:15:00.000Z",
    agent: "claude-code",
    task: "生成冬季喂鸟器 EDM 初稿并核对库存",
    outputs: ["_outputs/edm/2026-12-winter/email.html", "_outputs/edm/2026-12-winter/notes.md"],
  },
  {
    id: "act-demo-001",
    recorded_at: "2026-12-03T16:40:00.000Z",
    agent: "codex",
    task: "批量修复 6 个分类页缺失 meta description",
    outputs: ["_outputs/seo/2026-12-meta-fixes.md"],
  },
];

export function createAgentActivityMock(): NonNullable<SiteIndexApi["agentActivity"]> {
  const store = new Map<ProjectId, AgentActivityEntry[]>();
  const ensure = (id: ProjectId): AgentActivityEntry[] => {
    let list = store.get(id);
    if (!list) {
      list = DEFAULT_ENTRIES.map((item) => ({ ...item, outputs: [...item.outputs] }));
      store.set(id, list);
    }
    return list;
  };
  return {
    async list(id, limit) {
      const rows = ensure(id);
      return typeof limit === "number" && limit > 0 ? rows.slice(0, limit) : [...rows];
    },
    async append(id, input: AppendAgentActivityInput) {
      const entry: AgentActivityEntry = {
        id: `act-mock-${Date.now()}`,
        recorded_at: new Date().toISOString(),
        agent: input.agent,
        task: input.task,
        outputs: [...(input.outputs ?? [])],
      };
      ensure(id).unshift(entry);
      return entry;
    },
  };
}
