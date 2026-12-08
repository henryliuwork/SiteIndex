import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { JobResult } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { useToast } from "../../components";

export function useReadmeRefresh(projectId: string, projectPath: string) {
  const client = useQueryClient();
  const toast = useToast();
  const [refreshing, setRefreshing] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => { stop.current?.(); stop.current = null; }, [projectId]);
  const refresh = async () => {
    if (stop.current) return;
    let runId: string | undefined;
    const early = new Map<string, JobResult>();
    const finish = (result: JobResult) => {
      stop.current?.(); stop.current = null; setRefreshing(false);
      result.status === "ok" ? toast.success("README 自动区块已刷新。") : toast.error(result.summary);
      void client.invalidateQueries({ queryKey: ["readme", projectId] });
    };
    // 订阅先于启动，缓存 run 返回前的完成通知。
    stop.current = api.jobs.onFinished((result) => {
      if (!runId) { if (result.job === "readme") early.set(result.runId, result); }
      else if (result.runId === runId) finish(result);
    });
    setRefreshing(true);
    try {
      const run = await api.jobs.run({ projectPath, job: "readme" });
      runId = run.runId;
      const result = early.get(runId);
      early.clear();
      if (result) finish(result);
    } catch (cause) {
      stop.current?.(); stop.current = null; setRefreshing(false);
      toast.error(apiErrorMessage(cause, "启动 README 刷新失败。"));
    }
  };
  return { refreshing, refresh };
}
