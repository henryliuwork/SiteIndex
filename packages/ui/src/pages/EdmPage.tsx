import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type Dispatch, type SetStateAction } from "react";
import { keepPreviousData, useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { ChevronDown, ExternalLink, Image as ImageIcon } from "lucide-react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import type { EdmCommandInput, EdmSkuIndexExportResult, JobResult, ListQuery, MediaPrepareSkuResult, RunLog, SkuImageFilters, SkuImageRow, StockStatus } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, CopyableCell, DataTable, DrawerKeyValueList, DrawerList, Drawer, DrawerFooter, DrawerSection, DrawerState, FilterBar, FilterCheckbox, FilterPill, FilterPopover, InfoTooltip, Input, InputWithAction, Notice, PageFrame, ProjectHeader, ProjectTabPanel, SearchInput, Select, TableToolbar, stockTone, useToast } from "../components";
import { resolveParentSkuPreference, writeParentSkuPreference } from "./parent-sku-preference";
import { isSkuGroupingActive } from "./project-settings-config/sku-grouping-preview";
import { SkuGroupingRuleDrawer } from "./products/sku-grouping-drawer";
import { getEdmMediaCapability } from "./edm/media-capability";
import { edmMediaJobMonitor, type EdmMediaRunSnapshot } from "./edm/media-job-monitor";
import { getEdmExportCapability, isEdmExportDefinitiveNoWrite, isEdmExportOutcomeUnknown } from "./edm/export-capability";
import { resumeEdmExportAfterReview, beginEdmExportAttempt, getEdmExportSafetyState, keepEdmExportAttemptBlocked, resolveEdmExportAttempt, subscribeEdmExportSafety } from "./edm/export-retry-state";
import { getMediaRecoveryDisplay, getMediaRetryReviewSkus, mediaRecoveryErrorMessage, type MediaRecoveryDisplay, type MediaRecoveryRowStatus } from "./edm/media-recovery";
import { EDM_MEDIA_HISTORY_LIMIT, selectEdmMediaDisplay } from "./edm/media-history";
import { EdmWorkflowPrototype } from "./edm/workflow-prototype";
import { buildSelectedImageUrlCopy, isPendingConversionImageUrl, previewImageUrl, refreshEdmImageQueries, rowNeedsConversion } from "./edm/image-state";
import { buildEdmAgentHandoff } from "./edm/agent-handoff";
import { buildEdmPlanningInstruction, buildEdmReviewInstruction } from "./edm/task-instructions";

type ImageView = NonNullable<SkuImageFilters["view"]> | "all";
function viewFromUrl(params: URLSearchParams): ImageView {
  const view = params.get("view");
  return view === "none" || view === "in_stock" || view === "no_feed" || view === "no_manual" || view === "has_manual" ? view : "all";
}
const stockLabels: Record<StockStatus, string> = { in_stock: "有货", out_of_stock: "缺货", preorder: "预售", unknown: "未知" };
const viewOptions: { value: ImageView; label: string }[] = [
  { value: "all", label: "全部" }, { value: "in_stock", label: "有货" }, { value: "none", label: "缺图" },
  { value: "no_manual", label: "缺手动首图" }, { value: "no_feed", label: "未抓取到首图" },
  { value: "has_manual", label: "已填手动图" },
];

function ImageViewFilters({ current, missingCount, onChange }: {
  current: ImageView; missingCount?: number; onChange: (view: ImageView) => void;
}) {
  const container = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(Infinity);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setWidth(entry.contentRect.width);
    });
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  // 保持缺手动首图直接可用，窄布局将低频筛选收进浮层。
  const inline = viewOptions.filter(({ value }) => {
    if (width >= 560 || value === "no_manual") return true;
    if (value === "none") return width >= 310;
    if (value === "all") return width >= 370;
    if (value === "in_stock") return width >= 440;
    return false;
  });
  const more = viewOptions.filter(item => !inline.includes(item));
  const pill = (item: typeof viewOptions[number]) => <FilterPill key={item.value} currentValue={current} value={item.value}
    onValueChange={value => onChange(value || "all")}>
    {item.value === "none" && missingCount !== undefined ? `缺图 ${missingCount}` : item.label}
  </FilterPill>;
  return <div className="si-edm-filterbar" ref={container}>
    <FilterBar>{inline.map(pill)}
      {more.length > 0 && <FilterPopover label="更多图片筛选" trigger={<Button>更多筛选{more.some(item => item.value === current && current !== "all") ? " · 1" : ""}</Button>}>
        <FilterBar>{more.map(pill)}</FilterBar>
      </FilterPopover>}
    </FilterBar>
  </div>;
}

type WordPressCredentialState = "configured" | "not_configured" | "needs_reentry" | "unavailable";
type WordPressCredentialsBridge = { status?: (siteUrl: string) => Promise<{ state: WordPressCredentialState }> };
type SiteIndexWindowWithWordPress = Window & { siteindexWindow?: { wordpressCredentials?: WordPressCredentialsBridge } };

function preferredImageSource(row: SkuImageRow): "feed" | "manual" | null {
  return row.preferred_source ?? (row.used === "none" ? null : row.used);
}

type MediaDemoStatus = "queued" | MediaPrepareSkuResult["status"] | "unresolved" | MediaRecoveryRowStatus;
type MediaDemoRowState = { status: MediaDemoStatus; reason?: string };
type MediaDemoOutcome = "complete" | "WP_AUTH_FAILED" | "WP_FORBIDDEN";

const edmQueryFetchStartedAt = new WeakMap<object, number>();
function edmQueryKeyId(queryKey: readonly unknown[]): string {
  return JSON.stringify(queryKey) ?? "";
}

function recordEdmQueryFetchStart(queryClient: QueryClient, queryKey: readonly unknown[]): void {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  if (query) edmQueryFetchStartedAt.set(query, Date.now());
}

function getEdmQueryFetchStartedAt(queryClient: QueryClient, queryKey: readonly unknown[]): number | undefined {
  const query = queryClient.getQueryCache().find({ queryKey, exact: true });
  return query ? edmQueryFetchStartedAt.get(query) : undefined;
}

const mediaStatusLabels: Record<MediaDemoStatus, string> = {
  queued: "排队中", uploaded: "已上传", reused: "已复用",
  recorded: "原图 URL 已记录", skipped_has_url: "已有 URL，已跳过",
  failed: "失败", unresolved: "尚未开始", unknown: "结果未知",
  not_started: "已确认未开始", unavailable: "无法恢复",
};

const mediaStatusTones: Record<MediaDemoStatus, "neutral" | "info" | "ok" | "warn" | "danger"> = {
  queued: "warn", uploaded: "ok", reused: "info", recorded: "info",
  skipped_has_url: "neutral", failed: "danger", unresolved: "warn", unknown: "warn",
  not_started: "neutral", unavailable: "warn",
};

function summarizeMediaRun(skus: string[], result: JobResult): string {
  const labels: Record<MediaPrepareSkuResult["status"], string> = {
    uploaded: "上传", reused: "复用", recorded: "记录原图 URL", skipped_has_url: "已有 URL 跳过", failed: "失败",
  };
  const recovery = getMediaRecoveryDisplay(result, skus);
  const authMessage = recovery.errorCode ? mediaRecoveryErrorMessage(recovery.errorCode) : "";
  if (recovery.kind !== "available") {
    const note = recovery.kind === "legacy"
      ? "旧版任务结果没有逐 SKU 恢复字段，无法确认各 SKU 状态；请先核对图片 URL 与台账。"
      : "任务返回的逐 SKU 恢复字段不完整或与请求范围不一致，无法确认状态；请先核对图片 URL 与台账。";
    return [authMessage, result.summary, note].filter(Boolean).join(" ") || note;
  }

  const counts = new Map<MediaPrepareSkuResult["status"], number>();
  for (const row of recovery.rows) {
    if (row.status in labels) counts.set(row.status as MediaPrepareSkuResult["status"], (counts.get(row.status as MediaPrepareSkuResult["status"]) ?? 0) + 1);
  }
  const summaryParts = [...counts].map(([status, count]) => `${labels[status]} ${count}`);
  const unknownCount = recovery.rows.filter(({ status }) => status === "unknown").length;
  const notStartedCount = recovery.rows.filter(({ status }) => status === "not_started").length;
  if (unknownCount) summaryParts.push(`结果未知 ${unknownCount}`);
  if (notStartedCount) summaryParts.push(`已确认未开始 ${notStartedCount}`);
  const batchNote = recovery.batchState === "interrupted" ? "批次已中断。"
    : recovery.batchState === "outcome_unknown" ? "部分外部处理结果未知。" : "";
  return [authMessage, result.summary, batchNote, summaryParts.join("，")].filter(Boolean).join(" ") || "图片准备任务已结束。";
}

function getMediaRunStatuses(skus: string[], state: EdmMediaRunSnapshot["state"], result?: JobResult): Record<string, MediaDemoRowState> {
  if (state === "starting" || state === "running") {
    return Object.fromEntries(skus.map((sku) => [sku, { status: "queued" as const }]));
  }
  if (!result) return {};
  const recovery = getMediaRecoveryDisplay(result, skus);
  return Object.fromEntries(recovery.rows.map(({ sku, status, reason }) => [sku, { status, ...(reason ? { reason } : {}) }]));
}

