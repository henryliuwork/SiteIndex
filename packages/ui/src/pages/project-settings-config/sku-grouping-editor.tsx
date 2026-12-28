import { useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import type { SkuFamilyBasis, SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule, SkuRuleExample } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { Button, Chip, InfoTooltip, InputWithAction, Notice, SearchInput } from "../../components";
import { expandExamples, parseExamplePaste, modeLabels, recommendedSkuGroupingPattern, ruleLabels, simpleSkuParentSourceOptions } from "./sku-grouping-presets";
import { fetchSkuGroupingPreview, groupingMode, reasonItems, basisLabels, skuGroupingPreviewQueryKey, unmatchedLabels, usesSkuRule } from "./sku-grouping-preview";

function PreviewResults({ preview, onFill }: { preview: SkuGroupingPreview; onFill: (sku: string, parent?: string) => void }) {
  const [basis, setBasis] = useState<SkuFamilyBasis | "all">("all");
  const [search, setSearch] = useState("");
  const [expanded, setExpanded] = useState(false);
  const [unmatchedSearch, setUnmatchedSearch] = useState("");
  const [reason, setReason] = useState("");
  const reasons = reasonItems(preview.by_reason).filter(item => item.value > 0);
  const active = reasons.some(item => item.basis === basis) ? basis : "all";
  const samples = preview.samples.filter(sample =>
    (active === "all" || (sample.basis ?? sample.reason) === active)
    && [sample.parent, sample.title, ...sample.children].some(value => value?.toLowerCase().includes(search.toLowerCase())));
  const unmatched = preview.unmatched_samples?.filter(item =>
    (!reason || item.reason === reason) && [item.sku, item.title].some(value => value?.toLowerCase().includes(unmatchedSearch.toLowerCase())));
  return <>
    <div className="si-config-grouping-stats">
      <span><strong>{preview.parents}</strong> 个父 SKU</span>
      <span>已归组 <strong>{preview.children}</strong> 个子 SKU</span>
      <span>未归组 <strong>{preview.unmatched}</strong> 个</span>
    </div>
    <div className="si-config-feed-actions" role="group" aria-label="识别依据">
      <SearchInput label="搜索分组预览" placeholder="父 SKU、商品标题或子 SKU" value={search}
        onSearch={value => { setSearch(value); setExpanded(false); }} />
      <button type="button" className="si-config-basis" aria-pressed={active === "all"}
        onClick={() => { setBasis("all"); setExpanded(false); }}>全部</button>
      {reasons.map(item => <button key={item.basis} type="button" className="si-config-basis" aria-pressed={active === item.basis}
        onClick={() => { setBasis(item.basis); setExpanded(false); }}>{item.label} {item.value}</button>)}
    </div>
    {samples.length ? <ul aria-label="分组样例">
      {(expanded ? samples : samples.slice(0, 8)).map(sample => {
        const evidence = sample.basis ?? sample.reason;
        return <li key={sample.parent}>
          <span className="si-config-family-title"><strong>{sample.parent}</strong>
            {sample.title && sample.title !== sample.parent && <span>{sample.title}</span>}
          </span>
          <span>{sample.children.length} 变体 · {sample.children.join("、")}</span>
          {evidence && <Chip tone="info">{basisLabels[evidence]}</Chip>}
        </li>;
      })}
    </ul> : <p>{preview.samples.length ? "没有匹配的分组样例。" : preview.parents ? "未返回分组样例。" : "当前未识别到父子 SKU 分组。"}</p>}
    {samples.length > 8 && <Button size="small" onClick={() => setExpanded(!expanded)}>
      {expanded ? "收起" : "展开更多（剩余 " + (samples.length - 8) + " 组）"}
    </Button>}
    {!!preview.unmatched_samples?.length && <details>
      <summary>查看未归组 SKU 样例（{preview.unmatched}）</summary>
      <div className="si-config-grid">
        <div className="si-config-feed-actions">
          <SearchInput label="搜索未归组 SKU" placeholder="SKU 或商品标题" value={unmatchedSearch} onSearch={setUnmatchedSearch} />
          <select className="si-text-field" aria-label="未归组原因" value={reason} onChange={event => setReason(event.target.value)}>
            <option value="">全部原因</option>
            {Object.entries(unmatchedLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </div>
        {unmatched?.length ? <ul aria-label="未归组 SKU 样例">{unmatched.map(item => (
          <li key={item.sku}>
            <span className="si-config-family-title"><strong>{item.sku}</strong>{item.title}</span>
            <span>{unmatchedLabels[item.reason]}{item.suggested_parent && <span> · 建议父项：{item.suggested_parent}</span>}</span>
            <Button size="small" onClick={() => onFill(item.sku, item.suggested_parent)}>加入示例</Button>
          </li>
        ))}</ul> : <p>没有匹配的未归组 SKU。</p>}
      </div>
    </details>}
    {!!preview.conflicts?.length && <details>
      <summary>识别依据冲突（{preview.conflicts.length}）</summary>
      <ul>{preview.conflicts.map(item => <li key={item.sku}>
        <strong>{item.sku}</strong>
        <span>采用{basisLabels[item.chosen_basis ?? item.chosen_reason]} {item.chosen_parent}，命名规则推断为 {item.rule_parent}</span>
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
  // 保留当前编辑行的原始文本，外部回读或放弃草稿后改用配置中的示例。
  const [draft, setDraft] = useState<{ source?: SkuRuleExample[]; rows: SkuRuleExample[] } | null>(null);
  const examples = draft && draft.source === config?.examples ? draft.rows : config?.examples?.length ? config.examples : [emptyExample];
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState("");
  const [pasting, setPasting] = useState(false);
  const preview = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, grouping),
    queryFn: () => fetchSkuGroupingPreview(api, id, grouping),
    enabled: !error,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const automatic: SkuGroupingConfig = { ...grouping, mode: "auto", enabled: true, use_title_prefix: true };
  const upgrade = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, automatic),
    queryFn: () => fetchSkuGroupingPreview(api, id, automatic),
    enabled: !config?.mode && Boolean(api.sku?.previewFamilies),
    retry: false,
  });
  const counts = upgrade.data?.by_reason;
  const canUpgrade = !config?.mode && counts && (counts.parent_sku || counts.item_group || counts.same_page || counts.title_prefix);
  const suggestion = useMutation({
    mutationFn: async (pairs: SkuRuleExample[]) => {
      if (!api.sku?.suggestRule) throw new Error("当前版本不支持生成规则，请更新桌面应用。");
      const result = await api.sku.suggestRule(id, pairs);
      if (!result.ok || (!result.rule && !result.manual_only)) throw new Error(result.reason || "无法推断规则，请核对示例。");
      return result;
    },
  });
  const editExamples = (rows: SkuRuleExample[], next = grouping) => {
    suggestion.reset();
    const pairs = expandExamples(rows);
    const examples = pairs.length || grouping.examples ? pairs : undefined;
    setDraft({ source: examples, rows });
    if (examples || next !== grouping) onChange({ ...next, ...(examples && { examples }) });
  };
  const changeMode = (next: SkuGroupingMode) => onChange({
    ...grouping, mode: next, enabled: next !== "off",
    ...(next === "auto" && { use_title_prefix: grouping.use_title_prefix ?? true }),
  });
  const fillChild = (sku: string, parent = "") => {
    const existing = examples.findIndex(row => !row.child.trim() && row.parent.trim() === parent);
    const index = existing >= 0 ? existing : examples.findIndex(row => !row.parent.trim() && !row.child.trim());
    const rows = [...examples];
    rows[index < 0 ? rows.length : index] = { parent, child: sku };
    editExamples(rows, mode === "off" ? { ...grouping, mode: "rule", enabled: true } : grouping);
  };
  const importExamples = () => {
    try {
      const rows = parseExamplePaste(paste);
      editExamples([...examples.filter(row => row.parent.trim() || row.child.trim()), ...rows]);
      setPaste("");
      setPasteError("");
      setPasting(false);
    } catch (err) {
      setPasteError(err instanceof Error ? err.message : "请核对粘贴格式。");
    }
  };
  const generate = () => suggestion.mutate(expandExamples(examples), {
    onSuccess: ({ rule, manual_only }) => {
      if (rule && !manual_only) onChange({ ...grouping, rule: { ...grouping.rule, ...rule },
        ...(mode === "auto" && { use_fallback_rule: true }) });
    },
  });

  return <fieldset className="si-config-grid si-config-grouping" disabled={saving || suggestion.isPending}>
    {Boolean(canUpgrade) && upgrade.data && <Notice tone="info"
      title="检测到站点包含结构化父子变体信息，可切换为自动识别免维护正则"
      action={<Button onClick={() => onChange(automatic)}>切换为自动识别</Button>}>
      {preview.data && "当前归组 " + preview.data.children + " 个子 SKU · "}自动识别可归组 {upgrade.data.children} 个子 SKU
    </Notice>}
    <div className="si-config-feed-actions" role="radiogroup" aria-label="识别方式">
      <strong>识别方式</strong>
      {(["auto", "rule", "off"] as const).map(value => <label key={value} className="si-config-check">
        <input type="radio" name="skuGroupingMode" checked={mode === value} onChange={() => changeMode(value)} />
        {modeLabels[value]}{value === "auto" && "（推荐）"}
      </label>)}
    </div>
    {mode !== "off" && <div className="si-config-heading-inline">
      <label className="si-config-check">
        <input type="checkbox" checked={grouping.use_title_prefix ?? false}
          onChange={event => onChange({ ...grouping, use_title_prefix: event.target.checked })} />
        {mode === "auto" ? "结合商品标题前缀共同识别" : "结合商品标题前缀补充识别"}
      </label>
      <InfoTooltip label="标题前缀识别说明" content="标题前半段一致且同时具备公共 SKU 前缀或明确变体特征时自动归为一族，避免误合并普通同品牌单品。" />
    </div>}
    {mode === "auto" && <label className="si-config-check">
      <input type="checkbox" checked={grouping.use_fallback_rule ?? false}
        onChange={event => onChange({ ...grouping, use_fallback_rule: event.target.checked })} />
      启用补充命名规则（处理缺少结构与标题规律的剩余 SKU）
    </label>}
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
    {mode !== "off" && <>
      <div className="si-config-card-header">
        <div className="si-config-heading-inline">
          <strong>父子示例与手动归组</strong>
          <InfoTooltip label="父子示例说明" content="完整示例随配置保存。多个子 SKU 可用逗号、顿号或空格分隔。无法生成规则的特例仍按示例归组。" />
        </div>
        <div className="si-config-feed-actions">
          <Button size="small" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>批量粘贴</Button>
          <Button size="small" onClick={() => editExamples([...examples, emptyExample])}>+ 添加示例</Button>
        </div>
      </div>
      {pasting && <div className="si-config-grid">
        <textarea className="si-config-textarea" rows={4} aria-label="批量粘贴示例"
          placeholder={"每行一组，例如 DEMO001CP: DEMO001CP01B, DEMO001CP02G\nHB-100 -> HB-100-RED"}
          value={paste} onChange={event => { setPaste(event.target.value); setPasteError(""); }} />
        {pasteError && <span role="alert" className="si-config-inline-error">{pasteError}</span>}
        <div className="si-config-feed-actions"><Button disabled={!paste.trim()} onClick={importExamples}>导入示例</Button></div>
      </div>}
      {examples.map((pair, i) => <InputWithAction key={i} className="si-config-grouping-examples"
        action={<Button onClick={() => editExamples(examples.length === 1 ? [emptyExample] : examples.filter((_, j) => j !== i))}>移除</Button>}>
        <div className="si-config-grid si-config-grid-2">
          {(["parent", "child"] as const).map(key => (
            <label className="si-config-field" key={key}>
              <span>{i ? "第 " + (i + 1) + " 组" : ""}{key === "parent" ? "父" : "子"} SKU 示例</span>
              <input className="si-text-field" placeholder={key === "parent" ? "DEMO001CP" : "DEMO001CP01B, DEMO001CP02G"}
                value={pair[key]} onChange={event => editExamples(examples.map((row, j) =>
                  i === j ? { ...row, [key]: event.target.value } : row))} />
            </label>
          ))}
        </div>
      </InputWithAction>)}
      <div className="si-config-feed-actions">
        <Button onClick={generate} disabled={!expandExamples(examples).length}>{suggestion.isPending ? "正在生成…" : "自动生成规则"}</Button>
        {suggestion.isError && <span className="si-config-inline-error" role="alert">
          {suggestion.error instanceof Error ? suggestion.error.message : apiErrorMessage(suggestion.error, "规则生成失败。")}
        </span>}
        {suggestion.data && <span role="status">{suggestion.data.manual_only
          ? suggestion.data.summary || "保存后将按示例直接归组，现有规则保持不变。"
          : "已生成规则：" + (suggestion.data.summary || "按示例中的变体后缀匹配")}</span>}
      </div>
      {usesSkuRule(grouping) && <AdvancedRule rule={grouping.rule} legacy={!config?.mode && !suggestion.data?.rule}
        onChange={rule => { suggestion.reset(); onChange({ ...grouping, rule }); }} />}
    </>}
  </fieldset>;
}
