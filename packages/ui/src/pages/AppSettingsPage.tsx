import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "react-router-dom";
import { Plus } from "lucide-react";
import type { AppSettings, AppSettingsSnapshot, SettingsPatch, SkillPlatform } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { ApiErrorNotice, Button, Card, Chip, InfoTooltip, Input, InputWithAction, Notice, PageFrame, PageHeader, Segmented, useToast } from "../components";
import { ReleaseNotesMarkdown } from "../components/release-notes-markdown";
import { displayVersion, formatUpdatePercent, updateStatusLabel, useAnyRunningJob, useUpdatesController } from "../updates";
import { WordPressCredentialsCard } from "./app-settings/wordpress-credentials";
import { McpHostSettings } from "./app-settings/mcp-host";
import "./app-settings/page.css";

const RELEASES_URL = "https://github.com/henryliuwork/SiteIndex/releases/latest";
const settingsTabs = [
  { value: "basic", label: "基本信息" },
  { value: "environment", label: "浏览器与命令行" },
  { value: "skills", label: "Agent 平台" },
  { value: "mcp", label: "MCP 服务" },
  { value: "about", label: "关于" },
] as const;
const builtInPlatforms = [
  { id: "claude-code", name: "Claude Code", dir: "~/.claude/skills", description: "Claude Code 用户级 Skill 目录" },
  { id: "codex", name: "Codex", dir: "~/.codex/skills", description: "Codex 用户级 Skill 目录" },
  { id: "agents-dir", name: "Agents 通用目录", dir: "~/.agents/skills", description: "供支持通用目录的 Agent 共享" },
];

function changedSettings(patch: SettingsPatch, baseline: AppSettingsSnapshot) {
  const changes: { path: string; value: unknown }[] = [];
  for (const [key, value] of Object.entries(patch)) {
    if (key === "revision") continue;
    if ((key === "notify" || key === "browser") && value) {
      for (const [field, entry] of Object.entries(value)) changes.push({ path: `${key}.${field}`, value: entry });
    } else changes.push({ path: key, value });
  }
  return changes.filter(({ path, value }) => {
    const [key, field] = path.split(".");
    const previous = field ? (baseline[key as "notify" | "browser"] as unknown as Record<string, unknown>)[field]
      : baseline[key as keyof AppSettings];
    return JSON.stringify(previous) !== JSON.stringify(value);
  });
}

