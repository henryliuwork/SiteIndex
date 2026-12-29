import { useEffect, useMemo, useState, type CSSProperties } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy } from "lucide-react";
import { useParams } from "react-router-dom";
import { PATHS, pathsFor, type DesignButtonVariant, type DesignColorRole, type DesignTokens, type DesignTypographyScaleKey } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { projectQueryKeys } from "../project-queries";
import { ApiErrorNotice, Button, Chip, EmptyState, InfoTooltip, Notice, PageFrame, ProjectHeader, ProjectTabPanel, SearchInput, Segmented, formatDateTime, useToast } from "../components";
import { parseDesignColor } from "./design/color-format";

const colorRoles: { key: DesignColorRole; label: string }[] = [
  { key: "primary", label: "主色" }, { key: "secondary", label: "辅助色" },
  { key: "text", label: "正文文字" }, { key: "text_muted", label: "弱化文字" },
  { key: "background", label: "页面背景" }, { key: "surface", label: "内容表面" },
  { key: "border", label: "边框" }, { key: "sale", label: "促销" }, { key: "link", label: "链接" },
];

const typographyItems: { key: DesignTypographyScaleKey; label: string; sample: string }[] = [
  { key: "h1", label: "一级标题 H1", sample: "示例页面标题" },
  { key: "h2", label: "二级标题 H2", sample: "示例区块标题" },
  { key: "h3", label: "三级标题 H3", sample: "示例小节标题" },
  { key: "h4", label: "四级标题 H4", sample: "示例内容标题" },
  { key: "h5", label: "五级标题 H5", sample: "示例辅助标题" },
  { key: "h6", label: "六级标题 H6", sample: "示例细分标题" },
  { key: "body", label: "正文 Body", sample: "这是一段用于预览正文排版的虚构文本。" },
  { key: "small", label: "小字 Small", sample: "用于辅助说明的示例文字" },
  { key: "caption", label: "说明 Caption", sample: "图表与控件的补充说明" },
];

const buttonVariants: { key: DesignButtonVariant; label: string; sample: string }[] = [
  { key: "primary", label: "主要按钮", sample: "立即操作" },
  { key: "secondary", label: "次要按钮", sample: "了解更多" },
  { key: "outline", label: "描边按钮", sample: "查看详情" },
];

const COLLAPSED_VARIABLE_LIMIT = 24;

const SCREENSHOT_LABELS: Record<string, string> = {
  "home-1440.png": "首页 · 桌面端 1440px",
  "home-390.png": "首页 · 移动端 390px",
  "category-1440.png": "分类页 · 桌面端 1440px",
  "category-390.png": "分类页 · 移动端 390px",
  "product-1440.png": "产品页 · 桌面端 1440px",
  "product-390.png": "产品页 · 移动端 390px",
};

function describeScreenshotName(name: string): string {
  return SCREENSHOT_LABELS[name.trim().toLowerCase()] ?? name;
}

type DesignArtifact = "tokens" | "brand";
type DesignTab = "colors-vars" | "type-buttons" | "screenshots";

const designTabs: { value: DesignTab; label: string }[] = [
  { value: "colors-vars", label: "色彩与变量" },
  { value: "type-buttons", label: "字体与按钮" },
  { value: "screenshots", label: "页面截图" },
];

function safeDesignArtifactPath(value: unknown): string | null {
  const allowedPaths = [PATHS.designTokens, PATHS.designBrand, pathsFor("workspace").designTokens, pathsFor("workspace").designBrand];
  return typeof value === "string" && allowedPaths.includes(value) ? value : null;
}

function projectArtifactPath(projectRoot: string, relativePath: string): string {
  return `${projectRoot.replace(/[\\/]+$/, "")}/${relativePath}`;
}

const displayValue = (value: string | number | null | undefined): string =>
  value === null || value === undefined || value === "" ? "未识别" : String(value);

