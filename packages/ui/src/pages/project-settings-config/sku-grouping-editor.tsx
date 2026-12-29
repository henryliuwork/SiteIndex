import { useMemo, useState } from "react";
import { keepPreviousData, useMutation, useQuery } from "@tanstack/react-query";
import type { SkuFamilyBasis, SkuGroupingConfig, SkuGroupingMode, SkuGroupingPreview, SkuGroupingRule, SkuRuleExample } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { Button, Chip, InfoTooltip, InputWithAction, Notice, SearchInput } from "../../components";
import { expandExamples, parseExamplePaste, modeLabels, recommendedSkuGroupingPattern, ruleLabels, simpleSkuParentSourceOptions } from "./sku-grouping-presets";
import { fetchSkuGroupingPreview, groupingMode, reasonItems, basisLabels, skuGroupingPreviewQueryKey, unmatchedLabels, usesSkuRule } from "./sku-grouping-preview";

type ResultView = "families" | "unmatched" | "pages" | "conflicts";

const emptyExample = { parent: "", child: "" };

function childSkus(child: string) {
  return new Set(child.split(/[\s,，、]+/).filter(Boolean));
}

function mergeExampleMappings(existingRows: SkuRuleExample[], additions: readonly { parent: string; child: string }[]): SkuRuleExample[] {
  const groups = new Map<string, Set<string>>();
  // 未填父项的草稿不参与有效映射，批量操作时仍需保留。
  const pending = existingRows.filter(row => !row.parent.trim() && row.child.trim());
  for (const row of existingRows) {
    const parent = row.parent.trim();
    if (!parent) continue;
    const children = groups.get(parent) ?? new Set<string>();
    for (const sku of childSkus(row.child)) children.add(sku);
    groups.set(parent, children);
  }
  const assigned = new Set<string>();
  for (const row of additions) {
    const parent = row.parent.trim();
    const child = row.child.trim();
    if (!parent || !child || parent === child) continue;
    assigned.add(child);
    for (const [oldParent, children] of groups) {
      if (oldParent !== parent && children.delete(child) && !children.size) groups.delete(oldParent);
    }
    const children = groups.get(parent) ?? new Set<string>();
    children.add(child);
    groups.set(parent, children);
  }
  const rows = Array.from(groups, ([parent, children]) => ({ parent, child: [...children].join(", ") }));
  for (const row of pending) {
    const remaining = [...childSkus(row.child)].filter(child => !assigned.has(child));
    if (remaining.length) rows.push({ parent: "", child: remaining.join(", ") });
  }
  return rows.length ? rows : [emptyExample];
}

