import type { QueryClient } from "@tanstack/react-query";
import type { ProjectId, ProjectSummary, SiteIndexApi, Unsubscribe } from "@siteindex/shared";

export const projectQueryKeys = {
  list: ["projects"] as const,
  detail: (id: ProjectId) => ["projects", id] as const,
};

const projectDataKeys = new Set([
  "products-merged", "product", "product-tags", "inventory-summary", "inventory-skus",
  "inventory-skus-merged", "inventory-detail-skus",
  "overview", "design", "readme", "agent-activity", "project-todos", "project-todo-rules",
  "project-todo-history", "job-history", "runs", "files", "categories", "category-preview",
  "sku-grouping-preview", "schedule", "products", "projects", "running-job", "runner",
]);

function projectPathKey(path: string): string {
  return path.replaceAll("\\", "/").replace(/\/+$/, "");
}

function isProjectDataQuery(queryKey: readonly unknown[], id: ProjectId): boolean {
  const root = queryKey[0];
  if (root === "seo" || root === "content" || root === "edm" || root === "inventory") {
    return queryKey[root === "edm" && queryKey[1] === "scenario" ? 3 : 2] === id;
  }
  if (root === "runs" && queryKey[1] === "center-recent") {
    return typeof queryKey[2] === "string" && queryKey[2].split(",").includes(id);
  }
  if (root === "products" && (queryKey[1] === "changes" || queryKey[1] === "skuBrief" || queryKey[1] === "groupFamily")) {
    return queryKey[2] === id;
  }
  return typeof root === "string" && projectDataKeys.has(root) && queryKey[1] === id;
}

export async function invalidateProjectDataQueries(queryClient: QueryClient, id: ProjectId): Promise<void> {
  await queryClient.invalidateQueries({ predicate: ({ queryKey }) => isProjectDataQuery(queryKey, id) });
}

export async function invalidateProjectSummary(queryClient: QueryClient, id: ProjectId): Promise<void> {
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: projectQueryKeys.list, exact: true }),
    queryClient.invalidateQueries({ queryKey: projectQueryKeys.detail(id), exact: true }),
  ]);
}

export async function invalidateAllProjectSummaries(queryClient: QueryClient): Promise<void> {
  const listedIds = queryClient.getQueryData<ProjectSummary[]>(projectQueryKeys.list)?.map(({ id }) => id) ?? [];
  const cachedIds = queryClient.getQueryCache().findAll({ queryKey: projectQueryKeys.list })
    .map((query) => query.queryKey[1])
    .filter((id): id is ProjectId => typeof id === "string");
  const projectIds = new Set([...listedIds, ...cachedIds]);

  await Promise.all([
    queryClient.invalidateQueries({ queryKey: projectQueryKeys.list, exact: true }),
    ...[...projectIds].map((id) => queryClient.invalidateQueries({ queryKey: projectQueryKeys.detail(id), exact: true })),
  ]);
}

export function subscribeToProjectChanges(
  projectsApi: Pick<SiteIndexApi["projects"], "onChanged">,
  queryClient: QueryClient,
): Unsubscribe {
  const refreshing = new Set<ProjectId>();
  const settledAt = new Map<ProjectId, number>();
  const stop = projectsApi.onChanged((id) => {
    // todos.list 会写扫描文件；Desktop watcher 延迟 1 秒，冷却须覆盖其回声，不能排队自激刷新。
    if (refreshing.has(id) || Date.now() - (settledAt.get(id) ?? -Infinity) < 1_500) return;
    refreshing.add(id);
    void Promise.all([invalidateProjectSummary(queryClient, id), invalidateProjectDataQueries(queryClient, id)])
      .finally(() => { refreshing.delete(id); settledAt.set(id, Date.now()); });
  });
  return () => { stop(); refreshing.clear(); settledAt.clear(); };
}

export function subscribeToProjectJobCompletion(
  jobsApi: Pick<SiteIndexApi["jobs"], "onProgress" | "onFinished">,
  queryClient: QueryClient,
): Unsubscribe {
  const pathsByRunId = new Map<string, string>();
  const stopProgress = jobsApi.onProgress(({ runId, projectPath }) => {
    pathsByRunId.set(runId, projectPathKey(projectPath));
  });
  const stopFinished = jobsApi.onFinished(({ runId }) => {
    const projectPath = pathsByRunId.get(runId);
    pathsByRunId.delete(runId);
    const projects = queryClient.getQueryData<ProjectSummary[]>(projectQueryKeys.list) ?? [];
    const projectId = projectPath && projects.find(({ path }) => projectPathKey(path) === projectPath)?.id;
    void invalidateAllProjectSummaries(queryClient);
    if (projectId) void invalidateProjectDataQueries(queryClient, projectId);
    // 极快任务可能没有进度事件；结果不携带项目身份时保守刷新已知项目。
    else for (const { id } of projects) void invalidateProjectDataQueries(queryClient, id);
  });
  return () => { stopProgress(); stopFinished(); pathsByRunId.clear(); };
}
