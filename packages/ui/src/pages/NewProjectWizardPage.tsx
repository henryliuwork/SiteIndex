import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleAlert, Minus, FolderOpen, LoaderCircle, Plus, X } from "lucide-react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { INIT_STEPS, type DetectResult, type FeedInspectResult, type InitStepKey, type JobResult, type Platform } from "@siteindex/shared";
import { api, apiErrorMessage, isMockApi } from "../api";
import { invalidateProjectSummary, projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Card, Chip, EmptyState, InfoTooltip, Input, InputWithAction, Notice, PageFrame, PageHeader, useToast } from "../components";
import { useWizardDraft } from "./wizard-state";
import { applyInitProgress, applyInitResult, finalInitProgressPercent, getInitCompletionStatus, nextInitProgressPercent, scheduleRetryFailure, unresolvedInitErrors, type InitStepState, type InitStepStates } from "./new-project/init-state";
import { findExistingProject, type ExistingProject } from "./new-project/duplicate-check";
import { addCategoryUrlRule, categoryUrlRules } from "./new-project/category-rules";
import { getVisibleWizardSteps } from "./new-project/wizard-steps";
import { workspaceDirectoryTree, workspacePathJoin, workspacePlatformFromDetected } from "./new-project/workspace-preview";
import { getWorkspaceCapabilities } from "./workspace-capabilities";
const platformNames: Record<Platform, string> = { magento: "Magento", wordpress: "WordPress", woocommerce: "WooCommerce", shopify: "Shopify", other: "其他平台" };
const supportsFeedlessPlatform = (platform?: Platform) => platform === "shopify" || platform === "woocommerce" || platform === "magento";
const progressSteps: Record<InitStepKey, { name: string; detail: string }> = {
  folders: { name: "创建数据目录", detail: "index/ 网站数据索引" },
  config: { name: "写入配置", detail: "index/site.json" },
  readme: { name: "生成 README", detail: "README.md、AGENTS.md、CLAUDE.md" },
  skills: { name: "分发 skill", detail: "_agent/skills/" },
  daily: { name: "首次每日同步", detail: "Feed → SKU 与库存基线" },
  weekly: { name: "首次每周同步", detail: "Sitemap → 页面与 SEO 数据" },
  views: { name: "生成视图并校验", detail: "检查生成的数据文件" },
  schedule: { name: "注册定时任务", detail: "为项目启用计划任务" },
};

type RetryableStep = Extract<InitStepKey, "daily" | "weekly" | "views" | "schedule">;

function isRetryableStep(key: InitStepKey): key is RetryableStep {
  return key === "daily" || key === "weekly" || key === "views" || key === "schedule";
}

