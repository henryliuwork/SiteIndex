import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";
import type { CategoryMatchType, CategoriesConfig, CategoryPreview, ListQuery, ManualCategory, SiteConfig } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, DataTable, Drawer, DrawerFooter, DrawerSection, SearchInput, InfoTooltip, InputWithAction, Notice, ProjectHeader, ProjectTabPanel, useToast } from "../components";
import { sortRows } from "../components/utils";
import type { ColumnDef } from "@tanstack/react-table";
import { categoryUrlPatternError, joinCategoryUrlPatterns, splitCategoryUrlPatterns } from "./project-settings-categories/url-patterns";
import "./project-settings-categories/page.css";
import { useSettingsNavigation, type SettingsEditor } from "./project-settings-config/unsaved-navigation";
import "./project-settings-config/page.css";

const settingsTabs = [
  { value: "config", label: "配置" }, { value: "categories", label: "分类" }, { value: "files", label: "本地文件" },
] as const;
const matchTypeOptions: { value: CategoryMatchType; label: string }[] = [
  { value: "product_type_contains", label: "product_type 包含" }, { value: "sku_prefix", label: "SKU 前缀" },
  { value: "url_contains", label: "URL 包含" }, { value: "skus", label: "指定 SKU" },
];
const matchingModes = [
  { value: "url_rule", title: "URL 规则", hint: "Shopify · WooCommerce", detail: "按分类页路径识别，支持多个前缀。" },
  { value: "feed", title: "Feed 分类字段", hint: "依赖 feed 质量", detail: "读取 feed 的 product_type 或 google_product_category 分类层级。" },
  { value: "manual", title: "手动配置", hint: "适合 Magento 等", detail: "逐个填写分类名、分类页 URL 和匹配规则；规则按顺序匹配。" },
] as const;

type CategoryRow = ManualCategory & { rowId: string; skuCount: number };

function cloneConfig(value: CategoriesConfig): CategoriesConfig {
  return { ...value, manual: value.manual?.map((category) => ({ ...category, match: category.match.map((rule) => ({ ...rule })) })) };
}

function SettingsNav({ id }: { id: string }) {
  return <nav className="si-category-subtabs" aria-label="设置分区">{settingsTabs.map((tab) => <Link key={tab.value} to={`/p/${id}/settings/${tab.value}`} className={tab.value === "categories" ? "active" : ""} aria-current={tab.value === "categories" ? "page" : undefined}>{tab.label}</Link>)}</nav>;
}

function modeDescription(mode: CategoriesConfig["mode"]): string {
  return matchingModes.find((item) => item.value === mode)?.title ?? "分类识别";
}

