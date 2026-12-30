import { useEffect, useState, type ReactNode } from "react";
import { Boxes, PanelLeftClose, PanelLeftOpen, Settings, Sparkles, TriangleAlert } from "lucide-react";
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
          <svg viewBox="0 0 256 256" width="28" height="28" focusable="false" xmlns="http://www.w3.org/2000/svg">
            <defs>
              <linearGradient id="si-brand-bg" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#247D5F" />
                <stop offset="55%" stopColor="#1A5F48" />
                <stop offset="100%" stopColor="#114231" />
              </linearGradient>
              <linearGradient id="si-brand-rim" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.26" />
                <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.04" />
              </linearGradient>
              <linearGradient id="si-brand-loupe" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stopColor="#A7F3D0" />
                <stop offset="100%" stopColor="#5EEAD4" />
              </linearGradient>
              <mask id="si-brand-cutout">
                <rect width="256" height="256" fill="#FFFFFF" />
                <circle cx="174" cy="170" r="46" fill="#000000" />
                <line x1="198" y1="194" x2="220" y2="216" stroke="#000000" strokeWidth="32" strokeLinecap="round" />
              </mask>
            </defs>
            <rect x="8" y="8" width="240" height="240" rx="54" fill="url(#si-brand-bg)" />
            <rect x="10" y="10" width="236" height="236" rx="52" fill="none" stroke="url(#si-brand-rim)" strokeWidth="4" />
            <g mask="url(#si-brand-cutout)">
              <ellipse cx="116" cy="72" rx="64" ry="23" fill="#FFFFFF" />
              <path d="M52 93 C52 106, 180 106, 180 93 L180 124 C180 138, 52 138, 52 124 Z" fill="#FFFFFF" fillOpacity="0.95" />
              <path d="M52 143 C52 156, 180 156, 180 143 L180 175 C180 189, 52 189, 52 175 Z" fill="#FFFFFF" fillOpacity="0.86" />
              <circle cx="76" cy="113" r="5.5" fill="#185B44" />
              <circle cx="76" cy="163" r="5.5" fill="#185B44" />
            </g>
            <circle cx="174" cy="170" r="27" fill="#134836" stroke="url(#si-brand-loupe)" strokeWidth="15" />
            <line x1="194" y1="190" x2="214" y2="210" stroke="url(#si-brand-loupe)" strokeWidth="16" strokeLinecap="round" />
            <circle cx="174" cy="170" r="8" fill="#FFFFFF" />
          </svg>
        </span>
        <span className="si-brand-name">SiteIndex</span>
      </Link>
      <NavLink to="/" end className={navClass} title="项目中心">
        <Boxes size={17} aria-hidden="true" /><span className="si-nav-label">项目中心</span>
      </NavLink>
      <NavLink to="/skills" className={navClass} title="Skill 中心">
        <Sparkles size={17} aria-hidden="true" /><span className="si-nav-label">Skill 中心</span>
      </NavLink>
      <div className="si-nav-caption">项目</div>
      <div className="si-nav-projects">
        {projects.map((project) => (
          <NavLink key={project.id} to={"/p/" + project.id} className={({ isActive }) => "si-nav-link si-nav-project-link" + (isActive || pathname === "/p/" + project.id || pathname.startsWith("/p/" + project.id + "/") ? " active" : "")} title={project.domain || project.name}>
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