function mediaRecoverySummary(recovery: MediaRecoveryDisplay): string {
  const authMessage = recovery.errorCode ? mediaRecoveryErrorMessage(recovery.errorCode) : "";
  if (recovery.kind === "legacy") return [authMessage, "旧版任务记录没有逐 SKU 恢复字段，无法确认已处理、结果未知或尚未开始的 SKU。请先核对图片 URL 与台账，再决定是否重新处理。"].filter(Boolean).join(" ");
  if (recovery.kind === "invalid") return [authMessage, "任务恢复数据不完整或分区不一致，无法安全推断 SKU 状态。请先核对图片 URL 与台账。"].filter(Boolean).join(" ");
  const batchMessage = recovery.batchState === "interrupted" ? "最近批次已中断；“已确认未开始”仅依据任务返回的未开始清单。"
    : recovery.batchState === "outcome_unknown" ? "至少一个 SKU 的外部处理结果未知。请先核对图片 URL 与台账，再决定是否重试。"
      : "最近批次的逐 SKU 结果已确认。";
  return [authMessage, batchMessage].filter(Boolean).join(" ");
}

function mediaPrepareStartErrorMessage(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error && error.code === "WP_NOT_CONFIGURED") {
    return "本机尚未配置 WordPress 凭据，任务未启动。请在软件设置的 WordPress 凭据区配置后重试。";
  }
  return apiErrorMessage(error, "图片处理任务启动失败。");
}

function mediaRetryConfirmationDescription(input: { reviewSkus: string[]; historyMayBeTruncated: boolean }): string {
  const parts: string[] = [];
  if (input.reviewSkus.length > 0) {
    const sample = input.reviewSkus.slice(0, 6).join("、");
    const remainder = input.reviewSkus.length > 6 ? "，另有 " + (input.reviewSkus.length - 6) + " 个" : "";
    parts.push("所选 SKU 中有 " + input.reviewSkus.length + " 个上次结果未确认：" + sample + remainder + "。");
  }
  if (input.historyMayBeTruncated) {
    parts.push("最近任务查询已达到 " + EDM_MEDIA_HISTORY_LIMIT + " 条上限，可能有更早的记录未显示。");
  }
  parts.push("请先核对 WordPress 媒体库和项目中的图片 URL。继续后会重新发起图片处理；若之前上传成功但结果未能写回台账，可能再次上传。");
  return parts.join(" ");
}

function MediaHistoryRecovery({ run, stale = false }: { run: RunLog; stale?: boolean }) {
  const recovery = getMediaRecoveryDisplay(run);
  const tone = recovery.errorCode ? "error" : !stale && recovery.kind === "available" && recovery.batchState === "complete" ? "info" : "warn";
  return <section className="si-edm-history-recovery" aria-label="最近一次图片处理恢复结果">
    <Notice tone={tone} title="最近一次图片处理记录">{mediaRecoverySummary(recovery)}</Notice>
    <p className="si-edm-history-limit">{stale && "历史刷新失败，以下为缓存记录，可能不是最新。"}查询范围：最近 {EDM_MEDIA_HISTORY_LIMIT} 条任务记录（包含所有任务类型）；更早记录可能不在结果中。</p>
    {recovery.rows.length > 0 && <DrawerList ariaLabel="最近任务逐 SKU 恢复结果" items={recovery.rows.map(({ sku, status, reason }) => ({
      key: sku, primary: sku, secondary: reason, trailing: <Chip tone={mediaStatusTones[status]}>{mediaStatusLabels[status]}</Chip>,
    }))} />}
  </section>;
}

function exportResultMessage(result: EdmSkuIndexExportResult): string {
  if (result.status === "cancelled") return "";
  const status = result.status === "created" ? "清单已保存"
    : result.status === "updated" ? "清单已更新"
      : "清单已是最新";
  const fileName = getExportFileName(result);
  return `${status}${fileName ? `（${fileName}）` : ""}：${result.sku_count} 个 SKU，待补图 ${result.missing_image_count} 个。`;
}

function getExportFileName(result: EdmSkuIndexExportResult): string | undefined {
  const fileName = result.file_name?.trim();
  return fileName && !/[\\/]/.test(fileName) ? fileName : undefined;
}

function getExportErrorMessage(error: unknown): { tone: "warn" | "error"; message: string } {
  if (error && typeof error === "object" && "code" in error && error.code === "NOT_IMPLEMENTED"
    && "message" in error && typeof error.message === "string") {
    return { tone: "error", message: error.message };
  }
  if (isEdmExportOutcomeUnknown(error)) {
    return { tone: "warn", message: "保存结果尚未确认；清单可能已写入您选择的位置。此页面不会盲目重试，请先检查该位置。" };
  }
  if (error && typeof error === "object" && "code" in error && error.code === "EDM_INDEX_CONFLICT") {
    return { tone: "error", message: "项目目录中的目标文件已存在，原文件未覆盖。可以在项目目录内改用新文件名后重试。" };
  }
  if (error && typeof error === "object" && "code" in error && error.code === "WRITE_FAILED"
    && "detail" in error && error.detail === "EDM_INDEX_SAFE_REPLACE_UNAVAILABLE") {
    return { tone: "error", message: "目标位置已有不同内容的同名文件，原文件未覆盖。请另选文件名后重试。" };
  }
  if (error && typeof error === "object" && "code" in error && error.code === "WRITE_FAILED") {
    return { tone: "error", message: "SKU 清单未能保存。请检查所选位置和文件权限后重试。" };
  }
  return {
    tone: "warn",
    message: "保存请求失败，无法确认所选位置的文件状态。此页面不会盲目重试，请先检查该位置。",
  };
}

function isRecordableFeedImage(url: string): boolean {
  try {
    return /\.(?:jpe?g|png)$/i.test(new URL(url, "https://siteindex.invalid").pathname);
  } catch {
    return false;
  }
}

function isProjectRouteActive(projectId: string, currentProjectId: string): boolean {
  const hash = typeof window === "undefined" ? "" : window.location.hash;
  if (!hash.startsWith("#/")) return currentProjectId === projectId;

  const path = hash.slice(1).split("?", 1)[0] ?? "";
  const routeProjectId = /^\/p\/([^/]+)/.exec(path)?.[1];
  if (!routeProjectId) return false;
  try {
    return decodeURIComponent(routeProjectId) === projectId;
  } catch {
    return routeProjectId === projectId;
  }
}

type EdmExportFeedback =
  | { projectId: string; result: EdmSkuIndexExportResult; safetyWarning?: string }
  | { projectId: string; error: { tone: "warn" | "error"; message: string } }
  | { projectId: string; localWarning: string };

const ImageThumbnail = memo(function ImageThumbnail({ src, label }: { src: string | null; label: string }) {
  const [failed, setFailed] = useState(false);
  const canLoad = Boolean(src) && (!isMockApi || src?.startsWith("data:image/"));
  useEffect(() => setFailed(false), [src]);
  return canLoad && src && !failed
    ? <img className="si-edm-thumbnail" src={src} alt={label} width={42} height={36} decoding="async" loading="lazy" onError={() => setFailed(true)} />
    : <span className="si-edm-thumbnail-empty" role="img" aria-label={label}><ImageIcon size={16} /><small>{src ? "图片" : "无图片"}</small></span>;
});

type ManualImageDraftMap = Record<string, string>;
function manualImageDraftKey(projectId: string, sku: string): string { return `${projectId}\0${sku}`; }

type SaveManualImage = (sku: string, url: string, onSaved?: (updated: SkuImageRow) => void) => Promise<SkuImageRow | undefined>;
type SaveImageSource = (sku: string, source: "feed" | "manual", onSaved?: (updated: SkuImageRow) => void) => Promise<void>;
// 保存状态独立于列定义，避免保存一行时重挂其他行的输入框。
const PendingImageSaves = createContext<ReadonlySet<string>>(new Set());

const ManualImageCell = memo(function ManualImageCell({ projectId, row, draftsRef, onSave, onSaved, onDirty }: {
  projectId: string; row: SkuImageRow; draftsRef: { current: ManualImageDraftMap }; onSave: SaveManualImage;
  onSaved?: (updated: SkuImageRow) => void; onDirty?: (value: boolean) => void;
}) {
  const key = manualImageDraftKey(projectId, row.sku);
  const pending = useContext(PendingImageSaves).has("manual:" + key);
  const [url, setUrl] = useState(() => draftsRef.current[key] ?? row.manual_image_url ?? "");
  useEffect(() => { setUrl(draftsRef.current[key] ?? row.manual_image_url ?? ""); }, [key, row.manual_image_url, draftsRef]);
  const save = async () => {
    const updated = await onSave(row.sku, url, onSaved);
    if (updated) {
      delete draftsRef.current[key];
      setUrl(updated.manual_image_url ?? "");
    }
  };
  const dirty = url.trim() !== (row.manual_image_url ?? "").trim();
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);
  return <InputWithAction className="si-edm-manual-cell" action={<Button disabled={!dirty || pending} onClick={() => void save()}>{pending ? "保存中" : "保存"}</Button>}>
    <Input type="url" aria-label={row.sku + " 手动首图地址"} value={url} disabled={pending} placeholder="粘贴 Mailchimp 等图片地址" onChange={(event) => { setUrl(event.target.value); draftsRef.current[key] = event.target.value; }} />
  </InputWithAction>;
});

