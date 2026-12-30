import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Copy, RefreshCw } from "lucide-react";
import type { SkillInfo, SkillTargetStatus } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { ApiErrorNotice, Button, Card, Chip, ConfirmDialog, Drawer, DrawerFooter, DrawerList, DrawerSection, DrawerState, EmptyState, InfoTooltip, Notice, PageFrame, PageHeader, Segmented, useToast } from "../components";
import { SkillMarkdown } from "./skills/skill-markdown";
import "./skills/page.css";

type SkillBodyViewMode = "read" | "raw";

const RETIRED_DISMISSED_KEY = "siteindex.skills.retiredDismissedNames";

function readDismissedNames(): string[] {
  try {
    const names: unknown = JSON.parse(localStorage.getItem(RETIRED_DISMISSED_KEY) ?? "[]");
    return Array.isArray(names) ? names.filter((name) => typeof name === "string") : [];
  } catch {
    return [];
  }
}

export const SKILL_CATEGORY_OPTIONS = [
  { value: "all", label: "全部" },
  { value: "foundation", label: "基础与商品" },
  { value: "edm", label: "EDM 营销" },
  { value: "seo", label: "SEO 与内容" },
  { value: "design", label: "视觉设计" },
] as const;
type SkillCategory = typeof SKILL_CATEGORY_OPTIONS[number]["value"];

export const SKILL_GROUPS = {
  foundation: ["siteindex-data", "siteindex-sku-media-enrich", "siteindex-stock-report"],
  edm: ["siteindex-edm-plan", "siteindex-edm-build", "siteindex-edm-mc-send"],
  seo: ["siteindex-seo-audit", "siteindex-blog-writer", "siteindex-link-prospect"],
  design: ["siteindex-page-design"],
} satisfies Record<Exclude<SkillCategory, "all">, string[]>;
export const SKILL_ORDER = Object.values(SKILL_GROUPS).flat();

function inCategory(skill: SkillInfo, category: SkillCategory) {
  return category === "all" || SKILL_GROUPS[category].includes(skill.name)
    || (category === "foundation" && !SKILL_ORDER.includes(skill.name));
}

function skillRank(name: string) {
  const index = SKILL_ORDER.indexOf(name);
  return index < 0 ? SKILL_ORDER.length : index;
}

const detailOptions = (name: string) => ({
  queryKey: ["skills", "detail", name],
  queryFn: () => api.skills.get(name),
  staleTime: 30_000,
});
const targetsOptions = (name: string) => ({
  queryKey: ["skills", "targets", name],
  queryFn: () => api.skills.targets(name),
  staleTime: 30_000,
});

const SKILL_VIEW_OPTIONS = [
  { value: "read", label: "阅读模式" },
  { value: "raw", label: "Raw 模式" },
] as const;

function statusLabel(status: SkillTargetStatus["status"], localNewer = false): string {
  if (localNewer) return "本地版本较新（不覆盖）";
  switch (status) {
    case "latest": return "最新";
    case "outdated": return "旧版";
    case "not_installed": return "未安装";
    case "unknown_path": return "路径未知";
  }
}

function statusTone(status: SkillTargetStatus["status"]): "ok" | "warn" | "neutral" {
  if (status === "latest") return "ok";
  if (status === "outdated") return "warn";
  return "neutral";
}

function targetTone(target: SkillTargetStatus): "ok" | "warn" | "neutral" {
  return target.local_newer ? "neutral" : statusTone(target.status);
}

function versionTone(skill: SkillInfo): "warn" | "neutral" {
  return skill.has_update ? "warn" : "neutral";
}

