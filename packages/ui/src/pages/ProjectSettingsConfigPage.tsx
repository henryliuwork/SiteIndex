import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useLocation, useParams, useSearchParams } from "react-router-dom";
import type { ConfigSaveOptions, FeedInspectResult, SiteConfig, SiteConfigPatch, SkuGroupingPreview, SkuGroupingRule, WatchedCategory } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { invalidateProjectDataQueries, invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, Notice, InfoTooltip, PageFrame, ProjectHeader, ProjectTabPanel, WorkspaceUpdateDialog, ErpConnectionPanel, useToast } from "../components";
import { fetchSkuGroupingPreview, skuGroupingPreviewQueryKey } from "./project-settings-config/sku-grouping-preview";
import { recommendedSkuGroupingPattern, simpleSkuGroupingKindOptions, simpleSkuGroupingRuleForSetting, simpleSkuGroupingSettingForRule, simpleSkuGroupingValueError, simpleSkuParentSourceOptions, skuGroupingExample, skuGroupingPresetForRule, skuGroupingPresetOptions, skuGroupingRuleForPreset, trailingNumberPattern, type SimpleSkuGroupingKind, type SimpleSkuGroupingSetting, type SkuGroupingPreset } from "./project-settings-config/sku-grouping-presets";
import { configGroupForSection, configSectionGroups, configSectionsForGroup, isConfigSectionId, scrollToConfigSection, type ConfigGroupId, type ConfigSectionId } from "./project-settings-config/section-navigation";
import { invalidateInventoryForCategoryChange } from "./project-settings-config/inventory-cache";
import { didBlogRecognitionConfigChange, markBlogRecognitionConfigUpdated } from "./content/blog-recognition";
import { ProjectSettingsCategoriesPage } from "./ProjectSettingsCategoriesPage";
import { ProjectSettingsFilesPage } from "./ProjectSettingsFilesPage";
import { ReadmeEditorPanel } from "./ReadmePage";
import { GscSettingsCard } from "./project-settings-config/gsc-settings-card";
import { McpSettingsPanel } from "./project-settings-config/mcp-settings-panel";
import { SeoRulesConfigCard } from "./project-settings-config/seo-rules-card";
import { SettingsGroupSegmented } from "./project-settings-config/settings-group-segmented";
import "./project-settings-config/page.css";
import { useSettingsNavigation, type SettingsEditor } from "./project-settings-config/unsaved-navigation";

function TextField({ label, value, onChange, onBlur, placeholder, type = "text", hint, tooltip, span2 = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  type?: string;
  hint?: ReactNode;
  tooltip?: ReactNode;
  span2?: boolean;
}) {
  const inputId = useId();
  const className = span2 ? "si-config-field is-span-2" : "si-config-field";
  if (tooltip) {
    return (
      <div className={className}>
        <div className="si-config-field-label">
          <label htmlFor={inputId}>{label}</label>
          {tooltip}
        </div>
        <input id={inputId} className="si-text-field" type={type} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} />
        {hint}
      </div>
    );
  }
  return (
    <label className={className}>
      <span>{label}</span>
      <input className="si-text-field" type={type} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} onBlur={onBlur} />
      {hint}
    </label>
  );
}

