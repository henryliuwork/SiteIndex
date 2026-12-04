import { useEffect, useState, type ReactNode } from "react";
import { Activity, Boxes, PanelLeftClose, PanelLeftOpen, Settings, Sparkles, TriangleAlert } from "lucide-react";
import { Link, NavLink, useLocation } from "react-router-dom";
import { UpdateReminder } from "./update-reminder";
import { formatDateTime, formatPlatformLabel } from "./utils";

export interface SideNavProject {
  id: string;
  name: string;
  domain?: string | null;
  platform?: string | null;
  syncAt?: string | null;
  storageLocation?: string | null;
  state?: "ok" | "partial" | "failed" | "never" | "running";
}

interface WindowChromeProps {
  platform: "win32" | "darwin";
  children: ReactNode;
}

export function WindowChrome({ platform, children }: WindowChromeProps) {
  return (
    <div className="si-window">
      <header className={"si-title-bar si-title-bar-" + (platform === "darwin" ? "mac" : "win")}>
        <span className="si-title">SiteIndex</span>
      </header>
      {children}
    </div>
  );
}

interface SideNavProps {
  projects?: SideNavProject[];
  deviceName?: string | null;
  runnerProject?: string | null;
}

const SIDENAV_COLLAPSED_STORAGE_KEY = "siteindex.sidenav.collapsed";

function normalizeFaviconHost(domain?: string | null): string | null {
  if (!domain) return null;
  const cleaned = domain.trim().replace(/^https?:\/\//i, "").split("/")[0]?.split(":")[0]?.toLowerCase() ?? "";
  if (!cleaned || !cleaned.includes(".") || cleaned.endsWith(".example.test") || cleaned.endsWith(".test") || cleaned.endsWith(".local")) {
    return null;
  }
  return cleaned;
}

function ProjectFavicon({ domain, name, state }: { domain?: string | null; name: string; state?: SideNavProject["state"] }) {
  const host = normalizeFaviconHost(domain);
  const [failed, setFailed] = useState(false);
  const initial = (name.trim()[0] ?? host?.[0] ?? "P").toUpperCase();

  return (
    <span className="si-project-favicon" aria-hidden="true">
      {host && !failed ? (
        <img
          src={`https://${host}/favicon.ico`}
          alt=""
          className="si-project-favicon-img"
          loading="lazy"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="si-project-favicon-fallback">{initial}</span>
      )}
      <span className={"si-project-indicator si-project-indicator-" + (state ?? "ok")} />
    </span>
  );
}

function readSavedCollapsed(): boolean | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(SIDENAV_COLLAPSED_STORAGE_KEY);
    if (raw === "1") return true;
    if (raw === "0") return false;
  } catch {
    // ignore storage errors
  }
  return null;
}

export function SideNav({ projects = [] }: SideNavProps) {
  const [collapsed, setCollapsed] = useState(() => {
    const saved = readSavedCollapsed();
    if (saved !== null) return saved;
    return typeof window !== "undefined" && window.innerWidth <= 1100;
  });
  const { pathname } = useLocation();
  const navClass = ({ isActive }: { isActive: boolean }): string => "si-nav-link" + (isActive ? " active" : "");

  useEffect(() => {
    const media = window.matchMedia("(max-width: 1100px)");
    const updateCollapsed = () => {
      if (readSavedCollapsed() === null) setCollapsed(media.matches);
    };
    media.addEventListener("change", updateCollapsed);
    return () => media.removeEventListener("change", updateCollapsed);
  }, []);

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      const next = !value;
      try { window.localStorage.setItem(SIDENAV_COLLAPSED_STORAGE_KEY, next ? "1" : "0"); } catch { /* ignore */ }
      return next;
    });
  };

  return (
    <aside className={"si-side-nav" + (collapsed ? " is-collapsed" : "")} aria-label="主导航">
      <Link to="/" className="si-brand" title="SiteIndex">
        <span className="si-brand-mark" aria-hidden="true">
          <svg viewBox="0 0 32 32" width="28" height="28" focusable="false">
            <rect width="32" height="32" rx="7" fill="currentColor" />
            <path d="M8 9h7l2 2h7v13H8z" fill="none" stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" />
            <path d="M11 15h10M11 19h7" stroke="#fff" strokeLinecap="round" strokeWidth="2" />
          </svg>
        </span>
        <span className="si-brand-name">SiteIndex</span>
      </Link>
      <NavLink to="/" end className={navClass} title="项目中心">
        <Boxes size={17} aria-hidden="true" /><span className="si-nav-label">项目中心</span>
      </NavLink>
      <NavLink to="/schedules" className={navClass} title="项目任务">
        <Activity size={17} aria-hidden="true" /><span className="si-nav-label">项目任务</span>
      </NavLink>
      <NavLink to="/skills" className={navClass} title="Skill 中心">
        <Sparkles size={17} aria-hidden="true" /><span className="si-nav-label">Skill 中心</span>
      </NavLink>
      <div className="si-nav-caption">项目</div>
      <div className="si-nav-projects">
        {projects.map((project) => (
          <NavLink key={project.id} to={"/p/" + project.id} className={({ isActive }) => "si-nav-link si-nav-project-link" + (isActive || pathname === "/p/" + project.id || pathname.startsWith("/p/" + project.id + "/") ? " active" : "")} title={project.domain ? `${project.name} (${project.domain})` : project.name}>
            <ProjectFavicon domain={project.domain} name={project.name} state={project.state} />
            <span className="si-nav-project-copy">
              <strong className="si-nav-project-name">{project.name}</strong>
              <span className="si-nav-project-meta">{formatPlatformLabel(project.platform)} | {project.syncAt ? formatDateTime(project.syncAt) : "未运行"}</span>
            </span>
            {project.storageLocation === "known_cloud_sync" && <span className="si-nav-project-warning" role="img" aria-label="项目位于已识别的第三方同步目录，当前仅支持查看" title="项目位于已识别的第三方同步目录，当前仅支持查看"><TriangleAlert size={14} aria-hidden="true" /></span>}
          </NavLink>
        ))}
      </div>
      <div className="si-side-nav-footer">
        <UpdateReminder collapsed={collapsed} />
        <NavLink to="/settings" className={navClass} title="全局设置">
          <Settings size={17} aria-hidden="true" /><span className="si-nav-label">全局设置</span>
        </NavLink>
        <button
          className="si-collapse-toggle"
          type="button"
          title={collapsed ? "展开菜单" : "收起菜单"}
          aria-label={collapsed ? "展开菜单" : "收起菜单"}
          aria-expanded={!collapsed}
          onClick={toggleCollapsed}
        >
          {collapsed ? <PanelLeftOpen size={17} aria-hidden="true" /> : <PanelLeftClose size={17} aria-hidden="true" />}
          <span className="si-nav-label">{collapsed ? "展开菜单" : "收起菜单"}</span>
        </button>
      </div>
    </aside>
  );
}