function PreviewResults({ preview, examples, onApply, onFill }: {
  preview: SkuGroupingPreview;
  examples: SkuRuleExample[];
  onApply: (pairs: SkuRuleExample[]) => void;
  onFill: (sku: string) => void;
}) {
  const [selectedRecommendedSkus, setSelectedRecommendedSkus] = useState<Set<string>>(new Set());
  const [view, setView] = useState<ResultView>("families");
  const [basis, setBasis] = useState<SkuFamilyBasis | "all">("all");
  const [search, setSearch] = useState("");
  const [unmatchedSearch, setUnmatchedSearch] = useState("");
  const [reason, setReason] = useState("");
  const pages = preview.page_discovered ?? 0;
  const issues = (preview.conflicts?.length ?? 0) + (preview.collisions?.length ?? 0);
  const current = view === "conflicts" && !issues ? "families" : view;
  const views: [ResultView, string, number][] = [
    ["families", "已归组家族", preview.parents], ["unmatched", "Feed 未归组", preview.unmatched], ["pages", "页面发现", pages],
  ];
  if (issues) views.push(["conflicts", "冲突与跳过", issues]);
  const reasons = reasonItems(preview.by_reason && { manual: 0, title_prefix: 0, ...preview.by_reason });
  const samples = preview.samples.filter(sample =>
    (basis === "all" || (sample.basis ?? sample.reason) === basis)
    && [sample.parent, sample.title, ...sample.children].some(value => value?.toLowerCase().includes(search.toLowerCase())));
  const unmatched = preview.unmatched_samples?.filter(item =>
    (!reason || item.reason === reason) && [item.sku, item.title].some(value => value?.toLowerCase().includes(unmatchedSearch.toLowerCase())));
  const assigned = new Map(expandExamples(examples).map(({ child, parent }) => [child, parent]));
  const recommendableItems = (unmatched ?? []).flatMap(item => {
    const parent = item.suggested_parent?.trim();
    const child = item.sku.trim();
    return parent && child && parent !== child && assigned.get(child) !== parent ? [{ parent, child }] : [];
  });
  const selected = recommendableItems.filter(item => selectedRecommendedSkus.has(item.child));
  const partial = selected.length > 0 && selected.length < recommendableItems.length;
  const apply = (pairs: SkuRuleExample[]) => {
    onApply(pairs);
    setSelectedRecommendedSkus(new Set());
  };
  return <>
    <div className="si-config-grouping-stats">
      <span>父 SKU<strong>{preview.parents}</strong></span>
      <span>已归组子 SKU<strong>{preview.children}</strong></span>
      <span>Feed 未归组<strong>{preview.unmatched}</strong></span>
      <span>页面发现暂不处理<strong>{pages}</strong></span>
    </div>
    <div className="si-config-feed-actions" role="group" aria-label="结果分类">
      {views.map(([key, label, count]) => <button key={key} type="button" className="si-config-basis"
        aria-pressed={current === key} onClick={() => setView(key)}>{label} ({count})</button>)}
    </div>
    {current === "families" && <>
      <SearchInput label="搜索分组预览" placeholder="父 SKU、商品标题或子 SKU" value={search} onSearch={setSearch} />
      <div className="si-config-feed-actions" role="group" aria-label="识别依据">
        <button type="button" className="si-config-basis" aria-pressed={basis === "all"} onClick={() => setBasis("all")}>全部</button>
        {reasons.map(item => <button key={item.basis} type="button" className="si-config-basis" aria-pressed={basis === item.basis}
          onClick={() => setBasis(item.basis)}>{item.label} {item.value}</button>)}
      </div>
      {samples.length ? <ul className="si-config-grouping-results" aria-label="分组样例">
        {samples.map(sample => {
          const evidence = sample.basis ?? sample.reason;
          return <li key={sample.parent}>
            <span className="si-config-family-title">
              <strong>{sample.parent}</strong>
              {sample.title && sample.title !== sample.parent && <span>{sample.title}</span>}
              <small>{sample.children.length} 变体 · {sample.children.join("、")}</small>
            </span>
            {evidence && <Chip tone="info">{basisLabels[evidence]}</Chip>}
          </li>;
        })}
      </ul> : <p>{preview.samples.length ? "没有匹配的分组样例。" : preview.parents ? "未返回分组样例。" : "当前未识别到父子 SKU 分组。"}</p>}
    </>}
    {current === "unmatched" && <>
      <div className="si-config-feed-actions">
        <SearchInput label="搜索未归组 SKU" placeholder="SKU 或商品标题" value={unmatchedSearch} onSearch={setUnmatchedSearch} />
        <select className="si-text-field" aria-label="未归组原因" value={reason} onChange={event => setReason(event.target.value)}>
          <option value="">全部原因</option>
          {Object.entries(unmatchedLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </div>
      {recommendableItems.length > 0 && <div className="si-config-recommend-bar">
        <label className="si-config-recommend-select-all">
          <input type="checkbox" checked={selected.length === recommendableItems.length}
            ref={input => { if (input) input.indeterminate = partial; }}
            onChange={event => setSelectedRecommendedSkus(new Set(event.target.checked ? recommendableItems.map(item => item.child) : []))} />
          <span>全选推荐（{selected.length}/{recommendableItems.length}）</span>
        </label>
        <div className="si-config-feed-actions">
          {partial && <Button size="small" variant="primary" onClick={() => apply(selected)}>匹配已勾选（{selected.length}）</Button>}
          <Button size="small" variant={partial ? "secondary" : "primary"} onClick={() => apply(recommendableItems)}>一键匹配全部推荐（{recommendableItems.length}）</Button>
        </div>
      </div>}
      {unmatched?.length ? <ul className="si-config-grouping-results" aria-label="未归组 SKU 样例">{unmatched.map(item => {
        const child = item.sku.trim();
        const parent = item.suggested_parent?.trim();
        const recommended = Boolean(parent && parent !== child && child);
        const applied = recommended && assigned.get(child) === parent;
        return <li key={item.sku}>
          <div className="si-config-heading-inline">
            {recommended && <input type="checkbox" aria-label={`选择推荐归组 ${item.sku}`} disabled={applied}
              checked={applied || selectedRecommendedSkus.has(child)}
              onChange={event => {
                const next = new Set(selectedRecommendedSkus);
                if (event.target.checked) next.add(child); else next.delete(child);
                setSelectedRecommendedSkus(next);
              }} />}
            <span className="si-config-family-title"><strong>{item.sku}</strong>{item.title}
              <small>{unmatchedLabels[item.reason]}</small>
              {recommended && <strong className="si-config-recommended-parent">建议父项：{parent}</strong>}
            </span>
          </div>
          {recommended && parent
            ? <Button size="small" disabled={applied} onClick={() => apply([{ parent, child }])}>{applied ? "已采纳" : "采纳推荐"}</Button>
            : <Button size="small" onClick={() => onFill(child)}>加入示例</Button>}
        </li>;
      })}</ul> : <p>{preview.unmatched && !preview.unmatched_samples?.length ? "未返回未归组样例。" : "没有匹配的未归组 SKU。"}</p>}
    </>}
    {current === "pages" && <>
      <p>页面发现商品仅包含单页主 SKU，暂不参与子变体识别；进入商品 Feed 后将自动转为 Feed 归组。</p>
      {preview.page_discovered_samples?.length ? <ul className="si-config-grouping-results" aria-label="页面发现产品">
        {preview.page_discovered_samples.map(item => <li key={item.sku}>
          <span className="si-config-family-title"><strong>{item.sku}</strong>{item.title}</span>
          <Chip tone="neutral">页面发现产品，暂不处理</Chip>
        </li>)}
      </ul> : <p>{pages ? "未返回页面发现样例。" : "暂无页面发现商品。"}</p>}
    </>}
    {current === "conflicts" && <div className="si-config-grouping-results si-config-grid">
      {!!preview.conflicts?.length && <>
        <strong>识别依据冲突（{preview.conflicts.length}）</strong>
        <ul>{preview.conflicts.map(item => <li key={item.sku}>
          <span className="si-config-family-title"><strong>{item.sku}</strong>
            采用{basisLabels[item.chosen_basis ?? item.chosen_reason]} {item.chosen_parent}，命名规则推断为 {item.rule_parent}
          </span>
          <Button size="small" onClick={() => onApply([{ parent: item.rule_parent, child: item.sku }])}>加入手动归组</Button>
        </li>)}</ul>
      </>}
      {!!preview.collisions?.length && <>
        <strong>父 SKU 同名跳过（{preview.collisions.length}）</strong>
        <ul>{preview.collisions.map(({ parent, children }) => <li key={parent}>
          <span className="si-config-family-title"><strong>{parent}</strong>{children.join("、") || "未提供子 SKU 明细"}</span>
          <Button size="small" disabled={!children.length} onClick={() => onFill(children.join(", "))}>加入手动归组</Button>
        </li>)}</ul>
      </>}
    </div>}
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

const defaultGrouping: SkuGroupingConfig = { enabled: false, rule: { type: "regex", value: recommendedSkuGroupingPattern } };

export function SkuGroupingEditor({ id, config, onChange, error, saving }: {
  id: string; config?: SkuGroupingConfig; onChange: (config: SkuGroupingConfig) => void; error: string | null; saving: boolean;
}) {
  const grouping = config ?? defaultGrouping;
  const mode = groupingMode(grouping);
  // 保留当前编辑行的原始文本，外部回读或放弃草稿后改用配置中的示例。
  const [draft, setDraft] = useState<{ source?: SkuRuleExample[]; rows: SkuRuleExample[] } | null>(null);
  const examples = useMemo(() => draft && draft.source === config?.examples
    ? draft.rows : mergeExampleMappings(config?.examples ?? [], []), [draft, config?.examples]);
  const [exampleSearch, setExampleSearch] = useState("");
  const term = exampleSearch.trim().toLowerCase();
  const visibleExamples = examples.map((pair, i) => ({ pair, i })).filter(({ pair }) =>
    !term || pair.parent.toLowerCase().includes(term) || pair.child.toLowerCase().includes(term));
  const mappings = expandExamples(examples).filter(pair => pair.parent !== pair.child);
  const configuredGroupCount = new Set(mappings.map(pair => pair.parent)).size;
  const configuredChildCount = new Set(mappings.map(pair => pair.child)).size;
  const [paste, setPaste] = useState("");
  const [pasteError, setPasteError] = useState("");
  const [pasting, setPasting] = useState(false);
  const [undo, setUndo] = useState<{ previousRule: SkuGroupingRule; generated: SkuGroupingRule } | null>(null);
  const preview = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, grouping),
    queryFn: () => fetchSkuGroupingPreview(api, id, grouping),
    enabled: mode !== "off" && !error,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const automatic: SkuGroupingConfig = { ...grouping, mode: "auto", enabled: true, use_title_prefix: true };
  const upgrade = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, automatic),
    queryFn: () => fetchSkuGroupingPreview(api, id, automatic),
    enabled: mode === "rule" && !config?.mode && Boolean(api.sku?.previewFamilies),
    retry: false,
  });
  const counts = upgrade.data?.by_reason;
  const canUpgrade = mode === "rule" && !config?.mode && counts && (counts.parent_sku || counts.item_group || counts.same_page || counts.title_prefix);
  const suggestion = useMutation({
    mutationFn: async (pairs: SkuRuleExample[]) => {
      if (!api.sku?.suggestRule) throw new Error("当前版本不支持生成规则，请更新桌面应用。");
      const result = await api.sku.suggestRule(id, pairs, {
        mode, existing_rule: grouping.rule, use_title_prefix: grouping.use_title_prefix,
      });
      if (!result.ok || (!result.rule && !result.manual_only)) throw new Error(result.reason || "无法推断规则，请核对示例。");
      return result;
    },
  });
  const editExamples = (rows: SkuRuleExample[]) => {
    suggestion.reset();
    const pairs = expandExamples(rows);
    const examples = pairs.length || grouping.examples ? pairs : undefined;
    setDraft({ source: examples, rows });
    if (examples) onChange({ ...grouping, examples });
  };
  const changeMode = (next: SkuGroupingMode) => onChange({
    ...grouping, mode: next, enabled: next !== "off",
    ...(next === "auto" && { use_title_prefix: grouping.use_title_prefix ?? true }),
  });
  const applyMappings = (pairs: SkuRuleExample[]) => {
    setExampleSearch("");
    editExamples(mergeExampleMappings(examples, pairs));
  };
  const fillChild = (sku: string) => {
    setExampleSearch("");
    if (examples.some(row => childSkus(row.child).has(sku))) return;
    editExamples(mergeExampleMappings([...examples, { parent: "", child: sku }], []));
  };
  const importExamples = () => {
    try {
      const rows = parseExamplePaste(paste);
      applyMappings(expandExamples(rows));
      setPaste("");
      setPasteError("");
      setPasting(false);
    } catch (err) {
      setPasteError(err instanceof Error ? err.message : "请核对粘贴格式。");
    }
  };
  const generate = () => {
    const previousRule = grouping.rule;
    suggestion.mutate(expandExamples(examples), {
      onSuccess: ({ rule, manual_only }) => {
        if (!rule || manual_only) return;
        setUndo({ previousRule, generated: rule });
        onChange({ ...grouping, rule });
      },
    });
  };
  const strategy = <div className="si-config-grid">
    <div className="si-config-feed-actions" role="radiogroup" aria-label="识别方式">
      <strong>识别方式</strong>
      {(["auto", "rule", "off"] as const).map(value => <label key={value} className="si-config-check">
        <input type="radio" name="skuGroupingMode" checked={mode === value} onChange={() => changeMode(value)} />
        {modeLabels[value]}{value === "auto" && "（推荐）"}
      </label>)}
    </div>
    {mode === "off" && <span className="si-config-field-hint">未启用父子 SKU 分组，商品按独立 SKU 展示。</span>}
    {mode === "auto" && <div><Chip>内置：Feed 变体结构 · 父子字段 · 同商品页</Chip></div>}
    {mode !== "off" && <div className="si-config-heading-inline">
      <label className="si-config-check">
        <input type="checkbox" checked={grouping.use_title_prefix ?? false}
          onChange={event => onChange({ ...grouping, use_title_prefix: event.target.checked })} />
        {mode === "auto" ? "结合商品标题前缀共同识别" : "结合商品标题前缀补充识别"}
      </label>
      <InfoTooltip label="标题前缀识别说明" content="结合标题前缀、SKU 型号和颜色、尺码等变体特征识别同一商品。" />
    </div>}
    {mode === "auto" && <div className="si-config-heading-inline">
      <label className="si-config-check">
        <input type="checkbox" checked={grouping.use_fallback_rule ?? false}
          onChange={event => onChange({ ...grouping, use_fallback_rule: event.target.checked })} />
        启用补充命名规则
      </label>
      <InfoTooltip label="补充命名规则说明" content="仅聚合至少 2 个同族变体，或将变体归入已知父项，不拆分独立单品。" />
    </div>}
    {Boolean(canUpgrade) && upgrade.data && <Notice tone="info"
      title="检测到 Feed 变体信息"
      action={<Button size="small" onClick={() => onChange(automatic)}>切换为自动识别</Button>}>
      {preview.data && "当前归组 " + preview.data.children + " 个子 SKU · "}自动识别可归组 {upgrade.data.children} 个子 SKU
    </Notice>}
  </div>;

  return <fieldset className="si-config-grid si-config-grouping" disabled={saving || suggestion.isPending}>
    {mode === "off" ? strategy : <div className="si-config-grouping-workbench">
      <div className="si-config-grid si-config-grouping-controls">
        {strategy}
        <section className="si-config-subblock">
          <div className="si-config-card-header">
            <div className="si-config-heading-inline">
              <strong>手动指定归组</strong>
              {configuredGroupCount > 0 && <Chip tone="neutral">{configuredGroupCount} 组 · {configuredChildCount} 子 SKU</Chip>}
              <InfoTooltip label="手动指定归组说明" content="填写后直接按父子映射预览，保存配置后生效。无需生成正则，不会影响其他已识别商品。" />
            </div>
            <div className="si-config-feed-actions">
              <Button size="small" aria-expanded={pasting} onClick={() => setPasting(!pasting)}>批量粘贴</Button>
              <Button size="small" onClick={() => { setExampleSearch(""); editExamples([...examples, emptyExample]); }}>+ 添加一组</Button>
            </div>
          </div>
          {pasting && <div className="si-config-grid">
            <textarea className="si-config-textarea" rows={4} aria-label="批量粘贴示例"
              placeholder={"每行一组，例如 DEMO001CP: DEMO001CP01B, DEMO001CP02G\nDMBF125CP -> DMBF125CP01B"}
              value={paste} onChange={event => { setPaste(event.target.value); setPasteError(""); }} />
            {pasteError && <span role="alert" className="si-config-inline-error">{pasteError}</span>}
            <div className="si-config-feed-actions"><Button disabled={!paste.trim()} onClick={importExamples}>导入示例</Button></div>
          </div>}
          {(examples.length >= 4 || term) && <SearchInput label="搜索手动归组" placeholder="筛选父 SKU 或子 SKU" value={exampleSearch} onSearch={setExampleSearch} />}
          <div className="si-config-grouping-examples-panel">
            <div className="si-config-example-header" aria-hidden="true">
              <span>序号</span><span>父 SKU</span><span>子 SKU（支持逗号分隔多个）</span><span>操作</span>
            </div>
            {visibleExamples.map(({ pair, i }) => <InputWithAction key={i}
              action={<Button size="small" onClick={() => editExamples(examples.length === 1 ? [emptyExample] : examples.filter((_, j) => j !== i))}>移除</Button>}>
              <div className="si-config-example-fields">
                <span aria-hidden="true">{i + 1}</span>
                {(["parent", "child"] as const).map(key => (
                  <div className="si-config-example-input" key={key}>
                    <input className="si-text-field" placeholder={key === "parent" ? "DEMO001CP" : "DEMO001CP01B"}
                      autoFocus={key === "parent" && i > 0 && i === examples.length - 1 && pair === emptyExample}
                      aria-label={`${i ? "第 " + (i + 1) + " 组" : ""}${key === "parent" ? "父" : "子"} SKU 示例`}
                      value={pair[key]} onChange={event => editExamples(examples.map((row, j) =>
                        i === j ? { ...row, [key]: event.target.value } : row))} />
                    {key === "child" && <span>{childSkus(pair.child).size} 个</span>}
                  </div>
                ))}
              </div>
            </InputWithAction>)}
            {!visibleExamples.length && <span className="si-config-field-hint">没有匹配的手动归组。</span>}
          </div>
          {examples.length > 1 && <div><Button size="small" variant="quiet" onClick={() => { setExampleSearch(""); editExamples([emptyExample]); }}>清空全部</Button></div>}
        </section>
        {usesSkuRule(grouping) && <section className="si-config-subblock">
          <div className="si-config-card-header">
            <strong>{mode === "auto" ? "补充命名规则" : "SKU 命名规则"}</strong>
            <div className="si-config-feed-actions">
              <Button size="small" onClick={generate} disabled={!!error || !expandExamples(examples).length}>
                {suggestion.isPending ? "正在生成…" : "自动生成规则"}
              </Button>
              {undo && undo.generated === grouping.rule && <Button size="small" onClick={() => {
                onChange({ ...grouping, rule: undo.previousRule });
                setUndo(null);
                suggestion.reset();
              }}>恢复原规则</Button>}
            </div>
          </div>
          {suggestion.isError && <span className="si-config-inline-error" role="alert">
            {suggestion.error instanceof Error ? suggestion.error.message : apiErrorMessage(suggestion.error, "规则生成失败。")}
          </span>}
          {suggestion.data && <span role="status">{suggestion.data.manual_only
            ? suggestion.data.summary || "保存后将按示例直接归组，现有规则保持不变。"
            : "已生成规则。" + (suggestion.data.preserved_existing_rule ? "已保留原有规则并合并新增规则。" : "")
              + (suggestion.data.summary || "按示例中的变体后缀匹配。")}</span>}
          <AdvancedRule rule={grouping.rule} legacy={!config?.mode && !suggestion.data?.rule}
            onChange={rule => { suggestion.reset(); onChange({ ...grouping, rule }); }} />
        </section>}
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
          </div> : preview.data && <PreviewResults preview={preview.data} examples={examples} onApply={applyMappings} onFill={fillChild} />}
      </div>
    </div>}
  </fieldset>;
}
