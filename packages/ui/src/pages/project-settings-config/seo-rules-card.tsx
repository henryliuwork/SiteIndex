import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectId, SeoRule, Severity, SiteConfig } from "@siteindex/shared";
import { SEO_RULE_LABELS } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, Chip, InfoTooltip, Notice, useToast } from "../../components";

const severityLabels: Record<Severity, string> = { high: "高", mid: "中", low: "低" };
const severityTones: Record<Severity, "danger" | "warn" | "neutral"> = { high: "danger", mid: "warn", low: "neutral" };

export function SeoRulesConfigCard({
  projectId,
  ignoreRules,
  onIgnoreRulesSynced,
}: {
  projectId: ProjectId;
  ignoreRules: NonNullable<SiteConfig["seo"]>["ignore_rules"];
  onIgnoreRulesSynced: (rules: NonNullable<SiteConfig["seo"]>["ignore_rules"], revision?: string) => void;
}) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const getRuleSettings = api.seo.getRuleSettings;
  const setRuleIgnored = api.seo.setRuleIgnored;
  const [updatingRule, setUpdatingRule] = useState<SeoRule | null>(null);

  const rulesQuery = useQuery({
    queryKey: ["seo", "ruleSettings", projectId],
    queryFn: () => getRuleSettings!(projectId),
    enabled: Boolean(getRuleSettings),
  });

  const configuredRules = ignoreRules ?? [];
  const globalIgnoredCount = configuredRules.filter((item) => !item.url).length;
  const urlIgnoredCount = configuredRules.filter((item) => Boolean(item.url)).length;

  const toggleRule = async (rule: SeoRule, nextIgnored: boolean) => {
    if (!setRuleIgnored || updatingRule) return;
    setUpdatingRule(rule);
    try {
      await setRuleIgnored(projectId, rule, nextIgnored);
      queryClient.setQueryData<Awaited<ReturnType<NonNullable<typeof getRuleSettings>>>>(
        ["seo", "ruleSettings", projectId],
        (current) => current?.map((item) => item.rule === rule ? { ...item, ignored: nextIgnored } : item),
      );
      const [latestProject] = await Promise.all([
        api.projects.get(projectId),
        queryClient.invalidateQueries({ queryKey: ["seo", "ruleSettings", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "summary", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "issues", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["seo", "pageRows", projectId] }),
        queryClient.invalidateQueries({ queryKey: ["overview", projectId] }),
      ]);
      onIgnoreRulesSynced(latestProject.config.seo?.ignore_rules, latestProject.config_revision);
      const label = SEO_RULE_LABELS[rule] ?? rule;
      toast.success(nextIgnored ? `已忽略规则「${label}」。` : `已启用规则「${label}」。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "更新 SEO 诊断规则状态失败。"));
    } finally {
      setUpdatingRule(null);
    }
  };

  return (
    <section className="si-config-card is-span-2" id="seo-rules" aria-labelledby="seo-rules-heading">
      <div className="si-config-card-header">
        <div className="si-config-heading-inline">
          <h2 id="seo-rules-heading">SEO 诊断规则启停</h2>
          <InfoTooltip
            label="SEO 诊断规则说明"
            content="忽略全站规则后，对应类型的开放问题会自动归入已忽略，且下次抓取保持忽略状态。"
          />
        </div>
        <div className="si-seo-rules-summary">
          <Chip tone={globalIgnoredCount > 0 ? "warn" : "neutral"}>全站忽略 {globalIgnoredCount}</Chip>
          {urlIgnoredCount > 0 && <Chip tone="neutral">单页忽略 {urlIgnoredCount}</Chip>}
        </div>
      </div>

      {!getRuleSettings ? (
        <Notice tone="info" title="当前环境暂未启用诊断规则列表">
          已配置忽略条目：{configuredRules.length} 条。更新桌面应用后可在此直接启停内置规则。
        </Notice>
      ) : rulesQuery.isLoading ? (
        <div className="si-query-loading" role="status">正在加载 SEO 诊断规则…</div>
      ) : rulesQuery.isError ? (
        <ApiErrorNotice label="SEO 诊断规则加载失败。" error={rulesQuery.error} onRetry={() => void rulesQuery.refetch()} />
      ) : !rulesQuery.data?.length ? (
        <p className="si-config-empty">暂无内置 SEO 诊断规则。</p>
      ) : (
        <div className="si-seo-rules-list" role="list" aria-label="内置 SEO 诊断规则">
          {rulesQuery.data.map((setting) => {
            const busy = updatingRule === setting.rule;
            return (
              <div className="si-seo-rule-row" role="listitem" key={setting.rule}>
                <div className="si-seo-rule-copy">
                  <div className="si-seo-rule-title">
                    <strong>{setting.name}</strong>
                    <Chip tone={severityTones[setting.severity]}>{severityLabels[setting.severity]}</Chip>
                    {setting.ignored && <Chip tone="neutral">已忽略</Chip>}
                  </div>
                  <span className="si-seo-rule-desc">{setting.description}</span>
                  {setting.ignored_urls.length > 0 && (
                    <small className="si-config-field-hint">已按单页忽略 {setting.ignored_urls.length} 个 URL</small>
                  )}
                </div>
                <div className="si-seo-rule-actions">
                  <span className="si-seo-rule-count">待处理 {setting.pending_count}</span>
                  {setRuleIgnored && (
                    <Button
                      type="button"
                      size="small"
                      variant={setting.ignored ? "secondary" : "quiet"}
                      disabled={busy}
                      onClick={() => void toggleRule(setting.rule, !setting.ignored)}
                    >
                      {busy ? "更新中…" : setting.ignored ? "启用规则" : "忽略规则"}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
