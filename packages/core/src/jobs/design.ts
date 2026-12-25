import { cp, mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import {
  pathsFor,
  type DesignButtonVariant,
  type DesignButtons,
  type DesignColorRole,
  type DesignColorRoles,
  type DesignColorRoleValue,
  type DesignTokens,
  type ProductView,
  type SiteConfig,
} from "@siteindex/shared";
import { atomicWrite } from "../io/atomic-write";
import { compareKeys } from "../io/compare";
import { backupJobOutputs } from "../io/job-backup";
import { readJsonl, type JsonRecord } from "../io/jsonl";
import { resolveProjectLayoutOrLegacy } from "../io/project-layout";
import type { BrowserLauncher, BrowserSession } from "../browser/automation";
import {
  THIRD_PARTY_CSS_VAR_RE,
  cleanFontFamilyStack,
  isWithinSite,
  normalizeColorRgbKey,
  normalizeComparableUrl,
  responseStatusCode,
  type DesignTarget,
  type PageDesign,
} from "./design-helpers";
import { inspectPage } from "./design-inspect";

const COLOR_ROLES: DesignColorRole[] = ["primary", "secondary", "text", "text_muted", "background", "surface", "border", "sale", "link"];
const BUTTON_VARIANTS: DesignButtonVariant[] = ["primary", "secondary", "outline"];

function chooseRole(
  samples: PageDesign[],
  role: DesignColorRole,
  excludedRgbKeys?: ReadonlySet<string>,
): DesignColorRoleValue | null {
  const candidates = samples.flatMap((sample) => sample.roles?.[role] ? [sample.roles[role]!] : [])
    .filter((candidate) => {
      if (!excludedRgbKeys || excludedRgbKeys.size === 0) return true;
      const rgbKey = normalizeColorRgbKey(candidate.value);
      return !rgbKey || !excludedRgbKeys.has(rgbKey);
    });
  return [...candidates].sort((left, right) => right.confidence - left.confidence
    || compareKeys(left.source, right.source) || compareKeys(left.value, right.value))[0] ?? null;
}

function wordpressRole(samples: PageDesign[], role: DesignColorRole): DesignColorRoleValue | null {
  const suffix = role === "text" ? "contrast" : role === "background" ? "base" : role === "primary" ? "primary" : null;
  if (!suffix) return null;
  const source = `--wp--preset--color--${suffix}`;
  const value = samples.map((sample) => sample.variables[source]).find((candidate) =>
    typeof candidate === "string" && /^(?:#[0-9a-f]{3,8}|(?:rgb|rgba|hsl|hsla)\([^)]*\))$/iu.test(candidate.trim()));
  return value ? { value, source, confidence: 0.95 } : null;
}

function chooseFrequency(samples: PageDesign[], key: "spacing" | "radius" | "shadow"): string[] {
  const counts = new Map<string, number>();
  for (const sample of samples) {
    for (const { value, count } of sample[key]) counts.set(value, (counts.get(value) ?? 0) + count);
  }
  return [...counts].sort((left, right) => right[1] - left[1] || compareKeys(left[0], right[0]))
    .slice(0, 6).map(([value]) => value);
}

export interface DesignJobOptions {
  projectPath: string;
  config: SiteConfig;
  executablePath: string;
  launchBrowser: BrowserLauncher;
  extractedAt?: string;
}

function siteError(code: "BROWSER_UNAVAILABLE" | "FEED_FETCH_FAILED", message: string, detail?: string) {
  return { code, message, ...(detail ? { detail } : {}) };
}

async function readCategories(projectPath: string, relativePath: string): Promise<{ url?: string }[]> {
  try {
    const data: unknown = JSON.parse(await readFile(path.join(projectPath, relativePath), "utf8"));
    return Array.isArray(data) ? data.filter((row): row is { url?: string } => typeof row === "object" && row !== null) : [];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

async function readRows<T extends JsonRecord>(projectPath: string, relativePath: string): Promise<T[]> {
  try {
    return await readJsonl(path.join(projectPath, relativePath)) as T[];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

interface InitialDesignTargets {
  homeUrl: string;
  categoryUrl?: string;
  productUrl?: string;
}

async function designTargets(projectPath: string, config: SiteConfig): Promise<InitialDesignTargets> {
  const baseUrl = config.base_url;
  if (typeof baseUrl !== "string" || !isWithinSite(baseUrl, baseUrl)) {
    throw siteError("FEED_FETCH_FAILED", "site.json 中没有可用于设计采集的 base_url。");
  }
  const paths = pathsFor(await resolveProjectLayoutOrLegacy(projectPath));
  const pages = await readRows<{ url?: string; page_type?: string }>(projectPath, paths.seoPages);
  const products = await readRows<ProductView & JsonRecord>(projectPath, paths.productsView);
  const skus = products.length === 0 ? await readRows<{ url?: string } & JsonRecord>(projectPath, paths.skus) : [];
  const categories = await readCategories(projectPath, paths.categories);
  const categoryUrl = categories.find((row) => typeof row.url === "string" && isWithinSite(row.url, baseUrl))?.url
    ?? pages.find((row) => (row.page_type === "collection" || row.page_type === "category")
      && typeof row.url === "string" && isWithinSite(row.url, baseUrl))?.url;
  const productUrl = products.find((row) => typeof row.url === "string" && isWithinSite(row.url, baseUrl))?.url
    ?? skus.find((row) => typeof row.url === "string" && isWithinSite(row.url, baseUrl))?.url
    ?? pages.find((row) => row.page_type === "product" && typeof row.url === "string" && isWithinSite(row.url, baseUrl))?.url;
  return { homeUrl: baseUrl, categoryUrl, productUrl };
}

function makeTokens(samples: PageDesign[], targets: DesignTarget[], extractedAt: string): DesignTokens {
  const counts = new Map<string, number>();
  const variables: Record<string, string> = {};
  const scale: DesignTokens["typography"]["scale"] = {};
  const components: DesignTokens["components"] = {};
  const buttons: DesignButtons = { primary: null, secondary: null, outline: null };
  const bestButtonPriority: Record<DesignButtonVariant, number> = { primary: -1, secondary: -1, outline: -1 };

  for (const sample of samples) {
    for (const [varName, varValue] of Object.entries(sample.variables)) {
      if (!THIRD_PARTY_CSS_VAR_RE.test(varName)) {
        variables[varName] = varValue;
      }
    }
    for (const color of sample.colors) counts.set(color.value, (counts.get(color.value) ?? 0) + color.count);
    for (const [key, value] of Object.entries(sample.scale)) {
      if (value && !scale[key]) scale[key] = value;
    }
    Object.assign(components, sample.components);
    for (const variant of BUTTON_VARIANTS) {
      const candidate = sample.buttons?.[variant] ?? null;
      if (!candidate) continue;
      const priority = sample.buttonPriorities?.[variant] ?? 100;
      if (!buttons[variant] || priority > bestButtonPriority[variant]) {
        buttons[variant] = candidate;
        bestButtonPriority[variant] = priority;
      }
    }
  }
  if (scale.h1 && scale.body) {
    const bodyPx = Number.parseFloat(scale.body.size);
    if (Number.isFinite(bodyPx)) {
      for (const sample of samples) {
        const currentH1Px = Number.parseFloat(scale.h1.size);
        if (!Number.isFinite(currentH1Px) || currentH1Px > bodyPx) break;
        const candidateH1 = sample.scale.h1;
        const candidatePx = candidateH1 ? Number.parseFloat(candidateH1.size) : Number.NaN;
        if (candidateH1 && Number.isFinite(candidatePx) && candidatePx > currentH1Px) {
          scale.h1 = candidateH1;
        }
      }
    }
  }
  if (buttons.primary && components.button && samples.some((sample) => sample.buttonPriorities?.primary !== undefined)) {
    components.button = {
      ...(buttons.primary.text_color ? { color: buttons.primary.text_color } : {}),
      ...(buttons.primary.background ? { background: buttons.primary.background } : {}),
      ...(buttons.primary.border_radius ? { radius: buttons.primary.border_radius } : {}),
      ...(buttons.primary.padding ? { padding: buttons.primary.padding } : {}),
    };
  }
  const palette = [...counts].map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || compareKeys(a.value, b.value)).slice(0, 12);
  const resolvedPrimary = chooseRole(samples, "primary") ?? wordpressRole(samples, "primary");
  const resolvedText = chooseRole(samples, "text") ?? wordpressRole(samples, "text");
  const resolvedBackground = chooseRole(samples, "background") ?? wordpressRole(samples, "background");
  const secondaryExcludedKeys = new Set(
    [resolvedPrimary?.value, resolvedText?.value, resolvedBackground?.value]
      .map((val) => normalizeColorRgbKey(val))
      .filter((key): key is string => Boolean(key)),
  );
  const colorRoles = Object.fromEntries(COLOR_ROLES.map((role) => {
    if (role === "primary") return [role, resolvedPrimary];
    if (role === "text") return [role, resolvedText];
    if (role === "background") return [role, resolvedBackground];
    if (role === "secondary") return [role, chooseRole(samples, "secondary", secondaryExcludedKeys) ?? wordpressRole(samples, "secondary")];
    return [role, chooseRole(samples, role) ?? wordpressRole(samples, role)];
  })) as DesignColorRoles;
  const roleColor = (role: DesignColorRole) => colorRoles[role]?.value ?? null;
  const primary = roleColor("primary");
  const secondary = roleColor("secondary");
  const logo = samples.find((sample) => sample.logo)?.logo ?? null;
  const favicon = samples.find((sample) => sample.favicon)?.favicon ?? null;
  const fontValue = (key: "heading" | "body" | "mono") =>
    samples.map((sample) => cleanFontFamilyStack(sample.fonts?.[key])).find((value): value is string => Boolean(value));
  const fontFamilies: DesignTokens["typography"]["font_families"] = {};
  const headingFont = fontValue("heading");
  const bodyFont = fontValue("body");
  const monoFont = fontValue("mono");
  if (headingFont) fontFamilies.heading = headingFont;
  if (bodyFont) fontFamilies.body = bodyFont;
  if (monoFont) fontFamilies.mono = monoFont;
  return {
    extracted_at: extractedAt,
    source_pages: [...new Set(targets.map(({ url }) => url))].sort(compareKeys),
    css_variables: Object.fromEntries(Object.entries(variables).sort(([left], [right]) => compareKeys(left, right))),
    color: {
      primary,
      secondary,
      text: roleColor("text"),
      text_muted: roleColor("text_muted"),
      background: roleColor("background"),
      surface: roleColor("surface"),
      border: roleColor("border"),
      sale: roleColor("sale"),
      palette,
      roles: colorRoles,
    },
    typography: {
      font_families: fontFamilies,
      scale,
    },
    spacing: chooseFrequency(samples, "spacing"),
    radius: chooseFrequency(samples, "radius"),
    shadow: chooseFrequency(samples, "shadow"),
    components,
    assets: { logo, favicon },
    email_safe: { font_stack: bodyFont, button_color: buttons.primary?.background ?? primary ?? undefined },
    buttons,
  };
}

function brandMarkdown(name: string, tokens: DesignTokens, config?: SiteConfig, screenshotsRelativeDir?: string): string {
  const roleLabels: Record<DesignColorRole, string> = {
    primary: "主色", secondary: "次色", text: "正文文字", text_muted: "弱化文字", background: "页面背景",
    surface: "表面", border: "边框", sale: "促销", link: "链接",
  };
  const roleRows = COLOR_ROLES.map((role) => {
    const value = tokens.color.roles?.[role];
    return `| ${roleLabels[role]} | ${value?.value ?? "未识别"} | ${value?.source ?? "—"} | ${value ? `${Math.round(value.confidence * 100)}%` : "—"} |`;
  });
  const scaleRows = Object.entries(tokens.typography.scale).sort(([left], [right]) => compareKeys(left, right))
    .map(([key, value]) => `| ${key} | ${value.size} | ${value.weight} | ${value.line_height} | ${value.letter_spacing ?? "—"} |`);
  const buttonRows = BUTTON_VARIANTS.map((variant) => {
    const button = tokens.buttons?.[variant];
    return `| ${variant} | ${button?.background ?? "—"} | ${button?.text_color ?? "—"} | ${button?.border ?? "—"} | ${button?.border_radius ?? "—"} | ${button?.padding ?? "—"} | ${button?.font_size ?? "—"} | ${button?.font_weight ?? "—"} | ${button?.hover_background ?? "—"} |`;
  });
  const fonts = tokens.typography.font_families;
  const list = (values: string[]) => values.length ? values.map((value) => `\`${value}\``).join("、") : "未识别";
  const brand = config?.brand;
  const brandLines: string[] = [];
  if (brand?.tagline) brandLines.push(`- 品牌标语：${brand.tagline}`);
  if (brand?.audience) brandLines.push(`- 目标受众：${brand.audience}`);
  if (brand?.voice) brandLines.push(`- 文案调性：${brand.voice}`);
  if (brand?.usp?.length) brandLines.push(`- 核心卖点（USP）：${brand.usp.join(" · ")}`);

  const emailFont = tokens.email_safe?.font_stack ?? fonts.body ?? "Arial, Helvetica, sans-serif";
  const emailBtnBg = tokens.email_safe?.button_color ?? tokens.buttons?.primary?.background ?? tokens.color.primary ?? "#222222";
  const emailBtnText = tokens.buttons?.primary?.text_color ?? "#ffffff";
  const emailBtnRadius = tokens.buttons?.primary?.border_radius ?? tokens.radius[0] ?? "4px";
  const emailBtnPadding = tokens.buttons?.primary?.padding ?? "12px 24px";
  const emailText = tokens.color.text ?? "#222222";
  const emailBg = tokens.color.background ?? "#ffffff";
  const emailSale = tokens.color.sale ?? "#c0392b";

  return [
    `# ${name} 品牌视觉规范`,
    "",
    `提取时间：${tokens.extracted_at}`,
    `采样页面：${tokens.source_pages.length} 个`,
    ...(brandLines.length ? ["", "## 品牌定位与调性", ...brandLines] : []),
    "",
    "## 色彩角色",
    "| 角色 | 颜色 | 来源 | 置信度 |",
    "|---|---|---|---:|",
    ...roleRows,
    "",
    "## 字体与字号层级",
    `- 标题字体：${fonts.heading ?? "未识别"}`,
    `- 正文字体：${fonts.body ?? "未识别"}`,
    `- 等宽字体：${fonts.mono ?? "未识别"}`,
    "",
    "| 层级 | 字号 | 字重 | 行高 | 字间距 |",
    "|---|---:|---:|---:|---:|",
    ...(scaleRows.length ? scaleRows : ["| 暂无 | — | — | — | — |"]),
    "",
    "## 按钮规范",
    "| 类型 | 背景 | 文字 | 边框 | 圆角 | 内边距 | 字号 | 字重 | 悬停背景 |",
    "|---|---|---|---|---|---|---:|---:|---|",
    ...buttonRows,
    "",
    "## 高频设计值",
    `- 间距：${list(tokens.spacing)}`,
    `- 圆角：${list(tokens.radius)}`,
    `- 阴影：${list(tokens.shadow)}`,
    "",
    "## EDM 邮件安全内联样式速查",
    `- 邮件安全字体栈：\`${emailFont}\``,
    `- 页面底色 / 正文字色：\`${emailBg}\` / \`${emailText}\``,
    `- 促销价高亮色：\`${emailSale}\``,
    `- 主 CTA 按钮内联 CSS：\`background-color: ${emailBtnBg}; color: ${emailBtnText}; border-radius: ${emailBtnRadius}; padding: ${emailBtnPadding}; text-decoration: none; display: inline-block; font-weight: 600;\``,
    "",
    "## 视觉资产与参考截图",
    `- Logo：${tokens.assets.logo ?? "未识别"}`,
    `- Favicon：${tokens.assets.favicon ?? "未识别"}`,
    ...(screenshotsRelativeDir ? [`- 页面截图目录：\`${screenshotsRelativeDir}/\`（含 home/category/product 的 1440px 与 390px 截图）`] : []),
    "",
    "## 设计提示",
    "以下数据由首页、分类页和产品页的浏览器样式采样生成，可在设计系统页人工校正。",
    "",
  ].join("\n");
}

export async function runDesign(options: DesignJobOptions): Promise<{ targets: number; screenshots: number; tokens: DesignTokens }> {
  const initial = await designTargets(options.projectPath, options.config);
  const baseUrl = initial.homeUrl;
  const paths = pathsFor(await resolveProjectLayoutOrLegacy(options.projectPath));
  if (!options.executablePath.trim()) throw siteError("BROWSER_UNAVAILABLE", "请由调用方提供 Chrome 或 Edge 的 executablePath。");
  const designDir = path.dirname(path.join(options.projectPath, paths.designTokens));
  await mkdir(path.dirname(designDir), { recursive: true });
  const batchDir = await mkdtemp(`${designDir}.batch-`);
  const stagedDir = path.join(batchDir, "next");
  const previousDir = path.join(batchDir, "previous");
  try {
    // Preserve unrelated design files, but rebuild screenshots as one complete set.
    await cp(designDir, stagedDir, { recursive: true }).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
    });
    const screenshotsDir = path.join(stagedDir, path.basename(paths.designScreenshots));
    await rm(screenshotsDir, { recursive: true, force: true });
    await mkdir(screenshotsDir, { recursive: true });
    let browser: BrowserSession;
    try {
      browser = await options.launchBrowser(options.executablePath, { headless: true });
    } catch (error) {
      if (typeof error === "object" && error !== null && "code" in error && error.code === "BROWSER_UNAVAILABLE") throw error;
      throw siteError("BROWSER_UNAVAILABLE", "无法启动调用方提供的浏览器。", error instanceof Error ? error.message : String(error));
    }

    const samples: PageDesign[] = [];
    const sampledTargets: DesignTarget[] = [];
    const visitedComparable = new Set<string>();
    const categoryCandidates: string[] = initial.categoryUrl ? [initial.categoryUrl] : [];
    const productCandidates: string[] = initial.productUrl ? [initial.productUrl] : [];
    let screenshotCount = 0;

    const appendDiscovered = (queue: string[], discovered: string[] | undefined, deprioritizeGiftCards = false) => {
      if (!Array.isArray(discovered)) return;
      const existing = new Set(queue.map(normalizeComparableUrl));
      for (const candidate of discovered) {
        if (typeof candidate !== "string" || !isWithinSite(candidate, baseUrl)) continue;
        const comparable = normalizeComparableUrl(candidate);
        if (visitedComparable.has(comparable) || existing.has(comparable)) continue;
        existing.add(comparable);
        queue.push(candidate);
      }
      if (deprioritizeGiftCards && queue.length > 1) {
        const pinnedFirst = initial.productUrl ? queue[0] : null;
        const rest = pinnedFirst ? queue.slice(1) : queue.slice();
        const isGift = (u: string) => /gift-?card/i.test(u);
        rest.sort((left, right) => Number(isGift(left)) - Number(isGift(right)));
        queue.splice(0, queue.length, ...(pinnedFirst ? [pinnedFirst, ...rest] : rest));
      }
    };

    const sampleSingleCandidate = async (kind: DesignTarget["kind"], url: string): Promise<PageDesign> => {
      const page = await browser.newPage();
      try {
        await page.setViewportSize({ width: 1440, height: 1000 });
        let response: unknown;
        try {
          response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 45_000 });
        } catch (error) {
          throw siteError(
            "FEED_FETCH_FAILED",
            `无法打开${kind === "home" ? "首页" : kind === "category" ? "分类页" : "产品页"}。`,
            error instanceof Error ? error.message : String(error),
          );
        }
        const status = responseStatusCode(response);
        if (status !== null && status >= 400) {
          throw siteError(
            "FEED_FETCH_FAILED",
            `无法打开${kind === "home" ? "首页" : kind === "category" ? "分类页" : "产品页"}。`,
            `HTTP ${status}`,
          );
        }
        const inspected = await inspectPage(page);
        if (kind !== "home" && inspected.isNotFoundPage) {
          throw siteError(
            "FEED_FETCH_FAILED",
            `无法打开${kind === "category" ? "分类页" : "产品页"}。`,
            "目标页面返回 404 错误内容",
          );
        }
        await page.screenshot({ path: path.join(screenshotsDir, `${kind}-1440.png`), fullPage: true });
        screenshotCount += 1;
        await page.setViewportSize({ width: 390, height: 844 });
        await page.screenshot({ path: path.join(screenshotsDir, `${kind}-390.png`), fullPage: true });
        screenshotCount += 1;
        return inspected;
      } finally {
        await page.close();
      }
    };

    try {
      // 1. 首页采样（失败保持抛出 FEED_FETCH_FAILED）
      visitedComparable.add(normalizeComparableUrl(initial.homeUrl));
      const homeSample = await sampleSingleCandidate("home", initial.homeUrl);
      samples.push(homeSample);
      sampledTargets.push({ kind: "home", url: initial.homeUrl });
      appendDiscovered(categoryCandidates, homeSample.discoveredLinks?.categories);
      appendDiscovered(productCandidates, homeSample.discoveredLinks?.products, true);

      // 2. 分类页采样（支持动态发现与最多 1 个备选回退，局部失败不中断整次任务）
      let categoryAttempts = 0;
      for (const candidateUrl of categoryCandidates) {
        const comparable = normalizeComparableUrl(candidateUrl);
        if (visitedComparable.has(comparable)) continue;
        visitedComparable.add(comparable);
        categoryAttempts += 1;
        try {
          const categorySample = await sampleSingleCandidate("category", candidateUrl);
          samples.push(categorySample);
          sampledTargets.push({ kind: "category", url: candidateUrl });
          appendDiscovered(productCandidates, categorySample.discoveredLinks?.products, true);
          break;
        } catch (error) {
          if (typeof error === "object" && error !== null && "code" in error && error.code === "FEED_FETCH_FAILED") {
            if (categoryAttempts >= 2) break;
            continue;
          }
          throw error;
        }
      }

      // 3. 产品页采样（支持从首页/分类页动态发现与最多 1 个备选回退，局部失败不中断整次任务）
      let productAttempts = 0;
      for (const candidateUrl of productCandidates) {
        const comparable = normalizeComparableUrl(candidateUrl);
        if (visitedComparable.has(comparable)) continue;
        visitedComparable.add(comparable);
        productAttempts += 1;
        try {
          const productSample = await sampleSingleCandidate("product", candidateUrl);
          samples.push(productSample);
          sampledTargets.push({ kind: "product", url: candidateUrl });
          break;
        } catch (error) {
          if (typeof error === "object" && error !== null && "code" in error && error.code === "FEED_FETCH_FAILED") {
            if (productAttempts >= 2) break;
            continue;
          }
          throw error;
        }
      }
    } finally {
      await browser.close();
    }

    const tokens = makeTokens(samples, sampledTargets, options.extractedAt ?? new Date().toISOString());
    const brandName = typeof options.config.brand?.name === "string" && options.config.brand.name ? options.config.brand.name : options.config.domain;
    await backupJobOutputs(options.projectPath, "design", [paths.designTokens, paths.designBrand]);
    await atomicWrite(path.join(stagedDir, path.basename(paths.designTokens)), `${JSON.stringify(tokens, null, 2)}\n`);
    await atomicWrite(path.join(stagedDir, path.basename(paths.designBrand)), brandMarkdown(brandName, tokens, options.config, paths.designScreenshots));
    // A directory switch publishes all artifacts together; failed publication restores the previous batch.
    let previous = false;
    try {
      await rename(designDir, previousDir);
      previous = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    try {
      await rename(stagedDir, designDir);
    } catch (error) {
      if (previous) await rename(previousDir, designDir);
      throw error;
    }
    return { targets: sampledTargets.length, screenshots: screenshotCount, tokens };
  } finally {
    // Retain recovery materials if restoring the previous directory itself failed.
    if (!await stat(previousDir).then(() => true, () => false)
      || await stat(designDir).then(() => true, () => false)) {
      await rm(batchDir, { recursive: true, force: true });
    }
  }
}
