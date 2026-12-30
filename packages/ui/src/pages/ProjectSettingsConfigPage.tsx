import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { ConfigSaveOptions, FeedInspectResult, SiteConfig, SiteConfigPatch, WatchedCategory } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { invalidateProjectDataQueries, invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, Notice, InfoTooltip, PageFrame, ProjectHeader, ProjectTabPanel, WorkspaceUpdateDialog, ErpConnectionPanel, useToast } from "../components";
import { writeParentSkuPreference } from "./parent-sku-preference";
import { isSkuGroupingActive } from "./project-settings-config/sku-grouping-preview";
import { SkuGroupingEditor } from "./project-settings-config/sku-grouping-editor";
import { groupingExamplesError, groupingRuleError } from "./project-settings-config/sku-grouping-presets";
import { configGroupForSection, configSectionGroups, configSectionsForGroup, isConfigSectionId, scrollToConfigSection, type ConfigGroupId, type ConfigSectionId } from "./project-settings-config/section-navigation";
import { invalidateInventoryForCategoryChange } from "./project-settings-config/inventory-cache";
import { didBlogRecognitionConfigChange, markBlogRecognitionConfigUpdated } from "./content/blog-recognition";
import { ProjectSettingsCategoriesPage } from "./ProjectSettingsCategoriesPage";
import { ProjectSettingsFilesPage } from "./ProjectSettingsFilesPage";
import { SettingsReadmeEditor } from "./project-settings-config/settings-readme-editor";
import { GscSettingsCard } from "./project-settings-config/gsc-settings-card";
import { McpSettingsPanel, mcpServersQueryKey } from "./project-settings-config/mcp-settings-panel";
import { SeoRulesConfigCard } from "./project-settings-config/seo-rules-card";
import { SettingsGroupSegmented } from "./project-settings-config/settings-group-segmented";
import "./project-settings-config/page.css";
import { useSettingsNavigation, type SettingsEditor } from "./project-settings-config/unsaved-navigation";

