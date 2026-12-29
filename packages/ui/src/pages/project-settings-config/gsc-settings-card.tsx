import { useQuery } from "@tanstack/react-query";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, formatDateTime, useToast } from "../../components";
import { buildAnalyticsAgentInstruction, type AnalyticsInstructionProject } from "../analytics/agent-instruction";

export function GscSettingsCard({ project }: { project: AnalyticsInstructionProject }) {
  const toast = useToast();
  const overview = useQuery({ queryKey: ["overview", project.id], queryFn: () => api.overview.get(project.id) });
  return <section id="seo-gsc" className="si-gsc-settings" aria-labelledby="si-gsc-settings-heading">
    <h3 id="si-gsc-settings-heading">分析快照数据源（GSC / GA4）</h3>
    {overview.isError && <ApiErrorNotice label="分析快照读取失败。" error={overview.error} onRetry={() => void overview.refetch()} />}
    {(["ga4", "gsc"] as const).map(source => {
      const state = overview.data?.analytics?.[source];
      const snapshot = state?.state === "ready" ? state.data : null;
      const copy = async () => {
        try {
          await api.shell.copyText(buildAnalyticsAgentInstruction(source, project, snapshot));
          toast.success(source.toUpperCase() + " 更新指令已复制。");
        } catch (error) { toast.error(apiErrorMessage(error, "复制更新指令失败。")); }
      };
      return <div className="si-config-feed-actions" key={source}>
        <span>{source === "ga4" ? "GA4" : "Search Console"} · {overview.isLoading ? "读取中…" : overview.isError ? "读取失败"
          : snapshot ? "已就绪 · " + formatDateTime(snapshot.updated_at) : state?.state === "invalid" ? state.message : "未导入"}</span>
        <Button size="small" onClick={() => void copy()}>复制 {source.toUpperCase()} 更新指令</Button>
      </div>;
    })}
  </section>;
}