function slugFor(url: string): string {
  try { return new URL(/^https?:\/\//i.test(url) ? url : "https://" + url).hostname.replace(/^www\./, "").split(".")[0]?.toLowerCase().replace(/[^a-z0-9-]+/g, "-") ?? "new-project"; }
  catch { return "new-project"; }
}

function pathJoin(root: string, folder: string): string {
  const cleanRoot = root.replace(/[\\/]+$/, "");
  return cleanRoot + (root.includes("\\") ? "\\" : "/") + folder;
}

function pathFromCreateResponse(value: unknown): string | null {
  if (typeof value !== "object" || value === null || !("path" in value)) return null;
  const path = value.path;
  return typeof path === "string" && path.trim() ? path : null;
}

async function readCreatedProjectPath(id: string): Promise<string | null> {
  const project = await api.projects.get(id);
  const path = project.summary.path;
  return typeof path === "string" && path.trim() ? path : null;
}

function WizardSteps({ active, steps }: { active: number; steps: ReturnType<typeof getVisibleWizardSteps> }) {
  return <ol className="si-wizard-steps" aria-label="新建项目步骤">{steps.map((step, index) => <li key={step.path} className={index === active ? "active" : index < active ? "complete" : ""}>
    {index < active && steps[active]?.key !== "done" ? <Link to={step.path}><Check size={13} aria-hidden="true" />{index + 1} {step.label}</Link> : <span>{index + 1} {step.label}</span>}
  </li>)}</ol>;
}

function ResultLine({ label, children, tone = "ok", status }: { label: string; children: ReactNode; tone?: "ok" | "warn" | "neutral"; status?: string }) {
  const Icon = tone === "ok" ? Check : tone === "warn" ? CircleAlert : Minus;
  return <div className={`si-wizard-result-line is-${tone}`}><Icon size={16} aria-hidden="true" /><strong>{label}</strong><span>{children}</span><Chip tone={tone}>{status ?? (tone === "ok" ? "已识别" : "未识别")}</Chip></div>;
}

function DetectSummary({ result }: { result: DetectResult }) {
  const sitemapRoles = { product: "商品", category: "分类", blog: "文章", index: "索引", other: "其他" } as const;
  return <div className="si-wizard-detect-list">
    <ResultLine label="跳转" status={result.redirect_status ? String(result.redirect_status) : "无跳转"}>{result.redirect_status ? result.input + " → " + result.final_url : result.final_url}</ResultLine>
    <ResultLine label="robots.txt" tone={result.robots.found ? "ok" : "neutral"} status={result.robots.found ? "200" : "未找到"}>{result.robots.found ? result.robots.disallow_count + " 条 Disallow，声明 " + result.robots.sitemaps.length + " 个 sitemap" : "未找到 robots.txt"}</ResultLine>
    <ResultLine label="Sitemap" tone={result.sitemaps.length ? "ok" : "warn"} status={result.sitemaps.length ? `${result.sitemaps.length} 个` : "未发现"}>{result.sitemaps.length ? <ul className="si-wizard-sitemaps" aria-label="Sitemap 类型">{result.sitemaps.map((item) => <li key={item.url}><code title={item.url}>{item.url}</code><Chip tone="neutral">{sitemapRoles[item.role ?? (item.type === "index" ? "index" : "other")]}</Chip><small>{item.url_count} 个 URL</small></li>)}</ul> : "未发现 Sitemap"}</ResultLine>
    <ResultLine label="平台" tone={result.platform === "other" ? "neutral" : "ok"}>{platformNames[result.platform]}（{result.platform_evidence}）{result.frontend ? " · 前台 " + result.frontend : ""}</ResultLine>
    <ResultLine label="语言 / 币种" tone={result.locale && result.currency ? "ok" : "neutral"} status={Boolean(result.locale) !== Boolean(result.currency) ? "部分识别" : undefined}>{result.locale ?? "未识别语言"} / {result.currency ?? "未识别币种"}</ResultLine>
    <ResultLine label="GMC Feed" tone={result.feed_candidates.length ? "ok" : "neutral"} status={result.feed_candidates.length ? "已识别" : "可选"}>{result.feed_candidates.length ? `发现 ${result.feed_candidates.length} 个候选地址` : "未发现，可直接继续"}</ResultLine>
  </div>;
}

function DuplicateProjectNotice({ project }: { project: ExistingProject }) {
  return <div className="si-wizard-duplicate-alert" role="alert">
    <Notice className="si-wizard-duplicate-warning" tone="warn" title="网站已登记" action={<Link className="si-button si-button-primary" to={"/p/" + project.id}>打开已有项目</Link>}>
      这个网站已登记为“{project.name}”，不能重复创建。
    </Notice>
  </div>;
}

function FeedStats({ result }: { result: FeedInspectResult }) {
  const skipped = result.skipped.duplicate + result.skipped.missing_price_or_link + result.skipped.no_id;
  const stats = [
    { label: "feed 条目", value: result.items, hint: "" },
    { label: "可用 SKU", value: result.usable_skus, hint: "" },
    { label: "产品（归组后）", value: result.products, hint: "" },
    { label: "已跳过", value: skipped, hint: "重复 id " + result.skipped.duplicate + " · 缺价格或链接 " + result.skipped.missing_price_or_link + " · 缺商品 ID " + result.skipped.no_id },
  ];
  return <div className="si-wizard-stats">{stats.map((stat) => <div key={stat.label}><span>{stat.label}</span><strong>{stat.value}</strong>{stat.hint && <small>{stat.hint}</small>}</div>)}</div>;
}

function FeedInspection({ result, settings }: { result: FeedInspectResult; settings: ReactNode }) {
  return <>
    <div className="si-wizard-inspect-grid">
      <section className="si-wizard-subpanel"><h2>字段覆盖率</h2>{result.field_coverage.map((field) => <div className="si-wizard-coverage" key={field.field}><code>{field.field}</code><span><i style={{ width: field.pct + "%" }} /></span><small>{field.pct}%</small></div>)}</section>
      {settings}
    </div>
    <div className="si-wizard-samples"><h2>示例数据（前 4 条）</h2><div className="si-wizard-table-scroll"><table><thead><tr><th>SKU</th><th>产品</th><th>变体</th><th>分类</th><th>价格</th><th>库存</th></tr></thead><tbody>{result.samples.slice(0, 4).map((row) => <tr key={row.sku}><td><code>{row.sku}</code></td><td>{row.title}</td><td>{row.variant_title || "—"}</td><td><code>{row.category || "—"}</code></td><td>{row.price}</td><td><Chip tone={row.stock_status === "in_stock" ? "ok" : row.stock_status === "out_of_stock" ? "danger" : row.stock_status === "preorder" ? "warn" : "neutral"}>{row.stock_status === "in_stock" ? "有货" : row.stock_status === "out_of_stock" ? "缺货" : row.stock_status === "preorder" ? "预售" : "未知"}</Chip></td></tr>)}</tbody></table></div></div>
  </>;
}

export function NewProjectWizardPage() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { draft, update, reset } = useWizardDraft();
  const registeredProjects = useQuery({ queryKey: projectQueryKeys.list, queryFn: () => api.projects.list() });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get() });
  const workspaceCapabilities = getWorkspaceCapabilities(api, isMockApi);
  const workspaceApiAvailable = workspaceCapabilities.wizardAvailable;
  const steps = getVisibleWizardSteps(workspaceApiAvailable);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [feedNeedsInspection, setFeedNeedsInspection] = useState(false);
  const [feedError, setFeedError] = useState("");
  const [canRetryFeed, setCanRetryFeed] = useState(false);
  const toast = useToast();
  const [uspDraft, setUspDraft] = useState("");
  const [stepStates, setStepStates] = useState<InitStepStates>({});
  const [retryStates, setRetryStates] = useState<InitStepStates>({});
  const [progressPct, setProgressPct] = useState(0);
  const [finished, setFinished] = useState<JobResult | null>(null);
  const [workspaceCheck, setWorkspaceCheck] = useState<{ state: "idle" | "checking" | "empty" | "not-empty" | "error"; message?: string }>({ state: "idle" });
  const [workspaceCheckAttempt, setWorkspaceCheckAttempt] = useState(0);
  const earlyResults = useRef(new Map<string, JobResult>());
  const creating = useRef(false);
  const initRunId = useRef<string | undefined>(undefined);
  const retryRunIds = useRef(new Map<string, RetryableStep>());
  const checkRequestId = useRef(0);
  const matchedStepIndex = steps.findIndex((step) => pathname.endsWith(step.path));
  const active = Math.max(0, matchedStepIndex);
  const activeStepKey = matchedStepIndex >= 0 ? steps[matchedStepIndex]?.key : null;
  const createdRunId = draft.created?.runId;
  initRunId.current = createdRunId;
  const projectRoot = draft.projectsRoot || settings.data?.projects_root || "";
  const targetWorkspacePath = workspacePathJoin(projectRoot, draft.folderName);

  useEffect(() => {
    setError(""); setFeedError(""); setCanRetryFeed(false);
    const frameBody = document.querySelector<HTMLElement>(".si-page-frame-body");
    if (frameBody) frameBody.scrollTop = 0;
  }, [pathname]);
  useEffect(() => {
    if (settings.data?.projects_root && !draft.projectsRoot) update({ projectsRoot: settings.data.projects_root });
  }, [settings.data, draft.projectsRoot, update]);
  useEffect(() => {
    if (activeStepKey && activeStepKey !== "url" && activeStepKey !== "done" && !draft.detect) navigate("/new/url", { replace: true });
  }, [activeStepKey, draft.detect, navigate]);
  useEffect(() => {
    if (active === 0 && draft.created) reset();
  }, [active, draft.created, reset]);
  useEffect(() => {
    const result = createdRunId ? earlyResults.current.get(createdRunId) : undefined;
    earlyResults.current.clear();
    setStepStates(result ? applyInitResult({}, result) : {}); setRetryStates({});
    setProgressPct(result ? finalInitProgressPercent(result) : 0); setFinished(result ?? null); retryRunIds.current.clear();
  }, [createdRunId]);
  useEffect(() => {
    const onProgress = api.jobs.onProgress((event) => {
      if (event.runId === initRunId.current && event.job === "init") {
        setStepStates((current) => applyInitProgress(current, event));
        setProgressPct((current) => nextInitProgressPercent(current, event.pct));
      }
    });
    const onFinished = api.jobs.onFinished((result) => {
      if (creating.current && result.job === "init") earlyResults.current.set(result.runId, result);
      if (result.runId === initRunId.current) {
        setFinished(result);
        setStepStates((current) => applyInitResult(current, result));
        setProgressPct(finalInitProgressPercent(result));
        if (result.status === "ok") toast.success("项目初始化任务已完成，查看各步骤状态。");
        else toast.error(result.summary || result.errors?.join("；") || "项目初始化任务未全部成功。");
      }
      const retryKey = retryRunIds.current.get(result.runId);
      if (retryKey) {
        retryRunIds.current.delete(result.runId);
        setRetryStates((current) => ({ ...current, [retryKey]: result.status === "ok"
          ? { status: "ok" }
          : { status: "failed", reason: result.errors?.join("；") || result.summary || "重试失败" } }));
        result.status === "ok" ? toast.success(`${progressSteps[retryKey].name}重试完成。`) : toast.error(`${progressSteps[retryKey].name}重试失败：${result.summary || result.errors?.join("；") || "请重试。"}`);
      }
    });
    return () => { onProgress(); onFinished(); };
  }, [toast]);
  useEffect(() => {
    if (activeStepKey !== "done" || !createdRunId || !draft.created) return;
    let cancelled = false;
    void api.jobs.history(draft.created.id, 100).then((runs) => {
      const run = runs.find((item) => item.run_id === createdRunId && item.finished_at);
      if (!cancelled && run) {
        const result: JobResult = { runId: run.run_id, job: run.job, status: run.status,
          exitCode: run.exit_code ?? (run.status === "ok" ? 0 : 1), summary: run.errors?.join("；") || "初始化任务已结束",
          steps: run.steps, errors: run.errors, counts: run.counts };
        setFinished(result); setStepStates((current) => applyInitResult(current, result)); setProgressPct(finalInitProgressPercent(result));
      }
    }).catch((cause: unknown) => { if (!cancelled) setError(apiErrorMessage(cause, "初始化记录读取失败，请查看“项目中心”的“定时调度”。")); });
    return () => { cancelled = true; };
  }, [activeStepKey, createdRunId, draft.created?.id]);

  useEffect(() => {
    const check = api.workspace?.check;
    if (activeStepKey !== "agent-workspace" || !workspaceApiAvailable || !draft.workspaceEnabled || !check) {
      setWorkspaceCheck({ state: "idle" });
      return;
    }
    if (!projectRoot.trim() || !draft.folderName.trim()) {
      setWorkspaceCheck({ state: "idle", message: "请先填写项目根目录和文件夹名。" });
      return;
    }
    const requestId = ++checkRequestId.current;
    let cancelled = false;
    setWorkspaceCheck({ state: "checking" });
    const timer = window.setTimeout(() => {
      void check(targetWorkspacePath).then((result) => {
        if (cancelled || requestId !== checkRequestId.current) return;
        setWorkspaceCheck(result.ok
          ? { state: "empty", message: "目标目录为空，可以继续。" }
          : { state: "not-empty", message: result.invalid_entries.length
            ? "目标目录不是空目录：" + result.invalid_entries.slice(0, 10).join("、")
            : "目标目录不是空目录，请选择一个空目录。" });
      }).catch((cause: unknown) => {
        if (cancelled || requestId !== checkRequestId.current) return;
        setWorkspaceCheck({ state: "error", message: apiErrorMessage(cause, "检查目标目录失败，请重试。") });
      });
    }, 250);
    return () => { cancelled = true; window.clearTimeout(timer); };
  }, [activeStepKey, draft.workspaceEnabled, draft.folderName, projectRoot, targetWorkspacePath, workspaceApiAvailable, workspaceCheckAttempt]);

  const detectSite = async (event: FormEvent) => {
    event.preventDefault();
    if (!draft.url.trim()) return;
    setBusy(true); setError("");
    try {
      const projects = await queryClient.fetchQuery({ queryKey: projectQueryKeys.list, queryFn: () => api.projects.list(), staleTime: 0 });
      if (findExistingProject(projects, draft.url)) {
        update({ detect: null, feedResult: null, feedSkipped: false });
        toast.info("该网站已登记，请打开已有项目。");
        return;
      }
      const result = await api.projects.detect(draft.url.trim());
      const brandName = draft.brand.name || slugFor(draft.url).replace(/(^|-)([a-z])/g, (_match, _dash, letter: string) => letter.toUpperCase());
      update({ detect: result, feedUrls: result.feed_candidates, feedResult: null, feedSkipped: result.feed_candidates.length === 0, categoryRules: "", autoCollectProducts: true, folderName: draft.folderName || slugFor(draft.url), brand: { ...draft.brand, name: brandName }, workspacePlatform: workspacePlatformFromDetected(result.platform) });
      toast.success("网站检测完成。");
    } catch (cause) { const message = apiErrorMessage(cause, "网站检测或重复项目检查失败，请重试。"); setError(message); toast.error(message); }
    finally { setBusy(false); }
  };

  const inspectFeed = async () => {
    const feedUrls = draft.feedUrls.map((url) => url.trim()).filter(Boolean);
    if (!feedUrls.length) { setFeedError("请输入至少一个 GMC feed 地址。"); setCanRetryFeed(false); return false; }
    setBusy(true); setError(""); setFeedError(""); setCanRetryFeed(false);
    try {
      const result = await api.projects.inspectFeed(feedUrls, { sku_field: draft.skuField, category_depth: draft.categoryDepth });
      update({ feedUrls, feedResult: result, feedSkipped: false });
      setFeedNeedsInspection(false);
      toast.success("Feed 检测完成。");
      return true;
    } catch (cause) { const message = apiErrorMessage(cause, "Feed 检测失败，请检查地址后重试。"); setFeedError(message); setCanRetryFeed(true); toast.error(message); return false; }
    finally { setBusy(false); }
  };

  const skipFeed = () => {
    setFeedError("");
    setCanRetryFeed(false);
    setError("");
    update({ feedUrls: [], feedResult: null, feedSkipped: true, autoCollectProducts: supportsFeedlessPlatform(draft.detect?.platform) });
    navigate("/new/brand");
  };

  const autoCollectEnabled = supportsFeedlessPlatform(draft.detect?.platform) && draft.autoCollectProducts;
  const commitUsp = () => {
    const text = uspDraft.trim();
    if (!text) return draft.brand;
    const brand = { ...draft.brand, usp: [...(draft.brand.usp ?? []), text] };
    update({ brand });
    setUspDraft("");
    return brand;
  };

  const createProject = async () => {
    const brand = commitUsp();
    const root = draft.projectsRoot || settings.data?.projects_root || "";
    if ((!draft.feedResult || feedNeedsInspection) && !draft.feedSkipped) { setError("请先检测 Feed，或选择稍后配置。"); return; }
    if (!draft.brand.name.trim() || !draft.folderName.trim() || !root.trim()) { setError("请填写品牌名、项目文件夹名和项目根目录。"); return; }
    if (workspaceApiAvailable && draft.workspaceEnabled && workspaceCheck.state !== "empty") {
      setError(workspaceCheck.message || "请先确认 Agent 工作区目标目录为空。");
      return;
    }
    setBusy(true); setError("");
    try {
      const projects = await queryClient.fetchQuery({ queryKey: projectQueryKeys.list, queryFn: () => api.projects.list(), staleTime: 0 });
      if (findExistingProject(projects, draft.url, draft.detect?.final_url ?? "")) {
        toast.info("该网站已登记，请打开已有项目。");
        navigate("/new/url");
        return;
      }
      const rules = categoryUrlRules(draft.categoryRules);
      const autoCollectProducts = draft.feedSkipped && autoCollectEnabled;
      creating.current = true;
      const created = await api.projects.create({
        url: draft.detect?.final_url ?? draft.url,
        feed_urls: draft.feedSkipped ? [] : draft.feedUrls,
        categories: rules.length ? { mode: "url_rule", url_pattern: rules.join(", ") } : undefined,
        auto_collect_products: autoCollectProducts,
        sku_field: draft.skuField,
        category_depth: draft.categoryDepth,
        missing_as: draft.missingAs,
        brand: { ...brand, name: brand.name.trim() },
        markets: draft.market.split(/[，,]/).map((item) => item.trim()).filter(Boolean),
        projects_root: root.trim(),
        folder_name: draft.folderName.trim(),
        workspace_folders: [],
        ...(workspaceApiAvailable ? { workspace: {
          enabled: draft.workspaceEnabled,
          platform: draft.workspacePlatform,
          esp_presets: draft.workspaceEspPresets,
        } } : {}),
      });
      let actualPath = pathFromCreateResponse(created);
      if (!actualPath) {
        try { actualPath = await readCreatedProjectPath(created.id); }
        catch { actualPath = null; }
      }
      update({ projectsRoot: root, created: { ...created, path: actualPath } });
      await invalidateProjectSummary(queryClient, created.id);
      toast.success("项目已创建，正在初始化。");
      navigate("/new/done");
    } catch (cause) { const message = apiErrorMessage(cause, "创建项目失败，请重试。"); setError(message); toast.error(message); }
    finally { creating.current = false; setBusy(false); }
  };

  const openFolder = async () => {
    const path = draft.created?.path;
    if (!path) { setError("尚未读取到项目的实际路径，请先重试读取路径。"); return; }
    try { await api.shell.openPath(path); toast.success("已打开项目文件夹。"); }
    catch (cause) { const message = apiErrorMessage(cause, "打开文件夹失败。"); setError(message); toast.error(message); }
  };

  const retryReadCreatedPath = async () => {
    if (!draft.created) return;
    setBusy(true); setError("");
    try {
      const path = await readCreatedProjectPath(draft.created.id);
      if (!path) { setError("项目详情没有返回实际路径，请稍后重试。"); return; }
      update({ created: { ...draft.created, path } });
      toast.success("已读取项目实际路径。");
    } catch (cause) { const message = apiErrorMessage(cause, "读取项目实际路径失败，请重试。"); setError(message); toast.error(message); }
    finally { setBusy(false); }
  };

  const chooseProjectsRoot = async () => {
    try {
      const selected = await api.settings.chooseDirectory(projectRoot || undefined);
      if (selected) { update({ projectsRoot: selected }); toast.success("项目根目录已选择。"); }
    } catch (cause) {
      const message = apiErrorMessage(cause, "选择项目根目录失败，请重试。");
      setError(message);
      toast.error(message);
    }
  };

  const retryStep = async (key: RetryableStep) => {
    if (!draft.created) return;
    const projectId = draft.created.id;
    setRetryStates((current) => ({ ...current, [key]: { status: "running" } }));
    try {
      if (key === "schedule") {
        const schedule = await api.schedule.get(projectId);
        const saved = await api.schedule.save(projectId, schedule.config);
        const reason = scheduleRetryFailure(saved.registered);
        setRetryStates((current) => ({ ...current, schedule: reason ? { status: "failed", reason } : { status: "ok" } }));
        reason ? toast.error(reason) : toast.success("定时任务已重新注册。");
      } else {
        const project = await api.projects.get(projectId);
        const run = await api.jobs.run({ projectPath: project.summary.path, job: key });
        retryRunIds.current.set(run.runId, key);
        toast.info(`${progressSteps[key].name}重试已启动。`);
      }
    } catch (cause) {
      const message = apiErrorMessage(cause, "重试失败，请稍后再试。");
      setRetryStates((current) => ({ ...current, [key]: { status: "failed", reason: message } }));
      toast.error(message);
    }
  };

  if (pathname.endsWith("/agent-workspace") && !workspaceApiAvailable) return <Navigate to="/new/brand" replace />;
  if (activeStepKey === "done" && !draft.created) return <Navigate to="/new/brand" replace />;
  const detection = draft.detect;
  const canContinueFeed = Boolean(draft.feedResult && !feedNeedsInspection || draft.feedSkipped);
  const duplicateProject = findExistingProject(registeredProjects.data ?? [], draft.url, detection?.final_url ?? "");
  const previewPath = pathJoin(projectRoot || "D:/SiteIndex/projects", draft.folderName || "[文件夹名]");
  const states: InitStepStates = { ...stepStates, ...retryStates };
  const stateFor = (key: InitStepKey): InitStepState => states[key] ?? { status: "waiting" };
  const completionStatus = getInitCompletionStatus(finished, states);
  const completedCount = INIT_STEPS.filter((key) => ["ok", "failed", "skipped"].includes(stateFor(key).status)).length;
  const allSucceeded = completionStatus === "success";
  const hasFinishedFailures = completionStatus === "failed";
  const progressWidth = progressPct;
  const remainingErrors = finished ? unresolvedInitErrors(finished, states) : [];
  const globalFailure = hasFinishedFailures
    ? remainingErrors.join("；") || (INIT_STEPS.some((key) => stateFor(key).status === "failed") ? "" : finished?.summary || "初始化未完成。")
    : completionStatus === "incomplete" ? finished?.errors?.join("；") || finished?.summary || "未收到全部步骤的完成结果。" : "";

  return <PageFrame kind="global" scroll="content" header={<PageHeader title="新建项目" />}><div className="si-page si-wizard-page">
    <WizardSteps active={active} steps={steps} />
    {activeStepKey === "brand" && workspaceCapabilities.explainWizardUnavailable && <Notice tone="info" title="Agent 工作区暂不可用">桌面端尚未接入工作区检查和创建操作；仍可继续创建并初始化 SiteIndex 项目。</Notice>}

    {active === 0 && <Card className="si-wizard-card si-wizard-url-card">
      <header><h2>输入网站地址</h2><InfoTooltip label="网站检测说明" content="检测跳转、robots.txt、Sitemap、平台、语言和币种。" /></header>
      <form className="si-wizard-url-form" onSubmit={(event) => void detectSite(event)}>
        <label className="si-sr-only" htmlFor="site-url">网站地址</label>
        <InputWithAction action={<Button type="submit" variant="primary" disabled={busy || !draft.url.trim()}>{busy ? "正在检测…" : "检测"}</Button>}>
          <Input id="site-url" value={draft.url} onChange={(event) => update({ url: event.target.value, detect: null, feedUrls: [], feedResult: null, feedSkipped: false, categoryRules: "", autoCollectProducts: true })} placeholder="https://shop.example.test" />
        </InputWithAction>
      </form>
      {detection ? <DetectSummary result={detection} /> : <EmptyState icon={<CircleAlert size={18} />}>输入网址后检测站点信息。</EmptyState>}
      {duplicateProject && <DuplicateProjectNotice project={duplicateProject} />}
      {registeredProjects.isError && <ApiErrorNotice label="已登记项目清单读取失败，无法检查重复网站。" error={registeredProjects.error} onRetry={() => void registeredProjects.refetch()} />}
      {error && <p className="si-form-error" role="alert">{error}</p>}
      <footer className="si-wizard-actions"><Button onClick={() => { reset(); navigate("/"); }}>取消</Button><Button variant="primary" disabled={!detection || Boolean(duplicateProject)} onClick={() => navigate("/new/source")}>下一步：数据源</Button></footer>
    </Card>}

    {active === 1 && detection && <div className="si-wizard-source-layout">
      <section className="si-wizard-card si-wizard-site-summary"><h2>网址检测结果</h2><dl>
        <div><dt>最终地址</dt><dd>{detection.final_url}</dd></div>
        <div><dt>平台</dt><dd>{platformNames[detection.platform]}{detection.frontend ? "（前台 " + detection.frontend + "）" : ""}</dd></div>
        <div><dt>robots.txt</dt><dd>{detection.robots.found ? "已读取 · " + detection.robots.disallow_count + " 条 Disallow" : "未找到"}</dd></div>
        <div><dt>Sitemap</dt><dd>{detection.sitemaps.length} 个 sitemap · {detection.total_urls.toLocaleString("zh-CN")} 个 URL</dd></div>
        <div><dt>语言 / 币种</dt><dd>{detection.locale ?? "—"} / {detection.currency ?? "—"}</dd></div>
      </dl></section>
      <div className="si-wizard-source-main">
        {duplicateProject && <DuplicateProjectNotice project={duplicateProject} />}
        {(detection.category_prefix_candidates?.length || draft.categoryRules) && <section className="si-wizard-card si-wizard-category-rules">
          <h2>分类 URL 规则 <InfoTooltip label="分类规则说明" content="可选多个前缀，以逗号分隔；{slug} 表示分类名称。规则会在首次初始化前写入项目配置。" /></h2>
          {!!detection.category_prefix_candidates?.length && <div className="si-wizard-category-candidates" aria-label="识别到的分类前缀">{detection.category_prefix_candidates.map((candidate) => <Button key={candidate} onClick={() => update((current) => ({ categoryRules: addCategoryUrlRule(current.categoryRules, candidate) }))}>使用 {candidate}</Button>)}</div>}
          <label className="si-wizard-field">分类前缀（逗号分隔）<Input value={draft.categoryRules} onChange={(event) => update({ categoryRules: event.target.value })} placeholder="/shop/{slug}, /product-category/{slug}" /></label>
          {!!categoryUrlRules(draft.categoryRules).length && <small className="si-wizard-category-preview">将保存：{categoryUrlRules(draft.categoryRules).join("，")}</small>}
        </section>}
        {!detection.feed_candidates.length && !draft.feedUrls.length && <div className="si-wizard-feed-optional">未发现 GMC Feed，可直接继续 <InfoTooltip label="无 Feed 时的商品采集" content={supportsFeedlessPlatform(detection.platform) ? "开启自动采集后，首次同步会按站点平台特征（Shopify / WooCommerce / Magento）采集商品，不可用时回退商品 Sitemap/HTML；关闭则跳过商品同步。" : "未配置 Feed 时，首次商品同步会跳过；可稍后在项目设置补充。"} /></div>}
        {supportsFeedlessPlatform(detection.platform) && draft.feedSkipped && <div className="si-wizard-auto-collect"><label><input type="checkbox" checked={draft.autoCollectProducts} onChange={(event) => update({ autoCollectProducts: event.target.checked })} />自动采集商品</label><InfoTooltip label="自动采集商品说明" content="无 GMC Feed 时，按站点平台特征（Shopify / WooCommerce / Magento）采集商品；实际结果会显示在完成页。" /></div>}
        <section className="si-wizard-card">
          <div className="si-wizard-field"><div className="si-wizard-feed-heading"><label>GMC 商品 Feed 地址</label><InfoTooltip label="Feed 地址说明" content="可添加多个 Feed，按顺序合并；同一 ID 以先出现的为准。没有地址可跳过，稍后在项目设置补充。" />{!draft.feedUrls.length && <Button onClick={() => update({ feedUrls: [""], feedResult: null, feedSkipped: false })}><Plus size={14} />添加 Feed</Button>}</div>{draft.feedUrls.map((url, index) => <InputWithAction key={index} action={<>{draft.feedUrls.length > 1 && <Button aria-label="移除此 Feed" onClick={() => { setFeedError(""); setCanRetryFeed(false); update({ feedUrls: draft.feedUrls.filter((_, itemIndex) => itemIndex !== index), feedResult: null, feedSkipped: false }); }}><X size={14} /></Button>}{index === 0 && <><Button variant="primary" disabled={busy || !url.trim()} onClick={() => void inspectFeed()}>{busy ? "正在检测…" : draft.feedResult ? "重新检测" : "检测 Feed"}</Button><Button size="small" aria-label="添加 Feed" title="添加 Feed" onClick={() => update({ feedUrls: [...draft.feedUrls, ""], feedResult: null, feedSkipped: false })}><Plus size={14} /></Button></>}</>}>
            <Input value={url} onChange={(event) => { setFeedError(""); setCanRetryFeed(false); update({ feedUrls: draft.feedUrls.map((item, itemIndex) => itemIndex === index ? event.target.value : item), feedResult: null, feedSkipped: false }); }} placeholder="https://example.com/feed.xml" aria-label={"Feed 地址 " + (index + 1)} />
          </InputWithAction>)}
            {feedError && <div className="si-wizard-feed-error" role="alert"><span>{feedError}</span>{canRetryFeed && <Button size="small" disabled={busy} onClick={() => void inspectFeed()}>{busy ? "正在重试…" : "重试"}</Button>}</div>}
            {draft.feedSkipped && detection.feed_candidates.length > 0 && <Notice tone="info" title="GMC Feed 将稍后配置">创建项目后，可在项目设置补充 Feed。</Notice>}
            {draft.feedResult && <FeedStats result={draft.feedResult} />}
          </div>
          {error && <p className="si-form-error" role="alert">{error}</p>}
        </section>
        {feedNeedsInspection && <Notice tone="warn">解析设置已修改，需重新检测 Feed。</Notice>}
        {draft.feedResult && <FeedInspection result={draft.feedResult} settings={<section className="si-wizard-subpanel"><h2>解析设置</h2><div className="si-wizard-config-grid">
            <label className="si-wizard-field">SKU 字段<input className="si-text-field" value={draft.skuField} onChange={(event) => { setFeedNeedsInspection(true); update({ skuField: event.target.value }); }} /></label>
            <label className="si-wizard-field">主分类层级<select className="si-text-field" value={draft.categoryDepth} onChange={(event) => { setFeedNeedsInspection(true); update({ categoryDepth: Number(event.target.value) }); }}><option value={1}>第 1 层</option><option value={2}>第 2 层</option><option value={3}>第 3 层</option></select></label>
          </div><div className="si-wizard-field"><span>商品从 Feed 消失时</span><label className="si-radio-row"><input type="radio" checked={draft.missingAs === "out_of_stock"} onChange={() => update({ missingAs: "out_of_stock" })} />先记为缺货，连续 30 天未出现再判定下架</label><label className="si-radio-row"><input type="radio" checked={draft.missingAs === "removed"} onChange={() => update({ missingAs: "removed" })} />立即判定下架</label></div>
            <div className="si-wizard-category-chips">{draft.feedResult.category_distribution.slice(0, 4).map((category) => <Chip key={category.slug}>{category.slug} · {category.count}</Chip>)}</div>
          </section>} />}
        <footer className="si-wizard-actions"><Button onClick={() => navigate("/new/url")}>上一步</Button>{!draft.feedSkipped && <Button disabled={busy || Boolean(duplicateProject)} onClick={skipFeed}>跳过 Feed，稍后配置</Button>}<Button variant="primary" disabled={!canContinueFeed || Boolean(duplicateProject)} onClick={() => navigate("/new/brand")}>下一步：品牌配置</Button></footer>
      </div>
    </div>}

    {active === 2 && detection && <>
      {duplicateProject && <DuplicateProjectNotice project={duplicateProject} />}
      {draft.feedSkipped && (autoCollectEnabled ? <Notice tone="info" title="商品自动采集已启用">创建时会尝试从站点采集商品，结果会显示在完成页。</Notice> : <Notice tone="warn" title="尚未配置 GMC Feed">创建项目后可在项目设置补充。未配置 Feed 时，首次商品同步会跳过；配置 Feed 后可运行每日同步。</Notice>)}
      <div className="si-wizard-brand-layout">
        <section className="si-wizard-card">
          <header className="si-wizard-card-heading"><h2>品牌信息</h2><InfoTooltip label="品牌信息用途" content="将写入项目配置和 README，供 Agent 读取；创建后仍可修改。" /></header>
          <div className="si-wizard-form-grid">
            <label className="si-wizard-field">品牌名<input className="si-text-field" value={draft.brand.name} onChange={(event) => update({ brand: { ...draft.brand, name: event.target.value } })} /></label>
            <label className="si-wizard-field">目标市场<input className="si-text-field" value={draft.market} onChange={(event) => update({ market: event.target.value })} placeholder="US, CA" /></label>
            <label className="si-wizard-field full">一句话定位<input className="si-text-field" value={draft.brand.tagline ?? ""} onChange={(event) => update({ brand: { ...draft.brand, tagline: event.target.value } })} /></label>
            <label className="si-wizard-field">目标人群<input className="si-text-field" value={draft.brand.audience ?? ""} onChange={(event) => update({ brand: { ...draft.brand, audience: event.target.value } })} /></label>
            <label className="si-wizard-field">文案调性<input className="si-text-field" value={draft.brand.voice ?? ""} onChange={(event) => update({ brand: { ...draft.brand, voice: event.target.value } })} /></label>
          </div>
          <div className="si-wizard-field si-wizard-usp"><span>核心卖点</span><div className="si-wizard-usp-list">{draft.brand.usp?.map((item) => <Chip key={item}>{item}<button type="button" aria-label={"删除卖点 " + item} onClick={() => update({ brand: { ...draft.brand, usp: draft.brand.usp?.filter((value) => value !== item) } })}>×</button></Chip>)}
            <input value={uspDraft} onChange={(event) => setUspDraft(event.target.value)} onBlur={commitUsp}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.nativeEvent.isComposing) { event.preventDefault(); commitUsp(); } }} placeholder="输入后按 Enter 添加" aria-label="添加核心卖点" />
          </div></div>
        </section>
        <section className="si-wizard-card si-wizard-location-card">
          <h2>项目位置 <InfoTooltip label="项目存储规则" content="仅支持本机非同步目录；移动项目时请手动复制文件夹后重新添加。" /></h2>
          <label className="si-wizard-field">项目根目录<InputWithAction action={<Button onClick={() => void chooseProjectsRoot()}>更改</Button>}><Input className="si-mono" value={draft.projectsRoot || settings.data?.projects_root || ""} onChange={(event) => update({ projectsRoot: event.target.value })} /></InputWithAction></label>
          {settings.isError && <ApiErrorNotice label="项目根目录设置读取失败。" error={settings.error} onRetry={() => void settings.refetch()} />}
          <label className="si-wizard-field">项目文件夹名<input className="si-text-field si-mono" value={draft.folderName} onChange={(event) => update({ folderName: event.target.value })} /></label>
          <div className="si-wizard-path"><span>将创建</span><code>{previewPath}</code></div>
        </section>
      </div>
      {error && <p className="si-form-error" role="alert">{error}</p>}
      <footer className="si-wizard-actions"><Button onClick={() => navigate("/new/source")}>上一步</Button><Button variant="primary" onClick={() => {
        if (workspaceApiAvailable) { commitUsp(); navigate("/new/agent-workspace"); }
        else void createProject();
      }} disabled={busy || !canContinueFeed || Boolean(duplicateProject)}>{busy ? "正在创建…" : workspaceApiAvailable ? "下一步：Agent 工作区" : "创建项目"}</Button></footer>
    </>}

    {activeStepKey === "agent-workspace" && detection && <>
      {duplicateProject && <DuplicateProjectNotice project={duplicateProject} />}
      {draft.feedSkipped && !autoCollectEnabled && <Notice tone="warn" title="尚未配置 GMC Feed">创建项目后可在项目设置补充。未配置 Feed 时，首次商品同步会跳过；配置 Feed 后可运行每日同步。</Notice>}
      <div className="si-wizard-workspace-layout">
        <section className="si-wizard-card si-wizard-workspace-settings">
          <header className="si-wizard-card-heading"><h2>Agent 工作区</h2><InfoTooltip label="Agent 工作区说明" content="默认创建目录与平台预设；关闭后只创建项目数据。" /></header>
          <label className="si-wizard-workspace-toggle"><input type="checkbox" checked={draft.workspaceEnabled} onChange={(event) => update({ workspaceEnabled: event.target.checked })} /><span><strong>创建 Agent 工作区</strong></span></label>
          <label className="si-wizard-field">电商平台
            <select className="si-text-field" value={draft.workspacePlatform} disabled={!draft.workspaceEnabled} onChange={(event) => update({ workspacePlatform: event.target.value as typeof draft.workspacePlatform })}>
              <option value="magento2">Magento 2</option><option value="woocommerce">WooCommerce</option><option value="shopify">Shopify</option><option value="other">其他平台</option>
            </select>
          </label>
          <fieldset className="si-wizard-workspace-presets" disabled={!draft.workspaceEnabled}>
            <legend>启用的渠道预设</legend>
            <label><input type="checkbox" checked={draft.workspaceEspPresets.includes("mailchimp")} onChange={(event) => update({ workspaceEspPresets: event.target.checked ? [...new Set([...draft.workspaceEspPresets, "mailchimp"])] : draft.workspaceEspPresets.filter((preset) => preset !== "mailchimp") })} />Mailchimp</label>
          </fieldset>
          <div className={`si-wizard-workspace-check is-${workspaceCheck.state}`} role={workspaceCheck.state === "not-empty" || workspaceCheck.state === "error" ? "alert" : "status"} aria-live="polite">
            {!draft.workspaceEnabled ? "仅创建项目数据和内置 Skill。" : workspaceCheck.state === "checking" ? "正在检查目标目录是否为空…" : workspaceCheck.message ?? "等待检查目标目录。"}
            {draft.workspaceEnabled && workspaceCheck.state === "error" && <Button size="small" onClick={() => setWorkspaceCheckAttempt((attempt) => attempt + 1)}>重试</Button>}
          </div>
          {draft.workspaceEnabled && workspaceCheck.state === "not-empty" && <p className="si-form-error" role="alert">{workspaceCheck.message}</p>}
          {error && <p className="si-form-error" role="alert">{error}</p>}
        </section>
        <section className="si-wizard-card si-wizard-workspace-tree">
          <h2>将生成的目录树</h2>
          <code className="si-mono">{targetWorkspacePath || previewPath}</code>
          <pre>{workspaceDirectoryTree(draft.folderName || "[项目文件夹]", draft.workspaceEnabled)}</pre>
        </section>
      </div>
      <footer className="si-wizard-actions"><Button onClick={() => navigate("/new/brand")}>上一步</Button><Button variant="primary" onClick={() => void createProject()} disabled={busy || !canContinueFeed || Boolean(duplicateProject) || (draft.workspaceEnabled && workspaceCheck.state !== "empty")}>{busy ? "正在创建…" : "创建项目"}</Button></footer>
    </>}

    {activeStepKey === "done" && draft.created && <div className="si-wizard-done-layout">
      {draft.feedSkipped && !autoCollectEnabled && <Notice tone="warn" title="项目未配置 GMC Feed">创建项目后可在项目设置补充。未配置 Feed 时，首次商品同步会跳过；配置 Feed 后可运行每日同步。完成页会显示每一步的实际结果。</Notice>}
      {draft.created.path ? null : <p className="si-form-error" role="alert">项目已创建，但暂时无法读取实际路径。请重试读取，路径读取成功后即可打开文件夹。</p>}
      <section className="si-wizard-card si-wizard-progress-card">
        <header className="si-wizard-progress-heading"><h1>{allSucceeded ? "项目创建完成" : hasFinishedFailures ? "创建完成，但有步骤失败" : completionStatus === "skipped" ? "创建完成，部分步骤已跳过" : completionStatus === "incomplete" ? "项目创建未完成" : "正在创建 " + draft.brand.name}</h1><Chip tone={hasFinishedFailures ? "danger" : allSucceeded ? "ok" : completionStatus === "skipped" || completionStatus === "incomplete" ? "warn" : "info"}>{hasFinishedFailures ? "需处理" : allSucceeded ? "完成" : completionStatus === "skipped" ? "有步骤跳过" : completionStatus === "incomplete" ? "未完成" : completedCount + " / " + INIT_STEPS.length}</Chip></header>
        <div className="si-wizard-progress-track"><span style={{ width: progressWidth + "%" }} /></div>
        <div className="si-wizard-progress-list">{INIT_STEPS.map((key) => {
          const { name, detail } = progressSteps[key];
          const step = stateFor(key);
          const label = step.status === "ok" ? "完成" : step.status === "running" ? "进行中" : step.status === "failed" ? "失败" : step.status === "skipped" ? "已跳过" : "等待中";
          return <div key={key} className={`si-wizard-progress-row is-${step.status}`}>
            {step.status === "ok" ? <Check size={17} aria-hidden="true" /> : step.status === "running" ? <LoaderCircle size={17} className="si-spin" aria-hidden="true" /> : step.status === "failed" ? <CircleAlert size={17} aria-hidden="true" /> : step.status === "skipped" ? <span className="si-wizard-progress-skip" aria-hidden="true">—</span> : <span className="si-wizard-progress-dot" />}
            <span><strong>{name}</strong><small>{detail}</small>{step.status === "running" && step.message && <small className="si-wizard-step-message" aria-live="polite">{step.message}</small>}{step.reason && <small className="si-wizard-step-reason" role={step.status === "failed" ? "alert" : undefined}>{step.reason}</small>}</span>
            <div className="si-wizard-step-actions"><span aria-live="polite">{label}</span>{step.status === "failed" && isRetryableStep(key) && <Button size="small" aria-label={`${name}重试`} onClick={() => void retryStep(key)}>重试</Button>}</div>
          </div>;
        })}</div>
        {globalFailure && <p className="si-form-error" role="alert">{globalFailure}</p>}
        <div className="si-wizard-done-actions"><Link className="si-button si-button-primary" to={"/p/" + draft.created.id}>打开项目</Link><Link className="si-button" to={"/p/" + draft.created.id + "/runs"}>查看同步与运行</Link>{!draft.created.path && <Button disabled={busy} onClick={() => void retryReadCreatedPath()}>{busy ? "正在读取…" : "重试读取路径"}</Button>}<Button disabled={!draft.created.path} onClick={() => void openFolder()} icon={<FolderOpen size={15} />}>打开文件夹</Button><Link className="si-button" to="/skills">把 skill 安装到 Agent 平台</Link></div>
      </section>
      <section className="si-wizard-card si-wizard-tree-card"><h2>已生成的项目文件</h2><code className="si-mono">{draft.created.path ?? "实际项目路径暂不可用"}</code><pre>{workspaceDirectoryTree(draft.folderName, workspaceApiAvailable && draft.workspaceEnabled)}</pre></section>
    </div>}
  </div></PageFrame>;
}
import "./new-project/page.css";