function ColorRolesCard({ tokens, onCopy, copied }: { tokens: DesignTokens | null; onCopy: (value: string) => void; copied: string }) {
  const roles = tokens?.color.roles;
  return (
    <section className="si-design-card si-design-colors">
      <h2>颜色角色</h2>
      {roles ? <div className="si-design-role-grid">
        {colorRoles.map(({ key, label }) => {
          const role = roles[key];
          const formats = role ? parseDesignColor(role.value) : null;
          return <article className="si-design-role" key={key}>
            <div
              className={`si-design-role-swatch${formats ? " is-copyable" : ""}`}
              style={role ? { backgroundColor: role.value } : undefined}
              onClick={() => formats && onCopy(formats.hex)}
              title={formats ? `点击复制 ${formats.hex}` : undefined}
              aria-hidden="true"
            >
              {formats && copied === formats.hex && <span className="si-design-swatch-copied">已复制</span>}
            </div>
            <div className="si-design-role-content">
              <div className="si-design-role-header">
                <strong>{label}</strong>
                {role && <Chip tone="neutral">置信度 {Math.round(role.confidence * 100)}%</Chip>}
              </div>
              {role ? <div className="si-design-role-formats">
                <span className="si-design-role-value">HEX {formats?.hex ?? "未识别"}</span>
                <span className="si-design-role-value">RGB {formats?.rgb ?? "未识别"}</span>
              </div> : <span className="si-design-role-value">未识别</span>}
              {role ? <>
                {!formats && <span className="si-design-role-meta">原值：{role.value}</span>}
                <span className="si-design-role-meta">来源：<code>{role.source || "未提供"}</code></span>
                {formats && <div className="si-design-copy-actions">
                  <Button variant="ghost" size="small" className="si-design-copy-color" onClick={() => onCopy(formats.hex)}>
                    {copied === formats.hex ? "已复制 HEX" : "复制 HEX"}<Copy size={12} aria-hidden="true" />
                  </Button>
                  <Button variant="ghost" size="small" className="si-design-copy-color" onClick={() => onCopy(formats.rgb)}>
                    {copied === formats.rgb ? "已复制 RGB" : "复制 RGB"}<Copy size={12} aria-hidden="true" />
                  </Button>
                </div>}
              </> : <span className="si-design-role-meta">当前页面未识别此颜色角色。</span>}
            </div>
          </article>;
        })}
      </div> : <EmptyState title="暂无颜色角色数据">提取结果尚未提供颜色角色。</EmptyState>}
    </section>
  );
}