const ImageSourceCell = memo(function ImageSourceCell({ projectId, row, onSave, onSaved }: {
  projectId: string; row: SkuImageRow; onSave: SaveImageSource; onSaved?: (updated: SkuImageRow) => void;
}) {
  const pending = useContext(PendingImageSaves).has("source:" + manualImageDraftKey(projectId, row.sku));
  const sourceApi = api.edm;
  const preferred = preferredImageSource(row);
  const availableOptions = [
    ...(row.feed_image_url ? [isPendingConversionImageUrl(row.feed_image_url)
      ? { value: "feed", label: "抓取首图（待转换）", disabled: true }
      : { value: "feed", label: "抓取首图" }] : []),
    ...(row.manual_image_url ? [isPendingConversionImageUrl(row.manual_image_url)
      ? { value: "manual", label: "手动首图（待转换）", disabled: true }
      : { value: "manual", label: "手动首图" }] : []),
  ];
  const enabledOptions = availableOptions.filter((option) => !option.disabled);
  const options = preferred && availableOptions.length > 0 && !availableOptions.some((option) => option.value === preferred)
    ? [{ value: preferred, label: `${preferred === "feed" ? "抓取首图" : "手动首图"}（当前缺图）`, disabled: true }, ...availableOptions]
    : availableOptions;
  if (availableOptions.length === 0) return <Chip tone="danger">缺图</Chip>;
  if (typeof sourceApi.setImageSource !== "function") {
    if (row.used === "none") return rowNeedsConversion(row) ? <Chip tone="warn">待转换</Chip> : <Chip tone="danger">缺图</Chip>;
    return <Chip tone={row.used === "manual" ? "info" : "ok"}>{row.used === "manual" ? "手动首图" : "抓取首图"}</Chip>;
  }
  if (row.used === "none") {
    if (rowNeedsConversion(row)) {
      if (enabledOptions.length === 0) return <Chip tone="warn">待转换</Chip>;
    } else if (!preferred || enabledOptions.length === 0) {
      return <Chip tone="danger">缺图</Chip>;
    }
  }
  const value = row.used === "none" && rowNeedsConversion(row)
    ? (row.preferred_source ?? "manual")
    : (preferred ?? (enabledOptions[0]?.value ?? options[0]!.value) as "feed" | "manual");
  const hasAlternativeSource = options.some((option) => option.value !== value && !option.disabled);
  const ariaLabel = `${row.sku} Agent 使用图片来源`;
  if (!hasAlternativeSource) return <button type="button" role="combobox" aria-label={ariaLabel}
    aria-expanded={false} aria-haspopup="listbox" disabled className="si-select-trigger">
    <span>{options.find((option) => option.value === value)?.label ?? "请选择"}</span>
    <ChevronDown size={14} aria-hidden="true" />
  </button>;
  return <Select
    ariaLabel={ariaLabel}
    value={value}
    options={options}
    disabled={pending}
    onValueChange={(next) => {
      if ((next === "feed" || next === "manual") && next !== value) void onSave(row.sku, next, onSaved);
    }}
  />;
});

function feedImageLabel(url: string | null): string {
  if (!url) return "未抓取到首图";
  try { return new URL(url).pathname; } catch { return url; }
}

function visibleVariantTitle(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || trimmed === "默认款" || trimmed.toLowerCase() === "default title") return null;
  return trimmed;
}

function imageColumns(projectId: string, manualDraftsRef: { current: ManualImageDraftMap }, saveManualImage: SaveManualImage, saveImageSource: SaveImageSource): ColumnDef<SkuImageRow, unknown>[] {
  return [
    { id: "sku", accessorKey: "sku", header: "SKU", meta: { width: 176, grow: 0, minWidth: 148, sticky: "left", text: "single" }, enableHiding: false, cell: ({ row }) => <CopyableCell value={row.original.sku} label="复制 SKU" toastMessage="已复制 SKU"><span className="si-edm-sku">{row.original.sku}</span></CopyableCell>, enableSorting: true },
    { id: "product", accessorKey: "title", header: "产品 / 变体", meta: { width: 264, grow: 2, minWidth: 200, text: "clamp2" }, enableHiding: false, cell: ({ row }) => {
      const variant = visibleVariantTitle(row.original.variant_title);
      return <span className="si-edm-product-cell"><ImageThumbnail src={previewImageUrl(row.original)} label={row.original.sku + " 首图"} /><span className="si-edm-product"><span className="si-edm-product-title" title={row.original.title}>{row.original.title}</span>{variant && <small title={variant}>{variant}</small>}</span></span>;
    }, enableSorting: true },
    { id: "stock_status", accessorKey: "stock_status", header: "库存状态", meta: { cellTitle: false, width: 104, grow: 0, minWidth: 96, text: "single" }, cell: ({ row }) => <Chip tone={stockTone[row.original.stock_status]}>{stockLabels[row.original.stock_status]}</Chip>, enableSorting: true },
    { id: "feed_image_url", accessorKey: "feed_image_url", header: "抓取到的首图 URL", meta: { width: 300, grow: 2, minWidth: 210, text: "single", defaultHidden: true }, cell: ({ row }) => <code className="si-edm-feed-url" title={row.original.feed_image_url ?? undefined}>{feedImageLabel(row.original.feed_image_url)}</code> },
    { id: "manual_image_url", accessorKey: "manual_image_url", header: "手动输入的首图 URL", meta: { cellTitle: false, width: 300, grow: 2, minWidth: 260, text: "single" }, cell: ({ row }) => <ManualImageCell key={`${projectId}:${row.original.sku}`} projectId={projectId} row={row.original} draftsRef={manualDraftsRef} onSave={saveManualImage} /> },
    { id: "used", accessorKey: "used", header: "Agent 使用", meta: { cellTitle: false, width: 140, grow: 0, minWidth: 124, text: "single" }, cell: ({ row }) => <ImageSourceCell projectId={projectId} row={row.original} onSave={saveImageSource} />, enableSorting: true },
  ];
}

export function EdmPage() {
  const { id = "demo" } = useParams();
  const [exportFeedbackByProject, setExportFeedbackByProject] = useState<Record<string, EdmExportFeedback>>({});
  const [exportSafetyUnavailableProjectId, setExportSafetyUnavailableProjectId] = useState<string | null>(null);
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id), placeholderData: keepPreviousData });
  const project = projectQuery.data?.summary;
  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !project) return <ApiErrorNotice page label="项目 EDM 页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;
  return <EdmPageContent
    id={id}
    project={project}
    groupingKey={`${projectQuery.data?.config_revision ?? ""}:${JSON.stringify(projectQuery.data?.config.sku_grouping ?? null)}`}
    skuGrouping={projectQuery.data?.config.sku_grouping}
    wordpressImageHost={projectQuery.data?.config.edm?.image_host?.type === "wordpress"}
    siteUrl={projectQuery.data?.config.base_url ?? ""}
    exportFeedbackByProject={exportFeedbackByProject}
    setExportFeedbackByProject={setExportFeedbackByProject}
    exportSafetyUnavailableProjectId={exportSafetyUnavailableProjectId}
    setExportSafetyUnavailableProjectId={setExportSafetyUnavailableProjectId}
  />;
}