export function SkillsPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [selectedName, setSelectedName] = useState<string | null>(null);
  const [category, setCategory] = useState<SkillCategory>("all");
  const [busyTarget, setBusyTarget] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [updatingAll, setUpdatingAll] = useState(false);
  const [viewMode, setViewMode] = useState<SkillBodyViewMode>("read");

  const [ioDrawerOpen, setIoDrawerOpen] = useState(false);
  const [targetsDrawerOpen, setTargetsDrawerOpen] = useState(false);
  const [dismissedRetiredNames, setDismissedRetiredNames] = useState(readDismissedNames);
  const [cleaningRetired, setCleaningRetired] = useState(false);
  const [cleanConfirmOpen, setCleanConfirmOpen] = useState(false);
  const busy = updatingAll || syncing || busyTarget !== null || cleaningRetired;

  const skillsQuery = useQuery({ queryKey: ["skills"], queryFn: () => api.skills.list() });
  const retiredSkills = useMemo(() => (skillsQuery.data ?? []).filter((skill) => skill.retired), [skillsQuery.data]);
  useEffect(() => {
    if (!skillsQuery.isSuccess || skillsQuery.isFetching || retiredSkills.length) return;
    setDismissedRetiredNames((names) => names.length ? [] : names);
    try { localStorage.removeItem(RETIRED_DISMISSED_KEY); } catch { /* Storage may be disabled. */ }
  }, [skillsQuery.isSuccess, skillsQuery.isFetching, retiredSkills.length]);

  const dismissRetired = () => {
    const names = [...new Set([...dismissedRetiredNames, ...retiredSkills.map((skill) => skill.name)])];
    setDismissedRetiredNames(names);
    try { localStorage.setItem(RETIRED_DISMISSED_KEY, JSON.stringify(names)); } catch { /* Keep the in-memory dismissal. */ }
  };
  const activeSkills = useMemo(() => (skillsQuery.data ?? [])
    .filter((skill) => !skill.retired)
    .sort((a, b) => skillRank(a.name) - skillRank(b.name) || a.name.localeCompare(b.name, "en")), [skillsQuery.data]);
  const visibleSkills = activeSkills.filter((skill) => inCategory(skill, category));
  const activeSkill = visibleSkills.find((skill) => skill.name === selectedName) ?? visibleSkills[0];
  const activeName = activeSkill?.name ?? "";
  const handleCategoryChange = (next: SkillCategory) => {
    setCategory(next);
    setSelectedName(activeSkill && inCategory(activeSkill, next)
      ? activeName : activeSkills.find((skill) => inCategory(skill, next))?.name ?? null);
  };
  const detailQuery = useQuery({
    ...detailOptions(activeName),
    placeholderData: keepPreviousData,
    enabled: Boolean(activeName),
  });
  const targetsQuery = useQuery({
    ...targetsOptions(activeName),
    enabled: Boolean(activeName),
  });

  useEffect(() => {
    for (const { name } of activeSkills) {
      if (name === activeName) continue;
      void queryClient.prefetchQuery(detailOptions(name));
      void queryClient.prefetchQuery(targetsOptions(name));
    }
  }, [activeSkills, activeName, queryClient]);

  const handleSyncAll = async () => {
    if (syncing || updatingAll) return;
    setSyncing(true);
    try {
      await api.skills.syncAllProjects();
      await queryClient.invalidateQueries({ queryKey: ["skills"] });
      toast.success("已同步到所有项目");
    } catch (error) {
      toast.error("同步失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setSyncing(false);
    }
  };

  const handleUpdateAll = async () => {
    if (updatingAll || syncing || busyTarget !== null) return;
    setUpdatingAll(true);
    try {
      await api.skills.syncAllProjects();
      if (activeName) {
        const extraOutdatedTargets = (targetsQuery.data ?? []).filter(
          (target) => !target.target_id.startsWith("project:") && target.status === "outdated" && !target.local_newer,
        );
        for (const target of extraOutdatedTargets) {
          await api.skills.install(activeName, target.target_id);
        }
      }
      await queryClient.invalidateQueries({ queryKey: ["skills"] });
      toast.success("已一键更新所有项目的技能");
    } catch (error) {
      toast.error("更新失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setUpdatingAll(false);
    }
  };

  const handleCopy = async (text: string, success: string) => {
    try {
      await api.shell.copyText(text);
      toast.success(success);
    } catch (error) {
      toast.error("复制失败：" + apiErrorMessage(error, "请检查剪贴板权限"));
    }
  };

  const manageTargets = () => {
    setTargetsDrawerOpen(false);
    navigate("/settings?tab=skills");
  };

  const openDirectory = async (dir: string) => {
    try {
      await api.shell.openPath(dir);
      toast.success("已打开安装目录");
    } catch (error) {
      toast.error(apiErrorMessage(error, "打开目录失败。"));
    }
  };

  const handleInstall = async (target: SkillTargetStatus) => {
    if (!activeName || busyTarget || updatingAll || syncing || target.local_newer) return;
    if (target.status === "unknown_path") {
      manageTargets();
      return;
    }
    setBusyTarget(target.target_id);
    try {
      await api.skills.install(activeName, target.target_id);
      await queryClient.invalidateQueries({ queryKey: ["skills"] });
      toast.success(`${target.name} 已更新`);
    } catch (error) {
      toast.error("安装失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setBusyTarget(null);
    }
  };

  const handleCleanRetired = async () => {
    if (busy || !api.skills.cleanRetired) return;
    setCleaningRetired(true);
    try {
      const result = await api.skills.cleanRetired();
      await queryClient.invalidateQueries({ queryKey: ["skills"] });
      const skipped = result.skipped.length ? `，跳过 ${result.skipped.length} 个` : "";
      toast.success(`已清理 ${result.removed_count} 个已退役旧版 Skill 副本${skipped}。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "清理已退役旧版 Skill 失败。"));
    } finally {
      setCleaningRetired(false);
    }
  };

  const retiredNames = retiredSkills.map((skill) => skill.name).join("、");
  const showRetiredNotice = retiredSkills.length > 0 && retiredSkills.some((skill) => !dismissedRetiredNames.includes(skill.name));
  const retiredNotice = (
    <>
      {showRetiredNotice && (
        <Notice tone="info" onDismiss={dismissRetired} title={`检测到 ${retiredSkills.length} 个已退役旧版 Skill 副本`}
          action={typeof api.skills.cleanRetired === "function" ? (
            <Button size="small" disabled={busy} onClick={() => setCleanConfirmOpen(true)}>
              {cleaningRetired ? "清理中…" : "一键清理"}
            </Button>
          ) : undefined}>
          已更名的旧版目录（{retiredNames}）不会自动删除，建议移除以免与新版重复加载。
        </Notice>
      )}
      <ConfirmDialog open={cleanConfirmOpen} onOpenChange={setCleanConfirmOpen} title="清理已退役旧版 Skill 副本"
        description={`将从已登记的项目和平台目录中删除旧版 Skill 副本（${retiredNames}）。此操作无法撤销。确定清理吗？`}
        confirmLabel="一键清理" tone="danger" onConfirm={() => void handleCleanRetired()} />
    </>
  );
  const stateHeader = <PageHeader title="Skill 中心" />;
  if (skillsQuery.isLoading) return <PageFrame kind="global" scroll="content" header={stateHeader}><div className="si-page-loading" role="status">正在加载 Skill…</div></PageFrame>;
  if (skillsQuery.isError) return <PageFrame kind="global" scroll="content" header={stateHeader}><ApiErrorNotice page label="Skill 列表加载失败。" error={skillsQuery.error} onRetry={() => void skillsQuery.refetch()} /></PageFrame>;
  if (!activeSkills.length) return <PageFrame kind="global" scroll="content" header={stateHeader}>{retiredNotice}<EmptyState title="当前没有可用的 Skill" action={<Button onClick={() => void skillsQuery.refetch()}>重新检查</Button>}>检查软件 Skill 清单或安装目录后重试。</EmptyState></PageFrame>;

  const detail = detailQuery.data;
  const targets = targetsQuery.data ?? [];
  const installedTargetCount = targets.filter((target) => target.status === "latest" || target.status === "outdated").length;
  const outdatedTargetCount = targets.filter((target) => target.status === "outdated" && !target.local_newer).length;
  const hasOutdatedCurrentTarget = outdatedTargetCount > 0;
  const targetSummary = targetsQuery.isLoading ? "安装位置 · 加载中…" : targetsQuery.isError ? "安装位置 · 加载失败"
    : hasOutdatedCurrentTarget ? `安装位置 · ${outdatedTargetCount} 待更新` : `安装位置（${installedTargetCount}/${targets.length}）`;
  const pendingCount = activeSkills.filter((skill) => skill.has_update).length;
  const hasUpdatableSkills = pendingCount > 0 || hasOutdatedCurrentTarget;
  const showEmptyTargetManageAction = targets.length === 0 && !targetsQuery.isLoading && !targetsQuery.isError;

  const pathSection = (title: string, paths: string[], emptyTitle: string) => (
    <DrawerSection title={`${title}数据（${paths.length}）`}>
      <DrawerState empty={!paths.length} emptyTitle={emptyTitle}>
        <DrawerList ariaLabel={`${title}路径列表`} items={paths.map((path) => ({
          key: path,
          primary: path,
          trailing: <Button size="small" onClick={() => void handleCopy(path, "已复制路径")}>复制</Button>,
        }))} />
      </DrawerState>
    </DrawerSection>
  );

  return (
    <PageFrame kind="global" scroll="content" header={<PageHeader title="Skill 中心" meta={<>内置 {activeSkills.length} 个 · {pendingCount} 个待同步</>} actions={<Button variant="primary" disabled={busy} icon={syncing ? <RefreshCw size={15} className="si-skills-spin" /> : undefined} onClick={() => void handleSyncAll()}>
          {syncing ? "同步中…" : "同步到所有项目"}
        </Button>} />}>
    <div className="si-page si-skills-page">

      {retiredNotice}
      <div className="si-skills-toolbar">
        <Segmented ariaLabel="Skill 板块分类" value={category} onChange={handleCategoryChange} options={SKILL_CATEGORY_OPTIONS} />
      </div>
      {!activeSkill ? <EmptyState title="该板块暂无可用的 Skill">请切换到其他板块查看。</EmptyState> : <div className="si-skills-layout">
        <Card className="si-skills-list" label="Skill 列表">
          <div className="si-skill-choice-list" role="radiogroup" aria-label="选择 Skill">
          {visibleSkills.map((skill) => (
            <label key={skill.name} className={`si-skill-choice${skill.name === activeName ? " active" : ""}`}>
              <input className="si-sr-only" type="radio" name="selected-skill" checked={skill.name === activeName} onChange={() => setSelectedName(skill.name)} />
              <span className="si-skill-choice-top"><code title={skill.name}>{skill.name}</code><Chip tone={versionTone(skill)}>{skill.version}{skill.has_update ? " 待同步" : ""}</Chip></span>
              <span className="si-skill-choice-description">{skill.description}</span>
            </label>
          ))}
          </div>
        </Card>

        <div className="si-skills-detail-column">
          {!detail && detailQuery.isLoading && <div className="si-page-loading" role="status">正在加载 Skill 详情…</div>}
          {detailQuery.isError && <ApiErrorNotice label="Skill 详情加载失败。" error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />}
          {detail && <Card className="si-skill-detail" label={`${activeName} 详情`}>
            <header className="si-skill-detail-heading">
              <div className="si-skill-title">
                <code title={activeName}>{activeName}</code>
                <Chip tone={versionTone(activeSkill)}>{activeSkill.version}{activeSkill.has_update ? " · 待同步" : ""}</Chip>
                <Button size="small" onClick={() => setIoDrawerOpen(true)}>
                  {activeSkill.writes.length ? `数据读写 · ${activeSkill.reads.length} 读 / ${activeSkill.writes.length} 写` : `数据读写 · ${activeSkill.reads.length} 读 / 只读`}
                </Button>
                <Button size="small" variant={hasOutdatedCurrentTarget ? "primary" : "secondary"} onClick={() => setTargetsDrawerOpen(true)}>
                  {targetSummary}
                </Button>
              </div>
              <div className="si-skill-copy-actions">
                <Button size="small" disabled={detailQuery.isPlaceholderData} icon={<Copy size={14} />} onClick={() => void handleCopy(detail.body, "已复制技能说明")}>
                  一键复制
                </Button>
                <Segmented
                  ariaLabel="技能说明视图"
                  value={viewMode}
                  onChange={setViewMode}
                  options={SKILL_VIEW_OPTIONS}
                />
              </div>
              {activeSkill.description && <p>{activeSkill.description}</p>}
            </header>
              {viewMode === "read" ? (
                <div aria-busy={detailQuery.isPlaceholderData} className="si-skill-body-wrap si-skill-body is-reading" tabIndex={0} role="region" aria-label="技能说明正文">
                  <SkillMarkdown content={detail.body} />
                </div>
              ) : (
                <pre aria-busy={detailQuery.isPlaceholderData} className="si-skill-body-wrap si-skill-body is-raw" tabIndex={0} aria-label="技能说明正文">
                  <code>{detail.body}</code>
                </pre>
              )}
          </Card>}
          <Drawer open={ioDrawerOpen} onOpenChange={setIoDrawerOpen} width="standard" title="数据读写范围" description={activeName}
            footer={<DrawerFooter><Button onClick={() => setIoDrawerOpen(false)}>关闭</Button></DrawerFooter>}>
            {pathSection("读取", activeSkill.reads, "不读取项目索引文件")}
            {pathSection("写入", activeSkill.writes, "只读技能，不改写任何本地文件")}
          </Drawer>
          <Drawer open={targetsDrawerOpen} onOpenChange={setTargetsDrawerOpen} width="wide" description={activeName}
            title={<><span>安装位置</span><InfoTooltip label="Skill 安装位置说明" content="新建和更新使用项目根目录的 .siteindex-skills/。仍会读取旧安装目录；不会自动迁移、覆盖或改写已有文件。" /></>}
            footer={<DrawerFooter>
              <Button onClick={manageTargets}>管理平台目录</Button>
              {hasUpdatableSkills && <Button variant="primary" disabled={busy || targetsQuery.isLoading || targetsQuery.isError} onClick={() => void handleUpdateAll()}>
                {updatingAll ? "更新中…" : "一键更新"}
              </Button>}
            </DrawerFooter>}>
            <DrawerState loading={targetsQuery.isLoading} error={targetsQuery.isError ? targetsQuery.error : null}
              errorLabel="安装位置加载失败。" onRetry={() => void targetsQuery.refetch()} empty={showEmptyTargetManageAction}
              emptyTitle="尚未检测到安装位置" emptyDescription="可在全局设置的 Agent 平台中添加目录。">
              <DrawerSection title={`目标目录（${targets.length}）`}>
                <DrawerList ariaLabel="目标目录列表" items={targets.map((target) => {
                  const isProject = target.target_id.startsWith("project:");
                  const action = target.status === "latest" ? (isProject ? "重新同步" : "重新安装")
                    : target.status === "outdated" ? "更新" : target.status === "unknown_path" ? "管理目录" : "安装";
                  const dir = target.dir;
                  return {
                    key: target.target_id,
                    primary: target.name,
                    secondary: dir ?? "尚未配置目录",
                    trailing: <>
                      <Chip tone={targetTone(target)}>{statusLabel(target.status, target.local_newer)}</Chip>
                      {target.local_newer && <InfoTooltip label="本地版本保护说明" content="检测到本地目录中的版本高于软件内置版本，自动同步时不会覆盖。" />}
                      {dir && target.status !== "unknown_path" && <Button onClick={() => void openDirectory(dir)}>打开目录</Button>}
                      {!target.local_newer && <Button disabled={busy} onClick={() => void handleInstall(target)}>
                        {busyTarget === target.target_id ? "处理中…" : action}
                      </Button>}
                    </>,
                  };
                })} />
              </DrawerSection>
            </DrawerState>
          </Drawer>
        </div>
      </div>}
    </div>
    </PageFrame>
  );
}