function categorySlug(url: string): string {
  const path = url.split(/[?#]/, 1)[0] ?? url;
  const segment = path.split("/").filter(Boolean).at(-1) ?? "new-category";
  return segment.replace(/\.html?$/i, "").replace(/[^a-z0-9-]+/gi, "-").replace(/^-|-$/g, "").toLowerCase() || "new-category";
}

// Core stores the complete categories object, so include the latest persisted watched list in the same save.
type CategoriesSaveConfig = CategoriesConfig & Pick<SiteConfig["categories"], "watched">;

export function ProjectSettingsCategoriesPage({ embedded = false, onConfigSaved, onDirtyChange, editorRef }: { embedded?: boolean; onConfigSaved?: (config: SiteConfig, revision?: string) => void; onDirtyChange?: (dirty: boolean) => void; editorRef?: RefObject<SettingsEditor | null> } = {}) {
  const { id = "demo" } = useParams<{ id: string }>();
  const queryClient = useQueryClient();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const configQuery = useQuery({ queryKey: ["categories", id], queryFn: () => api.categories.get(id) });
  const [draft, setDraft] = useState<CategoriesConfig | null>(null);
  const [preview, setPreview] = useState<CategoryPreview | null>(null);
  const [previewedRuleKey, setPreviewedRuleKey] = useState<string | null>(null);
  const [showRuleError, setShowRuleError] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [candidateSearch, setCandidateSearch] = useState("");
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null);
  const beforeEdit = useRef<CategoriesConfig | null>(null);
  const editCategory = (index: number) => { beforeEdit.current = draft; setSelectedIndex(index); };
  const [query, setQuery] = useState<ListQuery>({ page: 1, pageSize: 20 });
  const draftRef = useRef(draft);
  draftRef.current = draft;

  const baseline = useRef<CategoriesConfig | null>(null);
  const revision = useRef<string | undefined>(undefined);
  const initializedId = useRef<string | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  useEffect(() => {
    if (!configQuery.data) return;
    if (initializedId.current === id && JSON.stringify(draftRef.current) !== JSON.stringify(baseline.current)) return;
    initializedId.current = id;
    revision.current = configQuery.data.revision;
    const { revision: _revision, ...config } = configQuery.data;
    baseline.current = cloneConfig(config);
    const initial = cloneConfig(config);
    setDraft(initial);
    let current = true;
    setPreviewing(true);
    void api.categories.preview(id, initial).then((result) => {
      if (current) {
        setPreview(result);
        setPreviewedRuleKey(initial.mode === "url_rule" ? initial.url_pattern ?? "" : null);
      }
    }).catch((error: unknown) => {
      if (current) toast.error("分类预览失败：" + apiErrorMessage(error, "请稍后重试"));
    }).finally(() => {
      if (current) setPreviewing(false);
    });
    return () => { current = false; };
  }, [configQuery.data, id, toast]);

  const updateCategory = useCallback((index: number, patch: Partial<ManualCategory>) => {
    setDraft((current) => current ? {
      ...current,
      manual: (current.manual ?? []).map((category, rowIndex) => rowIndex === index ? { ...category, ...patch } : category),
    } : current);
  }, []);
  const updateMatch = useCallback((index: number, ruleIndex: number, patch: Partial<ManualCategory["match"][number]>) => {
    setDraft((current) => current ? {
      ...current,
      manual: (current.manual ?? []).map((category, rowIndex) => rowIndex === index ? {
        ...category,
        match: category.match.map((rule, itemIndex) => itemIndex === ruleIndex ? { ...rule, ...patch } : rule),
      } : category),
    } : current);
  }, []);

  const rows = useMemo<CategoryRow[]>(() => (draft?.manual ?? []).map((category, index) => ({
    ...category, rowId: "category-" + index, skuCount: preview?.categories.find((item) => item.slug === category.slug)?.sku_count ?? 0,
  })), [draft?.manual, preview]);
  const sortedRows = useMemo(() => sortRows(rows, query.sort, (row, field) => {
    switch (field) {
      case "url": return row.url;
      case "skuCount": return row.skuCount;
      default: return undefined;
    }
  }), [query.sort, rows]);
  const urlPatterns = splitCategoryUrlPatterns(draft?.url_pattern);
  const urlRuleError = draft?.mode === "url_rule" ? categoryUrlPatternError(urlPatterns) : null;
  const updateUrlPatterns = (patterns: string[]) => setDraft((current) => current ? { ...current, url_pattern: joinCategoryUrlPatterns(patterns) } : current);
  const candidates = (preview?.candidates ?? []).filter(candidate => candidate.url.toLowerCase().includes(candidateSearch.toLowerCase()));
  const selected = selectedIndex === null ? null : rows[selectedIndex] ?? null;
  const columns = useMemo<ColumnDef<CategoryRow, unknown>[]>(() => [
    { id: "category", header: "分类", meta: { width: 280, grow: 2, minWidth: 200, text: "single" }, cell: ({ row }) => <div className="si-category-name-cell"><strong>{row.original.name || "未命名分类"}</strong><code>{row.original.slug}</code></div> },
    { id: "url", accessorKey: "url", header: "分类页 URL", meta: { width: 320, grow: 2, minWidth: 220, text: "single" }, cell: ({ row }) => <code className="si-category-url-cell">{row.original.url || "—"}</code> },
    { id: "match", header: "匹配规则（满足任一条）", meta: { width: 220, grow: 1, minWidth: 160, text: "single" }, cell: ({ row }) => <div className="si-category-rule-list">{row.original.match.length ? row.original.match.map((rule, index) => <span className="si-category-rule-chip" key={`${row.original.rowId}-${index}`}>{matchTypeOptions.find((option) => option.value === rule.type)?.label} “{rule.value}”</span>) : <span className="si-muted">未设置</span>}</div> },
    { id: "skuCount", accessorKey: "skuCount", header: "SKU", meta: { width: 88, grow: 0, minWidth: 80, align: "end", text: "single" }, cell: ({ getValue }) => <Chip tone={Number(getValue()) > 0 ? "ok" : "warn"}>{Number(getValue()).toLocaleString("zh-CN")}</Chip> },
    { id: "actions", header: "操作", meta: { width: 88, grow: 0, minWidth: 80, text: "single" }, cell: ({ row }) => <Button size="small" variant="quiet" onClick={() => editCategory(Number(row.original.rowId.slice(9)))}>编辑</Button> },
  ], []);

  const previewConfig = async () => {
    if (!draft || previewing) return;
    if (urlRuleError) { setShowRuleError(true); toast.error(urlRuleError); return; }
    setPreviewing(true);
    try {
      setPreview(await api.categories.preview(id, draft));
      setPreviewedRuleKey(draft.mode === "url_rule" ? draft.url_pattern ?? "" : null);
      toast.success("分类预览结果已更新。");
    } catch (error) {
      toast.error("分类预览失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setPreviewing(false);
    }
  };

  const saveConfig = async () => {
    if (!draft || saving) return false;
    if (urlRuleError) { setShowRuleError(true); toast.error(urlRuleError); return false; }
    const categories = draft.manual ?? [];
    if (draft.mode === "manual" && categories.some((category) => !category.name.trim() || !category.slug.trim() || !category.url.trim() || category.match.length === 0 || category.match.some((rule) => !rule.value.trim()))) {
      toast.error("请补齐分类名、slug、分类页 URL 和至少一条匹配规则。");
      return false;
    }
    if (!revision.current && !isMockApi) { setSaveError(new Error("当前版本无法安全保存分类配置，请更新软件。")); return false; }
    setSaving(true);
    try {
      const latestProject = await api.projects.get(id);
      const configToSave: CategoriesSaveConfig = {
        ...draft,
        watched: latestProject.config.categories.watched,
      };
      const result = await api.categories.save(id, configToSave, revision.current ? { revision: revision.current } : undefined);
      setPreview(result);
      setPreviewedRuleKey(draft.mode === "url_rule" ? draft.url_pattern ?? "" : null);
      const refreshed = await api.projects.get(id);
      baseline.current = cloneConfig(refreshed.config.categories);
      revision.current = refreshed.config_revision;
      setDraft(cloneConfig(refreshed.config.categories));
      draftRef.current = cloneConfig(refreshed.config.categories);
      setSaveError(null);
      onConfigSaved?.(refreshed.config, refreshed.config_revision);
      queryClient.setQueryData(projectQueryKeys.detail(id), refreshed);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["categories", id] }),
        queryClient.invalidateQueries({ queryKey: ["inventory-summary", id] }),
        queryClient.invalidateQueries({ queryKey: ["products", id] }),
        invalidateProjectSummary(queryClient, id),
      ]);
      toast.success("分类配置已保存并重新归类。");
      return true;
    } catch (error) {
      setSaveError(error);
      toast.error("分类配置保存失败：" + apiErrorMessage(error, "请稍后重试"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const dirty = Boolean(draft && baseline.current && JSON.stringify(draft) !== JSON.stringify(baseline.current));
  const discard = () => { setDraft(baseline.current ? cloneConfig(baseline.current) : null); setSelectedIndex(null); onDirtyChange?.(false); };
  const reload = async () => {
    try {
      const latest = await api.categories.get(id);
      revision.current = latest.revision;
      const { revision: _revision, ...config } = latest;
      baseline.current = cloneConfig(config); setDraft(cloneConfig(config)); setSaveError(null);
      toast.success("已载入最新分类配置。");
    } catch (error) { setSaveError(error); toast.error(apiErrorMessage(error, "载入最新分类配置失败。")); }
  };
  useEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useEffect(() => {
    if (editorRef) editorRef.current = { save: saveConfig, discard };
  });
  const navigation = useSettingsNavigation(!embedded && dirty, { save: saveConfig, discard });

  const addCategory = (url = "") => {
    const slug = categorySlug(url || "new-category");
    const index = draft?.manual?.length ?? 0;
    setDraft((current) => current ? { ...current, mode: "manual", manual: [...(current.manual ?? []), { slug, name: "", url, match: [{ type: "url_contains", value: slug }] }] } : current);
    editCategory(index);
  };

  const addCandidate = (url: string) => {
    if ((draft?.manual ?? []).some((category) => category.url === url)) return;
    const slug = categorySlug(url);
    const name = slug.split("-").filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
    const index = draft?.manual?.length ?? 0;
    setDraft((current) => current ? { ...current, mode: "manual", manual: [...(current.manual ?? []), { slug, name, url, match: [{ type: "url_contains", value: slug }] }] } : current);
    editCategory(index);
  };

  const importFeedCategories = () => {
    const available = preview?.categories ?? [];
    if (!available.length) return;
    setDraft((current) => {
      if (!current) return current;
      const existing = new Set((current.manual ?? []).map((category) => category.url));
      const imported = available.filter((category) => !existing.has(category.url)).map((category) => ({
        slug: category.slug, name: category.name, url: category.url,
        match: [{ type: "product_type_contains" as const, value: category.name }],
      }));
      return { ...current, mode: "manual", manual: [...(current.manual ?? []), ...imported] };
    });
  };

  const removeCategory = (index: number) => {
    setDraft((current) => current ? { ...current, manual: (current.manual ?? []).filter((_, itemIndex) => itemIndex !== index) } : current);
    setSelectedIndex(null);
  };

  if (projectQuery.isLoading) return embedded ? <section id="categories" className="si-category-embedded" aria-labelledby="categories-heading"><h2 id="categories-heading">分类设置</h2><div className="si-query-loading" role="status">正在加载项目信息…</div></section> : <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !projectQuery.data) return embedded ? <section id="categories" className="si-category-embedded" aria-labelledby="categories-heading"><h2 id="categories-heading">分类设置</h2><ApiErrorNotice label="项目信息加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} /></section> : <ApiErrorNotice page label="项目分类设置页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  const project = projectQuery.data.summary;
  const sectionActions = <><Button disabled={previewing} onClick={() => void previewConfig()}>{previewing ? "预览中…" : "预览匹配结果"}</Button><Button variant="primary" disabled={saving} onClick={() => void saveConfig()}>{saving ? "保存中…" : "保存并重新归类"}</Button></>;
  if (configQuery.isError) return embedded
    ? <section id="categories" className="si-category-embedded" aria-labelledby="categories-heading"><h2 id="categories-heading">分类设置</h2><ApiErrorNotice label="分类配置加载失败。" error={configQuery.error} onRetry={() => void configQuery.refetch()} /></section>
    : <div className="si-page si-category-page"><ProjectHeader project={project} activeTab="settings" hasTabPanel /><ProjectTabPanel projectId={project.id} tab="settings"><SettingsNav id={id} /><ApiErrorNotice label="分类配置加载失败。" error={configQuery.error} onRetry={() => void configQuery.refetch()} /></ProjectTabPanel></div>;
  if (configQuery.isLoading || !draft) return embedded ? <section id="categories" className="si-category-embedded" aria-labelledby="categories-heading"><h2 id="categories-heading">分类设置</h2><div className="si-query-loading" role="status">正在加载分类设置…</div></section> : <div className="si-page-loading" role="status">正在加载分类设置…</div>;

  const categoryContent = <>
    {navigation.dialog}
    {saveError != null && <Notice tone="warn" title="分类保存失败，草稿已保留" action={<><Button onClick={() => void reload()}>载入最新配置</Button><Button onClick={() => void saveConfig()}>重试</Button></>}>{apiErrorMessage(saveError, "配置可能已被外部修改。")}</Notice>}
    <section className="si-category-mode-section"><h2>分类识别方式</h2><div className="si-category-mode-grid">{matchingModes.map((mode) => <div key={mode.value} className={`si-category-mode-card${draft.mode === mode.value ? " active" : ""}`}>
      <div className="si-category-mode-title"><Button aria-pressed={draft.mode === mode.value} aria-describedby={`category-mode-detail-${mode.value}`} variant={draft.mode === mode.value ? "primary" : "secondary"} onClick={() => { setShowRuleError(false); setDraft((current) => current ? { ...current, mode: mode.value } : current); }}>{mode.title}</Button><Chip tone={draft.mode === mode.value ? "ok" : "neutral"}>{draft.mode === mode.value ? "当前" : mode.hint}</Chip></div>
      <span id={`category-mode-detail-${mode.value}`}>{mode.detail}</span>
    </div>)}</div></section>
    {draft.mode === "url_rule" && <section className="si-category-url-rule">
      <div className="si-category-url-rule-heading"><strong>分类 URL 前缀</strong><InfoTooltip label="分类 URL 前缀说明" content="每条规则用 {slug} 表示分类名；按列表顺序匹配，可填写 /shop/{slug} 等路径。" /></div>
      <div className="si-category-url-rule-list">{urlPatterns.map((pattern, index) => <InputWithAction key={index} action={<Button size="small" variant="quiet" aria-label={`删除分类 URL 规则 ${index + 1}`} disabled={urlPatterns.length === 1} onClick={() => updateUrlPatterns(urlPatterns.filter((_, itemIndex) => itemIndex !== index))}>删除</Button>}>
        <input className="si-text-field" aria-label={`分类 URL 规则 ${index + 1}`} value={pattern} placeholder={index === 0 ? "/shop/{slug}" : "/product-category/{slug}"} onChange={(event) => updateUrlPatterns(urlPatterns.map((item, itemIndex) => itemIndex === index ? event.target.value : item))} />
      </InputWithAction>)}</div>
      <Button size="small" onClick={() => updateUrlPatterns([...urlPatterns, ""])} disabled={urlPatterns.some((pattern) => !pattern.trim())}>+ 添加前缀</Button>
      {showRuleError && urlRuleError && <span className="si-category-url-rule-error" role="alert">{urlRuleError}</span>}
      <div className="si-category-url-rule-preview" aria-live="polite">{previewing ? "正在预览分类匹配…" : previewedRuleKey !== (draft.url_pattern ?? "") ? "规则已修改，预览后可查看匹配的分类。" : preview ? <><strong>预览匹配 {preview.categories.length} 个分类</strong>{preview.categories.length ? <ul>{preview.categories.slice(0, 6).map((category) => <li key={category.slug}><code>{category.url || category.slug}</code><span>{category.sku_count} 个 SKU</span></li>)}</ul> : <span>当前数据未匹配到分类。</span>}</> : "暂无预览结果。"}</div>
    </section>}
    {draft.mode === "feed" && <section className="si-category-feed-note"><strong>使用 Feed 分类字段</strong><span>分类层级取自「数据抓取」中的商品数据源。</span><Link to={"/p/" + id + "/settings/config?section=source"}>前往数据抓取</Link></section>}
    {draft.mode === "manual" && <div className="si-category-layout">
      <section className="si-category-table-card"><div className="si-category-card-heading"><div><h2>手动分类 · {rows.length}</h2><p>规则按顺序匹配，第一个命中的作为主分类。</p></div><Button size="small" onClick={() => addCategory()}>+ 新增分类</Button></div>
        <DataTable<CategoryRow> tableId="categories.manual" scopeId={id} rows={sortedRows} total={rows.length} columns={columns} query={query} onQueryChange={setQuery} onRowClick={(row) => editCategory(Number(row.rowId.slice(9)))} getRowId={(row) => row.rowId} height="fill" rowHeight={50} showPagination={false} emptyTitle="还没有手动分类" emptyDescription="新增分类并添加匹配规则，预览后保存。" />
        <div className="si-category-table-summary">未归类 SKU <strong>{preview?.uncategorized ?? "—"}</strong><span>属于多个分类 <strong>{preview?.multi_matched ?? "—"}</strong></span><span>规则按顺序匹配</span></div>
      </section>
      <aside className="si-category-candidates"><div className="si-category-card-heading"><div><h2>从 sitemap 发现的候选分类页</h2><p>非产品、非博客页面上列出多个产品的 URL</p></div></div>
        <SearchInput value={candidateSearch} onSearch={setCandidateSearch} label="搜索候选分类" placeholder="搜索分类网址" />
        <div className="si-category-candidate-list">{candidates.map((candidate) => <div className="si-category-candidate" key={candidate.url}><div><code>{candidate.url}</code><span>{candidate.configured ? "已配置" : `页面列出 ${candidate.product_links} 个产品`}</span></div>{candidate.configured || (draft.manual ?? []).some((category) => category.url === candidate.url) ? <Chip tone="ok">已加入</Chip> : <Button size="small" onClick={() => addCandidate(candidate.url)}>加入</Button>}</div>)} {!candidates.length && Boolean(preview?.candidates.length) && <p>未找到匹配的候选分类。</p>}</div>{!preview?.candidates.length && <p className="si-category-empty">暂无候选分类页。预览匹配结果以刷新列表。</p>}<Button size="small" onClick={importFeedCategories}>从 feed 导入分类</Button></aside>
    </div>}
    <Drawer open={Boolean(selected)} width="standard" onOpenChange={open => { if (!open) { setDraft(beforeEdit.current); setSelectedIndex(null); } }}
      title={selected?.name || "编辑分类"} description={selected ? "分类 · " + (selected.slug.replace(/[。！？]/g, "").trim().slice(0, 38) || "未命名") : undefined}
      hasUnsavedChanges={JSON.stringify(beforeEdit.current) !== JSON.stringify(draft)}
      footer={<DrawerFooter>
        {selectedIndex !== null && <Button variant="danger" onClick={() => removeCategory(selectedIndex)}>删除分类</Button>}
        <Button variant="primary" onClick={() => setSelectedIndex(null)}>完成编辑</Button>
      </DrawerFooter>}>
      {selected && selectedIndex !== null && <DrawerSection title="分类与匹配规则"><div className="si-category-editor">
      <label>分类名称<input className="si-text-field" value={selected.name} onChange={(event) => updateCategory(selectedIndex, { name: event.target.value })} placeholder="例如 示例分类" /></label>
      <label>Slug<input className="si-text-field" value={selected.slug} onChange={(event) => updateCategory(selectedIndex, { slug: event.target.value })} placeholder="demo-category-1" /></label>
      <label>分类页 URL<input className="si-text-field" value={selected.url} onChange={(event) => updateCategory(selectedIndex, { url: event.target.value })} placeholder="/collections/demo-category-1" /></label>
      <fieldset><legend>匹配规则（按顺序）</legend>{selected.match.map((rule, ruleIndex) => <div className="si-category-editor-rule" key={`${selected.rowId}-${ruleIndex}`}>
        <select className="si-text-field" aria-label={`匹配规则类型 ${ruleIndex + 1}`} value={rule.type} onChange={(event) => updateMatch(selectedIndex, ruleIndex, { type: event.target.value as CategoryMatchType })}>{matchTypeOptions.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select>
        <InputWithAction action={<Button aria-label={`删除匹配规则 ${ruleIndex + 1}`} onClick={() => setDraft((current) => current ? { ...current, manual: (current.manual ?? []).map((category, index) => index === selectedIndex ? { ...category, match: category.match.filter((_, itemIndex) => itemIndex !== ruleIndex) } : category) } : current)} disabled={selected.match.length <= 1}>删除</Button>}>
          <input className="si-text-field" aria-label={`匹配规则值 ${ruleIndex + 1}`} value={rule.value} onChange={(event) => updateMatch(selectedIndex, ruleIndex, { value: event.target.value })} placeholder="输入匹配值" />
        </InputWithAction>
      </div>)}<Button size="small" onClick={() => setDraft((current) => current ? { ...current, manual: (current.manual ?? []).map((category, index) => index === selectedIndex ? { ...category, match: [...category.match, { type: "product_type_contains", value: "" }] } : category) } : current)}>+ 添加匹配规则</Button></fieldset>
      <p className="si-category-editor-count">当前预览命中 {selected.skuCount.toLocaleString("zh-CN")} 个 SKU。编辑后请重新预览匹配结果。</p>
      </div></DrawerSection>}
    </Drawer>
  </>;

  if (embedded) return <section id="categories" className="si-category-embedded" aria-labelledby="categories-heading">
    <div className="si-category-embedded-heading"><div><h2 id="categories-heading">分类设置</h2></div><div>{sectionActions}</div></div>
    {categoryContent}
  </section>;

  return <div className="si-page si-category-page">
    <ProjectHeader project={project} activeTab="settings" hasTabPanel pageTitle="分类设置" pageMeta={<Chip tone="neutral">{modeDescription(draft.mode)}</Chip>} actions={sectionActions} />
    <ProjectTabPanel projectId={project.id} tab="settings">
      <SettingsNav id={id} />
      {categoryContent}
    </ProjectTabPanel>
  </div>;
}
