import { cloneElement, isValidElement, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import * as Popover from "@radix-ui/react-popover";
import * as Tooltip from "@radix-ui/react-tooltip";
import { Cloud, FolderOpen, ListTodo, MoreHorizontal } from "lucide-react";
import type { ProjectSummary } from "@siteindex/shared";
import { api } from "../api";
import { PageHeaderActions, type PageHeaderOverflowAction } from "./layout-primitives";
import { usePageFrameKind } from "./page-frame";
import { Button, TabPanel, Tabs } from "./primitives";
import { formatDateTime } from "./utils";
import "./project-header.css";

export const PROJECT_TABS = [
  { value: "overview", label: "概览" },
  { value: "products", label: "产品" },
  { value: "seo", label: "SEO" },
  { value: "content", label: "内容" },
  { value: "edm", label: "EDM" },
  { value: "design", label: "设计" },
  { value: "runs", label: "运行" },
  { value: "settings", label: "设置" },
] as const;

export type ProjectTab = (typeof PROJECT_TABS)[number]["value"] | "todos" | "readme";
type HeaderProject = Pick<ProjectSummary, "id" | "name" | "domain" | "platform" | "storage_location" | "sync"> & {
  path?: string;
  attention_count?: number;
};

export function projectTabId(projectId: ProjectSummary["id"], tab: ProjectTab): string {
  return `project-tab-${encodeURIComponent(projectId)}-${tab}`;
}

export function projectPanelId(projectId: ProjectSummary["id"], tab: ProjectTab): string {
  return `project-panel-${encodeURIComponent(projectId)}-${tab}`;
}

export function ProjectTabPanel({ projectId, tab, children }: { projectId: ProjectSummary["id"]; tab: ProjectTab; children: ReactNode }) {
  return <TabPanel id={projectPanelId(projectId, tab)} labelledBy={projectTabId(projectId, tab)}>{children}</TabPanel>;
}

function removeDuplicateSyncTime(status: ReactNode, formattedTime: string): ReactNode {
  if (!formattedTime || !isValidElement<{ children?: ReactNode }>(status)) return status;
  const children = status.props.children;
  const text = Array.isArray(children)
    ? children.map((child) => typeof child === "string" || typeof child === "number" ? String(child) : "").join("")
    : typeof children === "string" || typeof children === "number" ? String(children) : "";
  if (!text.includes(formattedTime)) return status;
  const remaining = text.replace(formattedTime, "").replace(/^[\s·•|]+|[\s·•|]+$/g, "").trim();
  return remaining ? cloneElement(status, undefined, remaining) : null;
}

function labelInventoryDataSource(pageMeta: ReactNode): ReactNode {
  if (!isValidElement<{ children?: ReactNode }>(pageMeta)) return pageMeta;
  const children = pageMeta.props.children;
  if (typeof children !== "string" || !children.startsWith("数据日期：")) return pageMeta;
  return cloneElement(pageMeta, undefined, children.replace("数据日期：", "库存数据截至："));
}

const platformLabels: Record<ProjectSummary["platform"], string> = {
  magento: "Magento",
  wordpress: "WordPress",
  woocommerce: "WooCommerce",
  shopify: "Shopify",
  other: "其他平台",
};

function projectTabPath(projectId: ProjectSummary["id"], tab: ProjectTab): string {
  if (tab === "settings") return `/p/${projectId}/settings/config`;
  return `/p/${projectId}${tab === "overview" ? "" : `/${tab}`}`;
}

export function fitProjectTabs(widths: readonly number[], available: number, activeIndex: number, gap: number, moreWidth: number): number[] {
  const indices = widths.map((_, index) => index);
  const total = widths.reduce((sum, width) => sum + width, 0) + gap * Math.max(0, widths.length - 1);
  if (total <= available) return indices;
  const visible = new Set([activeIndex]);
  let used = widths[activeIndex]! + moreWidth + gap * 2;
  for (const index of indices) {
    if (index === activeIndex) continue;
    const next = widths[index]! + gap;
    if (used + next <= available) { visible.add(index); used += next; }
  }
  return indices.filter((index) => visible.has(index));
}

export function fitPromotedActions(available: number, baseWidths: readonly number[], secondaryWidths: readonly number[], gap: number): number {
  const base = baseWidths.reduce((sum, width) => sum + width, 0);
  for (let count = secondaryWidths.length; count >= 0; count -= 1) {
    const used = base + secondaryWidths.slice(0, count).reduce((sum, width) => sum + width, 0)
      + gap * Math.max(0, baseWidths.length + count - 1);
    if (used <= available) return count;
  }
  return 0;
}

function ProjectTodosButton({ projectId, count }: { projectId: string; count?: number }) {
  const navigate = useNavigate();
  const label = typeof count === "number" && count > 0 ? `项目待办（${count}）` : "项目待办";
  return <Tooltip.Provider delayDuration={150}>
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="si-icon-circle-button"
          aria-label={label}
          title={label}
          onClick={() => navigate(`/p/${projectId}/todos`)}
        >
          <ListTodo size={15} aria-hidden="true" />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="si-info-tooltip-content" side="bottom" align="end" sideOffset={6}>
          {label}
          <Tooltip.Arrow className="si-info-tooltip-arrow" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  </Tooltip.Provider>;
}

function ProjectFolderButton({ path }: { path?: string }) {
  if (!path) return null;
  const openFolder = () => { void api.shell.openPath(path).catch(() => undefined); };
  return <Tooltip.Provider delayDuration={150}>
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type="button"
          className="si-icon-circle-button"
          aria-label="打开项目文件夹"
          title="打开项目文件夹"
          onClick={openFolder}
        >
          <FolderOpen size={15} aria-hidden="true" />
        </button>
      </Tooltip.Trigger>
      <Tooltip.Portal>
        <Tooltip.Content className="si-info-tooltip-content" side="bottom" align="end" sideOffset={6}>
          打开项目文件夹
          <Tooltip.Arrow className="si-info-tooltip-arrow" />
        </Tooltip.Content>
      </Tooltip.Portal>
    </Tooltip.Root>
  </Tooltip.Provider>;
}

function ProjectHeaderActions({ activeTab, projectId, projectPath, attentionCount, actions, overflow = [] }: {
  activeTab: ProjectTab;
  projectId: string;
  projectPath?: string;
  attentionCount?: number;
  actions?: ReactNode;
  overflow?: readonly PageHeaderOverflowAction[];
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const probeRef = useRef<HTMLDivElement>(null);
  const secondary = activeTab === "products" && overflow[0]?.label === "趋势与分类在线率" && overflow[1]?.label === "导出 CSV"
    ? overflow.slice(0, 2) : [];
  const [visibleCount, setVisibleCount] = useState(0);

  useLayoutEffect(() => {
    const slot = slotRef.current;
    const header = slot?.closest<HTMLElement>(".si-project-header-single");
    const actionRow = slot?.querySelector<HTMLElement>(".si-project-header-actions:not(.si-project-header-action-measure)");
    const tabProbe = header?.querySelector<HTMLElement>(".si-project-tab-measure");
    if (!slot || !header || !actionRow || !tabProbe || !probeRef.current || !header.clientWidth) return;
    const measure = () => {
      const baseWidths = Array.from(actionRow.children)
        .filter((node) => !node.hasAttribute("data-promoted-action"))
        .map((node) => node.getBoundingClientRect().width);
      const secondaryWidths = Array.from(probeRef.current?.children ?? [], (node) => node.getBoundingClientRect().width);
      const resolvedTab = activeTab === "readme" ? "settings" : activeTab === "todos" ? "seo" : activeTab;
      const activeIndex = PROJECT_TABS.findIndex((tab) => tab.value === resolvedTab);
      const activeWidth = tabProbe.children[activeIndex]?.getBoundingClientRect().width ?? 0;
      if (!activeWidth || secondaryWidths.some((width) => !width)) return;
      const gap = Number.parseFloat(getComputedStyle(actionRow).columnGap) || 0;
      const headerGap = Number.parseFloat(getComputedStyle(header).columnGap) || 0;
      const minNavigationWidth = activeWidth + 76 + 2 * 8;
      const next = fitPromotedActions(header.clientWidth - minNavigationWidth - headerGap, baseWidths, secondaryWidths, gap);
      setVisibleCount((current) => current === next ? current : next);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(header);
    observer?.observe(actionRow);
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [activeTab, secondary.length]);

  return <div ref={slotRef} className="si-project-header-action-slot">
    <PageHeaderActions
      actions={actions}
      promoted={secondary.slice(0, visibleCount)}
      overflow={overflow.slice(visibleCount)}
      trailing={<><ProjectTodosButton projectId={projectId} count={attentionCount} /><ProjectFolderButton path={projectPath} /></>}
      className="si-project-header-actions"
    />
    {secondary.length > 0 && <div ref={probeRef} className="si-project-header-actions si-project-header-action-measure" aria-hidden="true">
      {secondary.map((item) => <Button key={item.label} variant="secondary" tabIndex={-1} icon={item.icon}>{item.label}</Button>)}
    </div>}
  </div>;
}

let pendingProjectTabFocus: string | null = null;

function ProjectNavigation({ projectId, activeTab, hasTabPanel }: { projectId: string; activeTab: ProjectTab; hasTabPanel: boolean }) {
  const navigate = useNavigate();
  const stripRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLDivElement>(null);
  const menuSelection = useRef(false);
  const menuItems = useRef<Array<HTMLButtonElement | null>>([]);
  const [visibleIndices, setVisibleIndices] = useState<number[]>(() => PROJECT_TABS.map((_, index) => index));
  const [open, setOpen] = useState(false);
  const resolvedTab: (typeof PROJECT_TABS)[number]["value"] = activeTab === "readme" ? "settings" : activeTab === "todos" ? "seo" : activeTab;
  const activeIndex = PROJECT_TABS.findIndex(({ value }) => value === resolvedTab);

  useLayoutEffect(() => {
    const measure = () => {
      const strip = stripRef.current;
      const probe = measureRef.current;
      if (!strip || !probe || !strip.clientWidth) return;
      const widths = Array.from(probe.children, (item) => item.getBoundingClientRect().width);
      if (widths.some((width) => width <= 0)) return;
      const gap = Number.parseFloat(getComputedStyle(strip.querySelector(".si-tabs")!).columnGap) || 0;
      const next = fitProjectTabs(widths, strip.clientWidth, activeIndex, gap, 76);
      setVisibleIndices((current) => current.join() === next.join() ? current : next);
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    if (stripRef.current) observer?.observe(stripRef.current);
    if (measureRef.current) observer?.observe(measureRef.current);
    window.addEventListener("resize", measure);
    void document.fonts?.ready.then(measure);
    return () => { observer?.disconnect(); window.removeEventListener("resize", measure); };
  }, [activeIndex]);

  useLayoutEffect(() => {
    const targetId = projectTabId(projectId, activeTab);
    if (pendingProjectTabFocus !== targetId) return;
    const focusTab = (attempt = 0) => {
      const tab = document.getElementById(targetId);
      if (tab) { tab.focus(); pendingProjectTabFocus = null; }
      else if (attempt < 30) window.requestAnimationFrame(() => focusTab(attempt + 1));
    };
    window.requestAnimationFrame(() => focusTab());
  }, [projectId, activeTab, visibleIndices]);

  const hiddenTabs = PROJECT_TABS.filter((_, index) => !visibleIndices.includes(index));
  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const current = menuItems.current.findIndex((item) => item === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? hiddenTabs.length - 1
      : (current + (event.key === "ArrowDown" ? 1 : -1) + hiddenTabs.length) % hiddenTabs.length;
    event.preventDefault();
    menuItems.current[next]?.focus();
  };

  return <div ref={stripRef} className="si-project-tab-strip">
    <Tabs
      value={resolvedTab}
      options={PROJECT_TABS.filter((_, index) => visibleIndices.includes(index))}
      ariaLabel="项目页面"
      tabIdPrefix={`project-tab-${encodeURIComponent(projectId)}`}
      panelIdPrefix={hasTabPanel ? `project-panel-${encodeURIComponent(projectId)}` : undefined}
      onChange={(tab) => navigate(projectTabPath(projectId, tab))}
    />
    {hiddenTabs.length > 0 && <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild><Button size="small" variant="ghost" className="si-project-tab-more" aria-label="更多项目页面" aria-haspopup="menu" aria-expanded={open} icon={<MoreHorizontal size={16} />} >更多</Button></Popover.Trigger>
      <Popover.Portal><Popover.Content className="si-page-header-menu" role="menu" aria-label="更多项目页面" align="start" sideOffset={4} onKeyDown={onMenuKeyDown} onCloseAutoFocus={(event) => { if (menuSelection.current) event.preventDefault(); }}>
        {hiddenTabs.map(({ value, label }, index) => <button key={value} ref={(node) => { menuItems.current[index] = node; }} className="si-page-header-menu-item" type="button" role="menuitem" onClick={() => { menuSelection.current = true; pendingProjectTabFocus = projectTabId(projectId, value); navigate(projectTabPath(projectId, value)); setOpen(false); }}>{label}</button>)}
      </Popover.Content></Popover.Portal>
    </Popover.Root>}
    <div ref={measureRef} className="si-project-tab-measure" aria-hidden="true">{PROJECT_TABS.map(({ value, label }) => <span key={value}>{label}</span>)}</div>
  </div>;
}

export function ProjectHeader({
  project,
  activeTab,
  subtitle,
  status,
  pageTitle,
  pageMeta,
  actions,
  overflow,
  hasTabPanel = false,
}: {
  project: HeaderProject;
  activeTab: ProjectTab;
  subtitle?: string;
  status?: ReactNode;
  /** 页面标题移入标签栏右侧后，页面可删除单独的 PageHeader 行。 */
  pageTitle?: ReactNode;
  /** 页面标题的次要信息（例如数据日期或项目状态）。 */
  pageMeta?: ReactNode;
  actions?: ReactNode;
  overflow?: readonly PageHeaderOverflowAction[];
  hasTabPanel?: boolean;
}) {
  const inProjectFrame = usePageFrameKind() === "project";
  if (inProjectFrame) return <div className="si-project-header si-project-header-single">
    <ProjectNavigation projectId={project.id} activeTab={activeTab} hasTabPanel={hasTabPanel} />
    <ProjectHeaderActions activeTab={activeTab} projectId={project.id} projectPath={project.path} attentionCount={project.attention_count} actions={actions} overflow={overflow} />
  </div>;

  const projectSubtitle = subtitle ?? `${project.domain} · ${platformLabels[project.platform]}`;
  const selectedTab = activeTab;
  const syncAt = project.sync?.at ?? null;
  const formattedSyncTime = formatDateTime(syncAt);
  const syncJob = project.sync?.job;
  const recentJobLabel = !syncAt || !syncJob || syncJob === "daily" || syncJob === "weekly"
    ? "最近同步" : syncJob === "validate" ? "最近校验" : "最近运行";
  const projectStatus = removeDuplicateSyncTime(status, formattedSyncTime);
  const normalizedPageMeta = activeTab === "products" ? labelInventoryDataSource(pageMeta) : pageMeta;

  return <div className="si-project-header">
    <header className="si-project-header-row">
      <div className="si-project-header-identity">
        <h1 title={project.name}>{project.name}</h1>
        <code title={projectSubtitle}>{projectSubtitle}</code>
        <div className="si-project-header-sync">{recentJobLabel} <time dateTime={syncAt ?? undefined}>{formattedSyncTime}</time></div>
        {projectStatus && <div className="si-project-header-status">{projectStatus}</div>}
        {project.storage_location === "known_cloud_sync" && <span
          className="si-project-header-storage-warning"
          role="note"
          aria-label="此项目位于已识别的第三方同步目录，当前版本仅支持查看。请手动复制到本机存储后重新添加；SiteIndex 不会自动迁移或删除项目文件。"
          title="此项目位于已识别的第三方同步目录，当前版本仅支持查看。请手动复制到本机存储后重新添加。"
        ><Cloud size={13} aria-hidden="true" />已识别同步目录 · 只读</span>}
      </div>
    </header>
    <div className="si-project-header-tabs-row">
      <ProjectNavigation projectId={project.id} activeTab={selectedTab} hasTabPanel={hasTabPanel} />
      {(pageTitle || normalizedPageMeta) && <div className="si-project-header-page-heading">
        {pageTitle && <h2>{pageTitle}</h2>}
        {normalizedPageMeta && <div className="si-project-header-page-meta">{normalizedPageMeta}</div>}
      </div>}
      <div className="si-project-header-action-slot">
        <PageHeaderActions actions={actions} overflow={overflow} className="si-project-header-actions" />
      </div>
    </div>
  </div>;
}
