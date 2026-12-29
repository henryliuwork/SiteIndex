import { useEffect, useMemo, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";
import { Copy, RefreshCw } from "lucide-react";
import type { SkillInfo, SkillTargetStatus } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { ApiErrorNotice, Button, Card, Chip, EmptyState, InfoTooltip, Notice, PageFrame, PageHeader, Segmented, useToast } from "../components";
import { SkillMarkdown } from "./skills/skill-markdown";
import "./skills/page.css";

type SkillBodyViewMode = "read" | "raw";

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

  const skillsQuery = useQuery({ queryKey: ["skills"], queryFn: () => api.skills.list() });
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
    placeholderData: keepPreviousData,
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

  const handleInstall = async (target: SkillTargetStatus) => {
    if (!activeName || busyTarget || updatingAll || targetsQuery.isPlaceholderData || target.local_newer) return;
    if (target.status === "unknown_path") {
      navigate("/settings");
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

  const stateHeader = <PageHeader title="Skill 中心" />;
  if (skillsQuery.isLoading) return <PageFrame kind="global" scroll="content" header={stateHeader}><div className="si-page-loading" role="status">正在加载 Skill…</div></PageFrame>;
  if (skillsQuery.isError) return <PageFrame kind="global" scroll="content" header={stateHeader}><ApiErrorNotice page label="Skill 列表加载失败。" error={skillsQuery.error} onRetry={() => void skillsQuery.refetch()} /></PageFrame>;
  if (!activeSkills.length) return <PageFrame kind="global" scroll="content" header={stateHeader}><EmptyState title="当前没有可用的 Skill" action={<Button onClick={() => void skillsQuery.refetch()}>重新检查</Button>}>检查软件 Skill 清单或安装目录后重试。</EmptyState></PageFrame>;

  const detail = detailQuery.data;
  const installText = detail && !detailQuery.isPlaceholderData && !targetsQuery.isPlaceholderData
    ? `# ${detail.info.name} 安装说明\n\n在 SiteIndex 的 Skill 中心选择此 Skill，然后选择要安装的平台或项目。\n\n${(targetsQuery.data ?? []).map((target) => `- ${target.name}：${target.dir ?? "尚未配置目录"}（${statusLabel(target.status, target.local_newer)}）`).join("\n")}`
    : "";
  const hasTargets = Boolean(targetsQuery.data?.length);
  const hasOutdatedCurrentTarget = Boolean(
    (targetsQuery.data ?? []).some((target) => target.status === "outdated" && !target.local_newer),
  );
  const pendingCount = activeSkills.filter((skill) => skill.has_update).length;
  const hasUpdatableSkills = pendingCount > 0 || hasOutdatedCurrentTarget;
  const showEmptyTargetManageAction = !hasTargets && !targetsQuery.isLoading && !targetsQuery.isError;
  const showTargetsHeaderActions = Boolean(hasUpdatableSkills || detail || !showEmptyTargetManageAction);

  return (
    <PageFrame kind="global" scroll="content" header={<PageHeader title="Skill 中心" meta={<>内置 {activeSkills.length} 个 · {pendingCount} 个待同步</>} actions={<Button variant="primary" disabled={syncing || updatingAll} icon={syncing ? <RefreshCw size={15} className="si-skills-spin" /> : undefined} onClick={() => void handleSyncAll()}>
          {syncing ? "同步中…" : "同步到所有项目"}
        </Button>} />}>
    <div className="si-page si-skills-page">

      <div className="si-skills-toolbar">
        <Segmented ariaLabel="Skill 板块分类" value={category} onChange={handleCategoryChange} options={SKILL_CATEGORY_OPTIONS} />
      </div>
      {!activeSkill ? <EmptyState title="该板块暂无可用的 Skill">请切换到其他板块查看。</EmptyState> : <div className="si-skills-layout">
        <Card className="si-skills-list" label="Skill 列表">
          <div className="si-skill-choice-list" role="radiogroup" aria-label="选择 Skill">
          {visibleSkills.map((skill) => (
            <label key={skill.name} className={`si-skill-choice${skill.name === activeName ? " active" : ""}`}>
              <input className="si-sr-only" type="radio" name="selected-skill" checked={skill.name === activeName} onChange={() => setSelectedName(skill.name)} />
              <span className="si-skill-choice-top"><code title={skill.name}>{skill.name}</code><Chip tone={versionTone(skill)}>{skill.version}{skill.has_update ? " 有更新" : ""}</Chip></span>
              <span className="si-skill-choice-description">{skill.description}</span>
            </label>
          ))}
          </div>
        </Card>

        <div className="si-skills-detail-column">
          <Card className="si-skills-targets" label="Skill 安装位置">
            <header>
              <div className="si-skills-targets-heading">
                <strong>安装位置 · {activeName}</strong>
                <InfoTooltip label="Skill 安装位置说明" content="新建和更新使用项目根目录的 .siteindex-skills/。仍会读取旧安装目录；不会自动迁移、覆盖或改写已有文件。" />
              </div>
              {showTargetsHeaderActions && <div className="si-skills-targets-actions">
                {hasUpdatableSkills && (
                  <Button
                    variant="primary"
                    disabled={updatingAll || syncing || busyTarget !== null || targetsQuery.isPlaceholderData}
                    icon={updatingAll ? <RefreshCw size={14} className="si-skills-spin" /> : undefined}
                    onClick={() => void handleUpdateAll()}
                  >
                    {updatingAll ? "更新中…" : "一键更新"}
                  </Button>
                )}
                {detail && <Button disabled={!installText} onClick={() => void handleCopy(installText, "已复制安装说明")}>复制安装说明</Button>}
                {!showEmptyTargetManageAction && <Button onClick={() => navigate("/settings")}>管理平台目录</Button>}
              </div>}
            </header>
            {targetsQuery.isLoading && <p className="si-skills-inline-state" role="status">正在检查安装位置…</p>}
            {targetsQuery.isError && <ApiErrorNotice className="si-skills-inline-error" label="安装位置加载失败。" error={targetsQuery.error} onRetry={() => void targetsQuery.refetch()} />}
            {hasTargets ? <div className="si-skill-target-list" aria-busy={targetsQuery.isPlaceholderData}>
              {targetsQuery.data?.map((target) => {
                const isProject = target.target_id.startsWith("project:");
                const action = target.status === "latest" ? (isProject ? "重新同步" : "重新安装") : target.status === "outdated" ? "更新" : target.status === "unknown_path" ? "管理目录" : "安装";
                return <div className="si-skill-target" key={target.target_id}>
                  <strong>{target.name}</strong>
                  <code>{target.dir ?? "[首次使用时确认路径]"}</code>
                  <Chip tone={targetTone(target)}>{statusLabel(target.status, target.local_newer)}</Chip>
                  {!target.local_newer && <Button disabled={busyTarget !== null || updatingAll || targetsQuery.isPlaceholderData} onClick={() => void handleInstall(target)}>{busyTarget === target.target_id ? "处理中…" : action}</Button>}
                </div>;
              })}
            </div> : showEmptyTargetManageAction && <Notice tone="info" className="si-skills-target-empty" action={<Button onClick={() => navigate("/settings")}>管理平台目录</Button>}>尚未检测到安装位置，可在软件设置中添加平台目录。</Notice>}
          </Card>

          {!detail && detailQuery.isLoading && <div className="si-page-loading" role="status">正在加载 Skill 详情…</div>}
          {detailQuery.isError && <ApiErrorNotice label="Skill 详情加载失败。" error={detailQuery.error} onRetry={() => void detailQuery.refetch()} />}
          {detail && <Card className="si-skill-detail" label={`${activeName} 详情`}>
            <header className="si-skill-detail-heading">
              <div>
                <div className="si-skill-title"><code title={activeName}>{activeName}</code><Chip tone={versionTone(activeSkill)}>{activeSkill.version}</Chip></div>
                {activeSkill.description && <p>{activeSkill.description}</p>}
              </div>
              <div className="si-skill-copy-actions">
                <Segmented
                  ariaLabel="技能说明视图"
                  value={viewMode}
                  onChange={setViewMode}
                  options={SKILL_VIEW_OPTIONS}
                />
              </div>
            </header>
            <div className="si-skill-body-wrap" aria-busy={detailQuery.isPlaceholderData}>
              <div className="si-skill-body-copy">
                <Button size="small" disabled={detailQuery.isPlaceholderData} icon={<Copy size={14} />} onClick={() => void handleCopy(detail.body, "已复制技能说明")}>
                  一键复制
                </Button>
              </div>
              {viewMode === "read" ? (
                <div className="si-skill-body is-reading" tabIndex={0} role="region" aria-label="技能说明正文">
                  <SkillMarkdown content={detail.body} />
                </div>
              ) : (
                <pre className="si-skill-body is-raw" tabIndex={0} aria-label="技能说明正文">
                  <code>{detail.body}</code>
                </pre>
              )}
            </div>
            <div className="si-skill-io-grid" aria-label="数据读写范围">
              <div><span>读取</span><code>{activeSkill.reads.length ? activeSkill.reads.join("\n") : "（无）"}</code></div>
              <div><span>写入</span><code>{activeSkill.writes.length ? activeSkill.writes.join("\n") : "（无）"}</code></div>
            </div>
          </Card>}
        </div>
      </div>}
    </div>
    </PageFrame>
  );
}