function PaletteCard({ tokens, onCopy, copied }: { tokens: DesignTokens | null; onCopy: (value: string) => void; copied: string }) {
  const palette = tokens?.color.palette;
  if (!palette || palette.length === 0) return null;
  const validPalette = palette.flatMap((item) => {
    const formats = parseDesignColor(item.value);
    return formats ? [{ hex: formats.hex, count: item.count }] : [];
  });
  if (validPalette.length === 0) return null;
  return (
    <section className="si-design-card si-design-palette">
      <div className="si-design-card-header">
        <h2>高频调色板</h2>
        <Chip tone="neutral">{validPalette.length} 色</Chip>
      </div>
      <div className="si-design-palette-grid">
        {validPalette.map((item, index) => (
          <article className="si-design-palette-item" key={`${item.hex}-${index}`}>
            <div
              className="si-design-palette-swatch is-copyable"
              style={{ backgroundColor: item.hex }}
              onClick={() => onCopy(item.hex)}
              title={`点击复制 ${item.hex}`}
              aria-hidden="true"
            >
              {copied === item.hex && <span className="si-design-swatch-copied">已复制</span>}
            </div>
            <div className="si-design-palette-body">
              <div className="si-design-palette-meta">
                <strong className="si-design-palette-hex">{item.hex}</strong>
                <span className="si-design-palette-count">{item.count} 次</span>
              </div>
              <Button
                variant="ghost"
                size="small"
                className="si-design-copy-color"
                onClick={() => onCopy(item.hex)}
                aria-label={`复制调色板色值 ${item.hex}`}
              >
                {copied === item.hex ? "已复制" : "复制"}<Copy size={12} aria-hidden="true" />
              </Button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function TypographyCard({ tokens }: { tokens: DesignTokens | null }) {
  const scale = tokens?.typography.scale ?? {};
  const fonts = tokens?.typography.font_families;
  const hasExtractedFontStack = Boolean(fonts?.heading || fonts?.body || fonts?.mono);
  const hasScale = typographyItems.some(({ key }) => Boolean(scale[key]));
  return (
    <section className="si-design-card si-design-typography">
      <div className="si-design-card-actions">
        <h2>字体与字号层级</h2>
        <InfoTooltip label="字体预览说明" content={hasExtractedFontStack
          ? "样例使用软件字体展示字号层级。站点字体栈和字重以提取值为准，实际效果取决于设备上可用的字体。"
          : "未识别站点字体，样例使用软件默认字体。"} />
      </div>
      <div className="si-design-font-families">
        <span>标题：<code>{fonts?.heading ?? "未识别"}</code></span>
        <span>正文：<code>{fonts?.body ?? "未识别"}</code></span>
        <span>等宽：<code>{fonts?.mono ?? "未识别"}</code></span>
      </div>
      {hasScale ? <div className="si-design-type-list">
        {typographyItems.map(({ key, label, sample }) => {
          const style = scale[key];
          const fontFamily = key === "body" || key === "small" || key === "caption" ? fonts?.body : fonts?.heading;
          return <article className="si-design-type-row" key={key}>
            <span className="si-design-type-name">{label}</span>
            {style ? <>
              <span className="si-design-type-sample" title={sample} style={{
                fontFamily: "var(--font-sans)",
                fontSize: `max(var(--fs-micro), ${style.size})`,
                fontWeight: Number(style.weight) >= 600 ? 600 : 400,
                lineHeight: style.line_height,
                letterSpacing: style.letter_spacing,
              }} data-font-stack={fontFamily || "software-default"}>{sample}</span>
              <span className="si-design-type-metrics">
                {style.size} · 字重 {style.weight} · 行高 {style.line_height} · 字距 {displayValue(style.letter_spacing)}
              </span>
            </> : <span className="si-design-type-missing">未识别此层级</span>}
          </article>;
        })}
      </div> : <EmptyState title="暂无字号层级">提取结果尚未提供 h1–h6、正文、小字或说明字号。</EmptyState>}
    </section>
  );
}

function ButtonsCard({ tokens }: { tokens: DesignTokens | null }) {
  const buttons = tokens?.buttons;
  return (
    <section className="si-design-card si-design-buttons">
      <h2>按钮规范</h2>
      {buttons ? <div className="si-design-button-list">
        {buttonVariants.map(({ key, label, sample }) => {
          const button = buttons[key];
          if (!button) return <article className="si-design-button-variant" key={key}>
            <div className="si-design-button-heading"><h3>{label}</h3><span className="si-design-button-missing">未识别此按钮变体</span></div>
          </article>;
          const hasVisualStyle = [button.background, button.text_color, button.border]
            .some((value) => typeof value === "string" && value.trim().length > 0);
          const previewStyle: CSSProperties = {
            backgroundColor: button.background ?? undefined,
            color: button.text_color ?? undefined,
            border: button.border ?? undefined,
            borderRadius: button.border_radius ?? undefined,
            padding: button.padding ?? undefined,
            fontSize: button.font_size ? `max(var(--fs-micro), ${button.font_size})` : undefined,
            fontWeight: Number(button.font_weight) >= 600 ? 600 : 400,
          };
          const properties: [string, string | number | null | undefined][] = [
            ["背景", button.background], ["文字", button.text_color], ["边框", button.border],
            ["圆角", button.border_radius], ["内边距", button.padding], ["字号", button.font_size],
            ["字重", button.font_weight], ["悬停背景", button.hover_background],
          ];
          return <article className="si-design-button-variant" key={key}>
            <div className="si-design-button-heading">
              <h3>{label}</h3>
              {hasVisualStyle
                ? <span className="si-design-button-sample" style={previewStyle}>{sample}</span>
                : <span className="si-design-button-missing">未识别此按钮变体</span>}
            </div>
            <dl className="si-design-button-properties">
              {properties.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{displayValue(value)}</dd></div>)}
            </dl>
          </article>;
        })}
      </div> : <EmptyState title="暂无按钮规范">提取结果尚未提供按钮样式。</EmptyState>}
    </section>
  );
}

function EmailSafeCard({ tokens, onCopy, copied }: { tokens: DesignTokens | null; onCopy: (value: string) => void; copied: string }) {
  if (!tokens) return null;
  const hasUsableEmailStyle = Boolean(
    tokens.email_safe?.font_stack
    || tokens.typography.font_families.body
    || tokens.email_safe?.button_color
    || tokens.buttons?.primary?.background
    || tokens.color.primary,
  );
  if (!hasUsableEmailStyle) return null;

  const fontStack = tokens.email_safe?.font_stack ?? tokens.typography.font_families.body ?? "Arial, Helvetica, sans-serif";
  const rawBtnBg = tokens.email_safe?.button_color ?? tokens.buttons?.primary?.background ?? tokens.color.primary ?? "#222222";
  const rawBtnText = tokens.buttons?.primary?.text_color ?? "#ffffff";
  const btnBg = parseDesignColor(rawBtnBg)?.hex ?? rawBtnBg;
  const btnText = parseDesignColor(rawBtnText)?.hex ?? rawBtnText;
  const btnRadius = tokens.buttons?.primary?.border_radius ?? tokens.radius[0] ?? "4px";
  const btnPadding = tokens.buttons?.primary?.padding ?? "12px 24px";
  const ctaInlineCss = `background-color: ${btnBg}; color: ${btnText}; border-radius: ${btnRadius}; padding: ${btnPadding}; text-decoration: none; display: inline-block; font-weight: 600;`;

  return (
    <section className="si-design-card si-design-email-safe">
      <h2>邮件安全样式速查</h2>
      <div className="si-design-snippet-list">
        <div className="si-design-snippet-row">
          <div className="si-design-snippet-main">
            <span className="si-design-snippet-label">邮件字体栈</span>
            <code className="si-design-snippet-code">{fontStack}</code>
          </div>
          <Button variant="ghost" size="small" className="si-design-copy-color" onClick={() => onCopy(fontStack)}>
            {copied === fontStack ? "已复制字体栈" : "复制字体栈"}<Copy size={12} aria-hidden="true" />
          </Button>
        </div>
        <div className="si-design-snippet-row">
          <div className="si-design-snippet-main">
            <span className="si-design-snippet-label">主 CTA 按钮内联 CSS</span>
            <code className="si-design-snippet-code">{ctaInlineCss}</code>
          </div>
          <Button variant="ghost" size="small" className="si-design-copy-color" onClick={() => onCopy(ctaInlineCss)}>
            {copied === ctaInlineCss ? "已复制内联样式" : "复制内联样式"}<Copy size={12} aria-hidden="true" />
          </Button>
        </div>
      </div>
    </section>
  );
}

function CssVariablesCard({ tokens, onCopy }: { tokens: DesignTokens | null; onCopy: (value: string) => void }) {
  const [expanded, setExpanded] = useState(false);
  const [search, setSearch] = useState("");
  const variables = Object.entries(tokens?.css_variables ?? {}).sort(([left], [right]) => left.localeCompare(right));
  const canToggle = variables.length > COLLAPSED_VARIABLE_LIMIT;
  const keyword = search.trim().toLowerCase();
  const visibleVariables = !expanded ? variables.slice(0, COLLAPSED_VARIABLE_LIMIT)
    : variables.filter(([name, value]) => name.toLowerCase().includes(keyword) || value.toLowerCase().includes(keyword));
  return (
    <section className="si-design-card si-design-css-variables">
      <div className="si-design-card-header">
        <h2>原始 CSS 变量</h2>
        <div className="si-design-card-actions">
          {canToggle && expanded && <SearchInput label="搜索 CSS 变量" placeholder="搜索变量名或色值" value={search} onSearch={setSearch} />}
          <Chip tone="neutral">{expanded ? visibleVariables.length : variables.length} 项</Chip>
          {canToggle && (
            <Button variant="ghost" size="small" onClick={() => { setSearch(""); setExpanded(!expanded); }}>
              {expanded ? "收起" : `展开全部 ${variables.length} 项`}
            </Button>
          )}
        </div>
      </div>
      {visibleVariables.length ? <dl className="si-design-variable-list">
        {visibleVariables.map(([name, value]) => <div key={name} className="si-design-variable-row">
          <dt><code>{name}</code></dt>
          <dd>{parseDesignColor(value) && <span aria-hidden="true" className="si-design-variable-swatch" style={{ backgroundColor: value }} />}<code>{value}</code></dd>
          <Button variant="ghost" size="small" onClick={() => onCopy(`${name}: ${value};`)} aria-label={`复制变量 ${name}`}><Copy size={12} aria-hidden="true" /></Button>
        </div>)}
      </dl> : variables.length ? <EmptyState title="没有匹配的 CSS 变量">请更换变量名或色值。</EmptyState> : <EmptyState title="暂无 CSS 变量">提取结果没有返回原始 CSS 变量。</EmptyState>}
    </section>
  );
}

function isWebAddress(value: string | null): value is string {
  if (!value || !/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return !url.username && !url.password;
  } catch { return false; }
}

function SourceAssetsCard({ tokens, onCopy, copied }: { tokens: DesignTokens | null; onCopy: (value: string) => void; copied: string }) {
  const toast = useToast();
  const openLink = async (url: string) => {
    try { await api.shell.openExternal(url); toast.success("已在浏览器中打开链接。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "打开链接失败。")); }
  };
  if (!tokens) return null;
  const sourcePages = tokens.source_pages ?? [];
  const logo = tokens.assets?.logo?.trim() || null;
  const favicon = tokens.assets?.favicon?.trim() || null;
  if (sourcePages.length === 0 && !logo && !favicon) return null;

  const assetItems: { label: string; value: string | null }[] = [
    { label: "Logo", value: logo },
    { label: "Favicon", value: favicon },
  ];

  return (
    <section className="si-design-card si-design-source-assets">
      <div className="si-design-card-header">
        <h2>采样页面与品牌资产</h2>
        <Chip tone="neutral">{sourcePages.length} 页</Chip>
      </div>
      <div className="si-design-asset-section">
        <h3 className="si-design-subheading">品牌资产</h3>
        <div className="si-design-snippet-list">
          {assetItems.map(({ label, value }) => (
            <div className="si-design-snippet-row" key={label}>
              {isWebAddress(value) && <img key={value} className="si-design-asset-preview" src={value} alt={`${label} 预览`}
                referrerPolicy="no-referrer" onError={(event) => { event.currentTarget.hidden = true; }} />}
              <div className="si-design-snippet-main">
                <span className="si-design-snippet-label">{label}</span>
                {value
                  ? <code className="si-design-snippet-code">{value}</code>
                  : <span className="si-design-snippet-empty">未识别</span>}
              </div>
              {isWebAddress(value) && <Button size="small" onClick={() => void openLink(value)}>打开链接</Button>}
              {value && (
                <Button
                  variant="ghost"
                  size="small"
                  className="si-design-copy-color"
                  onClick={() => onCopy(value)}
                  aria-label={`复制 ${label} 地址`}
                >
                  {copied === value ? "已复制" : "复制"}<Copy size={12} aria-hidden="true" />
                </Button>
              )}
            </div>
          ))}
        </div>
      </div>
      {sourcePages.length > 0 && (
        <div className="si-design-asset-section">
          <h3 className="si-design-subheading">采样页面 URL</h3>
          <div className="si-design-snippet-list">
            {sourcePages.map((url) => (
              <div className="si-design-snippet-row" key={url}>
                <div className="si-design-snippet-main">
                  <code className="si-design-snippet-code">{url}</code>
                </div>
                {isWebAddress(url) && <Button size="small" onClick={() => void openLink(url)}>打开页面</Button>}
                <Button
                  variant="ghost"
                  size="small"
                  className="si-design-copy-color"
                  onClick={() => onCopy(url)}
                  aria-label={`复制采样页面 ${url}`}
                >
                  {copied === url ? "已复制" : "复制 URL"}<Copy size={12} aria-hidden="true" />
                </Button>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function ScreenshotsCard({ screenshots, onOpen }: { screenshots: { name: string; path: string }[]; onOpen: (path: string) => void }) {
  return (
    <section className="si-design-card si-design-screenshots">
      <h2>页面截图 · {screenshots.length}</h2>
      {screenshots.length ? <div className="si-design-screenshot-grid">
        {screenshots.map((screen) => {
          const label = describeScreenshotName(screen.name);
          const hasDistinctSubtitle = label !== screen.name;
          return (
            <article className="si-design-screenshot-item" key={screen.path} onClick={() => onOpen(screen.path)}>
              <div className="si-design-screenshot-info">
                <strong className="si-design-screenshot-title" title={label}>{label}</strong>
                {hasDistinctSubtitle && <span className="si-design-screenshot-name" title={screen.name}>{screen.name}</span>}
              </div>
              <Button
                variant="secondary"
                size="small"
                onClick={(event) => {
                  event.stopPropagation();
                  onOpen(screen.path);
                }}
                title={`打开 ${screen.path}`}
                aria-label={`打开截图 ${label}`}
              >
                打开原图
              </Button>
            </article>
          );
        })}
      </div> : <EmptyState title="暂无页面截图">提取完成后会显示网站截图。</EmptyState>}
    </section>
  );
}

export function DesignPage() {
  const { id = "demo" } = useParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [copiedColor, setCopiedColor] = useState("");
  const [activeTab, setActiveTab] = useState<DesignTab>("colors-vars");
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [runMessage, setRunMessage] = useState("");
  const projectQuery = useQuery({ queryKey: projectQueryKeys.detail(id), queryFn: () => api.projects.get(id) });
  const designQuery = useQuery({ queryKey: ["design", id], queryFn: () => api.design.get(id) });
  const project = projectQuery.data?.summary;
  const tokens = designQuery.data?.tokens ?? null;
  const screenshots = useMemo(() => designQuery.data?.screenshots ?? [], [designQuery.data?.screenshots]);
  const unextracted = !tokens && screenshots.length === 0;
  const extracting = Boolean(activeRunId || runMessage);
  const artifactPaths = designQuery.data?.artifact_paths;
  const safeArtifactPaths: Record<DesignArtifact, string | null> = {
    tokens: safeDesignArtifactPath(artifactPaths?.tokens),
    brand: safeDesignArtifactPath(artifactPaths?.brand),
  };
  const missingArtifactLabels = (Object.entries({ tokens: "tokens.json", brand: "brand.md" }) as [DesignArtifact, string][])
    .filter(([key]) => !safeArtifactPaths[key])
    .map(([, label]) => label);

  useEffect(() => {
    if (!activeRunId) return;
    const unsubscribeProgress = api.jobs.onProgress((progress) => {
      if (progress.runId === activeRunId) setRunMessage(progress.message);
    });
    const unsubscribeFinished = api.jobs.onFinished((result) => {
      if (result.runId !== activeRunId) return;
      setActiveRunId(null);
      setRunMessage("");
      if (result.status === "ok") toast.success("设计规范提取已完成。");
      else toast.error(result.summary);
      void queryClient.invalidateQueries({ queryKey: ["design", id] });
    });
    return () => { unsubscribeProgress(); unsubscribeFinished(); };
  }, [activeRunId, id, queryClient, toast]);

  const copyTokens = async () => {
    if (!tokens) return;
    try {
      await api.shell.copyText(JSON.stringify(tokens, null, 2));
      toast.success("Token JSON 已复制，可交给 agent 使用。");
    } catch (cause) { toast.error(apiErrorMessage(cause, "复制 Token JSON 失败。")); }
  };
  const copyInstruction = async () => {
    if (!project) return;
    const instruction = [
      `请在项目目录「${project.path}」中读取 README.md 和品牌设计规范。`,
      `设计 Token 文件：${safeArtifactPaths.tokens ?? "请按项目索引定位 tokens.json"}`,
      `品牌规范文件：${safeArtifactPaths.brand ?? "请按项目索引定位 brand.md"}`,
      "请根据本次需求制作页面或 EDM 邮件，沿用站点颜色、字体层级和按钮风格。邮件优先使用邮件安全样式。缺失的设计信息请标明，保留原始规范文件。",
    ].join("\n");
    try { await api.shell.copyText(instruction); toast.success("品牌设计指令已复制。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "复制品牌设计指令失败。")); }
  };
  const refresh = async () => {
    if (!project || extracting) return;
    try {
      setRunMessage("正在启动设计规范提取…");
      const run = await api.jobs.run({ projectPath: project.path, job: "design" });
      setActiveRunId(run.runId);
      toast.info("设计规范提取已启动。");
    } catch (cause) { setRunMessage(""); toast.error(apiErrorMessage(cause, "启动设计规范提取失败。")); }
  };
  const copyColor = async (value: string) => {
    try { await api.shell.copyText(value); setCopiedColor(value); toast.success(`${value} 已复制。`); }
    catch (cause) { toast.error(apiErrorMessage(cause, "复制色值失败。")); }
  };
  const openScreenshot = async (path: string) => {
    try { await api.shell.openPath(path); toast.success("已打开页面截图。"); }
    catch (cause) { toast.error(apiErrorMessage(cause, "打开截图失败。")); }
  };
  const openDesignArtifact = async (artifact: DesignArtifact) => {
    const relativePath = safeArtifactPaths[artifact];
    if (!project || !relativePath) return;
    try {
      await api.shell.openPath(projectArtifactPath(project.path, relativePath));
      toast.success(`已打开 ${artifact === "tokens" ? "tokens.json" : "brand.md"}。`);
    } catch (cause) { toast.error(apiErrorMessage(cause, `打开 ${artifact === "tokens" ? "tokens.json" : "brand.md"} 失败。`)); }
  };

  if (projectQuery.isLoading) return <div className="si-page-loading" role="status">正在加载项目信息…</div>;
  if (projectQuery.isError || !project) return <ApiErrorNotice page label="项目设计规范页面加载失败。" error={projectQuery.error} onRetry={() => void projectQuery.refetch()} />;

  return (
    <PageFrame kind="project" header={<ProjectHeader project={project} activeTab="design" hasTabPanel actions={
          <>
            <Button variant="secondary" disabled={!tokens} onClick={() => void copyTokens()}>复制 Token（JSON）</Button>
            <Button variant="primary" disabled={extracting} onClick={() => void refresh()}>{extracting ? "提取中…" : "重新抓取设计规范"}</Button>
          </>
        } instructions={[{
          label: "应用品牌设计规范",
          description: "生成提示词，交由 Agent 读取项目设计 Token 与品牌规范制作视觉一致的页面或邮件。",
          onSelect: () => void copyInstruction(),
          disabled: !tokens,
        }]} overflow={[
          ...(safeArtifactPaths.tokens ? [{ label: "打开 tokens.json", onSelect: () => void openDesignArtifact("tokens") }] : []),
          ...(safeArtifactPaths.brand ? [{ label: "打开 brand.md", onSelect: () => void openDesignArtifact("brand") }] : []),
        ]} />}>
    <div className="si-page si-design-page">
      <ProjectTabPanel projectId={project.id} tab="design">
        {!unextracted && <div className="si-design-toolbar">
          <Segmented value={activeTab} options={designTabs} onChange={setActiveTab} ariaLabel="设计规范分类" />
          {tokens && <p className="si-design-data-date">提取于 {formatDateTime(tokens.extracted_at)} · 来源页面 {tokens.source_pages.length} 个</p>}
        </div>}
        {runMessage && <Notice tone="info" title={activeRunId ? "设计规范提取进行中" : "正在启动设计规范提取"}>{runMessage}</Notice>}
        {tokens && missingArtifactLabels.length > 0 && <Notice tone="warn" title="部分设计文件无法打开">
          暂时无法打开 {missingArtifactLabels.join("、")}，请重新抓取设计规范后重试。
        </Notice>}
        {designQuery.isLoading ? <div className="si-page-loading" role="status">正在加载设计规范…</div>
          : designQuery.isError ? <ApiErrorNotice label="设计规范加载失败。" error={designQuery.error} onRetry={() => void designQuery.refetch()} />
            : unextracted ? <EmptyState title="尚未提取站点设计规范" action={
              <Button variant="primary" disabled={extracting} onClick={() => void refresh()}>{extracting ? "提取中…" : "立即提取设计规范"}</Button>
            }>自动采集站点主辅色、字体层级、按钮样式与页面截图，供页面设计与 EDM 邮件出稿复用。</EmptyState>
            : <div className="si-design-panel">
              {activeTab === "colors-vars" && <>
                <ColorRolesCard tokens={tokens} onCopy={(value) => void copyColor(value)} copied={copiedColor} />
                <PaletteCard tokens={tokens} onCopy={(value) => void copyColor(value)} copied={copiedColor} />
                <CssVariablesCard tokens={tokens} onCopy={(value) => void copyColor(value)} />
              </>}
              {activeTab === "type-buttons" && <>
                <TypographyCard tokens={tokens} />
                <ButtonsCard tokens={tokens} />
                <EmailSafeCard tokens={tokens} onCopy={(value) => void copyColor(value)} copied={copiedColor} />
              </>}
              {activeTab === "screenshots" && <>
                <SourceAssetsCard tokens={tokens} onCopy={(value) => void copyColor(value)} copied={copiedColor} />
                <ScreenshotsCard screenshots={screenshots} onOpen={(path) => void openScreenshot(path)} />
              </>}
            </div>}
      </ProjectTabPanel>
    </div>
    </PageFrame>
  );
}

import "./design/page.css";
