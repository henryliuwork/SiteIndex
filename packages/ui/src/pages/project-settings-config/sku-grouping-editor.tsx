import { useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type { SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule, SkuRuleExample } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { Button, Chip, InfoTooltip, InputWithAction, Notice } from "../../components";
import { modeLabels, recommendedSkuGroupingPattern, ruleLabels, simpleSkuParentSourceOptions } from "./sku-grouping-presets";
import { fetchSkuGroupingPreview, groupingMode, reasonItems, reasonLabels, skuGroupingPreviewQueryKey, unmatchedLabels, usesSkuRule } from "./sku-grouping-preview";

function PreviewResults({ preview, onFill }: { preview: SkuGroupingPreview; onFill: (sku: string) => void }) {
  const reasons = reasonItems(preview.by_reason);
  return <>
    <div className="si-config-grouping-stats">
      <span><strong>{preview.parents}</strong> 个父 SKU</span>
      <span>已归组 <strong>{preview.children}</strong> 个子 SKU</span>
      <span>未归组 <strong>{preview.unmatched}</strong> 个</span>
    </div>
    {reasons.length > 0 && <div className="si-config-feed-actions" aria-label="识别依据">
      {reasons.map(({ label, value }) => <Chip key={label}>{label} {value}</Chip>)}
    </div>}
    {preview.samples.length > 0 ? <ul aria-label="分组样例">
      {preview.samples.slice(0, 6).map(({ parent, children, reason }) => (
        <li key={parent}>
          <strong>{parent}</strong>
          <span>{children.slice(0, 4).join("、")}{children.length > 4 ? " …" : ""}</span>
          {reason && <Chip tone="info">{reasonLabels[reason]}</Chip>}
        </li>
      ))}
    </ul> : <p>{preview.parents ? "未返回分组样例。" : "当前未识别到父子 SKU 分组。"}</p>}
    {!!preview.unmatched_samples?.length && <details>
      <summary>查看未归组 SKU 样例（{preview.unmatched}）</summary>
      <ul>{preview.unmatched_samples.map(({ sku, title, reason }) => (
        <li key={sku}>
          <strong>{sku}</strong>
          <span>{title && title + " · "}{unmatchedLabels[reason]}</span>
          <Button size="small" onClick={() => onFill(sku)}>填入子 SKU 示例</Button>
        </li>
      ))}</ul>
    </details>}
    {!!preview.conflicts?.length && <details>
      <summary>识别依据冲突（{preview.conflicts.length}）</summary>
      <ul>{preview.conflicts.map(item => <li key={item.sku}>
        <strong>{item.sku}</strong>
        <span>采用{reasonLabels[item.chosen_reason]} {item.chosen_parent}，命名规则推断为 {item.rule_parent}</span>
      </li>)}</ul>
    </details>}
    {!!preview.collisions?.length && <details>
      <summary>父 SKU 同名跳过（{preview.collisions.length}）</summary>
      <ul>{preview.collisions.map(({ parent, children }) => <li key={parent}>
        <strong>{parent}</strong><span>{children.join("、") || "未提供子 SKU 明细"}</span>
      </li>)}</ul>
    </details>}
  </>;
}

function AdvancedRule({ rule, legacy, onChange }: {
  rule: SkuGroupingRule; legacy: boolean; onChange: (rule: SkuGroupingRule) => void;
}) {
  return <details className="si-config-grouping-advanced">
    <summary>高级：自定义规则{legacy && "（旧）"}</summary>
    <div className="si-config-grid si-config-grid-2">
      <label className="si-config-field is-span-2">
        <span>{ruleLabels[rule.type]}</span>
        <input className="si-text-field" value={rule.value} spellCheck={false}
          onChange={event => onChange({ ...rule, value: event.target.value })} />
      </label>
      {rule.type === "regex" ? <>
        <label className="si-config-field">
          <span>父项来源</span>
          <select className="si-text-field" value={rule.parent_source ?? "derived"}
            onChange={event => onChange({ ...rule, parent_source: event.target.value as typeof rule.parent_source })}>
            {simpleSkuParentSourceOptions.map(({ label, value }) => <option key={value} value={value}>{label}</option>)}
          </select>
        </label>
        <label className="si-config-check">
          <input type="checkbox" checked={rule.case_insensitive ?? false}
            onChange={event => onChange({ ...rule, case_insensitive: event.target.checked })} />
          大小写不敏感
        </label>
      </> : <Button onClick={() => onChange({ type: "regex", value: recommendedSkuGroupingPattern, parent_source: "auto" })}>
        改用正则表达式
      </Button>}
    </div>
  </details>;
}

const emptyExample = { parent: "", child: "" };
const defaultGrouping: SkuGroupingConfig = { enabled: false, rule: { type: "regex", value: recommendedSkuGroupingPattern } };

export function SkuGroupingEditor({ id, config, onChange, error, saving }: {
  id: string; config?: SkuGroupingConfig; onChange: (config: SkuGroupingConfig) => void; error: string | null; saving: boolean;
}) {
  const grouping = config ?? defaultGrouping;
  const mode = groupingMode(grouping);
  const [examples, setExamples] = useState<SkuRuleExample[]>([emptyExample]);
  const preview = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, grouping),
    queryFn: () => fetchSkuGroupingPreview(api, id, grouping),
    enabled: !error,
    retry: false,
  });
  const automatic: SkuGroupingConfig = { ...grouping, mode: "auto", enabled: true, use_fallback_rule: false };
  const upgrade = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, automatic),
    queryFn: () => fetchSkuGroupingPreview(api, id, automatic),
    enabled: !config?.mode && Boolean(api.sku?.previewFamilies),
    retry: false,
  });
  const counts = upgrade.data?.by_reason;
  const canUpgrade = !config?.mode && counts && (counts.parent_sku || counts.item_group || counts.same_page);
  const suggestion = useMutation({
    mutationFn: async (pairs: SkuRuleExample[]) => {
      if (!api.sku?.suggestRule) throw new Error("当前版本不支持生成规则，请更新桌面应用。");
      const result = await api.sku.suggestRule(id, pairs);
      if (!result.ok || !result.rule) throw new Error(result.reason || "无法推断规则，请核对示例。");
      return { rule: result.rule, summary: result.summary };
    },
  });
  const editExamples = (next: SkuRuleExample[]) => {
    suggestion.reset();
    setExamples(next);
  };
  const changeMode = (next: SkuGroupingMode) => onChange({ ...grouping, mode: next, enabled: next !== "off" });
  const fillChild = (sku: string) => {
    const index = examples.length === 2 && examples[0]?.child ? 1 : 0;
    editExamples(examples.map((pair, i) => i === index ? { ...pair, child: sku } : pair));
    if (mode === "auto" && !grouping.use_fallback_rule) onChange({ ...grouping, use_fallback_rule: true });
    if (mode === "off") changeMode("rule");
  };
  const generate = () => suggestion.mutate(examples.map(({ parent, child }) => ({ parent: parent.trim(), child: child.trim() })), {
    onSuccess: ({ rule }) => onChange({ ...grouping, rule: { ...grouping.rule, ...rule } }),
  });

  return <fieldset className="si-config-grid si-config-grouping" disabled={saving || suggestion.isPending}>
    {Boolean(canUpgrade) && upgrade.data && <Notice tone="info"
      title="检测到站点包含结构化父子变体信息，可切换为自动识别免维护正则"
      action={<Button onClick={() => changeMode("auto")}>切换为自动识别</Button>}>
      {preview.data && "当前归组 " + preview.data.children + " 个子 SKU · "}自动识别可归组 {upgrade.data.children} 个子 SKU
    </Notice>}
    <div className="si-config-feed-actions" role="radiogroup" aria-label="识别方式">
      <strong>识别方式</strong>
      {(["auto", "rule", "off"] as const).map(value => <label key={value} className="si-config-check">
        <input type="radio" name="skuGroupingMode" checked={mode === value} onChange={() => changeMode(value)} />
        {modeLabels[value]}{value === "auto" && "（推荐）"}
      </label>)}
    </div>
    <div className="si-config-grouping-preview" aria-live="polite">
      <div className="si-config-grouping-preview-heading">
        <strong>实时分组预览</strong>
        {!api.sku?.previewFamilies && <span>旧版预览仅按命名规则计算</span>}
      </div>
      {error ? <span role="alert">{error}</span> : preview.isLoading ? <p role="status">正在计算分组预览…</p>
        : preview.isError ? <div className="si-config-inline-error" role="alert">
          {preview.error instanceof Error ? preview.error.message : apiErrorMessage(preview.error, "父子 SKU 预览失败。")}
          <Button size="small" onClick={() => void preview.refetch()}>重试</Button>
        </div> : preview.data && <PreviewResults preview={preview.data} onFill={fillChild} />}
    </div>
    {mode === "auto" && <label className="si-config-check">
      <input type="checkbox" checked={grouping.use_fallback_rule ?? false}
        onChange={event => onChange({ ...grouping, use_fallback_rule: event.target.checked })} />
      启用补充命名规则（处理缺少结构信息的剩余 SKU）
    </label>}
    {usesSkuRule(grouping) && <>
      <div className="si-config-card-header">
        <div className="si-config-heading-inline">
          <strong>示例规则助手</strong>
          <InfoTooltip label="示例规则说明" content="子 SKU 应以父 SKU 开头。生成后请核对上方预览，保存配置后生效。" />
        </div>
        <Button size="small" onClick={() => editExamples(examples.length === 1 ? [...examples, emptyExample] : examples.slice(0, 1))}>
          {examples.length === 1 ? "+ 添加第二组示例" : "移除第二组示例"}
        </Button>
      </div>
      <InputWithAction className="si-config-grouping-examples" action={<Button onClick={generate}>
        {suggestion.isPending ? "正在生成…" : "自动生成规则"}
      </Button>}>
        <div className="si-config-grid si-config-grid-2">
          {examples.map((pair, i) => (["parent", "child"] as const).map(key => (
            <label className="si-config-field" key={key + i}>
              <span>{i ? "第二组" : ""}{key === "parent" ? "父" : "子"} SKU 示例</span>
              <input className="si-text-field" placeholder={key === "parent" ? "DEMO001CP" : "DEMO001CP01B"}
                value={pair[key]} onChange={event => editExamples(examples.map((row, j) =>
                  i === j ? { ...row, [key]: event.target.value } : row))} />
            </label>
          )))}
        </div>
      </InputWithAction>
      {suggestion.isError && <span className="si-config-inline-error" role="alert">
        {suggestion.error instanceof Error ? suggestion.error.message : apiErrorMessage(suggestion.error, "规则生成失败。")}
      </span>}
      {suggestion.data && <span role="status">已生成规则：{suggestion.data.summary || "按示例中的变体后缀匹配"}</span>}
      <AdvancedRule rule={grouping.rule} legacy={!config?.mode && !suggestion.data}
        onChange={rule => { suggestion.reset(); onChange({ ...grouping, rule }); }} />
    </>}
  </fieldset>;
}