function EdmPageContent({
  id, project, skuGrouping, groupingKey, wordpressImageHost, siteUrl,
  exportFeedbackByProject, setExportFeedbackByProject,
  exportSafetyUnavailableProjectId, setExportSafetyUnavailableProjectId,
}: {
  id: string;
  project: NonNullable<Awaited<ReturnType<typeof api.projects.get>>["summary"]>;
  groupingKey: string;
  skuGrouping: Awaited<ReturnType<typeof api.projects.get>>["config"]["sku_grouping"];
  wordpressImageHost: boolean;
  siteUrl: string;
  exportFeedbackByProject: Record<string, EdmExportFeedback>;
  setExportFeedbackByProject: Dispatch<SetStateAction<Record<string, EdmExportFeedback>>>;
  exportSafetyUnavailableProjectId: string | null;
  setExportSafetyUnavailableProjectId: Dispatch<SetStateAction<string | null>>;
}) {
  const currentProjectIdRef = useRef(id);
  currentProjectIdRef.current = id;
  const lastResetProjectIdRef = useRef(id);
  const mediaPageVisitRef = useRef({ projectId: id, startedAt: Date.now() });
  if (mediaPageVisitRef.current.projectId !== id) mediaPageVisitRef.current = { projectId: id, startedAt: Date.now() };
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const toast = useToast();
  const taskContext = {
    projectId: id,
    projectName: project.name,
    projectPath: project.path,
    domain: project.domain,
    baseUrl: siteUrl,
  };
  const queryClient = useQueryClient();
  const groupingEnabled = isSkuGroupingActive(skuGrouping);
  const mediaRunSnapshot = useSyncExternalStore(
    edmMediaJobMonitor.subscribe,
    () => edmMediaJobMonitor.getSnapshot(id),
    () => null,
  );
  const mediaSnapshotActive = mediaRunSnapshot?.state === "starting" || mediaRunSnapshot?.state === "running";
  const exportSafetyState = useSyncExternalStore(
    (listener) => subscribeEdmExportSafety(id, listener),
    () => getEdmExportSafetyState(id),
    () => "unavailable" as const,
  );
  const [query, setQuery] = useState<ListQuery<SkuImageFilters>>(() => {
    const view = viewFromUrl(searchParams);
    const parentOnly = resolveParentSkuPreference(id, groupingEnabled, false);
    return { page: 1, pageSize: 50, filters: { view: view === "all" ? undefined : view, ...(parentOnly ? { parent_only: true } : {}) } };
  });
  const [selected, setSelected] = useState<SkuImageRow | null>(null);
  const [selectionVersion, setSelectionVersion] = useState(0);
  const [drawerDirty, setDrawerDirty] = useState(false);
  const drawerDrafts = useRef<ManualImageDraftMap>({});
  const closeImage = () => { drawerDrafts.current = {}; setDrawerDirty(false); setSelected(null); };
  const updateSelectedImage = useCallback((updated: SkuImageRow) => {
    if (currentProjectIdRef.current !== id) return;
    setSelected(current => current?.sku === updated.sku
      ? { ...current, ...updated, gallery_urls: updated.gallery_urls ?? current.gallery_urls } : current);
  }, [id]);
  const [pendingImageSaves, setPendingImageSaves] = useState<ReadonlySet<string>>(() => new Set());
  const setImagePending = useCallback((key: string, pending: boolean) => {
    setPendingImageSaves((current) => {
      const next = new Set(current);
      if (pending) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const saveManualImage = useCallback<SaveManualImage>(async (sku, url, onSaved) => {
    const key = "manual:" + manualImageDraftKey(id, sku);
    setImagePending(key, true);
    try {
      const updated = await api.edm.setManualImage(id, sku, url.trim() || null);
      onSaved?.(updated);
      const refreshed = await refreshEdmImageQueries(queryClient, id);
      if (refreshed) {
        toast.success("手动首图已保存。");
        return updated;
      }
      toast.error("手动首图已保存，但关联数据刷新失败，请重新加载相关列表或检查结果。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "手动首图保存失败。"));
    } finally {
      setImagePending(key, false);
    }
  }, [id, queryClient, setImagePending, toast]);
  const saveImageSource = useCallback<SaveImageSource>(async (sku, source, onSaved) => {
    const key = "source:" + manualImageDraftKey(id, sku);
    setImagePending(key, true);
    try {
      if (typeof api.edm.setImageSource !== "function") throw new Error("当前桌面版暂不支持切换 Agent 使用的图片来源。");
      const updated = await api.edm.setImageSource(id, sku, source);
      onSaved?.(updated);
      const refreshed = await refreshEdmImageQueries(queryClient, id);
      if (refreshed) toast.success(`Agent 使用来源已切换为${source === "feed" ? "抓取首图" : "手动首图"}。`);
      else toast.error("图片来源已保存，但相关数据刷新失败，请重新加载。");
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "图片来源切换失败。"));
    } finally {
      setImagePending(key, false);
    }
  }, [id, queryClient, setImagePending, toast]);
  const [dismissedMediaErrorKey, setDismissedMediaErrorKey] = useState("");
  const galleryImageMutation = useMutation({
    mutationFn: ({ projectId, sku, url }: { projectId: string; sku: string; url: string }) => api.edm.setManualImage(projectId, sku, url),
    onSuccess: async (updated, { projectId }) => {
      updateSelectedImage(updated);
      const refreshed = await refreshEdmImageQueries(queryClient, projectId);
      if (currentProjectIdRef.current === projectId) {
        if (refreshed) toast.success("手动首图已保存。");
        else toast.error("手动首图已保存，但关联数据刷新失败，请重新加载相关列表或检查结果。");
      }
    },
    onError: (cause, { projectId }) => {
      if (currentProjectIdRef.current === projectId) toast.error(apiErrorMessage(cause, "手动首图保存失败。"));
    },
  });
  const [selectedRows, setSelectedRows] = useState<SkuImageRow[]>([]);
  const manualImageDraftsRef = useRef<ManualImageDraftMap>({});
  const [pendingImageCopy, setPendingImageCopy] = useState<{ projectId: string; skus: string[] } | null>(null);
  const [copyingImageUrls, setCopyingImageUrls] = useState(false);
  const [mediaDemoStatuses, setMediaDemoStatuses] = useState<Record<string, MediaDemoRowState>>({});
  const [mediaDemoOutcome, setMediaDemoOutcome] = useState<MediaDemoOutcome>("complete");
  const [mediaDemoRunning, setMediaDemoRunning] = useState(false);
  const [mediaDemoMessage, setMediaDemoMessage] = useState("");
  const [mediaDemoOpen, setMediaDemoOpen] = useState(false);
  const [pendingMediaPrepare, setPendingMediaPrepare] = useState<{
    skus: string[];
    reviewSkus: string[];
    historyMayBeTruncated: boolean;
  } | null>(null);
  const setProjectExportFeedback = (projectId: string, feedback: EdmExportFeedback | null) => {
    setExportFeedbackByProject((current) => {
      if (feedback) return { ...current, [projectId]: feedback };
      if (!(projectId in current)) return current;
      const next = { ...current };
      delete next[projectId];
      return next;
    });
  };
  const [groupingDrawerOpen, setGroupingDrawerOpen] = useState(false);
  const [scenarioDrawerOpen, setScenarioDrawerOpen] = useState(false);
  const [mediaHistoryDrawerOpen, setMediaHistoryDrawerOpen] = useState(false);
  const summaryQueryKey = ["edm", "summary", id, groupingKey] as const;
  const imageRequest = useMemo(() => query.sort?.field === "product"
    ? { ...query, sort: { ...query.sort, field: "title" } } : query, [query]);
  const imageQueryKey = ["edm", "images", id, imageRequest, groupingKey] as const;
  const summaryQuery = useQuery({ queryKey: summaryQueryKey, queryFn: () => {
    recordEdmQueryFetchStart(queryClient, summaryQueryKey);
    return api.edm.summary(id);
  } });
  const listQuery = useQuery({ queryKey: imageQueryKey, queryFn: () => {
    recordEdmQueryFetchStart(queryClient, imageQueryKey);
    return api.edm.listImages(id, imageRequest);
  }, placeholderData: keepPreviousData });
  const wpCredentials = typeof window === "undefined" ? undefined : (window as SiteIndexWindowWithWordPress).siteindexWindow?.wordpressCredentials;
  const wordpressCredentialQuery = useQuery({
    queryKey: ["edm", "wordpress-credential-status", siteUrl],
    queryFn: () => wpCredentials!.status!(siteUrl),
    enabled: wordpressImageHost && Boolean(siteUrl) && typeof wpCredentials?.status === "function",
    retry: false,
  });
  const canUploadToWordPress = wordpressImageHost && wordpressCredentialQuery.data?.state === "configured";
  const mediaHistoryQuery = useQuery({
    queryKey: ["job-history", id],
    queryFn: () => api.jobs.history(id, EDM_MEDIA_HISTORY_LIMIT),
    enabled: !isMockApi && !mediaSnapshotActive,
    staleTime: 0,
  });
  const mediaCapability = getEdmMediaCapability(api);
  const exportCapability = getEdmExportCapability(api);
  const exportIndex = api.edm.exportIndex;
  const mediaDisplaySelection = selectEdmMediaDisplay(
    mediaRunSnapshot,
    mediaHistoryQuery.data,
    mediaHistoryQuery.isError ? "error" : mediaHistoryQuery.isLoading ? "loading" : "success",
    mediaPageVisitRef.current.startedAt,
  );
  const displayedMediaSnapshot = mediaDisplaySelection.kind === "snapshot" ? mediaDisplaySelection.snapshot : null;
  const recoveredMediaRun = mediaDisplaySelection.kind === "history" ? mediaDisplaySelection.run : null;
  const recoveredMediaRunKey = recoveredMediaRun
    ? `${id}\0${recoveredMediaRun.run_id}\0${recoveredMediaRun.started_at}`
    : "";
  const refreshedMediaCacheStateRef = useRef({ runKey: "", handledQueryKeys: new Set<string>() });
  const exportSafetyBlocked = exportSafetyState !== "ready" || exportSafetyUnavailableProjectId === id;
  const currentExportFeedback = exportFeedbackByProject[id] ?? null;
  const restoreExport = <Button size="small" onClick={() => {
    if (!resumeEdmExportAfterReview(id)) {
      toast.error("仍有另存请求正在处理或无法清除本机状态，请稍后重试。");
      return;
    }
    setProjectExportFeedback(id, null);
    setExportSafetyUnavailableProjectId(null);
  }}>已核对位置，恢复导出</Button>;
  const exportMutation = useMutation({
    mutationFn: async ({ projectId }: { projectId: string; attemptId: string }) => {
      if (!exportCapability.available || !exportIndex) throw new Error("EDM 清单导出尚未就绪。");
      return exportIndex(projectId);
    },
    onMutate: ({ projectId }) => setProjectExportFeedback(projectId, null),
    onSuccess: (result, { projectId, attemptId }) => {
      const isCurrentProject = isProjectRouteActive(projectId, currentProjectIdRef.current);
      const markerResolved = resolveEdmExportAttempt(projectId, attemptId, exportCapability.reconciliationVerified);
      if (result.status === "cancelled") {
        setProjectExportFeedback(projectId, markerResolved ? null : {
          projectId,
          localWarning: "保存对话框已取消，但本机未能清除这次另存状态；该项目的另存操作可能暂时禁用。请恢复本机存储后重新进入页面。",
        });
        if (isMockApi && isCurrentProject) toast.info("演示模式：未写入文件。");
        return;
      }
      const safetyWarning = markerResolved ? undefined : "结果已确认，但本机无法解除另存状态门闩；请检查本地存储后再继续。";
      setProjectExportFeedback(projectId, { projectId, result, ...(safetyWarning ? { safetyWarning } : {}) });
      const message = exportResultMessage(result);
      if (isCurrentProject) {
        if (safetyWarning) toast.error(safetyWarning);
        else if (result.status === "unchanged") toast.info(message);
        else toast.success(message);
      }
    },
    onError: (error, { projectId, attemptId }) => {
      const isCurrentProject = isProjectRouteActive(projectId, currentProjectIdRef.current);
      const feedback = getExportErrorMessage(error);
      if (isEdmExportDefinitiveNoWrite(error)) resolveEdmExportAttempt(projectId, attemptId, exportCapability.reconciliationVerified);
      else if (!exportCapability.reconciliationVerified) keepEdmExportAttemptBlocked(projectId, attemptId);
      setProjectExportFeedback(projectId, { projectId, error: feedback });
      if (isCurrentProject) {
        if (feedback.tone === "warn") toast.info(feedback.message);
        else toast.error(feedback.message);
      }
    },
  });
  const agentHandoffMutation = useMutation({
    mutationFn: async (input: { projectId: string; projectName: string; rows: SkuImageRow[]; parentOnly: boolean }) => {
      const candidatesQuery = api.edm.candidates;
      if (!candidatesQuery) throw new Error("当前版本暂不支持读取 EDM 商品详情，未复制交接文本。");
      const filters = { stock: "any", parent_only: input.parentOnly, include_excluded: true } as const;
      const result = await queryClient.fetchQuery({
        queryKey: ["edm", "scenario", "candidates", input.projectId, groupingKey, filters],
        queryFn: () => candidatesQuery(input.projectId, filters),
        staleTime: 0,
      });
      if (!result.data) throw new Error("暂无可用的 EDM 商品数据，未复制交接文本。");
      const text = buildEdmAgentHandoff(input.projectName, input.rows, result.data.rows);
      await api.shell.copyText(text);
      return input.rows.length;
    },
    onSuccess: (count) => toast.success(`已复制 ${count} 个所选 SKU 的交接文本。`),
    onError: (cause) => toast.error(apiErrorMessage(cause, "复制选品交接文本失败，剪贴板未更新。")),
  });
  const startExport = () => {
    if (!exportCapability.available || !exportIndex || exportSafetyBlocked) return;
    const attemptId = beginEdmExportAttempt(id, exportCapability.reconciliationVerified);
    if (!attemptId) {
      const safetyState = getEdmExportSafetyState(id, exportCapability.reconciliationVerified);
      if (safetyState === "unavailable") setExportSafetyUnavailableProjectId(id);
      const message = safetyState === "blocked"
        ? "本机已有未确认的另存操作；请求尚未发送。请先检查上次选择的保存位置。"
        : "无法记录本次另存状态，请检查本地存储。请求尚未发送，操作已暂停。";
      setProjectExportFeedback(id, { projectId: id, error: { tone: "warn", message } });
      toast.error(message);
      return;
    }
    exportMutation.mutate({ projectId: id, attemptId });
  };
  // History display selection must not release the active task's in-page guard.
  const mediaRunBusy = mediaSnapshotActive;
  const mediaRunProgress = mediaSnapshotActive ? mediaRunSnapshot.progress : "";
  const mediaRunMessage = displayedMediaSnapshot?.state === "failed" ? displayedMediaSnapshot.error ?? "图片处理任务启动失败。"
    : displayedMediaSnapshot?.result ? summarizeMediaRun(displayedMediaSnapshot.skus, displayedMediaSnapshot.result) : "";
  const failedMediaErrorKey = mediaRunSnapshot?.state === "failed" && !mediaRunSnapshot.runId
    ? `${mediaRunSnapshot.projectId}\0${mediaRunSnapshot.startedAt}\0${mediaRunSnapshot.error ?? ""}` : "";
  const showFailedMediaStartError = Boolean(failedMediaErrorKey
    && failedMediaErrorKey !== dismissedMediaErrorKey
    && !(mediaRunSnapshot?.error?.startsWith("本机尚未配置 WordPress 凭据") && !canUploadToWordPress));
  const visibleMediaRunMessage = mediaRunMessage && (!failedMediaErrorKey || showFailedMediaStartError) ? mediaRunMessage : "";
  const historyHasStartupFailure = mediaDisplaySelection.kind === "history" && mediaRunSnapshot?.state === "failed" && !mediaRunSnapshot.runId;
  const mediaRunRecovery = displayedMediaSnapshot?.result ? getMediaRecoveryDisplay(displayedMediaSnapshot.result, displayedMediaSnapshot.skus) : null;
  const mediaRunTone = displayedMediaSnapshot?.state === "failed" || displayedMediaSnapshot?.result?.status === "failed" || mediaRunRecovery?.errorCode ? "error"
    : displayedMediaSnapshot?.result?.status === "partial" || mediaRunRecovery?.kind === "invalid" || mediaRunRecovery?.kind === "legacy" || (mediaRunRecovery?.kind === "available" && mediaRunRecovery.batchState !== "complete") ? "warn" : "info";
  const mediaRunStatuses = displayedMediaSnapshot ? getMediaRunStatuses(displayedMediaSnapshot.skus, displayedMediaSnapshot.state, displayedMediaSnapshot.result) : {};
  const statusEntries = Object.entries(isMockApi ? mediaDemoStatuses : mediaRunStatuses);
  const showDetails = statusEntries.length > 0 || Boolean(recoveredMediaRun);
  const detailsAction = showDetails ? <Button size="small" onClick={() => setMediaHistoryDrawerOpen(true)}>查看逐 SKU 明细</Button> : undefined;
  const mediaHistoryCheckPending = canUploadToWordPress && mediaCapability.available && !isMockApi
    && (mediaHistoryQuery.isLoading || mediaHistoryQuery.isFetching || mediaHistoryQuery.isError);
  const selectedMediaRetryReviewSkus = getMediaRetryReviewSkus(
    mediaHistoryQuery.data ?? [],
    selectedRows.filter((row) => !row.manual_image_url?.trim()).map((row) => row.sku),
    mediaRunSnapshot?.result ? { skus: mediaRunSnapshot.skus, result: mediaRunSnapshot.result } : undefined,
  );
  const mediaHistoryMayBeTruncated = (mediaHistoryQuery.data?.length ?? 0) >= EDM_MEDIA_HISTORY_LIMIT;
  const showStatusArea = (exportCapability.available && (exportSafetyBlocked || Boolean(currentExportFeedback)))
    || (mediaHistoryQuery.isError && !mediaSnapshotActive)
    || mediaDisplaySelection.kind === "history-truncated"
    || (historyHasStartupFailure && showFailedMediaStartError)
    || (isMockApi ? mediaDemoOpen : canUploadToWordPress && (mediaRunBusy || Boolean(visibleMediaRunMessage)));
  const summary = summaryQuery.data;
  const columns = useMemo(() => imageColumns(id, manualImageDraftsRef, saveManualImage, saveImageSource), [id, saveManualImage, saveImageSource]);
  const currentView: ImageView = query.filters?.view ?? "all";
  const missingImageCount = currentView === "none" ? listQuery.data?.total : summary?.none;
  const imageQueriesFetching = useIsFetching({ queryKey: ["edm", "images", id] });

  useEffect(() => {
    return edmMediaJobMonitor.connect(api.jobs, queryClient, toast, id);
  }, [api.jobs, id, queryClient, toast]);

  useEffect(() => {
    if (!recoveredMediaRun || !recoveredMediaRun.finished_at || !recoveredMediaRunKey) return;
    const finishedAt = Date.parse(recoveredMediaRun.finished_at);
    if (!Number.isFinite(finishedAt)) return;
    if (refreshedMediaCacheStateRef.current.runKey !== recoveredMediaRunKey) {
      refreshedMediaCacheStateRef.current = { runKey: recoveredMediaRunKey, handledQueryKeys: new Set() };
    }
    const handledQueryKeys = refreshedMediaCacheStateRef.current.handledQueryKeys;
    const summaryState = queryClient.getQueryState(summaryQueryKey);
    const imageQueries = queryClient.getQueryCache().findAll({ queryKey: ["edm", "images", id] });
    const summaryQueryId = edmQueryKeyId(summaryQueryKey);
    const summaryFetchStartedAt = getEdmQueryFetchStartedAt(queryClient, summaryQueryKey);
    if (!handledQueryKeys.has(summaryQueryId) && summaryState?.fetchStatus !== "fetching") {
      const summaryNeedsRefresh = Boolean(summaryState?.data !== undefined
        && (summaryState.dataUpdatedAt < finishedAt || (summaryFetchStartedAt !== undefined && summaryFetchStartedAt <= finishedAt)));
      handledQueryKeys.add(summaryQueryId);
      if (summaryNeedsRefresh) void queryClient.invalidateQueries({ queryKey: summaryQueryKey, exact: true });
    }

    for (const { queryKey, state } of imageQueries) {
      const queryId = edmQueryKeyId(queryKey);
      if (handledQueryKeys.has(queryId) || state.fetchStatus === "fetching") continue;
      const fetchStartedAt = getEdmQueryFetchStartedAt(queryClient, queryKey);
      const needsRefresh = state.data !== undefined
        && (state.dataUpdatedAt < finishedAt || (fetchStartedAt !== undefined && fetchStartedAt <= finishedAt));
      handledQueryKeys.add(queryId);
      if (needsRefresh) void queryClient.invalidateQueries({ queryKey, exact: true });
    }
  }, [id, imageQueriesFetching, listQuery.dataUpdatedAt, listQuery.fetchStatus, queryClient, recoveredMediaRun, recoveredMediaRunKey, summaryQuery.dataUpdatedAt, summaryQuery.fetchStatus, summaryQueryKey]);

  useEffect(() => {
    if (lastResetProjectIdRef.current === id) return;
    lastResetProjectIdRef.current = id;
    closeImage();
    setSelectedRows([]);
    setMediaDemoStatuses({});
    setMediaDemoRunning(false);
    setMediaDemoMessage("");
    setMediaHistoryDrawerOpen(false);
  }, [id]);
  useEffect(() => {
    const view = viewFromUrl(searchParams);
    const next = view === "all" ? undefined : view;
    setQuery((current) => current.filters?.view === next ? current : { ...current, page: 1, filters: { ...current.filters, view: next } });
  }, [searchParams]);
  const setSearch = (search: string) => setQuery((current) => ({ ...current, page: 1, search: search || undefined }));
  const setView = (view: ImageView) => {
    setQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, view: view === "all" ? undefined : view } }));
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (view === "all") next.delete("view"); else next.set("view", view);
      return next;
    }, { replace: true });
  };
  const onParentOnlyChange = (checked: boolean) => {
    if (!groupingEnabled) {
      setQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, parent_only: undefined } }));
      if (checked) setGroupingDrawerOpen(true);
      return;
    }
    writeParentSkuPreference(id, checked);
    setQuery((current) => ({ ...current, page: 1, filters: { ...current.filters, parent_only: checked } }));
  };
  const openGroupingSettings = () => {
    setGroupingDrawerOpen(false);
    navigate("/p/" + id + "/settings/config?section=sku-grouping");
  };
  const copyCommand = async () => {
    try {
      const targetRows = selectedRows.length ? selectedRows : (listQuery.data?.rows ?? []).filter((row) => row.stock_status === "in_stock");
      const skus = targetRows.map((row) => row.sku).slice(0, 30);
      const input: EdmCommandInput = {
        theme: "当前 EDM 活动",
        count: skus.length || summary?.total || 1,
        ...(skus.length ? { skus } : {}),
      };
      const command = await api.edm.buildCommand(id, input);
      await api.shell.copyText(command);
      toast.success("edm-builder 指令已复制。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "复制指令失败。")); }
  };
  const copyPageInstruction = async (text: string, label: string) => {
    try {
      await api.shell.copyText(text);
      toast.success(`${label}已复制。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, `${label}复制失败，剪贴板未更新。`));
    }
  };
  const openProjectFolder = async () => {
    try { await api.shell.openPath(project.path); toast.success("已打开项目文件夹。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "无法打开项目文件夹。")); }
  };
  const openSelectedImage = async () => {
    const url = selected ? previewImageUrl(selected) : null;
    if (!url) return;
    try { await api.shell.openExternal(url); toast.success("已打开图片地址。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "无法打开图片地址。")); }
  };
  const simulateMediaPreparation = () => {
    if (!isMockApi || mediaDemoRunning || selectedRows.length === 0) return;
    const batch = [...selectedRows];
    setMediaDemoRunning(true);
    setMediaDemoMessage("");
    setMediaDemoStatuses((current) => ({
      ...current,
      ...Object.fromEntries(batch.map((row) => [row.sku, { status: "queued" as const }])),
    }));
    window.setTimeout(() => {
      const next: Record<string, MediaDemoRowState> = {};
      const counts = { uploaded: 0, reused: 0, recorded: 0, skipped_has_url: 0, failed: 0, unresolved: 0 };
      const uploadStatuses: Extract<MediaPrepareSkuResult["status"], "uploaded" | "reused" | "failed">[] = ["uploaded", "reused", "failed"];
      let eligibleCount = 0;
      let stopped = false;
      for (const row of batch) {
        if (stopped) {
          next[row.sku] = { status: "unresolved", reason: "批次提前停止，未开始处理" };
          counts.unresolved += 1;
        } else if (row.manual_image_url) {
          next[row.sku] = { status: "skipped_has_url", reason: "图片台账中已有 URL" };
          counts.skipped_has_url += 1;
        } else if (row.feed_image_url && isRecordableFeedImage(row.feed_image_url)) {
          next[row.sku] = { status: "recorded", reason: "Feed JPG/PNG 原图 URL 可直接记录" };
          counts.recorded += 1;
        } else if (!row.feed_image_url) {
          next[row.sku] = { status: "failed", reason: "没有可处理的 Feed 图片 URL" };
          counts.failed += 1;
        } else if (mediaDemoOutcome !== "complete") {
          next[row.sku] = { status: "failed", reason: mediaDemoOutcome + "（模拟停批）" };
          counts.failed += 1;
          stopped = true;
        } else {
          const status = uploadStatuses[eligibleCount % uploadStatuses.length]!;
          next[row.sku] = { status, ...(status === "failed" ? { reason: "模拟单 SKU 失败" } : {}) };
          counts[status] += 1;
          eligibleCount += 1;
        }
      }
      setMediaDemoStatuses((current) => ({ ...current, ...next }));
      const parts = [
        counts.uploaded && `上传 ${counts.uploaded}`,
        counts.reused && `复用 ${counts.reused}`,
        counts.recorded && `记录 ${counts.recorded}`,
        counts.skipped_has_url && `已有 URL 跳过 ${counts.skipped_has_url}`,
        counts.failed && `失败 ${counts.failed}`,
        counts.unresolved && `尚未开始 ${counts.unresolved}`,
      ].filter(Boolean);
      const resultText = parts.length ? parts.join("，") : "没有可处理的行";
      setMediaDemoMessage(mediaDemoOutcome === "complete"
        ? resultText
        : stopped
          ? `${mediaDemoOutcome}：模拟批次提前停止；${resultText}。`
          : `${mediaDemoOutcome}：本批次没有触发权限失败；${resultText}。`);
      setMediaDemoRunning(false);
      toast.info("仅完成本地演示，未执行上传或写入台账。");
    }, 220);
  };
  const prepareMedia = async (skus: string[]) => {
    const prepare = api.media?.prepare;
    if (!mediaCapability.available || !prepare || mediaRunBusy || skus.length === 0) return;
    if (mediaHistoryCheckPending) {
      toast.error("无法核对最近媒体任务记录，图片准备未启动。请重试历史查询后再试。");
      return;
    }
    const projectId = id;
    const activation = edmMediaJobMonitor.begin(projectId, project?.name ?? projectId, skus);
    try {
      const run = await prepare({ project: projectId, skus });
      edmMediaJobMonitor.associate(activation, run.runId);
    } catch (cause) {
      edmMediaJobMonitor.fail(activation, mediaPrepareStartErrorMessage(cause));
    }
  };
  const requestMediaPreparation = () => {
    const skus = selectedRows.map((row) => row.sku);
    if (!mediaCapability.available || !api.media?.prepare || mediaRunBusy || skus.length === 0 || mediaHistoryCheckPending) return;
    if (selectedMediaRetryReviewSkus.length > 0 || mediaHistoryMayBeTruncated) {
      setPendingMediaPrepare({
        skus,
        reviewSkus: selectedMediaRetryReviewSkus,
        historyMayBeTruncated: mediaHistoryMayBeTruncated,
      });
      return;
    }
    void prepareMedia(skus);
  };
  const confirmMediaPreparation = async () => {
    const pending = pendingMediaPrepare;
    setPendingMediaPrepare(null);
    if (pending) await prepareMedia(pending.skus);
  };
  const copySelectedSkus = async () => {
    if (!selectedRows.length) return;
    const text = selectedRows.map((row) => row.sku).join(",");
    try {
      await api.shell.copyText(text);
      toast.success(`已复制 ${selectedRows.length} 个 SKU。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "复制 SKU 失败。"));
    }
  };
  const copyImageUrls = async (selectedSkus: string[], rows: readonly SkuImageRow[], savedCount = 0) => {
    const { urls, missingCount } = buildSelectedImageUrlCopy(rows, selectedSkus);
    if (urls.length === 0) {
      toast.info(savedCount > 0 ? `已保存 ${savedCount} 条手动首图；所选 SKU 均没有当前可用图片，剪贴板未更改。` : `所选 ${selectedSkus.length} 个 SKU 均没有当前可用图片，剪贴板未更改。`);
      return;
    }
    try {
      await api.shell.copyText(urls.join("\n"));
      const savedLabel = savedCount > 0 ? `已保存 ${savedCount} 条手动首图并` : "已";
      toast.success(missingCount > 0
        ? `${savedLabel}复制 ${urls.length} 个图片 URL；另有 ${missingCount} 个 SKU 缺少当前图片。`
        : `${savedLabel}复制 ${urls.length} 个图片 URL。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, savedCount > 0 ? `已保存 ${savedCount} 条手动首图，但复制图片 URL 失败，剪贴板未更改。` : "复制图片 URL 失败，剪贴板未更改。"));
    }
  };
  const latestSelectedRows = (skus: string[], freshRows: readonly SkuImageRow[] = []) => {
    const bySku = new Map<string, SkuImageRow>();
    for (const row of selectedRows) bySku.set(row.sku, row);
    for (const row of listQuery.data?.rows ?? []) bySku.set(row.sku, row);
    for (const row of freshRows) bySku.set(row.sku, row);
    return skus.map((sku) => bySku.get(sku)).filter((row): row is SkuImageRow => Boolean(row));
  };
  const requestCopySelectedImageUrls = () => {
    if (!selectedRows.length || listQuery.isFetching) return;
    const skus = selectedRows.map((row) => row.sku);
    const selectedBySku = new Map(latestSelectedRows(skus).map((row) => [row.sku, row]));
    const dirtySkus = skus.filter((sku) => {
      const draft = manualImageDraftsRef.current[manualImageDraftKey(id, sku)];
      const row = selectedBySku.get(sku);
      return draft !== undefined && row && draft.trim() !== (row.manual_image_url ?? "").trim();
    });
    if (dirtySkus.length > 0) {
      setPendingImageCopy({ projectId: id, skus });
      return;
    }
    void copyImageUrls(skus, latestSelectedRows(skus));
  };
  const copySavedImageVersions = async () => {
    const pending = pendingImageCopy;
    if (!pending || pending.projectId !== currentProjectIdRef.current) return;
    await copyImageUrls(pending.skus, latestSelectedRows(pending.skus));
    setPendingImageCopy(null);
  };
  const saveThenCopyImageUrls = async () => {
    const pending = pendingImageCopy;
    if (!pending || pending.projectId !== currentProjectIdRef.current || copyingImageUrls) return;
    setCopyingImageUrls(true);
    try {
      const savedRows: SkuImageRow[] = [];
      const savedDrafts: { sku: string; value: string }[] = [];
      const failedSkus: string[] = [];
      const rowsBySku = new Map(latestSelectedRows(pending.skus).map((row) => [row.sku, row]));
      for (const sku of pending.skus) {
        const key = manualImageDraftKey(id, sku);
        const draft = manualImageDraftsRef.current[key];
        const row = rowsBySku.get(sku);
        if (draft === undefined || !row || draft.trim() === (row.manual_image_url ?? "").trim()) continue;
        try {
          if (currentProjectIdRef.current !== pending.projectId) return;
          savedRows.push(await api.edm.setManualImage(pending.projectId, sku, draft.trim() || null));
          savedDrafts.push({ sku, value: draft });
        } catch { failedSkus.push(sku); }
      }
      if (currentProjectIdRef.current !== pending.projectId) return;
      const refreshed = savedDrafts.length > 0 ? await refreshEdmImageQueries(queryClient, pending.projectId) : true;
      if (currentProjectIdRef.current !== pending.projectId) return;
      if (savedDrafts.length > 0 && refreshed) savedDrafts.forEach(({ sku }) => { delete manualImageDraftsRef.current[manualImageDraftKey(pending.projectId, sku)]; });
      if (!refreshed) {
        toast.error(`手动首图已保存，但关联数据刷新失败，请重新加载相关列表或检查结果。${failedSkus.length ? `另有 ${failedSkus.length} 条保存失败，草稿已保留。` : ""}`);
        return;
      }
      if (failedSkus.length > 0) {
        toast.error(`已保存 ${savedDrafts.length} 条手动首图；${failedSkus.length} 条保存失败，草稿已保留，图片 URL 未复制。`);
        return;
      }
      await copyImageUrls(pending.skus, latestSelectedRows(pending.skus, [...(listQuery.data?.rows ?? []), ...savedRows]), savedDrafts.length);
      setPendingImageCopy(null);
    } finally {
      setCopyingImageUrls(false);
    }
  };
  return <PageFrame kind="project" scroll="table" header={<ProjectHeader project={project} activeTab="edm" hasTabPanel actions={exportCapability.available ? <Button variant="primary" disabled={exportMutation.isPending || exportSafetyBlocked} onClick={startExport}>{exportMutation.isPending ? "正在准备 SKU 清单…" : "导出 SKU 清单"}</Button> : undefined} overflow={[
      ...(isMockApi ? [{ label: "交互模拟（仅本地演示，不会上传或写入台账）", onSelect: () => setMediaDemoOpen(true) }] : []),
      ...(!isMockApi && showDetails ? [{ label: "最近图片任务结果", onSelect: () => setMediaHistoryDrawerOpen(true) }] : []),
    ]} instructions={[
    { label: "本期选品与出稿", description: "结合项目路径与在售商品池生成提示词，交由 Agent 完成本期邮件选品与正文出稿。", onSelect: () => void copyPageInstruction(buildEdmPlanningInstruction(taskContext), "EDM 任务指令") },
    { label: "活动结果复核", description: "生成复核提示词，交由 Agent 核对邮件草稿的价格、库存、首图与追踪链接。", onSelect: () => void copyPageInstruction(buildEdmReviewInstruction(taskContext), "EDM 结果复核指令") },
    ]} />}>
    <div className="si-page si-edm-page">
    <ProjectTabPanel projectId={project.id} tab="edm">
    {summaryQuery.isError && <ApiErrorNotice label="EDM 概览加载失败。" error={summaryQuery.error} onRetry={() => void summaryQuery.refetch()} />}
    {showStatusArea && <div className="si-edm-status-area" role="region" aria-label="EDM 任务与提示">
    {!isMockApi && <div className="si-edm-live-workflows">
      {exportCapability.available && <div className="si-edm-export-control">
        {exportSafetyBlocked && !exportMutation.isPending && exportSafetyState === "blocked"
          && !(currentExportFeedback && "localWarning" in currentExportFeedback) && <Notice tone="warn" title="另存操作已暂停" action={restoreExport}>
          本机仍保留未清除的另存状态，可能来自上次操作中断或状态无法同步。为避免重复写入，此项目的另存已暂停；请先检查所选保存位置和本机状态。
        </Notice>}
        {(exportSafetyState === "unavailable" || exportSafetyUnavailableProjectId === id) && <Notice tone="warn" title="无法记录另存状态">
          本机存储不可用，另存请求不会发送。请恢复应用本地存储后重新进入此页，再重新尝试。
        </Notice>}
        {currentExportFeedback && "result" in currentExportFeedback && <Notice tone={currentExportFeedback.safetyWarning ? "warn" : "info"} title="EDM SKU 清单保存结果" onDismiss={() => setProjectExportFeedback(id, null)}>
          {exportResultMessage(currentExportFeedback.result)}{currentExportFeedback.safetyWarning && <> {currentExportFeedback.safetyWarning}</>}
        </Notice>}
        {currentExportFeedback && "localWarning" in currentExportFeedback && <Notice tone="warn" title="本机另存状态未清除" action={restoreExport}>
          {currentExportFeedback.localWarning}
        </Notice>}
        {currentExportFeedback && "error" in currentExportFeedback && <Notice tone={currentExportFeedback.error.tone} title={exportSafetyUnavailableProjectId === id ? "另存请求未发送" : currentExportFeedback.error.tone === "warn" ? "保存结果尚未确认" : "清单保存失败"}>
          {currentExportFeedback.error.message}
        </Notice>}
      </div>}
      {mediaHistoryQuery.isError && !mediaSnapshotActive && <ApiErrorNotice label="最近 100 条任务记录加载失败，无法核对最新媒体任务。" error={mediaHistoryQuery.error} onRetry={() => void mediaHistoryQuery.refetch()} />}
      {historyHasStartupFailure && showFailedMediaStartError && <Notice tone="error" title="最近一次图片任务启动失败" onDismiss={() => setDismissedMediaErrorKey(failedMediaErrorKey)}>{mediaRunSnapshot.error ?? "任务未能启动。"}</Notice>}
      {mediaDisplaySelection.kind === "history-truncated" && <Notice tone="warn" title="无法确认最近媒体任务">
        页面保留的媒体快照早于最近 100 条任务记录范围；为避免显示过期结果，此处不展示它。请在运行页查找更早记录。
      </Notice>}
    </div>}
    {isMockApi && mediaDemoOpen ? <div id="si-edm-media-demo-panel" className="si-edm-media-demo-panel">
      <Button type="button" variant="ghost" size="small" className="si-edm-media-demo-toggle" onClick={() => setMediaDemoOpen(false)}>收起交互模拟（仅本地演示）</Button>
      <Notice tone="info" title="不会上传，也不会写入项目台账。">选择表格行后可预览逐 SKU 结果；该演示不调用 media.prepare、Job 或外部服务。</Notice>
      <div className="si-edm-media-demo-actions">
        <Select ariaLabel="模拟媒体准备结果" value={mediaDemoOutcome} onValueChange={(value) => setMediaDemoOutcome(value === "WP_AUTH_FAILED" || value === "WP_FORBIDDEN" ? value : "complete")} options={[
          { value: "complete", label: "正常结果示例" },
          { value: "WP_AUTH_FAILED", label: "401 认证失败并停批" },
          { value: "WP_FORBIDDEN", label: "403 权限不足并停批" },
        ]} />
        <Button variant="primary" disabled={selectedRows.length === 0 || mediaDemoRunning} onClick={simulateMediaPreparation}>{mediaDemoRunning ? "模拟处理中…" : `模拟获取图片 URL（${selectedRows.length}）`}</Button>
      </div>
      {mediaDemoRunning && <p role="status">模拟批次正在排队处理选中 SKU…</p>}
      {mediaDemoMessage && <Notice tone={mediaDemoOutcome === "complete" ? "info" : "warn"} title="模拟批次结果" action={detailsAction}>{mediaDemoMessage}</Notice>}
      <EdmWorkflowPrototype key={id} projectName={project.name} projectSkuCount={summary?.total ?? 0} selectedSkus={selectedRows.map((row) => row.sku)} />
    </div> : !isMockApi && canUploadToWordPress && mediaCapability.available && (mediaRunBusy || Boolean(visibleMediaRunMessage)) ? <div className="si-edm-media-demo">
      <Notice tone={mediaRunTone} action={detailsAction} onDismiss={failedMediaErrorKey ? () => setDismissedMediaErrorKey(failedMediaErrorKey) : undefined}
        title={mediaRunBusy ? "正在准备图片" : failedMediaErrorKey ? "图片准备未启动" : "图片准备任务结果"}>
        <span className="si-edm-task-summary" title={mediaRunProgress || visibleMediaRunMessage}>{mediaRunProgress || visibleMediaRunMessage || "正在启动…"}</span>
      </Notice>
    </div> : null}
    </div>}
    <PendingImageSaves.Provider value={pendingImageSaves}>
    {listQuery.isLoading && !listQuery.data ? <div className="si-query-loading" role="status">正在加载 SKU 图片…</div> : listQuery.isError && !listQuery.data ? <ApiErrorNotice label="SKU 图片列表加载失败。" error={listQuery.error} onRetry={() => void listQuery.refetch()} /> : <>
    {listQuery.isError && <ApiErrorNotice label="SKU 图片列表更新失败，仍显示上次结果。" error={listQuery.error} onRetry={() => void listQuery.refetch()} />}
    <DataTable
      key={id + ":" + selectionVersion} tableId="edm.images" rows={listQuery.data?.rows ?? []} total={listQuery.data?.total ?? 0} columns={columns}
      query={query} onQueryChange={setQuery} onRowClick={setSelected} getRowId={(row) => row.sku} height="fill" rowHeight={56}
      selectable onSelectionChange={setSelectedRows}
      emptyTitle={listQuery.isFetching && !listQuery.data?.rows.length ? "正在更新 SKU 图片…" : "没有 SKU 图片记录"} emptyDescription={listQuery.isFetching ? "" : "检查产品目录与 Feed 图片地址。"}
      toolbar={selectedRows.length > 0 ? <div className="si-edm-selection-toolbar">
        <span>已选 {selectedRows.length} 个 SKU</span>
        <Button size="small" onClick={() => { setSelectedRows([]); setSelectionVersion(value => value + 1); }}>取消选择</Button>
        <Button size="small" onClick={() => void copySelectedSkus()}>复制 SKU</Button>
        <Button size="small" disabled={agentHandoffMutation.isPending} onClick={() => agentHandoffMutation.mutate({
          projectId: id,
          projectName: project.name,
          rows: [...selectedRows],
          parentOnly: Boolean(query.filters?.parent_only && groupingEnabled),
        })}>{agentHandoffMutation.isPending ? "正在整理交接文本…" : "复制本期选品给 Agent"}</Button>
        <Button size="small" disabled={listQuery.isFetching || copyingImageUrls} onClick={requestCopySelectedImageUrls}>复制图片 URL</Button>
        {!isMockApi && canUploadToWordPress && mediaCapability.available && <Button size="small" variant="primary" disabled={mediaRunBusy || mediaHistoryCheckPending} onClick={requestMediaPreparation}>{mediaRunBusy ? "正在上传到 WordPress…" : `上传图片到 WordPress（${selectedRows.length}）`}</Button>}
        {isMockApi && mediaDemoOpen && <Button size="small" variant="primary" disabled={mediaDemoRunning} onClick={simulateMediaPreparation}>{mediaDemoRunning ? "模拟处理中…" : `模拟获取图片 URL（${selectedRows.length}）`}</Button>}
      </div> : <TableToolbar className="si-edm-toolbar"
        left={<>
          <SearchInput value={query.search ?? ""} onSearch={setSearch} label="搜索 SKU 图片" placeholder="搜索 SKU、标题" />
          <ImageViewFilters current={currentView} missingCount={missingImageCount} onChange={setView} />
        </>}
        right={<>
          {missingImageCount !== undefined && <div className="si-edm-summary">
            <span className="si-edm-info-item"><span>首图</span><InfoTooltip label="首图选择规则" content="按“Agent 使用”的选择取图；未选择时优先使用已保存的手动首图。无有效图片时待补图，修改父图不会覆盖子 SKU。" /></span>
          </div>}
          <FilterCheckbox label="仅展示父 SKU" checked={Boolean(query.filters?.parent_only && groupingEnabled)} onCheckedChange={onParentOnlyChange} />
          <span className="si-table-result-count">显示 {listQuery.data?.rows.length ?? 0} / {listQuery.data?.total ?? 0} 条</span>
        </>}
      />}
    />
    </>}
    <Drawer open={Boolean(selected)} onOpenChange={open => { if (!open) closeImage(); }} width="standard"
      title={selected?.title ?? "SKU 图片详情"} description={selected ? "SKU " + selected.sku : undefined}
      hasUnsavedChanges={drawerDirty}
      footer={<DrawerFooter>
        {selected && previewImageUrl(selected) && <Button onClick={() => void openSelectedImage()}><ExternalLink size={13} />打开原图</Button>}
        <Button onClick={() => { if (!drawerDirty || window.confirm("放弃未保存的手动首图地址？")) closeImage(); }}>关闭</Button>
      </DrawerFooter>}>
      {selected && <>
        <DrawerSection className="si-edm-image-preview">
          <ImageThumbnail src={previewImageUrl(selected)} label={selected.sku + " 当前使用图片"} />
        </DrawerSection>
        <DrawerSection title="手动首图">
          <ManualImageCell projectId={id} row={selected} draftsRef={drawerDrafts} onSave={saveManualImage} onSaved={updateSelectedImage} onDirty={setDrawerDirty} />
        </DrawerSection>
        <DrawerSection title="图片来源偏好">
          <ImageSourceCell projectId={id} row={selected} onSave={saveImageSource} onSaved={updateSelectedImage} />
        </DrawerSection>
        {selected.gallery_urls?.length ? <DrawerSection title="已抓取图集" className="si-edm-gallery">
          <div role="region" aria-label="已抓取图片">
          <ul>{selected.gallery_urls.map((url, index) => <li key={`${url}-${index}`}>
            <ImageThumbnail src={url} label={`${selected.sku} 图片 ${index + 1}`} />
            <span title={url}>{feedImageLabel(url)}</span>
            {((selected.used === "manual") || (selected.preferred_source === "manual" && rowNeedsConversion(selected))) && selected.manual_image_url === url
              ? <Chip tone="info">当前手动首图</Chip>
              : <Button disabled={drawerDirty || galleryImageMutation.isPending} onClick={() => galleryImageMutation.mutate({ projectId: id, sku: selected.sku, url })}>
                {galleryImageMutation.isPending && galleryImageMutation.variables?.url === url ? "保存中…" : "设为手动首图"}
              </Button>}
          </li>)}</ul>
          </div>
        </DrawerSection> : null}
        <DrawerSection title="商品信息"><DrawerKeyValueList items={[
          { label: "SKU", value: selected.sku },
          { label: "变体", value: selected.variant_title || "默认款" },
          { label: "库存状态", value: <span><Chip tone={stockTone[selected.stock_status]}>{stockLabels[selected.stock_status]}</Chip></span> },
          { label: "抓取首图 URL", value: selected.feed_image_url || "未抓取" },
        ]} /></DrawerSection>
      </>}
    </Drawer>
    </PendingImageSaves.Provider>
    <SkuGroupingRuleDrawer
      open={groupingDrawerOpen}
      onOpenChange={setGroupingDrawerOpen}
      projectId={id}
      grouping={skuGrouping}
      title="配置父子 SKU 规则"
      helpText="仅当项目启用分组后，EDM 图片列表才会筛选父 SKU。"
      notice={<Notice tone="warn" title="当前未启用父子 SKU 分组">“仅展示父 SKU”暂时不会改变 EDM 图片列表。先在项目设置中启用规则，再返回这里筛选。</Notice>}
      onOpenSettings={openGroupingSettings}
    />
    <Drawer open={mediaHistoryDrawerOpen} onOpenChange={setMediaHistoryDrawerOpen} title="最近图片任务结果">
      <DrawerState
        empty={!showDetails}
        emptyTitle="暂无图片任务结果"
        emptyDescription="暂无可显示的图片任务结果。"
      >
        {recoveredMediaRun ? <DrawerSection><MediaHistoryRecovery run={recoveredMediaRun} stale={mediaHistoryQuery.isError} /></DrawerSection>
          : <DrawerSection title={isMockApi ? "模拟批次" : "图片处理明细"}>
            <DrawerList ariaLabel={isMockApi ? "模拟逐 SKU 结果" : "图片准备逐 SKU 结果"} items={statusEntries.map(([sku, state]) => ({
              key: sku, primary: sku, secondary: state.reason,
              trailing: <Chip tone={mediaStatusTones[state.status]}>{mediaStatusLabels[state.status]}{isMockApi && "（模拟）"}</Chip>,
            }))} />
          </DrawerSection>}
      </DrawerState>
    </Drawer>
    <Drawer
      open={pendingImageCopy !== null && pendingImageCopy.projectId === id}
      onOpenChange={(open) => { if (!open && !copyingImageUrls) setPendingImageCopy(null); }}
      title="所选商品有未保存的手动首图"
      width="standard"
      footer={<DrawerFooter>
        <Button disabled={copyingImageUrls} onClick={() => setPendingImageCopy(null)}>取消</Button>
        <Button disabled={copyingImageUrls} onClick={() => void copySavedImageVersions()}>仅复制已保存版本</Button>
        <Button variant="primary" disabled={copyingImageUrls} onClick={() => void saveThenCopyImageUrls()}>{copyingImageUrls ? "保存并读取中…" : "保存后复制"}</Button>
      </DrawerFooter>}
    >
      <DrawerSection title="复制图片 URL">
        已选 SKU 中有未保存的首图地址。可以先按原保存流程保存并读取 Agent 当前使用的图片，也可以忽略草稿，只复制已保存版本；取消不会写入或复制。
      </DrawerSection>
    </Drawer>
    <ConfirmDialog
      open={Boolean(pendingMediaPrepare)}
      onOpenChange={(open) => { if (!open) setPendingMediaPrepare(null); }}
      title="请先核对图片处理结果"
      description={pendingMediaPrepare ? mediaRetryConfirmationDescription(pendingMediaPrepare) : "请核对 WordPress 媒体库和项目中的图片 URL 后再继续。"}
      confirmLabel="已核对，继续处理"
      cancelLabel="返回核对"
      tone="primary"
      onConfirm={confirmMediaPreparation}
    />
    </ProjectTabPanel>
    </div>
  </PageFrame>;
}
import "./edm/page.css";