function TextField({ label, value, onChange, onBlur, placeholder, type = "text", min, max, step, required, list, hint, tooltip, span2 = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder?: string;
  type?: string;
  min?: number;
  max?: number;
  step?: number | string;
  required?: boolean;
  list?: string;
  hint?: ReactNode;
  tooltip?: ReactNode;
  span2?: boolean;
}) {
  const inputId = useId();
  const [numberDraft, setNumberDraft] = useState<string | null>(null);
  return (
    <div className={span2 ? "si-config-field is-span-2" : "si-config-field"}>
      <div className="si-config-field-label">
        <label htmlFor={inputId}>{label}</label>
        {tooltip}
      </div>
      <input
        id={inputId}
        className="si-text-field"
        type={type}
        min={min}
        max={max}
        step={step}
        required={required}
        list={list}
        value={numberDraft ?? value}
        placeholder={placeholder}
        onChange={(event) => {
          const next = event.target.value;
          if (type === "number") {
            setNumberDraft(next);
            if (next === "" && required) return;
          }
          onChange(next);
        }}
        onBlur={() => {
          setNumberDraft(null);
          onBlur?.();
        }}
      />
      {hint}
    </div>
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

function TextAreaField({ label, value, onChange, onBlur, code = false, rows = 3, placeholder, tooltip, hint, span2 = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  code?: boolean;
  rows?: number;
  tooltip?: ReactNode;
  hint?: ReactNode;
  placeholder?: string;
  span2?: boolean;
}) {
  const id = useId();
  return (
    <div className={span2 ? "si-config-field is-span-2" : "si-config-field"}>
      <div className="si-config-field-label">
        <label htmlFor={id}>{label}</label>
        {tooltip}
      </div>
      <textarea
        id={id}
        className={code ? "si-config-textarea si-config-code-editor" : "si-config-textarea"}
        rows={rows}
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
        onBlur={onBlur}
        spellCheck={code ? false : undefined}
      />
      {hint}
    </div>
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

function parseMarkets(raw: string) {
  return raw.split(/[,，]/).map(value => value.trim()).filter(Boolean);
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
  const navigate = useNavigate();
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

  const loadedConfig = useRef<SiteConfig | null>(null);
  const savedConfig = loadedConfig.current;
  const skuGroupingDirty = useMemo(() =>
    JSON.stringify(draft?.sku_grouping ?? null) !== JSON.stringify(savedConfig?.sku_grouping ?? null),
  [draft?.sku_grouping, savedConfig?.sku_grouping]);
  const skuRuleError = groupingExamplesError(draft?.sku_grouping?.examples ?? []) ?? (draft?.sku_grouping && draft.sku_grouping.rule !== loadedConfig.current?.sku_grouping?.rule
    ? groupingRuleError(draft.sku_grouping.rule) : null);

  const categoryPreviewQuery = useQuery({
    queryKey: ["category-preview", id],
    queryFn: () => api.categories.preview(id, projectQuery.data!.config.categories),
    enabled: Boolean(projectQuery.data),
    staleTime: 60_000,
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
  const mcpServers = useQuery({
    queryKey: mcpServersQueryKey(id),
    queryFn: () => api.mcpServers!.list(id),
    enabled: activeGroup === "mcp-config" && Boolean(api.mcpServers?.list),
  });
  const [pendingScrollSection, setPendingScrollSection] = useState<ConfigSectionId | null>(null);
  const handledRequestedLocation = useRef<string | null>(null);
  const initializedProjectId = useRef<string | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const [marketsDraft, setMarketsDraft] = useState("");
  const [readmeDirty, setReadmeDirty] = useState(false);
  const readmeEditor = useRef<SettingsEditor | null>(null);
  const [categoryDirty, setCategoryDirty] = useState(false);
  const [workspaceUpdateOpen, setWorkspaceUpdateOpen] = useState(false);
  const fileValidation = useRef<(() => Promise<void>) | null>(null);
  const [validatingFiles, setValidatingFiles] = useState(false);
  const categoryEditor = useRef<SettingsEditor | null>(null);
  const loadedRevision = useRef<string | null>(null);

  useEffect(() => {
    if (!projectQuery.data || initializedProjectId.current === id) return;
    initializedProjectId.current = id;
    loadedConfig.current = projectQuery.data.config;
    loadedRevision.current = projectQuery.data.config_revision ?? null;
    setDraft(projectQuery.data.config);
    setLineDrafts(lineDraftsFromConfig(projectQuery.data.config));
    setDirtyLineFields(new Set());
    setMarketsDraft((projectQuery.data.config.markets ?? []).join(", "));
    setDiscountTiersDraft(formatDiscountTiers(projectQuery.data.config.edm?.discount_tiers));
    setDiscountTiersDirty(false);
    setOverrideText(JSON.stringify(projectQuery.data.config.crawl.overrides ?? {}, null, 2));
  }, [id, projectQuery.data]);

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

  const withMarkets = (config: SiteConfig): SiteConfig =>
    marketsDraft === (config.markets ?? []).join(", ") ? config : { ...config, markets: parseMarkets(marketsDraft) };
  const save = async (next: SiteConfig = draft!) => {
    if (!next || saving) return false;
    if (skuRuleError) { toast.error(skuRuleError); return false; }
    if (discountTiersDirty && discountTiersValidation.error) { toast.error(discountTiersValidation.error); return false; }
    let config: SiteConfig;
    try {
      const overrides: unknown = JSON.parse(overrideText);
      if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new Error("数据修正必须是 JSON 对象");
      const withLines = withParsedLineDrafts(withMarkets(next), lineDrafts, dirtyLineFields);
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
    const previousSkuGrouping = loadedConfig.current?.sku_grouping;
    const previousBlogRecognition = loadedConfig.current?.content;
    setSaving(true);
    try {
      const saved = await api.projects.updateConfig(id, changes.patch, {
        ...changes.options, ...(loadedRevision.current ? { revision: loadedRevision.current } : {}),
      });
      const refreshed = await api.projects.get(id);
      if (changes.options.dirty_paths?.includes("markets") && JSON.stringify(refreshed.config.markets ?? []) !== JSON.stringify(config.markets ?? []))
        throw new Error("目标市场回读不一致，请重新载入确认。");
      if (changes.options.dirty_paths?.some(path => path.startsWith("edm.image_host")) && refreshed.config.edm?.image_host?.type !== config.edm?.image_host?.type)
        throw new Error("图片托管方式回读不一致，请重新载入确认。");
      if (changes.patch.sku_grouping && config.sku_grouping) {
        const actual = refreshed.config.sku_grouping;
        const expected = config.sku_grouping;
        if (!actual?.rule || actual.enabled !== expected.enabled || actual.mode !== expected.mode
          || actual.use_fallback_rule !== expected.use_fallback_rule
          || (actual.use_title_prefix ?? false) !== (expected.use_title_prefix ?? false)
          || JSON.stringify(actual.examples ?? []) !== JSON.stringify(expected.examples ?? [])
          || Object.entries(expected.rule).some(([key, value]) => Reflect.get(actual.rule, key) !== value)) {
          throw new Error("父子 SKU 配置回读不一致，请重新载入确认。");
        }
      }
      if (didBlogRecognitionConfigChange(previousBlogRecognition, saved.content)) {
        markBlogRecognitionConfigUpdated(id);
      }
      const groupingActive = isSkuGroupingActive(refreshed.config.sku_grouping);
      if (changes.patch.sku_grouping || (!isSkuGroupingActive(previousSkuGrouping) && groupingActive)) {
        writeParentSkuPreference(id, groupingActive);
      }
      queryClient.setQueryData(projectQueryKeys.detail(id), refreshed);
      loadedConfig.current = refreshed.config;
      loadedRevision.current = refreshed.config_revision ?? null;
      setDraft(refreshed.config);
      setLineDrafts(lineDraftsFromConfig(refreshed.config));
      setDirtyLineFields(new Set());
      setMarketsDraft((refreshed.config.markets ?? []).join(", "));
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
    setMarketsDraft((config.markets ?? []).join(", "));
    setDiscountTiersDraft(formatDiscountTiers(config.edm?.discount_tiers));
    setDiscountTiersDirty(false);
    setOverrideText(JSON.stringify(config.crawl.overrides ?? {}, null, 2));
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

  const configDirty = useMemo(() => Boolean(draft && savedConfig && (
    JSON.stringify(draft) !== JSON.stringify(savedConfig)
    || JSON.stringify(lineDrafts) !== JSON.stringify(lineDraftsFromConfig(savedConfig))
    || marketsDraft !== (savedConfig.markets ?? []).join(", ")
    || discountTiersDraft !== formatDiscountTiers(savedConfig.edm?.discount_tiers)
    || overrideText !== JSON.stringify(savedConfig.crawl.overrides ?? {}, null, 2)
    || skuRuleError
    || discountTiersError
  )), [draft, savedConfig, lineDrafts, marketsDraft, discountTiersDraft, overrideText, skuRuleError, discountTiersError]);

  const saveAll = async () => {
    if (readmeDirty && !await readmeEditor.current?.save()) return false;
    if (categoryDirty && !await categoryEditor.current?.save()) return false;
    if (!configDirty && (readmeDirty || categoryDirty)) return true;
    return await save(categoryDirty && draft && loadedConfig.current
      ? { ...draft, categories: { ...loadedConfig.current.categories, watched: draft.categories.watched } } : draft!);
  };
  const saveSkuGroupingAndApply = () => void save();
  const navigation = useSettingsNavigation(configDirty || categoryDirty || readmeDirty, {
    save: saveAll,
    discard: () => { readmeEditor.current?.discard(); discardConfig(); },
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
    const withLines = draft ? withParsedLineDrafts(withMarkets(draft), lineDrafts, dirtyLineFields) : null;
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
      setMarketsDraft((config.markets ?? []).join(", "));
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

  const watchedCategories = draft?.categories.watched ?? [];
  const availableCategories = categoryPreviewQuery.data?.categories ?? [];

  if (projectQuery.isError) return <ApiErrorNotice page label="项目配置加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  if (projectQuery.isLoading || !projectQuery.data || !draft) return <div className="si-page-loading" role="status">正在加载项目配置…</div>;
  const project = projectQuery.data.summary;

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
            actions={activeGroup === "files" ? (
              <Button variant="primary" disabled={validatingFiles} onClick={() => void fileValidation.current?.()}>
                {validatingFiles ? "校验中…" : "校验全部并保存报告"}
              </Button>
            ) : (
              <>
                <DialogPrimitive.Trigger asChild>
                  <Button type="button">以 JSON 编辑</Button>
                </DialogPrimitive.Trigger>
                <Button
                  variant="primary"
                  disabled={saving || Boolean(skuRuleError) || Boolean(discountTiersError)}
                  onClick={() => void saveAll()}
                >
                  {saving ? "保存中…" : "保存配置"}
                </Button>
              </>
            )}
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
                    <Button onClick={() => void saveAll()}>重试</Button>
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
                      <TextField label="币种" placeholder="USD" value={draft.currency} onChange={(value) => patch("currency", value.toUpperCase())} />
                      <TextField label="语言" placeholder="en-US" value={draft.locale} onChange={(value) => patch("locale", value)} />
                      <TextField
                        label="时区"
                        placeholder="America/New_York"
                        tooltip={<InfoTooltip label="时区说明" content="决定每日库存汇总、EDM 冷却期与同步日志的业务日期切分基准（IANA 时区，如 America/New_York）。" />}
                        value={draft.timezone} onChange={(value) => patch("timezone", value)}
                      />
                      <TextField
                        label="目标市场（逗号分隔）"
                        placeholder="US, CA, UK"
                        tooltip={<InfoTooltip label="目标市场说明" content="写入 AI 全局认知简报与外链/内容 Skill，指导目标国家或区域的选词与表达。" />}
                        span2
                        value={marketsDraft}
                        onChange={setMarketsDraft}
                        onBlur={() => { if (marketsDraft !== (draft.markets ?? []).join(", ")) patch("markets", parseMarkets(marketsDraft)); }}
                      />
                    </div>
                  </ConfigCard>

                  <ConfigCard id="brand" title="品牌定位">
                    <div className="si-config-grid si-config-grid-2">
                      <TextField label="品牌名" value={draft.brand.name} onChange={(value) => patchBrand("name", value)} />
                      <TextField label="一句话定位" value={draft.brand.tagline ?? ""} onChange={(value) => patchBrand("tagline", value)} />
                      <TextField
                        label="文案调性"
                        tooltip={<InfoTooltip label="文案调性说明" content="作为 Agent 起草博客与 EDM 邮件文案时的语调规范。" />}
                        value={draft.brand.voice ?? ""} onChange={(value) => patchBrand("voice", value)}
                      />
                      <TextField label="目标人群" value={draft.brand.audience ?? ""} onChange={(value) => patchBrand("audience", value)} />
                      <TextAreaField
                        label="核心卖点（每行一项）"
                        tooltip={<InfoTooltip label="核心卖点说明" content="汇总写入项目认知简报，供 Agent 在商品推荐、博客与邮件中引用真实卖点。" />}
                        span2
                        value={lineDrafts?.usp ?? asLines(draft.brand.usp)}
                        onChange={(value) => updateLineDraft("usp", value)}
                        onBlur={() => commitLineDraft("usp")}
                        rows={4}
                      />
                    </div>
                  </ConfigCard>

                  <section className="si-config-card is-span-2" id="readme-card" aria-labelledby="readme-heading">
                    <SettingsReadmeEditor key={project.id} projectId={project.id} projectPath={project.path} editorRef={readmeEditor} onDirtyChange={setReadmeDirty} />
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
                      rows={4}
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
                      <TextField
                        label="SKU 字段"
                        tooltip={<InfoTooltip label="SKU 字段说明" content="指定从 GMC Feed 读取哪个字段作为唯一 SKU 主键（默认 id，部分站点使用 mpn）。" />}
                        value={draft.crawl.sku_field ?? "id"} onChange={(value) => patchCrawl("sku_field", value)}
                      />
                      <TextField
                        label="主分类层级"
                        min={1} max={10} step={1}
                        tooltip={<InfoTooltip label="主分类层级说明" content="按 Feed 分类路径（如 Home > Garden > Feeders）提取第几层作为商品主分类，默认第 2 层。" />}
                        type="number"
                        value={String(draft.crawl.category_depth ?? 2)}
                        onChange={(value) => patchCrawl("category_depth", value === "" ? undefined : Number(value))}
                      />
                    </div>
                    <TextAreaField
                      label="数据修正（overrides，JSON 对象）"
                      placeholder='例如 {"SKU-001": {"price": 29.99}}'
                      tooltip={<InfoTooltip label="数据修正说明" content="按 SKU 覆盖 Feed 中的个别异常字段（如标题、价格或分类），每日同步时自动生效。" />}
                      value={overrideText}
                      onChange={setOverrideText}
                      code
                      rows={4}
                    />
                  </ConfigCard>

                  <ConfigCard id="crawl" title="站点地图与抓取策略">
                    <TextAreaField
                      label="站点地图（每行一个地址）"
                      value={lineDrafts?.sitemaps ?? asLines(draft.sitemaps)}
                      onChange={(value) => updateLineDraft("sitemaps", value)}
                      onBlur={() => commitLineDraft("sitemaps")}
                      rows={4}
                    />
                    <div className="si-config-grid si-config-grid-2">
                      <TextField
                        label="请求间隔（毫秒）"
                        required min={0} step={100}
                        tooltip={<InfoTooltip label="请求间隔说明" content="每周页面抓取相邻两次请求的最小等待间隔，避免触发站点防火墙或 429 限流。" />}
                        type="number"
                        value={String(draft.crawl.rate_limit_ms)}
                        onChange={(value) => patchCrawl("rate_limit_ms", Number(value))}
                      />
                      <TextField
                        label="每周最多页面"
                        min={1} step={100}
                        tooltip={<InfoTooltip label="每周最多页面说明" content="单次每周同步最多抓取的 Sitemap 页面数；超出时优先抓取最近更新（lastmod）的页面。" />}
                        type="number"
                        value={String(draft.crawl.max_pages ?? 2000)}
                        onChange={(value) => patchCrawl("max_pages", value === "" ? undefined : Number(value))}
                      />
                      <SelectField
                        label="商品消失时"
                        tooltip={<InfoTooltip label="商品消失时说明" content="商品未出现在当日 Feed 时的初始状态；“先记缺货”可避免临时断流误判下架。" />}
                        value={draft.crawl.missing_as ?? "out_of_stock"}
                        options={[
                          { value: "out_of_stock", label: "先记缺货" },
                          { value: "removed", label: "立即判定下架" },
                        ]}
                        onChange={(value) => patchCrawl("missing_as", value as SiteConfig["crawl"]["missing_as"])}
                      />
                      <TextField
                        label="缺货转下架天数"
                        min={1} step={1}
                        type="number"
                        value={draft.crawl.missing_removed_after_days === undefined ? "" : String(draft.crawl.missing_removed_after_days)}
                        placeholder="例如 14"
                        tooltip={<InfoTooltip label="缺货转下架天数说明" content="当商品从 Feed 消失且页面未返回 404 时，连续缺席达到该天数后转为已下架。" />}
                        onChange={(value) => patchCrawl("missing_removed_after_days", value === "" ? undefined : Number(value))}
                      />
                      <TextField
                        label="移除保护阈值（0–1）"
                        min={0} max={1} step={0.05}
                        tooltip={<InfoTooltip label="移除保护阈值说明" content="单次同步消失商品占比超过该比例（如 0.1 = 10%）时判定为 Feed 异常并中止批量下架，保护历史数据。" />}
                        type="number"
                        value={String(draft.crawl.max_removed_ratio ?? 0.1)}
                        onChange={(value) => patchCrawl("max_removed_ratio", value === "" ? undefined : Number(value))}
                      />
                      <div className="si-config-check">
                        <input
                          id="si-crawl-product-pages"
                          type="checkbox"
                          checked={draft.crawl.crawl_product_pages ?? true}
                          onChange={(event) => patchCrawl("crawl_product_pages", event.target.checked)}
                        />
                        <label htmlFor="si-crawl-product-pages">每周抓取产品页 SEO</label>
                        <InfoTooltip label="每周抓取产品页 SEO 说明" content="关闭后每周同步将跳过商品详情页 HTML 抓取，仅巡检首页、分类页、博客与普通页面。" />
                      </div>
                    </div>
                    <TextAreaField
                      label="排除 URL 规则（每行一条）"
                      tooltip={<InfoTooltip label="排除 URL 规则说明" content="匹配的 URL 将在每周 Sitemap 抓取中被跳过，支持路径前缀或 * 通配符。" />}
                      value={lineDrafts?.exclude_url_patterns ?? asLines(draft.crawl.exclude_url_patterns)}
                      onChange={(value) => updateLineDraft("exclude_url_patterns", value)}
                      onBlur={() => commitLineDraft("exclude_url_patterns")}
                      rows={4}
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
                    span2
                    tooltip={<InfoTooltip label="父子 SKU 聚合规则说明" content="自动识别使用父 SKU 字段、Feed 变体组和同商品页信息，可结合标题前缀与变体特征共同识别。多组示例可手动指定归属，预览不会改写原始 SKU。" />}
                  >
                    <SkuGroupingEditor
                      key={id}
                      id={id}
                      config={draft.sku_grouping}
                      dirty={skuGroupingDirty}
                      onSave={saveSkuGroupingAndApply}
                      onOpenProducts={() => navigate(`/p/${id}/products`)}
                      onChange={(next) => patch("sku_grouping", next)}
                      error={skuRuleError}
                      saving={saving}
                    />
                  </ConfigCard>

                  <ConfigCard id="blog-recognition" title="博客内容识别">
                    <div className="si-config-grid">
                      <TextAreaField
                        label="博客 Sitemap（每行一个地址）"
                        tooltip={<InfoTooltip label="博客 Sitemap 说明" content="显式指定博客文章 Sitemap 地址，确保独立博客目录完整纳入内容索引。" />}
                        value={lineDrafts?.blog_sitemaps ?? asLines(draft.content?.blog_sitemaps)}
                        onChange={(value) => updateLineDraft("blog_sitemaps", value)}
                        onBlur={() => commitLineDraft("blog_sitemaps")}
                        rows={4}
                      />
                      <TextAreaField
                        label="博客 URL 前缀或规则（每行一条）"
                        tooltip={<InfoTooltip label="博客 URL 前缀或规则说明" content="按路径前缀（如 /blog/）或 * 通配符将匹配页面识别为博客文章并追踪关联缺货商品。" />}
                        value={lineDrafts?.blog_url_patterns ?? asLines(draft.content?.blog_url_patterns)}
                        onChange={(value) => updateLineDraft("blog_url_patterns", value)}
                        onBlur={() => commitLineDraft("blog_url_patterns")}
                        rows={4}
                      />
                    </div>
                  </ConfigCard>

                  <ConfigCard id="watched-categories" title="库存页重点关注分类">
                    <div className="si-config-watched-heading">
                      <strong>已抓取 {availableCategories.length} 个分类</strong>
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
                        <TextField label="分类 URL" span2 value={watchedUrl} onChange={setWatchedUrl} type="url" placeholder="https://shop.example.test/collections/lights" />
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
                      tooltip={<InfoTooltip label="核心关键词说明" content="写入项目认知简报与概览追踪，指导 SEO 诊断与博客写作的核心目标词对齐。" />}
                      value={lineDrafts?.core_keywords ?? asLines(draft.seo?.core_keywords)}
                      onChange={(value) => updateLineDraft("core_keywords", value)}
                      onBlur={() => commitLineDraft("core_keywords")}
                      rows={4}
                    />
                    <div className="si-config-grid si-config-grid-2">
                      <TextAreaField
                        label="竞品域名（每行一个）"
                        tooltip={<InfoTooltip label="竞品域名说明" content="供外链拓展与 SEO 分析 Skill 识别竞品基准并过滤竞品域名。" />}
                        value={lineDrafts?.competitors ?? asLines(draft.seo?.competitors)}
                        onChange={(value) => updateLineDraft("competitors", value)}
                        onBlur={() => commitLineDraft("competitors")}
                        rows={4}
                      />
                      <TextAreaField
                        label="品牌词 / 标题后缀词（每行一项）"
                        tooltip={<InfoTooltip label="品牌词 / 标题后缀词说明" content="站点常用品牌词及页面 Title 固定后缀（如 | Brand），供 Agent 拟定合规标题与区分品牌词。" />}
                        value={lineDrafts?.brand_terms ?? asLines(draft.seo?.brand_terms)}
                        onChange={(value) => updateLineDraft("brand_terms", value)}
                        onBlur={() => commitLineDraft("brand_terms")}
                        rows={4}
                      />
                    </div>
                  </ConfigCard>

                  <ConfigCard id="seo-thresholds" title="页面元数据与巡检阈值">
                    <div className="si-config-grid si-config-grid-2">
                      <div className="si-config-range">
                        <span className="si-config-field-label">
                          Title 长度范围
                          <InfoTooltip label="Title 长度范围说明" content="每周 SEO 巡检判定页面 Title 过短或过长的字符数阈值区间（默认 30–60）。" />
                        </span>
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
                        <span className="si-config-field-label">
                          Description 长度范围
                          <InfoTooltip label="Description 长度范围说明" content="每周 SEO 巡检判定 Meta Description 过短或过长的字符数阈值区间（默认 70–155）。" />
                        </span>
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
                        min={50} step={50}
                        tooltip={<InfoTooltip label="薄内容字数阈值说明" content="博客正文词数低于该阈值时标记为“薄内容（thin_content）”，默认 300 词。" />}
                        type="number"
                        placeholder="300"
                        value={draft.seo?.thin_content_words === undefined ? "" : String(draft.seo?.thin_content_words)}
                        onChange={(value) => patchSeo("thin_content_words", value === "" ? undefined : Number(value))}
                      />
                      <TextField
                        label="URL 最大长度阈值"
                        min={40} step={5}
                        tooltip={<InfoTooltip label="URL 最大长度阈值说明" content="页面完整 URL 字符数超过该阈值时标记为“URL 过长（url_too_long）”。" />}
                        type="number"
                        placeholder="115"
                        value={draft.seo?.max_url_length === undefined ? "" : String(draft.seo?.max_url_length)}
                        onChange={(value) => patchSeo("max_url_length", value === "" ? undefined : Number(value))}
                      />
                    </div>
                    <GscSettingsCard project={project} />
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
                  <ConfigCard
                    id="edm"
                    title="选品规则与促销档位"
                    tooltip={<InfoTooltip label="首图与选品规则说明" content="EDM 首图默认优先采用有效手动首图，也可在 EDM 页面按 SKU 单独切换“Agent 使用”来源。" />}
                  >
                    <div className="si-config-grid si-config-grid-2">
                      <SelectField
                        label="邮件平台"
                        tooltip={<InfoTooltip label="邮件平台说明" content="指定项目当前使用的发信平台，决定 Agent 出稿规范及是否启用 Mailchimp 草稿推送流程。" />}
                        value={draft.edm?.platform ?? "mailchimp"}
                        options={[
                          { value: "mailchimp", label: "Mailchimp" },
                          { value: "wordpress", label: "WordPress 邮件插件" },
                          { value: "other", label: "其他" },
                        ]}
                        onChange={(value) => patchEdm("platform", value as NonNullable<SiteConfig["edm"]>["platform"])}
                      />
                      <div className="si-config-grid">
                        <SelectField label="图片托管方式"
                          tooltip={<InfoTooltip label="图片托管方式说明" content="启用后可在 EDM 页将 WebP 等商品图自动转换并上传至 WordPress 媒体库。" />}
                          value={draft.edm?.image_host?.type ?? "none"}
                          options={[{ value: "none", label: "不启用" }, { value: "wordpress", label: "WordPress 站点媒体库" }]}
                          onChange={value => patchEdm("image_host", value === "wordpress" ? { type: "wordpress" } : undefined)} />
                        <Link to="/settings">配置本机 WordPress 凭据</Link>
                      </div>
                      <TextField
                        label="每封推荐产品数"
                        required min={1} max={24} step={1}
                        tooltip={<InfoTooltip label="每封推荐产品数说明" content="单期 EDM 自动选品与生成商品卡片的默认数量上限（可在单次活动计划中按需调整）。" />}
                        type="number"
                        value={String(draft.edm?.max_products ?? 6)}
                        onChange={(value) => patchEdm("max_products", Number(value))}
                      />
                      <TextField
                        label="推荐冷却期（天）"
                        required min={0} step={1}
                        tooltip={<InfoTooltip label="推荐冷却期说明" content="已发送（status=sent）活动中的商品在该天数内避免再次主推，防止短期重复推品（草稿与排期不计入冷却）。" />}
                        span2
                        type="number"
                        value={String(draft.edm?.cooldown_days ?? 21)}
                        onChange={(value) => patchEdm("cooldown_days", Number(value))}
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
                        placeholder="mailchimp"
                        tooltip={<InfoTooltip label="UTM source 说明" content="构建 EDM 商品与按钮跳转链接时自动附加的 utm_source 追踪参数。" />}
                        value={draft.edm?.utm?.source ?? ""}
                        onChange={(value) => patchEdm("utm", { ...draft.edm?.utm, source: value })}
                      />
                      <TextField
                        label="UTM medium"
                        placeholder="email"
                        tooltip={<InfoTooltip label="UTM medium 说明" content="构建 EDM 商品与按钮跳转链接时自动附加的 utm_medium 追踪参数。" />}
                        value={draft.edm?.utm?.medium ?? ""}
                        onChange={(value) => patchEdm("utm", { ...draft.edm?.utm, medium: value })}
                      />
                      <TextField
                        label="UTM campaign 命名模板"
                        tooltip={<InfoTooltip label="UTM campaign 命名模板说明" content="支持 {date}、{theme}、{campaign_id} 占位符，用于统一生成每期邮件链接的 utm_campaign 参数。" />}
                        span2
                        placeholder="例如 {date}-{theme}"
                        value={draft.edm?.utm?.campaign_template ?? ""}
                        onChange={(value) => patchEdm("utm", { ...draft.edm?.utm, campaign_template: value })}
                      />
                      <TextField
                        label="默认发件人名称"
                        placeholder="例如品牌官方名称"
                        tooltip={<InfoTooltip label="默认发件人名称说明" content="调用发信 Skill 创建邮件草稿时默认填入的发件人显示名称（from_name）。" />}
                        value={draft.edm?.sender_name ?? ""}
                        onChange={(value) => patchEdm("sender_name", value)}
                      />
                      <TextField
                        label="默认回复邮箱"
                        tooltip={<InfoTooltip label="默认回复邮箱说明" content="调用发信 Skill 创建邮件草稿时默认填入的读者回复邮箱（reply_to）。" />}
                        type="email"
                        placeholder="reply@shop.example.test"
                        value={draft.edm?.reply_to ?? ""}
                        onChange={(value) => patchEdm("reply_to", value)}
                      />
                      <TextField
                        label="默认受众"
                        tooltip={<InfoTooltip label="默认受众说明" content="调用策划与发信 Skill 时默认关联的目标受众列表或分群标识（Audience / Segment）。" />}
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
                        placeholder="选择或输入已添加的 MCP 服务名"
                        list="si-linkflow-mcp-servers"
                        value={draft.integrations?.linkflow?.mcp_server ?? ""}
                        onChange={(value) => patch("integrations", {
                          ...draft.integrations,
                          linkflow: { ...draft.integrations?.linkflow, mcp_server: value },
                        })}
                      />
                      <datalist id="si-linkflow-mcp-servers">
                        {mcpServers.data?.map((server) => <option key={server.name} value={server.name} />)}
                      </datalist>
                      <TextField
                        label="录入工具"
                        placeholder="例如 create_prospect"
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
                  <ProjectSettingsFilesPage embedded validationRef={fileValidation} onValidatingChange={setValidatingFiles} />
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