function SelectField({ label, value, options, onChange, tooltip, span2 = false }: {
  label: string;
  value: string;
  options: readonly { value: string; label: string }[];
  onChange: (value: string) => void;
  tooltip?: ReactNode;
  span2?: boolean;
}) {
  const selectId = useId();
  const className = span2 ? "si-config-field is-span-2" : "si-config-field";
  if (tooltip) {
    return (
      <div className={className}>
        <div className="si-config-field-label">
          <label htmlFor={selectId}>{label}</label>
          {tooltip}
        </div>
        <select id={selectId} className="si-text-field" value={value} onChange={(event) => onChange(event.target.value)}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
    );
  }
  return (
    <label className={className}>
      <span>{label}</span>
      <select className="si-text-field" value={value} onChange={(event) => onChange(event.target.value)}>
        {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
      </select>
    </label>
  );
}

function TextAreaField({ label, value, onChange, onBlur, code = false, rows = 3, placeholder, span2 = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  code?: boolean;
  rows?: number;
  placeholder?: string;
  span2?: boolean;
}) {
  return (
    <label className={span2 ? "si-config-field is-span-2" : "si-config-field"}>
      <span>{label}</span>
      <textarea
        className={code ? "si-config-textarea si-config-code-editor" : "si-config-textarea"}
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        spellCheck={code ? false : undefined}
      />
    </label>
  );
}

function ConfigCard({ id, title, tooltip, actions, span2 = false, children }: {
  id: string;
  title: string;
  tooltip?: ReactNode;
  actions?: ReactNode;
  span2?: boolean;
  children: ReactNode;
}) {
  return (
    <section className={span2 ? "si-config-card is-span-2" : "si-config-card"} id={id} aria-labelledby={`${id}-heading`}>
      <div className="si-config-card-header">
        <div className="si-config-heading-inline">
          <h2 id={`${id}-heading`}>{title}</h2>
          {tooltip}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

function asLines(values: readonly string[] | undefined): string { return values?.join("\n") ?? ""; }
function fromLines(value: string): string[] { return [...new Set(value.split("\n").map((item) => item.trim()).filter(Boolean))]; }
function asFeeds(value: SiteConfig["crawl"]["feed_url"]): string { return (Array.isArray(value) ? value : [value]).join("\n"); }

function formatDiscountTiers(tiers: readonly number[] | undefined): string {
  return tiers?.join(", ") ?? "";
}

function parseDiscountTiers(raw: string): { tiers: number[]; error: string | null } {
  const trimmed = raw.trim();
  if (!trimmed) return { tiers: [], error: null };
  const tokens = trimmed.split(/[,，]/).map((token) => token.trim()).filter(Boolean);
  const seen = new Set<number>();
  const tiers: number[] = [];
  for (const token of tokens) {
    if (!/^\d+$/.test(token)) {
      return { tiers: [], error: "可选折扣档位须为 1–99 的整数百分比，使用逗号分隔（如 10, 15, 20, 30）。" };
    }
    const parsed = Number(token);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 99) {
      return { tiers: [], error: "可选折扣档位须为 1–99 的整数百分比，使用逗号分隔（如 10, 15, 20, 30）。" };
    }
    if (!seen.has(parsed)) {
      seen.add(parsed);
      tiers.push(parsed);
    }
  }
  return { tiers, error: null };
}

type LineField =
  | "usp"
  | "feed_url"
  | "sitemaps"
  | "exclude_url_patterns"
  | "blog_sitemaps"
  | "blog_url_patterns"
  | "core_keywords"
  | "competitors"
  | "brand_terms";
type LineDrafts = Record<LineField, string>;

function lineDraftsFromConfig(config: SiteConfig): LineDrafts {
  return {
    usp: asLines(config.brand.usp),
    feed_url: asFeeds(config.crawl.feed_url),
    sitemaps: asLines(config.sitemaps),
    exclude_url_patterns: asLines(config.crawl.exclude_url_patterns),
    blog_sitemaps: asLines(config.content?.blog_sitemaps),
    blog_url_patterns: asLines(config.content?.blog_url_patterns),
    core_keywords: asLines(config.seo?.core_keywords),
    competitors: asLines(config.seo?.competitors),
    brand_terms: asLines(config.seo?.brand_terms),
  };
}

function withParsedLineDrafts(config: SiteConfig, values: LineDrafts | null, dirty: ReadonlySet<LineField>): SiteConfig {
  if (!values || dirty.size === 0) return config;
  let next = config;
  for (const field of dirty) {
    const lines = fromLines(values[field]);
    if (field === "usp") next = { ...next, brand: { ...next.brand, usp: lines } };
    else if (field === "sitemaps") next = { ...next, sitemaps: lines };
    else if (field === "feed_url" || field === "exclude_url_patterns") next = { ...next, crawl: { ...next.crawl, [field]: lines } };
    else if (field === "blog_sitemaps" || field === "blog_url_patterns") next = { ...next, content: { ...next.content, [field]: lines } };
    else next = { ...next, seo: { ...next.seo, [field]: lines } };
  }
  return next;
}

function withParsedDiscountTiers(config: SiteConfig, raw: string, dirty: boolean): SiteConfig {
  if (!dirty) return config;
  const parsed = parseDiscountTiers(raw);
  if (parsed.error) return config;
  return { ...config, edm: { ...config.edm, discount_tiers: parsed.tiers } };
}

function protectedConfigPatch(before: SiteConfig, after: SiteConfig): { patch: SiteConfigPatch; options: ConfigSaveOptions } {
  const dirty_paths: string[] = [];
  const clear: string[] = [];
  const unchanged = Symbol("unchanged");
  const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const diff = (oldValue: unknown, newValue: unknown, path: string): unknown | typeof unchanged => {
    if (record(newValue)) {
      const oldRecord = record(oldValue) ? oldValue : {};
      for (const key of Object.keys(oldRecord)) {
        if (!Object.hasOwn(newValue, key)) throw new Error(`JSON 中删除「${path ? `${path}.` : ""}${key}」不受支持；请明确设为空值。`);
      }
      const next: Record<string, unknown> = {};
      for (const [key, value] of Object.entries(newValue)) {
        const changed = diff(oldRecord[key], value, path ? `${path}.${key}` : key);
        if (changed !== unchanged) next[key] = changed;
      }
      return Object.keys(next).length ? next : unchanged;
    }
    if (JSON.stringify(oldValue) === JSON.stringify(newValue)) return unchanged;
    dirty_paths.push(path);
    const value = newValue === undefined ? null : newValue;
    if (value === "" || value === null || (Array.isArray(value) && value.length === 0)) clear.push(path);
    return value;
  };
  const patch = diff(before, after, "");
  return { patch: patch === unchanged ? {} : patch as SiteConfigPatch, options: { dirty_paths, clear } };
}

function categoryKey(category: Pick<WatchedCategory, "name" | "slug">): string {
  return category.slug?.trim() || category.name.trim().toLocaleLowerCase("zh-CN");
}

function sameCategory(left: WatchedCategory, right: WatchedCategory): boolean {
  if (left.slug && right.slug) return left.slug.trim() === right.slug.trim();
  return left.name.trim().toLocaleLowerCase("zh-CN") === right.name.trim().toLocaleLowerCase("zh-CN");
}

export function ProjectSettingsConfigPage() {
  const { id = "demo" } = useParams<{ id: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const routeSection: ConfigSectionId | null = location.pathname.endsWith("/settings/categories") ? "categories"
    : location.pathname.endsWith("/settings/files") ? "files" : null;
  const sectionParam = searchParams.get("section");
  const requestedSection = isConfigSectionId(sectionParam) ? sectionParam : routeSection;
  const requestedLocationKey = requestedSection ? `${location.pathname}${location.search}` : null;
  const queryClient = useQueryClient();
  const toast = useToast();
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const [draft, setDraft] = useState<SiteConfig | null>(null);
  const [lineDrafts, setLineDrafts] = useState<LineDrafts | null>(null);
  const [dirtyLineFields, setDirtyLineFields] = useState<ReadonlySet<LineField>>(() => new Set());
  const [discountTiersDraft, setDiscountTiersDraft] = useState("");
  const [discountTiersDirty, setDiscountTiersDirty] = useState(false);
  const discountTiersValidation = parseDiscountTiers(discountTiersDraft);
  const discountTiersError = discountTiersDirty ? discountTiersValidation.error : null;

  const grouping = draft?.sku_grouping ?? { enabled: false, rule: { type: "regex", value: recommendedSkuGroupingPattern } as SkuGroupingRule };
  const parsedSimpleSkuGrouping = simpleSkuGroupingSettingForRule(grouping.rule);
  const [groupingEditorModeOverride, setGroupingEditorModeOverride] = useState<"simple" | "advanced" | null>(null);
  const [simpleSkuGroupingDraft, setSimpleSkuGroupingDraft] = useState<SimpleSkuGroupingSetting | null>(null);
  const groupingEditorMode = groupingEditorModeOverride ?? (parsedSimpleSkuGrouping ? "simple" : "advanced");
  const simpleSkuGrouping = simpleSkuGroupingDraft ?? parsedSimpleSkuGrouping ?? {
    kind: "letter-suffix" as const, value: "CP", parentSource: "auto" as const, caseInsensitive: true,
  };
  const simpleSkuGroupingError = groupingEditorMode === "simple"
    ? simpleSkuGroupingValueError(simpleSkuGrouping.kind, simpleSkuGrouping.value) : null;
  const groupingPreset = skuGroupingPresetForRule(grouping.rule);
  const advancedRegexRule = grouping.rule.type === "regex" ? grouping.rule : null;
  const groupingRulePlaceholder = grouping.rule.type === "suffix" ? "-G"
    : grouping.rule.type === "separator" ? "-"
      : groupingPreset === "trailing-number" ? trailingNumberPattern
        : groupingPreset === "recommended-two-digit" ? recommendedSkuGroupingPattern : "^(.+?)-[A-Z]$";

  const categoryPreviewQuery = useQuery({
    queryKey: ["category-preview", id],
    queryFn: () => api.categories.preview(id, projectQuery.data!.config.categories),
    enabled: Boolean(projectQuery.data),
    staleTime: 60_000,
  });
  const skuPreviewQuery = useQuery({
    queryKey: skuGroupingPreviewQueryKey(id, grouping.rule),
    queryFn: () => fetchSkuGroupingPreview(api, id, grouping.rule),
    enabled: Boolean(projectQuery.data && draft && !simpleSkuGroupingError),
  });

  const [saving, setSaving] = useState(false);
  const [jsonOpen, setJsonOpen] = useState(false);
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState("");
  const jsonEditorRef = useRef<HTMLTextAreaElement>(null);
  const [overrideText, setOverrideText] = useState("");
  const [feedResult, setFeedResult] = useState<FeedInspectResult | null>(null);
  const [inspectingFeed, setInspectingFeed] = useState(false);
  const [watchedName, setWatchedName] = useState("");
  const [watchedSlug, setWatchedSlug] = useState("");
  const [watchedUrl, setWatchedUrl] = useState("");
  const [, setActiveSection] = useState<ConfigSectionId>("basic");
  const [activeGroup, setActiveGroup] = useState<ConfigGroupId>("brand-info");
  const [pendingScrollSection, setPendingScrollSection] = useState<ConfigSectionId | null>(null);
  const handledRequestedLocation = useRef<string | null>(null);
  const initializedProjectId = useRef<string | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [categoryDirty, setCategoryDirty] = useState(false);
  const [workspaceUpdateOpen, setWorkspaceUpdateOpen] = useState(false);
  const categoryEditor = useRef<SettingsEditor | null>(null);
  const loadedConfig = useRef<SiteConfig | null>(null);
  const loadedRevision = useRef<string | null>(null);

  useEffect(() => {
    if (!projectQuery.data || initializedProjectId.current === id) return;
    initializedProjectId.current = id;
    loadedConfig.current = projectQuery.data.config;
    loadedRevision.current = projectQuery.data.config_revision ?? null;
    setDraft(projectQuery.data.config);
    setLineDrafts(lineDraftsFromConfig(projectQuery.data.config));
    setDirtyLineFields(new Set());
    setDiscountTiersDraft(formatDiscountTiers(projectQuery.data.config.edm?.discount_tiers));
    setDiscountTiersDirty(false);
    setOverrideText(JSON.stringify(projectQuery.data.config.crawl.overrides ?? {}, null, 2));
  }, [id, projectQuery.data]);

  useEffect(() => {
    setGroupingEditorModeOverride(null);
    setSimpleSkuGroupingDraft(null);
  }, [id]);

  useEffect(() => {
    if (!requestedLocationKey) {
      handledRequestedLocation.current = null;
      return;
    }
    if (!draft || handledRequestedLocation.current === requestedLocationKey || !requestedSection) return;
    handledRequestedLocation.current = requestedLocationKey;
    setActiveSection(requestedSection);
    setActiveGroup(configGroupForSection(requestedSection));
    setPendingScrollSection(requestedSection);
  }, [draft, requestedLocationKey, requestedSection]);

  useEffect(() => {
    if (!pendingScrollSection || activeGroup !== configGroupForSection(pendingScrollSection)) return;
    const frame = window.requestAnimationFrame(() => {
      scrollToConfigSection(pendingScrollSection);
      setPendingScrollSection(null);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [activeGroup, pendingScrollSection]);

  const selectGroup = (groupId: ConfigGroupId) => {
    const firstSection = configSectionsForGroup(groupId)[0]![0];
    setActiveGroup(groupId);
    setActiveSection(firstSection);
    setPendingScrollSection(firstSection);
  };

  const patch = <K extends keyof SiteConfig>(key: K, value: SiteConfig[K]) =>
    setDraft((current) => current ? { ...current, [key]: value } : current);

  const applySimpleSkuGrouping = (next: SimpleSkuGroupingSetting) => {
    setSimpleSkuGroupingDraft(next);
    if (!simpleSkuGroupingValueError(next.kind, next.value)) {
      patch("sku_grouping", { ...grouping, rule: simpleSkuGroupingRuleForSetting(next) });
    }
  };
  const setGroupingEditorMode = (mode: "simple" | "advanced") => {
    setGroupingEditorModeOverride(mode);
    if (mode === "simple") {
      const next = parsedSimpleSkuGrouping ?? {
        kind: "letter-suffix" as const, value: "CP", parentSource: "auto" as const, caseInsensitive: true,
      };
      applySimpleSkuGrouping(next);
    }
  };

  const patchBrand = <K extends keyof SiteConfig["brand"]>(key: K, value: SiteConfig["brand"][K]) =>
    setDraft((current) => current ? { ...current, brand: { ...current.brand, [key]: value } } : current);
  const patchCrawl = <K extends keyof SiteConfig["crawl"]>(key: K, value: SiteConfig["crawl"][K]) =>
    setDraft((current) => current ? { ...current, crawl: { ...current.crawl, [key]: value } } : current);
  const patchSeo = <K extends keyof NonNullable<SiteConfig["seo"]>>(key: K, value: NonNullable<SiteConfig["seo"]>[K]) =>
    setDraft((current) => current ? { ...current, seo: { ...current.seo, [key]: value } } : current);
  const patchEdm = <K extends keyof NonNullable<SiteConfig["edm"]>>(key: K, value: NonNullable<SiteConfig["edm"]>[K]) =>
    setDraft((current) => current ? { ...current, edm: { ...current.edm, [key]: value } } : current);

  const updateLineDraft = (field: LineField, value: string) => {
    setLineDrafts((current) => current ? { ...current, [field]: value } : current);
    setDirtyLineFields((current) => new Set(current).add(field));
  };
  const commitLineDraft = (field: LineField) => {
    if (!dirtyLineFields.has(field)) return;
    setDraft((current) => current ? withParsedLineDrafts(current, lineDrafts, new Set([field])) : current);
  };
  const updateDiscountTiersDraft = (value: string) => {
    setDiscountTiersDraft(value);
    setDiscountTiersDirty(true);
  };
  const commitDiscountTiersDraft = () => {
    if (!discountTiersDirty) return;
    const parsed = parseDiscountTiers(discountTiersDraft);
    if (!parsed.error) {
      patchEdm("discount_tiers", parsed.tiers);
    }
  };

  const updateCategoryBaseline = (config: SiteConfig, revision?: string) => {
    loadedConfig.current = { ...loadedConfig.current!, categories: config.categories };
    loadedRevision.current = revision ?? null;
    setDraft((current) => current ? { ...current, categories: { ...config.categories, watched: current.categories.watched } } : current);
    setCategoryDirty(false);
  };

  const syncSeoIgnoreRulesBaseline = (
    rules: NonNullable<SiteConfig["seo"]>["ignore_rules"],
    revision?: string,
  ) => {
    if (loadedConfig.current) {
      loadedConfig.current = {
        ...loadedConfig.current,
        seo: { ...loadedConfig.current.seo, ignore_rules: rules },
      };
    }
    if (revision !== undefined) loadedRevision.current = revision ?? null;
    setDraft((current) => current ? { ...current, seo: { ...current.seo, ignore_rules: rules } } : current);
  };

  const toggleWatchedCategory = (category: Pick<WatchedCategory, "name" | "slug" | "url">) => {
    if (!draft) return;
    const watched = draft.categories.watched ?? [];
    const exists = watched.some((item) => sameCategory(item, category));
    patch("categories", {
      ...draft.categories,
      watched: exists ? watched.filter((item) => !sameCategory(item, category)) : [...watched, { ...category, manual: false }],
    });
  };

  const addManualWatchedCategory = () => {
    if (!draft) return;
    const item = { name: watchedName.trim(), slug: watchedSlug.trim(), url: watchedUrl.trim(), manual: true };
    if (!item.name || !item.slug || !item.url) { toast.error("请填写分类名称、slug 和 URL。"); return; }
    if ((draft.categories.watched ?? []).some((current) => sameCategory(current, item))) { toast.error("该分类已在关注列表中。"); return; }
    patch("categories", { ...draft.categories, watched: [...(draft.categories.watched ?? []), item] });
    setWatchedName(""); setWatchedSlug(""); setWatchedUrl("");
  };

  const removeWatchedCategory = (category: WatchedCategory) => {
    if (!draft) return;
    patch("categories", { ...draft.categories, watched: (draft.categories.watched ?? []).filter((item) => !sameCategory(item, category)) });
  };

  const save = async (next: SiteConfig = draft!) => {
    if (!next || saving) return false;
    if (simpleSkuGroupingError) { toast.error(simpleSkuGroupingError); return false; }
    if (discountTiersDirty && discountTiersValidation.error) { toast.error(discountTiersValidation.error); return false; }
    let config: SiteConfig;
    try {
      const overrides: unknown = JSON.parse(overrideText);
      if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new Error("数据修正必须是 JSON 对象");
      const withLines = withParsedLineDrafts(next, lineDrafts, dirtyLineFields);
      const prepared = withParsedDiscountTiers(withLines, discountTiersDraft, discountTiersDirty);
      config = { ...prepared, crawl: { ...prepared.crawl, overrides: overrides as SiteConfig["crawl"]["overrides"] } };
    } catch (error) {
      toast.error("保存失败：" + apiErrorMessage(error, "数据修正 JSON 格式无效"));
      return false;
    }
    let changes: ReturnType<typeof protectedConfigPatch>;
    try {
      changes = protectedConfigPatch(loadedConfig.current ?? config, config);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : apiErrorMessage(error, "配置变更无效。"));
      return false;
    }
    if (!changes.options.dirty_paths?.length) { toast.info("配置未更改。"); return true; }
    if (!loadedRevision.current && !isMockApi) { toast.error("当前版本无法安全保存配置，请更新软件后重试。"); return false; }
    const previousCategories = loadedConfig.current?.categories ?? config.categories;
    const previousBlogRecognition = loadedConfig.current?.content;
    setSaving(true);
    try {
      const saved = await api.projects.updateConfig(id, changes.patch, {
        ...changes.options, ...(loadedRevision.current ? { revision: loadedRevision.current } : {}),
      });
      const refreshed = await api.projects.get(id);
      if (didBlogRecognitionConfigChange(previousBlogRecognition, saved.content)) {
        markBlogRecognitionConfigUpdated(id);
      }
      loadedConfig.current = refreshed.config;
      loadedRevision.current = refreshed.config_revision ?? null;
      setDraft(refreshed.config);
      setLineDrafts(lineDraftsFromConfig(refreshed.config));
      setDirtyLineFields(new Set());
      setDiscountTiersDraft(formatDiscountTiers(refreshed.config.edm?.discount_tiers));
      setDiscountTiersDirty(false);
      setOverrideText(JSON.stringify(refreshed.config.crawl.overrides ?? {}, null, 2));
      await Promise.all([
        invalidateProjectSummary(queryClient, id),
        invalidateProjectDataQueries(queryClient, id),
        queryClient.invalidateQueries({ queryKey: ["sku-grouping-preview", id] }),
        invalidateInventoryForCategoryChange(queryClient, id, previousCategories, refreshed.config.categories),
      ]);
      toast.success("配置已保存。");
      setSaveError(null);
      return true;
    } catch (error) {
      setSaveError(error);
      toast.error("保存失败：" + apiErrorMessage(error, "请稍后重试"));
      return false;
    } finally {
      setSaving(false);
    }
  };

  const discardConfig = () => {
    const config = loadedConfig.current;
    if (!config) return;
    setDraft(config);
    setLineDrafts(lineDraftsFromConfig(config));
    setDirtyLineFields(new Set());
    setDiscountTiersDraft(formatDiscountTiers(config.edm?.discount_tiers));
    setDiscountTiersDirty(false);
    setOverrideText(JSON.stringify(config.crawl.overrides ?? {}, null, 2));
    setSimpleSkuGroupingDraft(null);
    categoryEditor.current?.discard();
  };

  const reloadConfig = async () => {
    try {
      const latest = await api.projects.get(id);
      loadedConfig.current = latest.config;
      loadedRevision.current = latest.config_revision ?? null;
      discardConfig();
      setSaveError(null);
      queryClient.setQueryData(projectQueryKeys.detail(id), latest);
      await queryClient.invalidateQueries({ queryKey: ["categories", id] });
      toast.success("已载入最新配置。");
    } catch (error) {
      setSaveError(error);
      toast.error(apiErrorMessage(error, "载入最新配置失败。"));
    }
  };

  const configDirty = Boolean(draft && loadedConfig.current && (
    JSON.stringify(draft) !== JSON.stringify(loadedConfig.current)
    || JSON.stringify(lineDrafts) !== JSON.stringify(lineDraftsFromConfig(loadedConfig.current))
    || discountTiersDraft !== formatDiscountTiers(loadedConfig.current.edm?.discount_tiers)
    || overrideText !== JSON.stringify(loadedConfig.current.crawl.overrides ?? {}, null, 2)
    || simpleSkuGroupingError
    || discountTiersError
  ));

  const navigation = useSettingsNavigation(configDirty || categoryDirty, {
    save: async () => {
      if (categoryDirty && !await categoryEditor.current?.save()) return false;
      return await save(draft && loadedConfig.current ? { ...draft, categories: { ...loadedConfig.current.categories, watched: draft.categories.watched } } : undefined);
    },
    discard: discardConfig,
  });

  const inspectFeed = async () => {
    if (!draft || inspectingFeed) return;
    const currentFeed = withParsedLineDrafts(draft, lineDrafts, dirtyLineFields).crawl.feed_url;
    const feedUrls = (Array.isArray(currentFeed) ? currentFeed : [currentFeed]).map((url) => url.trim()).filter(Boolean);
    if (!feedUrls.length) {
      toast.error("请先填写至少一个 Feed 地址。");
      return;
    }
    setInspectingFeed(true);
    try {
      setFeedResult(await api.projects.inspectFeed(feedUrls, { sku_field: draft.crawl.sku_field ?? "id", category_depth: draft.crawl.category_depth ?? 2 }));
      toast.success("Feed 检测完成。");
    } catch (error) {
      toast.error("Feed 检测失败：" + apiErrorMessage(error, "请检查地址后重试"));
    } finally {
      setInspectingFeed(false);
    }
  };

  const openJson = () => {
    const withLines = draft ? withParsedLineDrafts(draft, lineDrafts, dirtyLineFields) : null;
    const prepared = withLines ? withParsedDiscountTiers(withLines, discountTiersDraft, discountTiersDirty) : null;
    setJsonText(JSON.stringify(prepared, null, 2));
    setJsonError("");
    setJsonOpen(true);
  };
  const applyJson = () => {
    try {
      const value: unknown = JSON.parse(jsonText);
      if (!value || typeof value !== "object" || !("domain" in value) || !("base_url" in value) || !("crawl" in value)) {
        throw new Error("需要包含 domain、base_url 和 crawl 的项目配置");
      }
      const config = value as SiteConfig;
      setDraft(config);
      setLineDrafts(lineDraftsFromConfig(config));
      setDirtyLineFields(new Set());
      setDiscountTiersDraft(formatDiscountTiers(config.edm?.discount_tiers));
      setDiscountTiersDirty(false);
      setOverrideText(JSON.stringify(config.crawl.overrides ?? {}, null, 2));
      setJsonOpen(false);
      setJsonError("");
      toast.info("配置 JSON 已载入草稿，请保存后生效。");
    } catch (error) {
      setJsonError(apiErrorMessage(error, "JSON 格式无效"));
    }
  };

  const groupingPreview: SkuGroupingPreview | undefined = skuPreviewQuery.data;
  const watchedCategories = draft?.categories.watched ?? [];
  const availableCategories = categoryPreviewQuery.data?.categories ?? [];

  if (projectQuery.isError) return <ApiErrorNotice page label="项目配置加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  if (projectQuery.isLoading || !projectQuery.data || !draft) return <div className="si-page-loading" role="status">正在加载项目配置…</div>;
  const project = projectQuery.data.summary;
  const edmImagePriorityValue = draft.edm?.image_priority?.[0] === "feed" ? "feed" : "manual";

  return (
    <DialogPrimitive.Root open={jsonOpen} onOpenChange={(open) => { if (open) openJson(); else setJsonOpen(false); }}>
      <PageFrame
        kind="project"
        scroll="content"
        header={
          <ProjectHeader
            project={project}
            activeTab="settings"
            hasTabPanel
            actions={
              <>
                <DialogPrimitive.Trigger asChild>
                  <Button type="button">以 JSON 编辑</Button>
                </DialogPrimitive.Trigger>
                <Button
                  variant="primary"
                  disabled={saving || Boolean(simpleSkuGroupingError) || Boolean(discountTiersError)}
                  onClick={() => void save()}
                >
                  {saving ? "保存中…" : "保存配置"}
                </Button>
              </>
            }
            overflow={[{ label: "检查并更新项目目录", onSelect: () => setWorkspaceUpdateOpen(true) }]}
          />
        }
      >
        <div className="si-page si-project-config-page">
          <ProjectTabPanel projectId={project.id} tab="settings">
            {navigation.dialog}
            <WorkspaceUpdateDialog projectId={id} open={workspaceUpdateOpen} onOpenChange={setWorkspaceUpdateOpen} />
            {saveError != null && (
              <Notice
                tone="warn"
                title="配置保存失败，草稿已保留"
                action={
                  <>
                    <Button onClick={() => void reloadConfig()}>载入最新配置</Button>
                    <Button onClick={() => void save()}>重试</Button>
                  </>
                }
              >
                {apiErrorMessage(saveError, "配置可能已被外部修改，请载入最新配置后重新编辑，或重试保存。")}
              </Notice>
            )}

            <div className="si-config-top-nav">
              <SettingsGroupSegmented
                value={activeGroup}
                options={configSectionGroups.map(({ id: value, label }) => ({ value, label }))}
                onChange={(groupId) => navigation.request(() => selectGroup(groupId))}
                ariaLabel="项目设置分组"
                tabIdPrefix="config-group-tab"
                panelIdPrefix="config-group-panel"
              />
            </div>

            {activeGroup === "brand-info" && (
              <div
                id="config-group-panel-brand-info"
                role="tabpanel"
                aria-labelledby="config-group-tab-brand-info"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <ConfigCard id="basic" title="站点与市场">
                    <div className="si-config-grid si-config-grid-2">
                      <TextField label="域名" value={draft.domain} onChange={(value) => patch("domain", value)} />
                      <TextField label="网站地址" value={draft.base_url} onChange={(value) => patch("base_url", value)} />
                      <SelectField
                        label="平台"
                        value={draft.platform}
                        options={[
                          { value: "magento", label: "Magento" },
                          { value: "woocommerce", label: "WooCommerce" },
                          { value: "wordpress", label: "WordPress" },
                          { value: "shopify", label: "Shopify" },
                          { value: "other", label: "其他" },
                        ]}
                        onChange={(value) => patch("platform", value as SiteConfig["platform"])}
                      />
                      <TextField label="币种" value={draft.currency} onChange={(value) => patch("currency", value.toUpperCase())} />
                      <TextField label="语言" value={draft.locale} onChange={(value) => patch("locale", value)} />
                      <TextField label="时区" value={draft.timezone} onChange={(value) => patch("timezone", value)} />
                      <TextField
                        label="目标市场（逗号分隔）"
                        span2
                        value={(draft.markets ?? []).join(", ")}
                        onChange={(value) => patch("markets", value.split(",").map((item) => item.trim()).filter(Boolean))}
                      />
                    </div>
                  </ConfigCard>

                  <ConfigCard id="brand" title="品牌定位">
                    <div className="si-config-grid si-config-grid-2">
                      <TextField label="品牌名" value={draft.brand.name} onChange={(value) => patchBrand("name", value)} />
                      <TextField label="一句话定位" value={draft.brand.tagline ?? ""} onChange={(value) => patchBrand("tagline", value)} />
                      <TextField label="文案调性" value={draft.brand.voice ?? ""} onChange={(value) => patchBrand("voice", value)} />
                      <TextField label="目标人群" value={draft.brand.audience ?? ""} onChange={(value) => patchBrand("audience", value)} />
                      <TextAreaField
                        label="核心卖点（每行一项）"
                        span2
                        value={lineDrafts?.usp ?? asLines(draft.brand.usp)}
                        onChange={(value) => updateLineDraft("usp", value)}
                        onBlur={() => commitLineDraft("usp")}
                        rows={3}
                      />
                    </div>
                  </ConfigCard>

                  <section className="si-config-card is-span-2" id="readme-card" aria-labelledby="readme-heading">
                    <ReadmeEditorPanel projectId={project.id} projectPath={project.path} embedded />
                  </section>
                </div>
              </div>
            )}

            {activeGroup === "data-crawl" && (
              <div
                id="config-group-panel-data-crawl"
                role="tabpanel"
                aria-labelledby="config-group-tab-data-crawl"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <ConfigCard
                    id="source"
                    title="商品数据源（GMC Feed）"
                    tooltip={<InfoTooltip label="Feed 数据源说明" content="支持填写多个 GMC Feed 地址并按顺序合并；无可用 Feed 时可开启自动采集。" />}
                    actions={
                      <div className="si-config-feed-actions">
                        <Button size="small" disabled={inspectingFeed} onClick={() => void inspectFeed()}>
                          {inspectingFeed ? "检测中…" : "检测 Feed"}
                        </Button>
                        <Button size="small" onClick={() => updateLineDraft("feed_url", (lineDrafts?.feed_url ?? asFeeds(draft.crawl.feed_url)) + "\n")}>
                          + 添加 feed
                        </Button>
                      </div>
                    }
                  >
                    <TextAreaField
                      label="每行一个地址"
                      value={lineDrafts?.feed_url ?? asFeeds(draft.crawl.feed_url)}
                      onChange={(value) => updateLineDraft("feed_url", value)}
                      onBlur={() => commitLineDraft("feed_url")}
                      rows={3}
                    />
                    {feedResult && (
                      <div className="si-config-feed-result" role="status">
                        <strong>检测结果</strong>
                        <span>{feedResult.items.toLocaleString("zh-CN")} 条目</span>
                        <span>{feedResult.usable_skus.toLocaleString("zh-CN")} 个可用 SKU</span>
                        <span>{feedResult.products.toLocaleString("zh-CN")} 个产品</span>
                        <span>跳过：重复 {feedResult.skipped.duplicate} · 缺价格或链接 {feedResult.skipped.missing_price_or_link} · 缺 ID {feedResult.skipped.no_id}</span>
                      </div>
                    )}
                    <div className="si-config-check">
                      <input
                        id="si-auto-collect-products"
                        type="checkbox"
                        checked={draft.crawl.auto_collect_products ?? false}
                        onChange={(event) => patchCrawl("auto_collect_products", event.target.checked)}
                      />
                      <label htmlFor="si-auto-collect-products">无 Feed 时自动采集商品</label>
                      <InfoTooltip
                        label="自动采集商品说明"
                        content="无 Feed 时自动按站点平台特征（Shopify / WooCommerce / Magento）采集商品，不可用时回退商品 Sitemap/HTML。"
                      />
                    </div>
                    <div className="si-config-grid si-config-grid-2">
                      <TextField label="SKU 字段" value={draft.crawl.sku_field ?? "id"} onChange={(value) => patchCrawl("sku_field", value)} />
                      <TextField
                        label="主分类层级"
                        type="number"
                        value={String(draft.crawl.category_depth ?? 2)}
                        onChange={(value) => patchCrawl("category_depth", value === "" ? undefined : Number(value))}
                      />
                      <TextField
                        label="Feed 生成时间"
                        span2
                        value={draft.crawl.feed_generated_at ?? ""}
                        placeholder="每天 01:00"
                        onChange={(value) => patchCrawl("feed_generated_at", value)}
                      />
                    </div>
                    <TextAreaField
                      label="数据修正（overrides，JSON 对象）"
                      value={overrideText}
                      onChange={setOverrideText}
                      code
                      rows={3}
                    />
                  </ConfigCard>

                  <ConfigCard id="crawl" title="站点地图与抓取策略">
                    <TextAreaField
                      label="站点地图（每行一个地址）"
                      value={lineDrafts?.sitemaps ?? asLines(draft.sitemaps)}
                      onChange={(value) => updateLineDraft("sitemaps", value)}
                      onBlur={() => commitLineDraft("sitemaps")}
                      rows={3}
                    />
                    <div className="si-config-grid si-config-grid-2">
                      <TextField
                        label="请求间隔（毫秒）"
                        type="number"
                        value={String(draft.crawl.rate_limit_ms)}
                        onChange={(value) => patchCrawl("rate_limit_ms", Number(value) || 0)}
                      />
                      <TextField
                        label="每周最多页面"
                        type="number"
                        value={String(draft.crawl.max_pages ?? 2000)}
                        onChange={(value) => patchCrawl("max_pages", value === "" ? undefined : Number(value))}
                      />
                      <SelectField
                        label="商品消失时"
                        value={draft.crawl.missing_as ?? "out_of_stock"}
                        options={[
                          { value: "out_of_stock", label: "先记缺货" },
                          { value: "removed", label: "立即判定下架" },
                        ]}
                        onChange={(value) => patchCrawl("missing_as", value as SiteConfig["crawl"]["missing_as"])}
                      />
                      <TextField
                        label="缺货转下架天数"
                        type="number"
                        value={draft.crawl.missing_removed_after_days === undefined ? "" : String(draft.crawl.missing_removed_after_days)}
                        placeholder="例如 14"
                        tooltip={<InfoTooltip label="缺货转下架天数说明" content="当商品从 Feed 消失且页面未返回 404 时，连续缺席达到该天数后转为已下架。" />}
                        onChange={(value) => patchCrawl("missing_removed_after_days", value === "" ? undefined : Number(value))}
                      />
                      <TextField
                        label="移除保护阈值（0–1）"
                        type="number"
                        value={String(draft.crawl.max_removed_ratio ?? 0.1)}
                        onChange={(value) => patchCrawl("max_removed_ratio", value === "" ? undefined : Number(value))}
                      />
                      <label className="si-config-check">
                        <input
                          type="checkbox"
                          checked={draft.crawl.crawl_product_pages ?? true}
                          onChange={(event) => patchCrawl("crawl_product_pages", event.target.checked)}
                        />
                        <span>每周抓取产品页 SEO</span>
                      </label>
                    </div>
                    <TextAreaField
                      label="排除 URL 规则（每行一条）"
                      value={lineDrafts?.exclude_url_patterns ?? asLines(draft.crawl.exclude_url_patterns)}
                      onChange={(value) => updateLineDraft("exclude_url_patterns", value)}
                      onBlur={() => commitLineDraft("exclude_url_patterns")}
                      rows={3}
                    />
                  </ConfigCard>
                </div>
              </div>
            )}

            {activeGroup === "content-processing" && (
              <div
                id="config-group-panel-content-processing"
                role="tabpanel"
                aria-labelledby="config-group-tab-content-processing"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <ConfigCard
                    id="sku-grouping"
                    title="父子 SKU 聚合规则"
                    tooltip={
                      <InfoTooltip
                        label="父子 SKU 聚合规则说明"
                        content="虚拟父 SKU 的库存状态按子 SKU 聚合；明确选择 Feed 父 SKU 后使用该父 SKU 自身库存。规则只用于分组展示，不改写原始 SKU。"
                      />
                    }
                  >
                    <label className="si-config-check si-config-grouping-switch">
                      <input
                        type="checkbox"
                        checked={grouping.enabled}
                        onChange={(event) => patch("sku_grouping", { ...grouping, enabled: event.target.checked })}
                      />
                      <span>启用父子 SKU 分组</span>
                    </label>
                    <SelectField
                      label="规则编辑方式"
                      value={groupingEditorMode}
                      options={[
                        { value: "simple", label: "简单规则" },
                        { value: "advanced", label: "高级规则" },
                      ]}
                      onChange={(value) => setGroupingEditorMode(value as "simple" | "advanced")}
                    />
                    {groupingEditorMode === "simple" ? (
                      <>
                        <div className="si-config-grid si-config-grid-2">
                          <SelectField
                            label="分组方式"
                            value={simpleSkuGrouping.kind}
                            options={simpleSkuGroupingKindOptions}
                            onChange={(value) => {
                              const kind = value as SimpleSkuGroupingKind;
                              applySimpleSkuGrouping({ ...simpleSkuGrouping, kind, value: kind === "letter-suffix" ? "CP" : "-" });
                            }}
                          />
                          <TextField
                            label={simpleSkuGrouping.kind === "letter-suffix" ? "父 SKU 字母后缀" : "分隔符"}
                            value={simpleSkuGrouping.value}
                            placeholder={simpleSkuGrouping.kind === "letter-suffix" ? "例如 CP" : "例如 -"}
                            onChange={(value) => applySimpleSkuGrouping({ ...simpleSkuGrouping, value })}
                          />
                        </div>
                        <div className="si-config-grid si-config-grid-2">
                          <SelectField
                            label="父项来源"
                            value={simpleSkuGrouping.parentSource}
                            options={simpleSkuParentSourceOptions}
                            onChange={(value) => {
                              applySimpleSkuGrouping({ ...simpleSkuGrouping, parentSource: value as SimpleSkuGroupingSetting["parentSource"] });
                            }}
                          />
                          <label className="si-config-check">
                            <input
                              type="checkbox"
                              checked={simpleSkuGrouping.caseInsensitive}
                              onChange={(event) => applySimpleSkuGrouping({ ...simpleSkuGrouping, caseInsensitive: event.target.checked })}
                            />
                            <span>大小写不敏感</span>
                          </label>
                        </div>
                        {simpleSkuGroupingError ? (
                          <small className="si-config-grouping-caveat" role="alert">
                            {simpleSkuGroupingError}预览会在规则有效后更新，保存也会暂时禁用。
                          </small>
                        ) : null}
                      </>
                    ) : (
                      <>
                        <div className="si-config-grouping-rule">
                          <div className="si-config-grouping-preset">
                            <SelectField
                              label="分组规则类型"
                              value={groupingPreset}
                              options={skuGroupingPresetOptions}
                              onChange={(value) => {
                                patch("sku_grouping", { ...grouping, rule: skuGroupingRuleForPreset(value as SkuGroupingPreset, grouping.rule) });
                              }}
                            />
                            {groupingPreset === "trailing-number" && (
                              <small className="si-config-grouping-caveat">可能把以数字结尾的普通 SKU 误判为子 SKU，也不识别末尾字母后缀。</small>
                            )}
                            {groupingPreset === "cp-parent-any-suffix" && (
                              <small className="si-config-grouping-caveat">匹配父 SKU 末尾的 CP，并把其后的非空部分作为子 SKU 后缀；若后缀本身也含 CP，请核对下方预览。</small>
                            )}
                          </div>
                          <TextField
                            label="规则值"
                            value={grouping.rule.value}
                            placeholder={groupingRulePlaceholder}
                            hint={<small className="si-config-field-hint">示例：{skuGroupingExample(grouping.rule)}</small>}
                            onChange={(value) => patch("sku_grouping", { ...grouping, rule: { ...grouping.rule, value } as SkuGroupingRule })}
                          />
                        </div>
                        {advancedRegexRule ? (
                          <div className="si-config-grid si-config-grid-2">
                            <SelectField
                              label="父项来源"
                              value={advancedRegexRule.parent_source ?? "derived"}
                              options={simpleSkuParentSourceOptions}
                              onChange={(value) => patch("sku_grouping", { ...grouping, rule: { ...advancedRegexRule, parent_source: value as SimpleSkuGroupingSetting["parentSource"] } })}
                            />
                            <label className="si-config-check">
                              <input
                                type="checkbox"
                                checked={advancedRegexRule.case_insensitive === true}
                                onChange={(event) => patch("sku_grouping", { ...grouping, rule: { ...advancedRegexRule, case_insensitive: event.target.checked } })}
                              />
                              <span>大小写不敏感</span>
                            </label>
                          </div>
                        ) : null}
                      </>
                    )}
                    <div className="si-config-grouping-preview" aria-live="polite">
                      <div className="si-config-grouping-preview-heading">
                        <strong>实时分组预览</strong>
                        <span>{grouping.enabled ? "Core 全量 SKU 结果" : "预览，未生效"}</span>
                      </div>
                      {simpleSkuGroupingError ? (
                        <p role="alert">{simpleSkuGroupingError}</p>
                      ) : skuPreviewQuery.isLoading ? (
                        <p role="status">正在通过 Core 计算全部 SKU 的分组预览…</p>
                      ) : skuPreviewQuery.isError ? (
                        <div className="si-config-inline-error" role="alert">
                          <span>{skuPreviewQuery.error instanceof Error ? skuPreviewQuery.error.message : apiErrorMessage(skuPreviewQuery.error, "父子 SKU 预览失败。")}</span>
                          <Button size="small" onClick={() => void skuPreviewQuery.refetch()}>重试</Button>
                        </div>
                      ) : groupingPreview ? (
                        <>
                          <div className="si-config-grouping-stats">
                            <span><strong>{groupingPreview.parents}</strong> 个父 SKU</span>
                            <span>已匹配 <strong>{groupingPreview.children}</strong> 个子 SKU</span>
                            <span>未匹配 <strong>{groupingPreview.unmatched}</strong> 个</span>
                          </div>
                          {groupingPreview.parents === 0 ? (
                            <div className="si-config-inline-error">
                              <span>
                                {grouping.rule.type === "regex" && grouping.rule.parent_source === "feed" && groupingPreview.unmatched > 0
                                  ? "当前规则未识别到分组（Feed 中可能不含父 SKU 行）。"
                                  : "当前规则未识别到父子 SKU 分组。"}
                              </span>
                              {grouping.rule.type === "regex" && grouping.rule.parent_source === "feed" && groupingPreview.unmatched > 0 && (
                                <Button
                                  size="small"
                                  onClick={() => {
                                    if (groupingEditorMode === "simple") applySimpleSkuGrouping({ ...simpleSkuGrouping, parentSource: "auto" });
                                    else patch("sku_grouping", { ...grouping, rule: { ...grouping.rule, parent_source: "auto" } as SkuGroupingRule });
                                  }}
                                >
                                  切换为自动模式
                                </Button>
                              )}
                            </div>
                          ) : groupingPreview.samples.length > 0 ? (
                            <ul>
                              {groupingPreview.samples.slice(0, 6).map((item) => (
                                <li key={item.parent}>
                                  <code>{item.parent}</code>
                                  <span>{item.children.length} 个：{item.children.slice(0, 4).join("、")}{item.children.length > 4 ? " …" : ""}</span>
                                </li>
                              ))}
                            </ul>
                          ) : (
                            <p>已取得分组计数，Core 未返回样例。</p>
                          )}
                          {groupingPreview.collisions?.length ? (
                            <details className="si-config-grouping-collisions">
                              <summary>有 {groupingPreview.collisions.length} 个父 SKU 本身也是在售 SKU，已跳过分组</summary>
                              <ul>
                                {groupingPreview.collisions.map((collision) => (
                                  <li key={collision.parent}>
                                    <code>{collision.parent}</code>
                                    <span>子 SKU：{collision.children.length ? collision.children.join("、") : "未提供明细"}</span>
                                  </li>
                                ))}
                              </ul>
                            </details>
                          ) : null}
                          <small>计数与样例仅表示规则识别结果，不代表父 SKU 库存或在线率。</small>
                        </>
                      ) : (
                        <p role="status">正在准备分组预览…</p>
                      )}
                    </div>
                  </ConfigCard>

                  <ConfigCard
                    id="blog-recognition"
                    title="博客识别与关注分类"
                    tooltip={<InfoTooltip label="博客识别与关注分类说明" content="博客 Sitemap 将文章 URL 加入抓取队列；关注分类决定产品与库存趋势页默认展示的重点分类。" />}
                  >
                    <div className="si-config-grid si-config-grid-2">
                      <TextAreaField
                        label="博客 Sitemap（每行一个地址）"
                        value={lineDrafts?.blog_sitemaps ?? asLines(draft.content?.blog_sitemaps)}
                        onChange={(value) => updateLineDraft("blog_sitemaps", value)}
                        onBlur={() => commitLineDraft("blog_sitemaps")}
                        rows={3}
                      />
                      <TextAreaField
                        label="博客 URL 前缀或规则（每行一条）"
                        value={lineDrafts?.blog_url_patterns ?? asLines(draft.content?.blog_url_patterns)}
                        onChange={(value) => updateLineDraft("blog_url_patterns", value)}
                        onBlur={() => commitLineDraft("blog_url_patterns")}
                        rows={3}
                      />
                    </div>

                    <div id="watched-categories" className="si-config-subblock">
                      <div className="si-config-watched-heading">
                        <strong>库存页关注分类（抓取到 {availableCategories.length} 个）</strong>
                        <span>已选 {watchedCategories.length} 个</span>
                      </div>
                      {categoryPreviewQuery.isLoading ? (
                        <p className="si-muted">正在读取抓取分类…</p>
                      ) : categoryPreviewQuery.isError ? (
                        <div className="si-config-inline-error">
                          <span>抓取分类读取失败。</span>
                          <Button size="small" onClick={() => void categoryPreviewQuery.refetch()}>重试</Button>
                        </div>
                      ) : availableCategories.length > 0 ? (
                        <div className="si-config-watched-options">
                          {availableCategories.map((category) => (
                            <label className="si-config-watched-option" key={category.slug}>
                              <input
                                type="checkbox"
                                checked={watchedCategories.some((item) => sameCategory(item, category))}
                                onChange={() => toggleWatchedCategory(category)}
                              />
                              <span>
                                <strong>{category.name}</strong>
                                <small>{category.slug} · {category.url}</small>
                              </span>
                              <small>{category.sku_count.toLocaleString("zh-CN")} 个 SKU</small>
                            </label>
                          ))}
                        </div>
                      ) : (
                        <p className="si-config-empty">暂未发现抓取分类，可在下方手动添加。</p>
                      )}

                      <div className="si-config-manual-watched">
                        <strong>手动添加关注分类</strong>
                        <div className="si-config-grid si-config-grid-2">
                          <TextField label="分类名称" value={watchedName} onChange={setWatchedName} placeholder="例如：户外灯具" />
                          <TextField label="Slug" value={watchedSlug} onChange={setWatchedSlug} placeholder="例如：outdoor-lights" />
                          <TextField label="分类 URL" span2 value={watchedUrl} onChange={setWatchedUrl} type="url" placeholder="https://example.com/collections/lights" />
                        </div>
                        <Button size="small" onClick={addManualWatchedCategory}>添加关注分类</Button>
                      </div>

                      <div className="si-config-watched-list">
                        <div className="si-config-watched-heading">
                          <strong>当前关注</strong>
                          <span>{watchedCategories.length} 个</span>
                        </div>
                        {watchedCategories.length > 0 ? (
                          watchedCategories.map((category) => (
                            <div className="si-config-watched-item" key={categoryKey(category)}>
                              <span>
                                <strong>{category.name}</strong>
                                <small>{category.slug ?? "未设置 slug"}{category.url ? " · " + category.url : ""}</small>
                              </span>
                              <Chip tone={category.manual ? "info" : "neutral"}>{category.manual ? "手动" : "抓取"}</Chip>
                              <Button size="small" variant="quiet" onClick={() => removeWatchedCategory(category)}>移除</Button>
                            </div>
                          ))
                        ) : (
                          <p className="si-config-empty">尚未关注分类。库存页会显示默认分类。</p>
                        )}
                      </div>
                    </div>
                  </ConfigCard>

                  <ProjectSettingsCategoriesPage
                    embedded
                    onConfigSaved={updateCategoryBaseline}
                    onDirtyChange={setCategoryDirty}
                    editorRef={categoryEditor}
                  />
                </div>
              </div>
            )}

            {activeGroup === "seo-config" && (
              <div
                id="config-group-panel-seo-config"
                role="tabpanel"
                aria-labelledby="config-group-tab-seo-config"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <ConfigCard id="seo" title="关键词与竞争监控">
                    <TextAreaField
                      label="核心关键词（每行一项）"
                      value={lineDrafts?.core_keywords ?? asLines(draft.seo?.core_keywords)}
                      onChange={(value) => updateLineDraft("core_keywords", value)}
                      onBlur={() => commitLineDraft("core_keywords")}
                      rows={3}
                    />
                    <div className="si-config-grid si-config-grid-2">
                      <TextAreaField
                        label="竞品域名（每行一个）"
                        value={lineDrafts?.competitors ?? asLines(draft.seo?.competitors)}
                        onChange={(value) => updateLineDraft("competitors", value)}
                        onBlur={() => commitLineDraft("competitors")}
                        rows={3}
                      />
                      <TextAreaField
                        label="品牌词 / 标题后缀词（每行一项）"
                        value={lineDrafts?.brand_terms ?? asLines(draft.seo?.brand_terms)}
                        onChange={(value) => updateLineDraft("brand_terms", value)}
                        onBlur={() => commitLineDraft("brand_terms")}
                        rows={3}
                      />
                    </div>
                  </ConfigCard>

                  <ConfigCard id="seo-thresholds" title="页面元数据与巡检阈值">
                    <div className="si-config-grid si-config-grid-2">
                      <div className="si-config-range">
                        <span>Title 长度范围</span>
                        <div>
                          <input
                            aria-label="Title 最短长度"
                            className="si-text-field"
                            type="number"
                            value={draft.seo?.title_range?.[0] ?? 30}
                            onChange={(event) => patchSeo("title_range", [Number(event.target.value), draft.seo?.title_range?.[1] ?? 60])}
                          />
                          <span>至</span>
                          <input
                            aria-label="Title 最长长度"
                            className="si-text-field"
                            type="number"
                            value={draft.seo?.title_range?.[1] ?? 60}
                            onChange={(event) => patchSeo("title_range", [draft.seo?.title_range?.[0] ?? 30, Number(event.target.value)])}
                          />
                        </div>
                      </div>
                      <div className="si-config-range">
                        <span>Description 长度范围</span>
                        <div>
                          <input
                            aria-label="Description 最短长度"
                            className="si-text-field"
                            type="number"
                            value={draft.seo?.description_range?.[0] ?? 70}
                            onChange={(event) => patchSeo("description_range", [Number(event.target.value), draft.seo?.description_range?.[1] ?? 155])}
                          />
                          <span>至</span>
                          <input
                            aria-label="Description 最长长度"
                            className="si-text-field"
                            type="number"
                            value={draft.seo?.description_range?.[1] ?? 155}
                            onChange={(event) => patchSeo("description_range", [draft.seo?.description_range?.[0] ?? 70, Number(event.target.value)])}
                          />
                        </div>
                      </div>
                      <TextField
                        label="薄内容字数阈值"
                        type="number"
                        placeholder="300"
                        value={draft.seo?.thin_content_words === undefined ? "" : String(draft.seo?.thin_content_words)}
                        onChange={(value) => patchSeo("thin_content_words", value === "" ? undefined : Number(value))}
                      />
                      <TextField
                        label="URL 最大长度阈值"
                        type="number"
                        placeholder="115"
                        value={draft.seo?.max_url_length === undefined ? "" : String(draft.seo?.max_url_length)}
                        onChange={(value) => patchSeo("max_url_length", value === "" ? undefined : Number(value))}
                      />
                    </div>
                    <label className="si-config-check">
                      <input
                        type="checkbox"
                        checked={draft.crawl.crawl_product_pages ?? true}
                        onChange={(event) => patchCrawl("crawl_product_pages", event.target.checked)}
                      />
                      <span>每周抓取产品页 SEO</span>
                    </label>
                  </ConfigCard>

                  <ConfigCard id="seo-gsc" title="Google Search Console 数据源">
                    <GscSettingsCard />
                  </ConfigCard>

                  <SeoRulesConfigCard
                    projectId={id}
                    ignoreRules={draft.seo?.ignore_rules}
                    onIgnoreRulesSynced={syncSeoIgnoreRulesBaseline}
                  />
                </div>
              </div>
            )}

            {activeGroup === "edm-config" && (
              <div
                id="config-group-panel-edm-config"
                role="tabpanel"
                aria-labelledby="config-group-tab-edm-config"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <ConfigCard id="edm" title="选品规则与促销档位">
                    <div className="si-config-grid si-config-grid-2">
                      <SelectField
                        label="邮件平台"
                        value={draft.edm?.platform ?? "mailchimp"}
                        options={[
                          { value: "mailchimp", label: "Mailchimp" },
                          { value: "wordpress", label: "WordPress 邮件插件" },
                          { value: "other", label: "其他" },
                        ]}
                        onChange={(value) => patchEdm("platform", value as NonNullable<SiteConfig["edm"]>["platform"])}
                      />
                      <TextField
                        label="每封推荐产品数"
                        type="number"
                        value={String(draft.edm?.max_products ?? 6)}
                        onChange={(value) => patchEdm("max_products", Number(value) || 0)}
                      />
                      <TextField
                        label="推荐冷却期（天）"
                        type="number"
                        value={String(draft.edm?.cooldown_days ?? 21)}
                        onChange={(value) => patchEdm("cooldown_days", Number(value) || 0)}
                      />
                      <SelectField
                        label="默认首图优先级"
                        value={edmImagePriorityValue}
                        options={[
                          { value: "manual", label: "手动首图优先" },
                          { value: "feed", label: "Feed 抓取图优先" },
                        ]}
                        tooltip={
                          <InfoTooltip
                            label="图片取用规则"
                            content="在 EDM 按 SKU 选择“Agent 使用”的图片；未单独选择时优先使用有效手动首图，再使用抓取首图。都没有时标记为待补图。"
                          />
                        }
                        onChange={(value) => patchEdm("image_priority", value === "feed" ? ["feed", "manual"] : ["manual", "feed"])}
                      />
                      <TextField
                        label="可选折扣档位（%）"
                        span2
                        placeholder="10, 15, 20, 30"
                        value={discountTiersDraft}
                        onChange={updateDiscountTiersDraft}
                        onBlur={commitDiscountTiersDraft}
                        tooltip={<InfoTooltip label="折扣档位说明" content="填写 1–99 之间的整数百分比并以逗号分隔，供 EDM 页面按 SKU 直接选用。" />}
                        hint={discountTiersError ? <small className="si-config-grouping-caveat" role="alert">{discountTiersError}</small> : undefined}
                      />
                    </div>
                  </ConfigCard>

                  <ConfigCard id="edm-delivery" title="追踪参数与发信默认值">
                    <div className="si-config-grid si-config-grid-2">
                      <TextField
                        label="UTM source"
                        value={draft.edm?.utm?.source ?? ""}
                        onChange={(value) => patchEdm("utm", { ...draft.edm?.utm, source: value })}
                      />
                      <TextField
                        label="UTM medium"
                        value={draft.edm?.utm?.medium ?? ""}
                        onChange={(value) => patchEdm("utm", { ...draft.edm?.utm, medium: value })}
                      />
                      <TextField
                        label="UTM campaign 命名模板"
                        span2
                        placeholder="例如 {date}-{theme}"
                        value={draft.edm?.utm?.campaign_template ?? ""}
                        onChange={(value) => patchEdm("utm", { ...draft.edm?.utm, campaign_template: value })}
                      />
                      <TextField
                        label="默认发件人名称"
                        value={draft.edm?.sender_name ?? ""}
                        onChange={(value) => patchEdm("sender_name", value)}
                      />
                      <TextField
                        label="默认回复邮箱"
                        type="email"
                        placeholder="reply@example.com"
                        value={draft.edm?.reply_to ?? ""}
                        onChange={(value) => patchEdm("reply_to", value)}
                      />
                      <TextField
                        label="默认受众"
                        span2
                        value={String(draft.integrations?.mailchimp?.audience ?? "")}
                        placeholder="Mailchimp audience / segment"
                        onChange={(value) => patch("integrations", {
                          ...draft.integrations,
                          mailchimp: { ...draft.integrations?.mailchimp, audience: value },
                        })}
                      />
                    </div>
                  </ConfigCard>
                </div>
              </div>
            )}

            {activeGroup === "mcp-config" && (
              <div
                id="config-group-panel-mcp-config"
                role="tabpanel"
                aria-labelledby="config-group-tab-mcp-config"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <McpSettingsPanel projectId={id} />

                  <ErpConnectionPanel projectId={id} />

                  <ConfigCard
                    id="integrations"
                    title="外部工具绑定（LinkFlow）"
                    tooltip={<InfoTooltip label="LinkFlow 绑定说明" content="将已配置的 LinkFlow MCP 服务名、录入工具及项目标识关联到当前项目。" />}
                  >
                    <div className="si-config-grid si-config-grid-2">
                      <TextField
                        label="LinkFlow MCP 服务"
                        value={draft.integrations?.linkflow?.mcp_server ?? ""}
                        onChange={(value) => patch("integrations", {
                          ...draft.integrations,
                          linkflow: { ...draft.integrations?.linkflow, mcp_server: value },
                        })}
                      />
                      <TextField
                        label="录入工具"
                        value={draft.integrations?.linkflow?.create_tool ?? ""}
                        onChange={(value) => patch("integrations", {
                          ...draft.integrations,
                          linkflow: { ...draft.integrations?.linkflow, create_tool: value },
                        })}
                      />
                      <TextField
                        label="LinkFlow 项目标识"
                        span2
                        value={draft.integrations?.linkflow?.project ?? ""}
                        onChange={(value) => patch("integrations", {
                          ...draft.integrations,
                          linkflow: { ...draft.integrations?.linkflow, project: value },
                        })}
                      />
                    </div>
                  </ConfigCard>
                </div>
              </div>
            )}

            {activeGroup === "files" && (
              <div
                id="config-group-panel-files"
                role="tabpanel"
                aria-labelledby="config-group-tab-files"
                className="si-config-group-panel"
              >
                <div className="si-config-cards-grid">
                  <ProjectSettingsFilesPage embedded />
                </div>
              </div>
            )}
          </ProjectTabPanel>

          <DialogPrimitive.Portal>
            <DialogPrimitive.Overlay className="si-config-json-overlay" />
            <DialogPrimitive.Content
              className="si-config-json-dialog"
              onOpenAutoFocus={(event) => {
                event.preventDefault();
                jsonEditorRef.current?.focus();
              }}
            >
              <div className="si-panel-heading">
                <DialogPrimitive.Title className="si-dialog-title">编辑项目 JSON</DialogPrimitive.Title>
                <DialogPrimitive.Close asChild>
                  <Button size="small" type="button" aria-label="关闭 JSON 编辑器">关闭</Button>
                </DialogPrimitive.Close>
              </div>
              <DialogPrimitive.Description className="si-config-json-description">
                修改完整配置后应用；保存配置时才会写入项目文件。
              </DialogPrimitive.Description>
              <textarea
                ref={jsonEditorRef}
                className="si-config-json-editor"
                aria-label="项目 JSON"
                value={jsonText}
                onChange={(event) => setJsonText(event.target.value)}
                spellCheck={false}
              />
              {jsonError && <p className="si-form-error" role="alert">{jsonError}</p>}
              <div className="si-config-json-actions">
                <DialogPrimitive.Close asChild>
                  <Button type="button">取消</Button>
                </DialogPrimitive.Close>
                <Button variant="primary" onClick={applyJson}>应用 JSON</Button>
              </div>
            </DialogPrimitive.Content>
          </DialogPrimitive.Portal>
        </div>
      </PageFrame>
    </DialogPrimitive.Root>
  );
}