export function AppSettingsPage() {
  const queryClient = useQueryClient();
  const toast = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = settingsTabs.find(({ value }) => value === searchParams.get("tab"))?.value ?? "basic";
  const settingsQuery = useQuery({ queryKey: ["settings"], queryFn: () => api.settings.get(), refetchOnWindowFocus: false });
  const browserQuery = useQuery({ queryKey: ["settings", "browser"], queryFn: () => api.settings.detectBrowser(), enabled: activeTab === "environment" });
  const cliQuery = useQuery({ queryKey: ["settings", "cli"], queryFn: () => api.settings.cliStatus(), enabled: activeTab === "environment" });
  const platformQuery = useQuery({ queryKey: ["app", "platform"], queryFn: () => api.app.platform() });
  const versionQuery = useQuery({ queryKey: ["app", "version"], queryFn: () => api.app.version(), enabled: activeTab === "about" });
  const skillsQuery = useQuery({ queryKey: ["skills"], queryFn: () => api.skills.list(), enabled: activeTab === "about" });
  const updates = useUpdatesController();
  const runningJobsQuery = useAnyRunningJob(activeTab === "about" && updates.status?.state === "ready");
  const [draft, setDraft] = useState<AppSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const pending = useRef(new Map<string, unknown>());
  const savingPromise = useRef<Promise<boolean> | null>(null);
  const [saveError, setSaveError] = useState("");
  const [saveConflict, setSaveConflict] = useState(false);
  const [testingBrowser, setTestingBrowser] = useState(false);
  const [installingCli, setInstallingCli] = useState(false);
  const [openingLogs, setOpeningLogs] = useState(false);

  useEffect(() => {
    const loaded = settingsQuery.data;
    if (loaded) setDraft((current) => current ?? loaded);
  }, [settingsQuery.data]);

  const saveSettings = (patch: SettingsPatch, message: string | null = "已保存"): Promise<boolean> => {
    const baseline = queryClient.getQueryData<AppSettingsSnapshot>(["settings"]);
    if (!baseline) return Promise.resolve(false);
    if (!savingPromise.current && !pending.current.size && !changedSettings(patch, baseline).length) return Promise.resolve(true);
    // 保留全部请求值，包括保存期间把字段改回旧值的操作。
    for (const [key, value] of Object.entries(patch)) {
      if ((key === "browser" || key === "notify") && value) {
        for (const [field, entry] of Object.entries(value)) pending.current.set(`${key}.${field}`, entry);
      } else pending.current.set(key, value);
    }
    setDraft((current) => current ? {
      ...current, ...patch, browser: { ...current.browser, ...patch.browser }, notify: { ...current.notify, ...patch.notify },
    } : current);
    if (savingPromise.current) return savingPromise.current;
    setSaving(true); setSaveError("");
    const drain = async () => {
      while (pending.current.size) {
        const baseline = queryClient.getQueryData<AppSettingsSnapshot>(["settings"])!;
        const entries = [...pending.current];
        pending.current.clear();
        const dirtyPatch: Record<string, unknown> = {};
        for (const [path, value] of entries) {
          const [key, field] = path.split(".");
          if (field) dirtyPatch[key!] = { ...(dirtyPatch[key!] as object | undefined), [field]: value };
          else dirtyPatch[key!] = value;
        }
        const changes = changedSettings(dirtyPatch as SettingsPatch, baseline);
        if (!changes.length) continue;
        for (const key of Object.keys(dirtyPatch)) delete dirtyPatch[key];
        for (const { path, value } of changes) {
          const [key, field] = path.split(".");
          if (field) dirtyPatch[key!] = { ...(dirtyPatch[key!] as object | undefined), [field]: value };
          else dirtyPatch[key!] = value;
        }
        try {
          const saved = await api.settings.set(dirtyPatch as SettingsPatch, {
            revision: baseline.revision,
            dirty_paths: changes.map(({ path }) => path),
            clear: changes.filter(({ value }) => value === null || value === "" || Array.isArray(value) && value.length === 0).map(({ path }) => path),
          });
          queryClient.setQueryData(["settings"], saved);
          setDraft((current) => {
            if (!current) return saved;
            const expected = { ...baseline, ...dirtyPatch,
              browser: { ...baseline.browser, ...(dirtyPatch.browser as object | undefined) },
              notify: { ...baseline.notify, ...(dirtyPatch.notify as object | undefined) } };
            const edits = changedSettings(current as SettingsPatch, expected as AppSettingsSnapshot);
            const next: AppSettings = { ...saved, browser: { ...saved.browser }, notify: { ...saved.notify } };
            for (const { path, value } of edits) {
              const [key, field] = path.split(".");
              if (field) (next[key as "browser" | "notify"] as unknown as Record<string, unknown>)[field] = value;
              else (next as unknown as Record<string, unknown>)[key!] = value;
            }
            return next;
          });
          if (changes.some(({ path }) => path === "skill_platforms")) await queryClient.invalidateQueries({ queryKey: ["skills"] });
          setSaveConflict(false);
        } catch (error) {
          // 新请求优先，失败批次保留供重试。
          pending.current = new Map([...entries, ...pending.current]);
          const reason = apiErrorMessage(error, "请稍后重试");
          setSaveError(reason);
          if (reason.includes("配置已在别处更新")) setSaveConflict(true);
          toast.error("保存失败：" + reason);
          return false;
        }
      }
      if (message) toast.success(message);
      return true;
    };
    savingPromise.current = drain().finally(() => { savingPromise.current = null; setSaving(false); });
    return savingPromise.current;
  };

  const saveBrowserPath = () => {
    if (draft) void saveSettings({ browser: { channel: draft.browser.channel, executable_path: draft.browser.executable_path } });
  };

  const chooseDirectory = async (path: string, apply: (directory: string) => unknown, successMessage?: string) => {
    try {
      const selected = await api.settings.chooseDirectory(path || undefined);
      if (selected) {
        const result = await apply(selected);
        if (result !== false && successMessage) toast.success(successMessage);
      }
    } catch (error) {
      toast.error("选择目录失败：" + apiErrorMessage(error, "请稍后重试"));
    }
  };

  const testBrowser = async () => {
    if (!draft || testingBrowser) return;
    setTestingBrowser(true);
    try {
      if (!await saveSettings({ browser: { channel: draft.browser.channel, executable_path: draft.browser.executable_path } }, null)) return;
      const result = await browserQuery.refetch();
      result.data?.available
        ? toast.success(`检测到 ${result.data.name ?? "可用浏览器"}`)
        : toast.info("未检测到可用浏览器，请检查自定义路径");
    } catch (error) {
      toast.error("浏览器检测失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setTestingBrowser(false);
    }
  };

  const installCli = async () => {
    if (installingCli) return;
    setInstallingCli(true);
    try {
      const status = await api.settings.installCli();
      queryClient.setQueryData(["settings", "cli"], status);
      status.installed ? toast.success("siteindex 命令已安装") : toast.info("安装未完成");
    } catch (error) {
      toast.error("安装失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setInstallingCli(false);
    }
  };

  const openLogs = async () => {
    if (!api.settings.openLogs || openingLogs) return;
    setOpeningLogs(true);
    try {
      await api.settings.openLogs();
      toast.success("已打开日志目录");
    } catch (error) {
      toast.error("打开日志目录失败：" + apiErrorMessage(error, "请稍后重试"));
    } finally {
      setOpeningLogs(false);
    }
  };

  const checkUpdates = async () => {
    if (updates.updates) {
      await updates.run("check");
      return;
    }
    try { await api.shell.openExternal(RELEASES_URL); toast.success("已打开下载页面。"); }
    catch (error) { toast.error("无法打开下载页面：" + apiErrorMessage(error, "请稍后重试")); }
  };

  const openManualUpdate = async (url: string) => {
    try { await api.shell.openExternal(url); toast.success("已打开更新下载页面。"); }
    catch (error) { toast.error("无法打开下载页面：" + apiErrorMessage(error, "请稍后重试")); }
  };

  const stateHeader = <PageHeader title="全局设置" />;
  if (settingsQuery.isError) return <PageFrame kind="global" scroll="content" header={stateHeader}><ApiErrorNotice page label="软件设置加载失败。" error={settingsQuery.error} onRetry={() => void settingsQuery.refetch()} /></PageFrame>;
  if (settingsQuery.isLoading || !draft) return <PageFrame kind="global" scroll="content" header={stateHeader}><div className="si-page-loading" role="status">正在加载软件设置…</div></PageFrame>;

  const removePlatform = (platformId: string) => {
    const skill_platforms = draft.skill_platforms.filter(({ id }) => id !== platformId);
    setDraft({ ...draft, skill_platforms });
    void saveSettings({ skill_platforms });
  };

  const updatePlatform = (platform: SkillPlatform, save = false) => {
    const platforms = draft.skill_platforms.some(({ id }) => id === platform.id)
      ? draft.skill_platforms.map((item) => item.id === platform.id ? platform : item)
      : [...draft.skill_platforms, platform];
    setDraft({ ...draft, skill_platforms: platforms });
    if (save) void saveSettings({ skill_platforms: platforms });
  };

  const settingsPath = platformQuery.data === "darwin" ? "~/Library/Application Support/SiteIndex/settings.json" : "%APPDATA%\\SiteIndex\\settings.json";
  const logsPath = platformQuery.data === "darwin" ? "~/Library/Logs/SiteIndex" : "%APPDATA%\\SiteIndex\\logs";
  const browserStatus = browserQuery.data;
  const cliStatus = cliQuery.data;
  const manualUpdateUrl = updates.status?.state === "unsupported" ? updates.status.manual_url : undefined;

  return (
    <PageFrame kind="global" scroll="content" header={<PageHeader title="全局设置" meta={<InfoTooltip label="设置文件位置" content={<><code>{settingsPath}</code>，只对本机生效。</>} />} />}>
    <div className="si-page si-app-settings-page">
      <Segmented value={activeTab} options={settingsTabs} ariaLabel="软件设置分区" onChange={(tab) => {
        const params = new URLSearchParams(searchParams);
        params.set("tab", tab);
        setSearchParams(params);
      }} />
      {(saving || saveError || changedSettings(draft as SettingsPatch, settingsQuery.data!).length > 0) && <Notice tone={saveError ? "warn" : "info"} action={saveError && !saveConflict ? <Button onClick={() => void saveSettings({})}>重试保存</Button> : undefined}>{saving ? "保存中…" : saveError ? "保存失败：" + saveError : "未保存"}</Notice>}
      {saveConflict && <Notice tone="warn" title="配置已在别处更新" action={<Button onClick={() => void settingsQuery.refetch().then((result) => { if (result.data) { pending.current.clear(); setDraft(result.data); setSaveConflict(false); setSaveError(""); } })}>刷新设置</Button>}>当前草稿未覆盖其他窗口的修改。刷新后可重新编辑。</Notice>}
      {platformQuery.isError && <ApiErrorNotice label="系统平台信息读取失败。" error={platformQuery.error} onRetry={() => void platformQuery.refetch()} />}

      <section className="si-app-settings-panel" aria-label={settingsTabs.find(({ value }) => value === activeTab)?.label}>
      {activeTab === "basic" && <Card className="si-app-settings-card">
        <h2>常规</h2>
        <div className="si-app-setting-row si-project-root-row">
          <div><label htmlFor="si-projects-root">项目根目录</label><InfoTooltip label="项目根目录说明" content="自动扫描此目录中的项目，也是新建项目的默认位置；其他项目可单独添加。" /></div>
          <div className="si-project-root-field">
            <InputWithAction action={<Button onClick={() => void chooseDirectory(draft.projects_root, (projects_root) => void saveSettings({ projects_root }, "项目根目录已保存"))}>选择…</Button>}>
              <Input id="si-projects-root" className="si-setting-input si-setting-mono" value={draft.projects_root} onChange={(event) => setDraft({ ...draft, projects_root: event.target.value })} onBlur={() => void saveSettings({ projects_root: draft.projects_root })} />
            </InputWithAction>
          </div>
        </div>
        <div className="si-app-setting-row">
          <div><label htmlFor="si-device-name">本机设备名</label><InfoTooltip label="本机设备名说明" content="写入任务运行锁与同步日志，用于在多设备场景下识别执行任务的电脑名称。" /></div>
          <input id="si-device-name" className="si-setting-input" value={draft.device_name} onChange={(event) => setDraft({ ...draft, device_name: event.target.value })} onBlur={() => void saveSettings({ device_name: draft.device_name })} />
          <span />
        </div>
        <div className="si-app-setting-row si-project-root-row">
          <div><label htmlFor="si-cache-dir">本机缓存目录</label><InfoTooltip label="本机缓存目录说明" content="存放抓取临时响应与媒体图片转换缓存，仅在本机生效，可随时清理重建。" /></div>
          <InputWithAction action={<Button aria-label="选择本机缓存目录" onClick={() => void chooseDirectory(draft.cache_dir, (cache_dir) => void saveSettings({ cache_dir }))}>选择…</Button>}>
            <Input id="si-cache-dir" className="si-setting-input si-setting-mono" value={draft.cache_dir} onChange={(event) => setDraft({ ...draft, cache_dir: event.target.value })} onBlur={() => void saveSettings({ cache_dir: draft.cache_dir })} />
          </InputWithAction>
        </div>
      </Card>}

      {activeTab === "basic" && <WordPressCredentialsCard />}
      {activeTab === "basic" && (typeof draft.close_to_tray === "boolean" || typeof draft.launch_at_login === "boolean") && <Card className="si-app-settings-card">
        <h2>启动与关闭</h2>
        {typeof draft.close_to_tray === "boolean" && <div className="si-app-setting-row si-app-setting-check-row">
          <div className="si-app-setting-check-group">
            <label className="si-setting-check-label"><input type="checkbox" checked={draft.close_to_tray} onChange={(event) => void saveSettings({ close_to_tray: event.target.checked })} /><span>关闭窗口时最小化到托盘</span></label>
            <InfoTooltip label="关闭窗口行为" content="启用后关闭窗口会在后台运行；关闭此选项则退出软件。" />
          </div>
        </div>}
        {typeof draft.launch_at_login === "boolean" && <div className="si-app-setting-row si-app-setting-check-row">
          <div className="si-app-setting-check-group">
            <label className="si-setting-check-label" htmlFor="si-launch-at-login"><input id="si-launch-at-login" type="checkbox" checked={draft.launch_at_login} onChange={(event) => void saveSettings({ launch_at_login: event.target.checked })} /><span>开机时启动 SiteIndex</span></label>
            <InfoTooltip label="开机时启动 SiteIndex 说明" content="登录系统时自动启动应用，保障本地状态监控与后台提醒随时就绪。" />
          </div>
        </div>}
      </Card>}

      {activeTab === "basic" && <Card className="si-app-settings-card si-project-migration-card">
        <h2>移动或重新添加项目</h2>
        <ol className="si-project-migration-steps">
          <li><span aria-hidden="true">①</span><span className="si-sr-only">第 1 步：</span>先在文件管理器里把项目文件夹移到新位置。</li>
          <li><span aria-hidden="true">②</span><span className="si-sr-only">第 2 步：</span>在项目中心移除旧项目（仅取消登记，不删文件）。</li>
          <li><span aria-hidden="true">③</span><span className="si-sr-only">第 3 步：</span>在项目中心点击“添加已有项目”，选择新位置。添加完成后，到“项目中心”的“定时调度”中点“校验”，确认系统计划任务指向新位置；如果提示路径不一致，点“修复”。</li>
          <li><span aria-hidden="true">④</span><span className="si-sr-only">第 4 步：</span>在“项目中心”的“定时调度”中确认计划任务已重新启用。</li>
        </ol>
      </Card>}

      {activeTab === "environment" && <>
      <Card className="si-app-settings-card">
        <h2>浏览器（设计规范提取）</h2>
        <div className="si-app-setting-row si-browser-detected">
          <strong>检测到的浏览器</strong>
          {browserQuery.isLoading ? <span className="si-setting-hint" role="status">正在检测…</span> : browserQuery.isError ? <ApiErrorNotice className="si-setting-error" label="浏览器检测失败" error={browserQuery.error} onRetry={() => void browserQuery.refetch()} /> : <span><code>{browserStatus?.name ?? "未检测到浏览器"}</code>{browserStatus?.path && <code className="si-setting-hint si-setting-path">{browserStatus.path}</code>}</span>}
          <Chip tone={browserStatus?.available ? "ok" : "warn"}>{browserStatus?.available ? "可用" : "不可用"}</Chip>
        </div>
        <div className="si-app-setting-row si-browser-path-row">
          <label htmlFor="si-browser-path">自定义路径</label>
          <InputWithAction action={<Button disabled={testingBrowser} onClick={() => void testBrowser()}>{testingBrowser ? "检测中…" : "测试"}</Button>}>
            <Input id="si-browser-path" className="si-setting-input si-setting-mono" placeholder="留空则自动使用 Chrome / Edge" value={draft.browser.executable_path ?? ""} onChange={(event) => setDraft({ ...draft, browser: { ...draft.browser, channel: event.target.value ? "custom" : "chrome", executable_path: event.target.value || null } })} onBlur={saveBrowserPath} />
          </InputWithAction>
        </div>
      </Card>

      <Card className="si-app-settings-card">
        <h2>命令行</h2>
        <div className="si-app-setting-row">
          <strong>siteindex 命令</strong>
          <span>安装后可在任意终端和 agent 中使用 <code>siteindex …</code></span>
          <Button variant="primary" disabled={installingCli} onClick={() => void installCli()}>{installingCli ? "安装中…" : cliStatus?.installed ? "重新安装" : "安装到 PATH"}</Button>
        </div>
        <div className="si-app-setting-row">
          <strong>状态</strong>
          {cliQuery.isLoading ? <span className="si-setting-hint" role="status">正在检查…</span> : cliQuery.isError ? <ApiErrorNotice className="si-setting-error" label="命令行状态读取失败" error={cliQuery.error} onRetry={() => void cliQuery.refetch()} /> : <code className="si-setting-hint si-setting-mono">{cliStatus?.path ?? "尚未安装"}</code>}
          <Chip tone={cliStatus?.installed ? "ok" : "warn"}>{cliStatus?.installed ? "已安装" : "未安装"}</Chip>
        </div>
      </Card>
      </>}

      {activeTab === "mcp" && <McpHostSettings />}

      {activeTab === "skills" && <Card className="si-app-settings-card">
        <h2>Agent 平台 Skill 目录</h2>
        {builtInPlatforms.map(({ id, name, dir, description }) => {
          const configured = draft.skill_platforms.find((item) => item.id === id);
          return <div className="si-app-setting-row" key={id}>
            <strong>{name}</strong>
            <div className="si-project-root-field">
              <span className="si-platform-path">{description} · 默认 <span>{dir}</span></span>
              {configured && <InputWithAction action={<Button onClick={() => void saveSettings({ skill_platforms: draft.skill_platforms })}>保存</Button>}>
                <Input aria-label={name + " Skill 目录"} className="si-setting-input si-setting-mono" value={configured.dir} onChange={(event) => updatePlatform({ ...configured, dir: event.target.value, detected: false })} />
              </InputWithAction>}
            </div>
            {configured?.detected && <Chip tone="ok">已检测到</Chip>}
          </div>;
        })}
        {draft.skill_platforms.filter(({ id }) => !builtInPlatforms.some((item) => item.id === id)).map((platform) => (
          <div className="si-app-setting-row" key={platform.id}>
            <Input aria-label={platform.name + " 平台名称"} className="si-setting-input" placeholder="平台名称" value={platform.name}
              onChange={(event) => updatePlatform({ ...platform, name: event.target.value })}
              onBlur={() => updatePlatform(platform, true)} />
            <InputWithAction action={<Button aria-label={"选择 " + platform.name + " 目录"} onClick={() => void chooseDirectory(platform.dir, (dir) => updatePlatform({ ...platform, dir, detected: false }, true))}>选择…</Button>}>
              <Input aria-label={platform.name + " Skill 目录"} className="si-setting-input si-setting-mono" value={platform.dir}
                onChange={(event) => updatePlatform({ ...platform, dir: event.target.value, detected: false })}
                onBlur={() => updatePlatform(platform, true)} />
            </InputWithAction>
            <Button aria-label={"移除 " + platform.name} onClick={() => removePlatform(platform.id)}>移除</Button>
          </div>
        ))}
        <div className="si-platform-add-row"><Button icon={<Plus size={15} />} onClick={() => updatePlatform({ id: `custom-${Date.now()}`, name: "新平台", dir: "", detected: false })}>添加平台目录</Button></div>
      </Card>}

      {activeTab === "about" && <Card className="si-app-settings-card">
        <h2>关于</h2>
        <div className="si-app-setting-row">
          <strong>版本</strong>
          <span>SiteIndex {versionQuery.isError ? "版本读取失败" : displayVersion(versionQuery.data)} · 数据规范 1.1 · 内置 Skill {skillsQuery.isError ? "清单读取失败" : skillsQuery.data?.filter((skill) => !skill.retired).length ?? "…"} 个</span>
          <Button disabled={versionQuery.isLoading || updates.query.isFetching || updates.busy === "check"} onClick={() => void checkUpdates()}>{updates.query.isFetching || updates.busy === "check" ? "检查中…" : "检查更新"}</Button>
        </div>
        {versionQuery.isError && <ApiErrorNotice label="版本信息读取失败。" error={versionQuery.error} onRetry={() => void versionQuery.refetch()} />}
        {skillsQuery.isError && <ApiErrorNotice label="Skill 清单读取失败。" error={skillsQuery.error} onRetry={() => void skillsQuery.refetch()} />}
        {updates.updates && <div className="si-app-setting-row si-update-settings-row">
          <strong>更新状态</strong>
          <div className="si-update-settings-detail" aria-live="polite">
            {updates.status?.state === "error" ? <ApiErrorNotice className="si-update-error" label="检查更新失败。" error={updates.query.error} detail={updates.status.error} /> : <span>{updateStatusLabel(updates.status, updates.query.isFetching || updates.busy === "check")}</span>}
            {updates.status?.state === "ready" && runningJobsQuery.data && <small>将在当前任务完成后安装</small>}
            {updates.status?.state === "ready" && runningJobsQuery.isLoading && <small role="status">正在读取当前任务状态…</small>}
            {updates.status?.state === "ready" && runningJobsQuery.projectsQuery.isError && <ApiErrorNotice label="项目列表读取失败，暂时无法确认当前是否有任务运行。" error={runningJobsQuery.projectsQuery.error} onRetry={() => void runningJobsQuery.projectsQuery.refetch()} />}
            {updates.status?.state === "ready" && runningJobsQuery.isError && <ApiErrorNotice label="当前任务状态读取失败。" error={runningJobsQuery.error} onRetry={() => void runningJobsQuery.refetch()} />}
            {updates.status?.state === "downloading" && <div className="si-update-progress" role="progressbar" aria-label="更新下载进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={formatUpdatePercent(updates.status.percent)}><span style={{ width: `${formatUpdatePercent(updates.status.percent)}%` }} /></div>}
            {updates.status?.notes?.trim() && <details className="si-update-notes" open>
              <summary>版本更新说明</summary>
              <ReleaseNotesMarkdown content={updates.status.notes} />
            </details>}
          </div>
          <div className="si-update-settings-actions">
            {updates.status?.state === "available" && <Button size="small" disabled={Boolean(updates.busy)} onClick={() => void updates.run("download")}>{updates.busy === "download" ? "开始下载…" : "下载更新"}</Button>}
            {updates.status?.state === "ready" && <Button size="small" variant="primary" disabled={Boolean(updates.busy) || runningJobsQuery.isLoading || runningJobsQuery.projectsQuery.isError || runningJobsQuery.isError} onClick={() => void updates.run("install")}>{updates.busy === "install" ? "正在重启…" : "重启并安装"}</Button>}
            {manualUpdateUrl && <Button size="small" onClick={() => void openManualUpdate(manualUpdateUrl)}>前往下载</Button>}
            {updates.status?.state === "error" && <Button size="small" disabled={Boolean(updates.busy)} onClick={() => void updates.run("check")}>{updates.busy === "check" ? "检查中…" : "重试"}</Button>}
          </div>
        </div>}
        <div className="si-app-setting-row">
          <strong>日志</strong>
          <code className="si-setting-hint si-setting-mono">{logsPath}</code>
          {api.settings.openLogs && <Button disabled={openingLogs} onClick={() => void openLogs()}>{openingLogs ? "打开中…" : "打开"}</Button>}
        </div>
      </Card>}
      </section>
      {saving && <span className="si-sr-only" role="status">正在保存软件设置…</span>}
    </div>
    </PageFrame>
  );
}
