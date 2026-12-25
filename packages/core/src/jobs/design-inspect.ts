/// <reference lib="dom" />
import type {
  DesignButtonTokens,
  DesignButtonVariant,
  DesignButtons,
  DesignColorRole,
  DesignColorRoleValue,
  DesignTypographyScaleKey,
} from "@siteindex/shared";
import type { BrowserPage } from "../browser/automation";
import type { PageDesign } from "./design-helpers";

export async function inspectPage(page: BrowserPage): Promise<PageDesign> {
  return page.evaluate(async () => {
    // 1. 有界就绪等待（样式表、WebFont 与两帧布局稳定，上限 2000ms，超时继续）
    try {
      const pendingSheets = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"][href]'))
        .filter((link) => !link.sheet)
        .map((link) => new Promise<void>((resolve) => {
          const done = () => resolve();
          link.addEventListener("load", done, { once: true });
          link.addEventListener("error", done, { once: true });
        }));
      const fontsReady = document.fonts?.ready
        ? document.fonts.ready.then(() => undefined, () => undefined)
        : Promise.resolve();
      const twoFrames = () => new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);
        if (typeof requestAnimationFrame !== "function") return;
        requestAnimationFrame(() => requestAnimationFrame(() => {
          clearTimeout(timer);
          resolve();
        }));
      });
      await Promise.race([
        Promise.all([Promise.all(pendingSheets), fontsReady]),
        new Promise<void>((resolve) => setTimeout(resolve, 1950)),
      ]);
      await twoFrames();
    } catch {
      // 个别资源阻塞或异常时不中断采样
    }

    // 2. 第三方插件 CSS 变量与遮罩/无障碍节点过滤
    const thirdPartyVarRe = /^--(?:osano|cc|cookie|cmplz|cky|borlabs|onetrust|ot|didomi|usercentrics|uc|iubenda|termly|trustarc|klaviyo|yotpo|jdgm|junip|loox|stamped|okendo|smile|gorgias|tidio|zendesk|intercom|crisp|tawk|livechat|hubspot|drift|trustpilot|shopify-accelerated|shopify-pay|shop-pay|tw|toast|toastify|swiper|slick|splide|glide|flickity|fancybox|pswp|plyr|mejs|wp-admin|woocommerce-coming-soon|elementor-editor)(?:$|[-_A-Z])/u;

    const excludedDomSelector = [
      '[class*="osano" i]', '[id*="osano" i]',
      '#cc-main', '[class*="cc-window" i]', '[class*="cc-banner" i]', '[id*="cc-main" i]',
      '[id*="onetrust" i]', '[class*="onetrust" i]',
      '[class*="cookie-banner" i]', '[class*="cookie-consent" i]', '[id*="cookie-banner" i]',
      '[id*="cookie-consent" i]', '[id*="cookie-law" i]', '[class*="cookie-notice" i]',
      '[class*="cmplz" i]', '[id*="cmplz" i]',
      '[class*="cky-consent" i]', '[class*="cky-modal" i]', '[id*="cky-" i]',
      '[class*="borlabs" i]', '[id*="BorlabsCookie" i]',
      '[id*="didomi" i]', '[class*="didomi" i]',
      '[id*="usercentrics" i]', '[id*="iubenda" i]',
      '[id*="klaviyo" i]', '[class*="klaviyo" i]',
      '[class*="gorgias" i]', '[id*="tidio" i]', '[id*="intercom" i]', '[class*="crisp-client" i]',
      '.skip-link', '.skip-to-content', '[class*="skip-to-content" i]',
      '.visually-hidden', '.sr-only', '.screen-reader-text',
    ].join(", ");

    const hiddenContainerSelector = [
      "[hidden]",
      "dialog:not([open])",
      '[aria-modal="true"][aria-hidden="true"]',
      '[class*="drawer" i][aria-hidden="true"]',
      '[class*="modal" i][aria-hidden="true"]',
      '[class*="popup" i][aria-hidden="true"]',
    ].join(", ");

    const nonVisualTags = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "META", "LINK", "HEAD", "TITLE", "BR", "WBR", "DEFS"]);

    const isExcludedNode = (element: Element | null): boolean => {
      if (!element) return true;
      if (nonVisualTags.has(element.tagName)) return true;
      try {
        return Boolean(element.closest(excludedDomSelector) || element.closest(hiddenContainerSelector));
      } catch {
        return false;
      }
    };

    // 3. 读取 :root 与 body 作用域下的自定义属性
    const variables: Record<string, string> = {};
    const collectVariables = (style: CSSStyleDeclaration | null) => {
      if (!style) return;
      for (let index = 0; index < style.length; index += 1) {
        const name = style.item(index);
        if (!name.startsWith("--") || thirdPartyVarRe.test(name)) continue;
        const value = style.getPropertyValue(name).trim();
        if (value) variables[name] = value;
      }
    };
    collectVariables(getComputedStyle(document.documentElement));
    if (document.body) collectVariables(getComputedStyle(document.body));

    // 4. 颜色解析与 RGB 归一化工具
    interface ParsedRgb {
      r: number;
      g: number;
      b: number;
      a: number;
      key: string;
    }

    const disallowedColorKeywords = new Set([
      "transparent", "rgba(0, 0, 0, 0)", "rgba(0,0,0,0)",
      "currentcolor", "inherit", "initial", "unset", "revert", "revert-layer", "none",
      "highlight", "highlighttext", "canvas", "canvastext", "buttonface", "buttontext",
      "buttonborder", "linktext", "field", "fieldtext", "graytext", "activetext",
      "visitedtext", "mark", "marktext", "accentcolor", "accentcolortext",
      "selecteditem", "selecteditemtext",
    ]);

    let probeEl: HTMLSpanElement | null = null;
    const ensureProbe = (): HTMLSpanElement => {
      if (!probeEl) {
        probeEl = document.createElement("span");
        probeEl.style.display = "none";
        (document.body ?? document.documentElement).append(probeEl);
      }
      return probeEl;
    };

    const rgbCache = new Map<string, ParsedRgb | null>();
    const parseRgbFast = (raw: string): ParsedRgb | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const lower = trimmed.toLowerCase();
      if (disallowedColorKeywords.has(lower)) return null;
      const cached = rgbCache.get(lower);
      if (cached !== undefined) return cached;

      let result: ParsedRgb | null = null;
      const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})(?:\s*(?:,|\/)\s*(\d*\.?\d+%?))?\s*\)$/i.exec(lower);
      if (rgbMatch) {
        const r = Number(rgbMatch[1]);
        const g = Number(rgbMatch[2]);
        const b = Number(rgbMatch[3]);
        const alphaRaw = rgbMatch[4];
        let a = 1;
        if (alphaRaw !== undefined) {
          a = alphaRaw.endsWith("%") ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
        }
        if (r <= 255 && g <= 255 && b <= 255 && Number.isFinite(a) && a > 0.02) {
          result = { r, g, b, a: Math.min(1, a), key: `${r},${g},${b}` };
        }
        rgbCache.set(lower, result);
        return result;
      }

      const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(lower);
      if (hexMatch?.[1]) {
        const hex = hexMatch[1];
        let r = 0;
        let g = 0;
        let b = 0;
        let a = 1;
        if (hex.length === 3 || hex.length === 4) {
          r = Number.parseInt(hex[0]! + hex[0]!, 16);
          g = Number.parseInt(hex[1]! + hex[1]!, 16);
          b = Number.parseInt(hex[2]! + hex[2]!, 16);
          if (hex.length === 4) a = Number.parseInt(hex[3]! + hex[3]!, 16) / 255;
        } else {
          r = Number.parseInt(hex.slice(0, 2), 16);
          g = Number.parseInt(hex.slice(2, 4), 16);
          b = Number.parseInt(hex.slice(4, 6), 16);
          if (hex.length === 8) a = Number.parseInt(hex.slice(6, 8), 16) / 255;
        }
        if (a > 0.02) {
          result = { r, g, b, a, key: `${r},${g},${b}` };
        }
        rgbCache.set(lower, result);
        return result;
      }

      if (CSS.supports("color", trimmed)) {
        const probe = ensureProbe();
        probe.style.color = "";
        probe.style.color = trimmed;
        const computed = getComputedStyle(probe).color;
        if (computed && computed.toLowerCase() !== lower) {
          result = parseRgbFast(computed);
        }
      }
      rgbCache.set(lower, result);
      return result;
    };

    const isColor = (value: string): boolean => Boolean(parseRgbFast(value));

    const colorSemanticNameRe = /(?:^|[-_])(?:color|colour|bg|background|text|foreground|fg|btn|button|link|anchor|border|line|outline|surface|card|panel|primary|secondary|accent|brand|sale|discount|price|ink|canvas|forest|cream|sage|bordeaux|sand|mist|charcoal|gold|navy|olive|terracotta)(?:$|[-_0-9])/i;
    const nonColorDimensionNameRe = /(?:^|[-_])(?:size|width|height|radius|spacing|space|gap|padding|pad|margin|alpha|opacity|weight|index|duration|delay|speed|scale|ratio|columns|cols|rows|count|offset|blur|spread|shadow)(?:$|[-_0-9])/i;

    const resolveVariableColor = (name: string, raw: string): string | null => {
      const trimmed = raw.trim();
      if (!trimmed) return null;
      const lower = trimmed.toLowerCase();
      if (disallowedColorKeywords.has(lower) || lower.includes("var(")) return null;
      if (CSS.supports("color", trimmed)) {
        return parseRgbFast(trimmed) ? trimmed : null;
      }
      if (!colorSemanticNameRe.test(name) || nonColorDimensionNameRe.test(name)) return null;

      // 裸 RGB 通道三元组: "232 104 38", "232, 104, 38", "232 104 38 / 1.0", "232 104 38 / 0.85"
      const rgbTriplet = /^(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})(?:\s*\/\s*(\d*\.?\d+%?))?$/.exec(trimmed);
      if (rgbTriplet) {
        const r = Number.parseInt(rgbTriplet[1]!, 10);
        const g = Number.parseInt(rgbTriplet[2]!, 10);
        const b = Number.parseInt(rgbTriplet[3]!, 10);
        if (r > 255 || g > 255 || b > 255) return null;
        const alphaRaw = rgbTriplet[4];
        if (alphaRaw === undefined) return `rgb(${r}, ${g}, ${b})`;
        const alpha = alphaRaw.endsWith("%") ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
        if (!Number.isFinite(alpha) || alpha <= 0) return null;
        if (alpha >= 1) return `rgb(${r}, ${g}, ${b})`;
        return `rgba(${r}, ${g}, ${b}, ${Number(alpha.toFixed(3))})`;
      }

      // 裸 HSL 通道三元组: "222.2 47.4% 11.2%" 或带 "/ alpha"
      const hslTriplet = /^(-?\d*\.?\d+(?:deg|rad|turn)?)\s*(?:,|\s)\s*(\d*\.?\d+%)\s*(?:,|\s)\s*(\d*\.?\d+%)(?:\s*\/\s*(\d*\.?\d+%?))?$/i.exec(trimmed);
      if (hslTriplet) {
        const expr = hslTriplet[4]
          ? `hsl(${hslTriplet[1]} ${hslTriplet[2]} ${hslTriplet[3]} / ${hslTriplet[4]})`
          : `hsl(${hslTriplet[1]} ${hslTriplet[2]} ${hslTriplet[3]})`;
        if (CSS.supports("color", expr)) {
          const probe = ensureProbe();
          probe.style.color = "";
          probe.style.color = expr;
          const computed = getComputedStyle(probe).color;
          if (parseRgbFast(computed)) return computed;
        }
      }
      return null;
    };

    const relativeLuminance = (rgb: ParsedRgb): number => {
      const channel = (v: number) => {
        const s = v / 255;
        return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
    };

    const rgbDistance = (left: ParsedRgb, right: ParsedRgb): number =>
      Math.hypot(left.r - right.r, left.g - right.g, left.b - right.b);

    const rgbChroma = (rgb: ParsedRgb): number =>
      Math.max(rgb.r, rgb.g, rgb.b) - Math.min(rgb.r, rgb.g, rgb.b);

    // 5. 元素可见性检测（无布局引擎环境自动放宽尺寸限制）
    const rawElements = Array.from(document.querySelectorAll("body *"))
      .filter((el) => !isExcludedNode(el))
      .slice(0, 3200);
    const hasLayout = rawElements.some((el) => {
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    });
    const viewportWidth = window.innerWidth || 1440;

    const styleCache = new WeakMap<Element, CSSStyleDeclaration>();
    const cachedStyle = (element: Element): CSSStyleDeclaration => {
      let st = styleCache.get(element);
      if (!st) {
        st = getComputedStyle(element);
        styleCache.set(element, st);
      }
      return st;
    };

    const isVisibleElement = (element: Element | null, minWidth = 1, minHeight = 1): element is Element => {
      if (!element || isExcludedNode(element)) return false;
      const style = cachedStyle(element);
      if (style.display === "none" || style.visibility === "hidden" || Number.parseFloat(style.opacity || "1") <= 0.02) {
        return false;
      }
      if (hasLayout) {
        const rect = element.getBoundingClientRect();
        if (rect.width < minWidth || rect.height < minHeight) return false;
        if (rect.right <= 0 || rect.left >= viewportWidth) return false;
      }
      return true;
    };

    const describeElement = (element: Element): string => {
      const tag = element.tagName.toLowerCase();
      const id = element.id ? `#${element.id}` : "";
      const className = typeof element.className === "string" && element.className.trim()
        ? `.${element.className.trim().split(/\s+/).slice(0, 2).join(".")}`
        : "";
      return `${tag}${id}${className}`;
    };

    // 6. 统计页面实际渲染颜色与高频 spacing / radius / shadow（降噪）
    const colorCounts = new Map<string, number>();
    const renderedColors = new Map<string, number>();
    const renderedBgColors = new Map<string, number>();
    const spacingCounts = new Map<string, number>();
    const radiusCounts = new Map<string, number>();
    const shadowCounts = new Map<string, number>();
    const borderColorFreq = new Map<string, { count: number; source: string }>();

    const increment = (counts: Map<string, number>, value: string) => {
      counts.set(value, (counts.get(value) ?? 0) + 1);
    };

    const normalizeLength = (value: string): string => value.trim().replace(/(-?\d*\.?\d+)px/g, (_match, raw: string) => {
      const rounded = Math.round(Number(raw) * 100) / 100;
      return `${Object.is(rounded, -0) ? 0 : rounded}px`;
    }).replace(/\s+/g, " ");

    const cleanSpacingPx = (value: string): string | null => {
      const match = /^(-?\d*\.?\d+)px$/i.exec(value.trim());
      if (!match?.[1]) return null;
      const num = Number(match[1]);
      if (!Number.isFinite(num) || num <= 0 || num > 160) return null;
      const doubled = num * 2;
      if (Math.abs(doubled - Math.round(doubled)) >= 0.002) return null;
      const clean = Math.round(doubled) / 2;
      return `${clean}px`;
    };

    const splitTopLevelCommas = (raw: string): string[] => {
      const layers: string[] = [];
      let depth = 0;
      let start = 0;
      for (let idx = 0; idx < raw.length; idx += 1) {
        const ch = raw[idx];
        if (ch === "(") depth += 1;
        else if (ch === ")" && depth > 0) depth -= 1;
        else if (ch === "," && depth === 0) {
          const part = raw.slice(start, idx).trim();
          if (part) layers.push(part);
          start = idx + 1;
        }
      }
      const tail = raw.slice(start).trim();
      if (tail) layers.push(tail);
      return layers;
    };

    const isTransparentShadowLayer = (layer: string): boolean => {
      if (/\btransparent\b/i.test(layer)) return true;
      if (/rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*0(?:\.0+)?\s*\)/i.test(layer)) return true;
      if (/rgba?\([^)]*\/\s*0(?:\.0+)?%?\s*\)/i.test(layer)) return true;
      if (/#(?:0000|00000000)\b/i.test(layer)) return true;
      return false;
    };

    const cleanShadow = (raw: string): string | null => {
      const normalized = normalizeLength(raw);
      if (!normalized || normalized === "none") return null;
      const kept = splitTopLevelCommas(normalized).filter((layer) => !isTransparentShadowLayer(layer));
      return kept.length ? kept.join(", ") : null;
    };

    const sampledElements = rawElements.filter((el) => isVisibleElement(el, 1, 1));
    const elementsForStats = sampledElements.length > 0 ? sampledElements : rawElements;
    if (document.body && !isExcludedNode(document.body)) {
      const bodyBg = parseRgbFast(getComputedStyle(document.body).backgroundColor);
      if (bodyBg) increment(renderedBgColors, bodyBg.key);
    }

    for (const element of elementsForStats) {
      const style = cachedStyle(element);
      const fgRgb = parseRgbFast(style.color);
      if (fgRgb) {
        increment(colorCounts, style.color);
        increment(renderedColors, fgRgb.key);
      }
      const bgRgb = parseRgbFast(style.backgroundColor);
      if (bgRgb) {
        increment(colorCounts, style.backgroundColor);
        increment(renderedColors, bgRgb.key);
        increment(renderedBgColors, bgRgb.key);
      }
      const borderTopRgb = style.borderTopStyle !== "none" && Number.parseFloat(style.borderTopWidth) > 0
        ? parseRgbFast(style.borderTopColor)
        : null;
      if (borderTopRgb) {
        increment(colorCounts, style.borderTopColor);
        increment(renderedColors, borderTopRgb.key);
      }

      if (!element.matches('button, input, select, textarea, [role="button"], a[class*="btn" i], a[class*="button" i]')) {
        const sides: [string, string, string][] = [
          [style.borderTopWidth, style.borderTopStyle, style.borderTopColor],
          [style.borderBottomWidth, style.borderBottomStyle, style.borderBottomColor],
          [style.borderLeftWidth, style.borderLeftStyle, style.borderLeftColor],
          [style.borderRightWidth, style.borderRightStyle, style.borderRightColor],
        ];
        for (const [width, bStyle, bColor] of sides) {
          if (bStyle !== "none" && Number.parseFloat(width) > 0 && parseRgbFast(bColor)) {
            const existing = borderColorFreq.get(bColor);
            if (existing) existing.count += 1;
            else borderColorFreq.set(bColor, { count: 1, source: describeElement(element) });
            break;
          }
        }
      }

      for (const lengthVal of [
        style.marginTop, style.marginRight, style.marginBottom, style.marginLeft,
        style.paddingTop, style.paddingRight, style.paddingBottom, style.paddingLeft,
      ]) {
        const cleanPx = cleanSpacingPx(lengthVal);
        if (cleanPx) increment(spacingCounts, cleanPx);
      }

      if (style.borderRadius && style.borderRadius !== "0px" && style.borderRadius !== "0") {
        const radiusVal = normalizeLength(style.borderRadius);
        if (radiusVal && !radiusVal.startsWith("-")) increment(radiusCounts, radiusVal);
      }

      if (style.boxShadow && style.boxShadow !== "none") {
        const shadowVal = cleanShadow(style.boxShadow);
        if (shadowVal) increment(shadowCounts, shadowVal);
      }
    }

    const isColorRendered = (rgb: ParsedRgb): boolean => {
      if (renderedColors.has(rgb.key)) return true;
      for (const key of renderedColors.keys()) {
        const [r, g, b] = key.split(",").map(Number);
        if (Math.hypot(rgb.r - (r ?? 0), rgb.g - (g ?? 0), rgb.b - (b ?? 0)) < 8) return true;
      }
      return false;
    };

    // 预解析全部有效颜色变量
    interface ResolvedVar {
      name: string;
      value: string;
      rgb: ParsedRgb;
    }
    const resolvedVars: ResolvedVar[] = [];
    for (const [name, raw] of Object.entries(variables)) {
      const resolved = resolveVariableColor(name, raw);
      if (!resolved) continue;
      const rgb = parseRgbFast(resolved);
      if (rgb) resolvedVars.push({ name, value: resolved, rgb });
    }

    const pickScoredVar = (
      scorer: (entry: ResolvedVar) => { score: number; confidence?: number } | null,
    ): DesignColorRoleValue | null => {
      let best: { entry: ResolvedVar; score: number; confidence: number } | null = null;
      for (const entry of resolvedVars) {
        const evaluated = scorer(entry);
        if (!evaluated || evaluated.score <= 0) continue;
        const confidence = evaluated.confidence ?? 0.98;
        if (
          !best
          || evaluated.score > best.score
          || (evaluated.score === best.score && entry.name < best.entry.name)
        ) {
          best = { entry, score: evaluated.score, confidence };
        }
      }
      return best ? { value: best.entry.value, source: best.entry.name, confidence: best.confidence } : null;
    };

    // 7. 先确定页面级 background 与 text（供按钮与后续颜色角色对比）
    const roles: PageDesign["roles"] = {
      primary: null, secondary: null, text: null, text_muted: null, background: null,
      surface: null, border: null, sale: null, link: null,
    };

    const bgForbiddenRe = /(?:card|coll|btn|button|input|field|drawer|modal|dialog|popup|popover|tooltip|dropdown|menu|panel|overlay|backdrop|mask|hover|focus|active|disabled|error|danger|success|warning|info|alert|notice|toast|label|badge|tag|pill|chip|payment|header|topbar|announcement|promo|footer|nav|sidebar|swatch|skeleton|placeholder|thumb|scrollbar|code|pre|table|row|cell|highlight|inverse|alt|secondary|accent|brand|primary|sale|discount)/i;
    roles.background = pickScoredVar(({ name, rgb }) => {
      if (bgForbiddenRe.test(name)) return null;
      const renderBonus = renderedBgColors.has(rgb.key) ? 3 : 0;
      if (/^--(?:color-background|background-color|bg-color|page-bg|page-background|body-bg|body-background|site-bg|site-background)$/i.test(name)) {
        return { score: 100 + renderBonus };
      }
      if (/^--(?:bg-color-og|wp--preset--color--base|color-base-background-1|color-base-background|background|color-bg|theme-bg|e-global-color-background)$/i.test(name)) {
        return { score: 95 + renderBonus };
      }
      if (/^--(?:color-canvas|color-cream|showroom-cream|canvas-bg)$/i.test(name)) {
        return { score: 88 + renderBonus };
      }
      return null;
    });

    if (!roles.background) {
      const bgContainers: (Element | null)[] = [
        document.body,
        document.documentElement,
        ...Array.from(document.querySelectorAll("main, #MainContent, #maincontent, #page")).filter((el) => isVisibleElement(el, 1, 1)),
      ];
      for (const container of bgContainers) {
        if (!container) continue;
        const value = getComputedStyle(container).backgroundColor;
        if (parseRgbFast(value)) {
          roles.background = { value, source: describeElement(container), confidence: 0.92 };
          break;
        }
      }
      if (!roles.background && document.body) {
        const bodyTextRgb = parseRgbFast(getComputedStyle(document.body).color);
        if (bodyTextRgb && relativeLuminance(bodyTextRgb) < 0.5) {
          roles.background = { value: "rgb(255, 255, 255)", source: "document", confidence: 0.85 };
        }
      }
    }
    const pageBgRgb = roles.background ? parseRgbFast(roles.background.value) : null;

    const textForbiddenRe = /(?:muted|subtle|subtext|secondary|tertiary|disabled|btn|button|label|badge|tag|pill|chip|drawer|modal|dialog|tooltip|input|field|placeholder|inverse|inverted|on-primary|on-brand|on-dark|on-accent|hover|focus|active|error|danger|success|warning|info|sale|discount|price|link|anchor|header|topbar|announcement|footer|nav|menu|card-highlight|swatch|border|bg|background)/i;
    roles.text = pickScoredVar(({ name, rgb }) => {
      if (textForbiddenRe.test(name)) return null;
      if (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 40) return null;
      const renderBonus = isColorRendered(rgb) ? 3 : 0;
      if (/^--(?:color-text|text-color|body-text-color|body-color|color-body-text|text-primary|color-text-primary)$/i.test(name)) {
        return { score: 100 + renderBonus };
      }
      if (/^--(?:text-color-og|color-foreground|foreground|color-base-text|wp--preset--color--contrast|e-global-color-text)$/i.test(name)) {
        return { score: 95 + renderBonus };
      }
      if (/^--(?:color-ink|showroom-ink|ink-color)$/i.test(name)) {
        return { score: 88 + renderBonus };
      }
      return null;
    });

    if (!roles.text) {
      for (const el of [document.body, document.querySelector("main")]) {
        if (!el) continue;
        const value = getComputedStyle(el).color;
        const rgb = parseRgbFast(value);
        if (rgb && (!pageBgRgb || rgbDistance(rgb, pageBgRgb) >= 30)) {
          roles.text = { value, source: describeElement(el), confidence: 0.92 };
          break;
        }
      }
    }
    const pageTextRgb = roles.text ? parseRgbFast(roles.text.value) : null;

    // 8. 按钮提取（primary / secondary / outline）与优先级评分
    const hoverBackground = (element: Element, variant: DesignButtonVariant): string | null => {
      let matched: string | null = null;
      const inspectRules = (rules: CSSRuleList) => {
        for (const rule of Array.from(rules)) {
          if ("selectorText" in rule && "style" in rule) {
            const styleRule = rule as CSSStyleRule;
            const baseSelectors = styleRule.selectorText.split(",").map((sel) => sel.trim()).filter((sel) => sel.includes(":hover"));
            if (!baseSelectors.some((sel) => {
              try { return element.matches(sel.replace(/:hover/g, "").trim()); }
              catch { return false; }
            })) continue;
            const declared = styleRule.style.getPropertyValue("background-color") || styleRule.style.getPropertyValue("background");
            if (declared) matched = declared;
          } else if ("cssRules" in rule) {
            try { inspectRules((rule as CSSGroupingRule).cssRules); }
            catch { /* 跨域样式表保持未知 */ }
          }
        }
      };
      for (const sheet of Array.from(document.styleSheets)) {
        try { inspectRules(sheet.cssRules); }
        catch { /* 跨域样式表保持未知 */ }
      }
      if (matched) {
        const probe = ensureProbe();
        probe.style.color = "";
        probe.style.color = matched;
        const computed = getComputedStyle(probe).color;
        if (isColor(computed)) return computed;
      }
      if (variant === "primary") {
        for (const hoverVar of [
          "--btn-bg-hover-color",
          "--button-hover-background",
          "--color-primary-hover",
          "--btn-primary-hover-bg",
          "--primary-hover",
          "--color-button-hover",
        ]) {
          const raw = variables[hoverVar];
          if (!raw) continue;
          const resolved = resolveVariableColor(hoverVar, raw);
          if (resolved) return resolved;
        }
      }
      return null;
    };

    const serializeButton = (button: Element, variant: DesignButtonVariant): DesignButtonTokens => {
      const style = getComputedStyle(button);
      const border = style.borderTopStyle === "none" || Number.parseFloat(style.borderTopWidth) <= 0 || !isColor(style.borderTopColor)
        ? null
        : `${style.borderTopWidth} ${style.borderTopStyle} ${style.borderTopColor}`;
      return {
        background: isColor(style.backgroundColor) ? style.backgroundColor : null,
        text_color: isColor(style.color) ? style.color : null,
        border,
        border_radius: style.borderRadius || null,
        padding: style.padding || null,
        font_size: style.fontSize || null,
        font_weight: Number.parseInt(style.fontWeight, 10) || null,
        hover_background: hoverBackground(button, variant),
      };
    };

    const isAsymmetricInputRadius = (style: CSSStyleDeclaration): boolean => {
      const corners = [
        style.borderTopLeftRadius,
        style.borderTopRightRadius,
        style.borderBottomRightRadius,
        style.borderBottomLeftRadius,
      ];
      return new Set(corners).size > 1 && corners.includes("0px");
    };

    const isZeroPaddingButton = (style: CSSStyleDeclaration): boolean =>
      style.padding === "0px"
      || (Number.parseFloat(style.paddingLeft) === 0 && Number.parseFloat(style.paddingRight) === 0);

    const hasSolidButtonBg = (style: CSSStyleDeclaration): ParsedRgb | null => {
      const bg = parseRgbFast(style.backgroundColor);
      if (!bg) return null;
      if (pageBgRgb && rgbDistance(bg, pageBgRgb) < 10) return null;
      return bg;
    };

    const hasVisibleBorder = (style: CSSStyleDeclaration): boolean =>
      style.borderTopStyle !== "none" && Number.parseFloat(style.borderTopWidth) >= 1 && isColor(style.borderTopColor);

    const hasReadableButtonText = (element: Element, style: CSSStyleDeclaration): boolean => {
      if (Number.parseFloat(style.fontSize) < 11) return false;
      if (element instanceof HTMLInputElement) {
        return (element.value || "").trim().length >= 2;
      }
      const clone = element.cloneNode(true) as Element;
      for (const hidden of Array.from(clone.querySelectorAll(".sr-only, .visually-hidden, .screen-reader-text, script, style, svg"))) {
        hidden.remove();
      }
      return (clone.textContent || "").replace(/\s+/g, " ").trim().length >= 2;
    };

    const queryVisibleButtons = (selector: string): Element[] =>
      Array.from(document.querySelectorAll(selector)).filter((el) => isVisibleElement(el, 36, 20));

    const buttons: DesignButtons = { primary: null, secondary: null, outline: null };
    const buttonPriorities: Partial<Record<DesignButtonVariant, number>> = {};
    const usedButtonElements = new Set<Element>();

    // Primary 按钮分级匹配
    let bestPrimaryEl: Element | null = null;
    let bestPrimaryScore = 0;
    const considerPrimary = (elements: Element[], baseScore: number, requireVisualBox: boolean, penalizeInputAddon: boolean) => {
      for (const el of elements) {
        const style = getComputedStyle(el);
        const solidBg = hasSolidButtonBg(style);
        const bordered = hasVisibleBorder(style);
        if (requireVisualBox && !solidBg && !bordered) continue;
        let score = baseScore;
        if (solidBg && baseScore < 400) score += 20;
        if (penalizeInputAddon && (isZeroPaddingButton(style) || isAsymmetricInputRadius(style))) {
          score -= 60;
        }
        if (score > bestPrimaryScore) {
          bestPrimaryScore = score;
          bestPrimaryEl = el;
        }
      }
    };

    considerPrimary(queryVisibleButtons("button.primary, [role=button].primary, [data-variant=primary]"), 400, false, false);
    considerPrimary(queryVisibleButtons([
      'form[action*="/cart/add"] button[type=submit]',
      'form[action*="/cart/add"] [name=add]',
      ".single_add_to_cart_button",
      ".product-add-to-cart",
      ".action.primary.tocart",
      ".action.tocart",
      "[data-add-to-cart]",
      'button[class*="add-to-cart" i]',
      '[class*="add_to_cart_button" i]',
    ].join(", ")), 350, true, false);
    considerPrimary(queryVisibleButtons([
      ".btn--primary",
      ".btn-primary",
      ".button--primary",
      ".button-primary",
      ".action.primary",
      ".wp-element-button",
      ".wp-block-button:not(.is-style-outline) .wp-block-button__link",
      ".elementor-button",
    ].join(", ")), 330, true, false);
    considerPrimary(
      queryVisibleButtons('main button[type=submit], main input[type=submit], main a[class*="btn" i], main a[class*="button" i], main button[class*="btn" i]')
        .filter((el) => {
          const st = getComputedStyle(el);
          return Boolean(hasSolidButtonBg(st)) && !isZeroPaddingButton(st) && !isAsymmetricInputRadius(st);
        }),
      240,
      true,
      false,
    );
    considerPrimary(queryVisibleButtons("button[type=submit], input[type=submit]"), 120, true, true);

    if (bestPrimaryEl) {
      buttons.primary = serializeButton(bestPrimaryEl, "primary");
      buttonPriorities.primary = bestPrimaryScore;
      usedButtonElements.add(bestPrimaryEl);
    }
    const primaryBtnBgRgb = buttons.primary?.background ? parseRgbFast(buttons.primary.background) : null;

    // Secondary 按钮匹配
    const explicitSecondaryEls = queryVisibleButtons([
      "button.secondary",
      "[role=button].secondary",
      "[data-variant=secondary]",
      ".btn--secondary",
      ".btn-secondary",
      ".button--secondary",
      ".button-secondary",
      ".action.secondary",
    ].join(", ")).filter((el) => !usedButtonElements.has(el));

    const filledSecondaryEl = explicitSecondaryEls.find((el) => Boolean(hasSolidButtonBg(getComputedStyle(el))));
    const chosenSecondaryEl = filledSecondaryEl ?? explicitSecondaryEls[0] ?? null;
    if (chosenSecondaryEl) {
      buttons.secondary = serializeButton(chosenSecondaryEl, "secondary");
      buttonPriorities.secondary = filledSecondaryEl ? 300 : 230;
      usedButtonElements.add(chosenSecondaryEl);
    } else {
      const otherSolidBtn = queryVisibleButtons('button, [role=button], input[type=submit], a[class*="btn" i], a[class*="button" i]')
        .find((el) => {
          if (usedButtonElements.has(el)) return false;
          const st = getComputedStyle(el);
          if (!hasReadableButtonText(el, st)) return false;
          const bg = hasSolidButtonBg(st);
          if (!bg || isZeroPaddingButton(st)) return false;
          if (primaryBtnBgRgb && rgbDistance(bg, primaryBtnBgRgb) < 28) return false;
          return true;
        });
      if (otherSolidBtn) {
        buttons.secondary = serializeButton(otherSolidBtn, "secondary");
        buttonPriorities.secondary = 150;
        usedButtonElements.add(otherSolidBtn);
      }
    }

    // Outline 按钮匹配
    const explicitOutlineEl = queryVisibleButtons([
      "button.outline",
      "[role=button].outline",
      "[data-variant=outline]",
      ".btn--outline",
      ".btn-outline",
      ".button--outline",
      ".button-outline",
      ".wp-block-button.is-style-outline .wp-block-button__link",
    ].join(", ")).find((el) => !usedButtonElements.has(el));

    const secondaryOutlineOverflow = filledSecondaryEl
      ? explicitSecondaryEls.find((el) => !usedButtonElements.has(el) && !hasSolidButtonBg(getComputedStyle(el)) && hasVisibleBorder(getComputedStyle(el)))
      : null;

    if (explicitOutlineEl) {
      buttons.outline = serializeButton(explicitOutlineEl, "outline");
      buttonPriorities.outline = 300;
      usedButtonElements.add(explicitOutlineEl);
    } else if (secondaryOutlineOverflow) {
      buttons.outline = serializeButton(secondaryOutlineOverflow, "outline");
      buttonPriorities.outline = 240;
      usedButtonElements.add(secondaryOutlineOverflow);
    } else {
      const structuralOutlineEl = queryVisibleButtons('.btn, .button, [class*="btn" i], [class*="button" i], button')
        .find((el) => {
          if (usedButtonElements.has(el)) return false;
          const st = getComputedStyle(el);
          if (!hasReadableButtonText(el, st)) return false;
          return !hasSolidButtonBg(st) && hasVisibleBorder(st);
        });
      if (structuralOutlineEl) {
        buttons.outline = serializeButton(structuralOutlineEl, "outline");
        buttonPriorities.outline = 200;
        usedButtonElements.add(structuralOutlineEl);
      }
    }

    // 9. 其余语义颜色角色精准评分
    // 9.1 primary
    const findDomPrimaryCandidate = (): DesignColorRoleValue | null => {
      let buttonCandidate: DesignColorRoleValue | null = null;
      if (buttons.primary?.background && primaryBtnBgRgb && (!pageBgRgb || rgbDistance(primaryBtnBgRgb, pageBgRgb) >= 20)) {
        const isPenalizedSubmit = bestPrimaryScore < 100;
        const isHighTierPrimary = bestPrimaryScore >= 240;
        const matchedThemeVar = !isPenalizedSubmit ? resolvedVars.find((v) => v.rgb.key === primaryBtnBgRgb.key) : undefined;
        buttonCandidate = {
          value: matchedThemeVar ? matchedThemeVar.value : buttons.primary.background,
          source: matchedThemeVar ? matchedThemeVar.name : (bestPrimaryEl ? describeElement(bestPrimaryEl) : "button.primary"),
          confidence: isPenalizedSubmit
            ? 0.83
            : isHighTierPrimary
              ? (matchedThemeVar ? 0.93 : 0.91)
              : (matchedThemeVar ? 0.9 : 0.88),
        };
      }
      let selectorCandidate: DesignColorRoleValue | null = null;
      for (const el of Array.from(document.querySelectorAll(
        'button.primary, .bg-primary, [class*="btn--primary" i], [class*="btn-primary" i], [class*="button-primary" i], [data-variant="primary"]',
      ))) {
        if (!isVisibleElement(el, 1, 1)) continue;
        const value = getComputedStyle(el).backgroundColor;
        const rgb = parseRgbFast(value);
        if (!rgb || (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 20)) continue;
        const matchedThemeVar = resolvedVars.find((v) => v.rgb.key === rgb.key);
        selectorCandidate = {
          value: matchedThemeVar ? matchedThemeVar.value : value,
          source: matchedThemeVar ? matchedThemeVar.name : describeElement(el),
          confidence: matchedThemeVar ? 0.9 : 0.88,
        };
        break;
      }
      if (buttonCandidate && selectorCandidate) {
        return buttonCandidate.confidence >= selectorCandidate.confidence ? buttonCandidate : selectorCandidate;
      }
      return buttonCandidate ?? selectorCandidate;
    };

    const domPrimaryCandidate = findDomPrimaryCandidate();
    const primaryForbiddenRe = /(?:hover|focus|active|disabled|text|foreground|fg|contrast|on-primary|on-brand|soft|light|lighter|subtle|muted|fade|tint|shade|border|outline|ring|shadow|alpha|opacity|gradient)/i;

    roles.primary = pickScoredVar(({ name, rgb }) => {
      if (primaryForbiddenRe.test(name)) return null;
      if (pageBgRgb && relativeLuminance(pageBgRgb) > 0.7 && relativeLuminance(rgb) > 0.94) return null;
      const rendered = isColorRendered(rgb);
      const renderBonus = rendered ? 5 : 0;
      if (/^--(?:color-primary|primary-color|brand-primary|color-brand-primary)$/i.test(name)) {
        return { score: 100 + renderBonus };
      }
      if (/^--(?:wp--preset--color--primary|e-global-color-primary)$/i.test(name)) {
        return { score: 97 + renderBonus };
      }
      if (/^--(?:btn-bg-color|color-btn-primary|btn-primary-bg|button-primary-bg|color-button|button-background|button-bg-color)$/i.test(name)) {
        return { score: 94 + renderBonus };
      }
      if (/^--(?:color-brand|brand-color|color-brand-base|brand-base|color-brand-[a-z0-9-]+|brand-[a-z0-9-]+)$/i.test(name)) {
        // 泛化 --color-brand* 仅在页面实际渲染过该颜色，或无 DOM 主按钮/主背景候选时采纳
        if (!rendered && domPrimaryCandidate) return null;
        return { score: rendered ? 88 : 72, confidence: rendered ? 0.95 : 0.86 };
      }
      return null;
    }) ?? domPrimaryCandidate;

    const primaryRoleRgb = roles.primary ? parseRgbFast(roles.primary.value) : null;

    const isDistinctFromCoreRoles = (rgb: ParsedRgb, minPrimaryDist = 20): boolean => {
      if (primaryRoleRgb && rgbDistance(rgb, primaryRoleRgb) < minPrimaryDist) return false;
      if (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 18) return false;
      if (pageTextRgb && rgbDistance(rgb, pageTextRgb) < 18) return false;
      return true;
    };

    // 9.2 secondary
    roles.secondary = pickScoredVar(({ name, rgb }) => {
      if (/(?:hover|focus|active|disabled|border|outline|ring|shadow|alpha|opacity|soft|subtle|muted)/i.test(name)) return null;
      if (!isDistinctFromCoreRoles(rgb, 18)) return null;
      const renderBonus = isColorRendered(rgb) ? 4 : 0;
      if (/^--(?:color-secondary|secondary-color|wp--preset--color--secondary|e-global-color-secondary)$/i.test(name)) {
        return { score: 100 + renderBonus };
      }
      if (/^--(?:color-accent|accent-color|e-global-color-accent|btn-alt-bg-color|btn-alt-text-color)$/i.test(name)) {
        return { score: 92 + renderBonus };
      }
      return null;
    });

    if (!roles.secondary) {
      if (buttons.secondary?.background) {
        const secRgb = parseRgbFast(buttons.secondary.background);
        if (secRgb && isDistinctFromCoreRoles(secRgb, 20)) {
          roles.secondary = { value: buttons.secondary.background, source: "button.secondary", confidence: 0.86 };
        }
      }
      if (!roles.secondary) {
        for (const el of Array.from(document.querySelectorAll(
          'button.secondary, [class*="btn--secondary" i], [class*="btn-secondary" i], [class*="button-secondary" i], [data-variant="secondary"]',
        ))) {
          if (!isVisibleElement(el, 1, 1)) continue;
          const value = getComputedStyle(el).backgroundColor;
          const rgb = parseRgbFast(value);
          if (rgb && isDistinctFromCoreRoles(rgb, 20)) {
            roles.secondary = { value, source: describeElement(el), confidence: 0.85 };
            break;
          }
        }
      }
      if (!roles.secondary) {
        const ctaFreq = new Map<string, { count: number; value: string; source: string }>();
        for (const el of queryVisibleButtons('button, [role=button], input[type=submit], a[class*="btn" i], a[class*="button" i]')) {
          const value = getComputedStyle(el).backgroundColor;
          const rgb = parseRgbFast(value);
          if (!rgb || rgbChroma(rgb) < 28 || !isDistinctFromCoreRoles(rgb, 28)) continue;
          const existing = ctaFreq.get(rgb.key);
          if (existing) existing.count += 1;
          else ctaFreq.set(rgb.key, { count: 1, value, source: describeElement(el) });
        }
        const topSecondaryCta = [...ctaFreq.values()].sort((a, b) => b.count - a.count)[0];
        if (topSecondaryCta) {
          roles.secondary = { value: topSecondaryCta.value, source: topSecondaryCta.source, confidence: 0.82 };
        }
      }
    }

    // 9.3 text_muted
    roles.text_muted = pickScoredVar(({ name, rgb }) => {
      if (/(?:bg|background|border|hover|focus|active)/i.test(name)) return null;
      if (pageTextRgb && rgbDistance(rgb, pageTextRgb) < 12) return null;
      if (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 20) return null;
      if (/^--(?:color-text-muted|color-muted|text-muted|muted-foreground|color-subtle|text-subtle)$/i.test(name)) {
        return { score: 100 };
      }
      if (/^--(?:card-highlight-text-color|color-text-secondary|text-secondary)$/i.test(name)) {
        return { score: 90 };
      }
      return null;
    });

    if (!roles.text_muted) {
      for (const el of Array.from(document.querySelectorAll('.muted, [class*="muted" i], [class*="subtle" i], [class*="subtext" i], figcaption, small'))) {
        if (!isVisibleElement(el, 1, 1)) continue;
        const value = getComputedStyle(el).color;
        const rgb = parseRgbFast(value);
        if (!rgb) continue;
        if (pageTextRgb && rgbDistance(rgb, pageTextRgb) < 12) continue;
        if (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 20) continue;
        roles.text_muted = { value, source: describeElement(el), confidence: 0.82 };
        break;
      }
    }

    // 9.4 surface
    roles.surface = pickScoredVar(({ name, rgb }) => {
      if (/(?:text|foreground|border|hover|shadow|radius|padding|width|height)/i.test(name)) return null;
      const distinctBonus = pageBgRgb && rgbDistance(rgb, pageBgRgb) >= 6 ? 5 : 0;
      if (/^--(?:color-surface|surface-color|card-bg|card-background|color-card)$/i.test(name)) {
        return { score: 100 + distinctBonus };
      }
      if (/^--(?:coll-card-bg-color|card-highlight-bg-color|panel-bg-color|color-panel|showroom-sand|showroom-mist)$/i.test(name)) {
        return { score: 92 + distinctBonus };
      }
      return null;
    });

    if (!roles.surface) {
      const surfaceCandidates = Array.from(document.querySelectorAll(
        'article, [class*="surface" i], [class*="product-card" i], [class*="card" i], [data-surface], section',
      )).filter((el) => isVisibleElement(el, 1, 1));
      let fallbackSurface: DesignColorRoleValue | null = null;
      for (const el of surfaceCandidates) {
        const value = getComputedStyle(el).backgroundColor;
        const rgb = parseRgbFast(value);
        if (!rgb) continue;
        const candidate: DesignColorRoleValue = { value, source: describeElement(el), confidence: 0.86 };
        if (!fallbackSurface) fallbackSurface = candidate;
        if (!pageBgRgb || rgbDistance(rgb, pageBgRgb) >= 6) {
          roles.surface = candidate;
          break;
        }
      }
      if (!roles.surface) roles.surface = fallbackSurface;
    }

    // 9.5 border
    roles.border = pickScoredVar(({ name }) => {
      if (/(?:btn|button|input-focus|focus|hover|active|error|danger|success|warning|width|radius|size|style|spacing)/i.test(name)) {
        return null;
      }
      if (/^--(?:color-border|border-color|color-line|line-color|divider-color)$/i.test(name)) {
        return { score: 100 };
      }
      if (/^--(?:coll-card-border-color|card-highlight-border-color|swatch-border-color-default)$/i.test(name)) {
        return { score: 92 };
      }
      return null;
    });

    if (!roles.border && borderColorFreq.size > 0) {
      const topBorder = [...borderColorFreq.entries()]
        .sort((left, right) => right[1].count - left[1].count)[0];
      if (topBorder) {
        roles.border = { value: topBorder[0], source: topBorder[1].source, confidence: 0.84 };
      }
    }

    // 9.6 sale
    roles.sale = pickScoredVar(({ name, rgb }) => {
      if (/(?:hover|border|radius|size)/i.test(name)) return null;
      if (rgb.r >= 250 && rgb.g >= 250 && rgb.b >= 250) return null;
      if (pageTextRgb && rgbDistance(rgb, pageTextRgb) < 15 && rgbChroma(rgb) < 25) return null;
      if (/^--(?:color-sale|sale-color|price-sale|sale-price-color|sale-label-bg-color|color-discount|discount-color)$/i.test(name)) {
        return { score: 100 };
      }
      return null;
    });

    if (!roles.sale) {
      const saleElements = Array.from(document.querySelectorAll(
        '.sale, .price-item--sale, .special-price .price, .price ins, ins .amount, [class*="sale" i], [class*="discount" i], [data-role*="sale" i]',
      )).filter((el) => isVisibleElement(el, 1, 1));

      for (const el of saleElements) {
        const style = getComputedStyle(el);
        const bgRgb = parseRgbFast(style.backgroundColor);
        if (
          bgRgb
          && relativeLuminance(bgRgb) < 0.88
          && (rgbChroma(bgRgb) >= 25 || (!pageBgRgb || rgbDistance(bgRgb, pageBgRgb) >= 40))
          && (!pageBgRgb || rgbDistance(bgRgb, pageBgRgb) >= 25)
        ) {
          roles.sale = { value: style.backgroundColor, source: describeElement(el), confidence: 0.88 };
          break;
        }
      }
      if (!roles.sale) {
        for (const el of saleElements) {
          const style = getComputedStyle(el);
          const fgRgb = parseRgbFast(style.color);
          if (!fgRgb) continue;
          if (fgRgb.r >= 250 && fgRgb.g >= 250 && fgRgb.b >= 250) continue;
          if (pageTextRgb && rgbDistance(fgRgb, pageTextRgb) < 20) continue;
          if (pageBgRgb && rgbDistance(fgRgb, pageBgRgb) < 30) continue;
          roles.sale = { value: style.color, source: describeElement(el), confidence: 0.86 };
          break;
        }
      }
    }

    // 9.7 link
    roles.link = pickScoredVar(({ name, rgb }) => {
      if (/(?:hover|visited|active|nav|header|footer|btn|button)/i.test(name)) return null;
      if (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 40) return null;
      if (/^--(?:color-link|link-color|link-color-og|anchor-color|color-anchor)$/i.test(name)) {
        return { score: 100 };
      }
      return null;
    });

    if (!roles.link) {
      const isPlainTextLink = (anchor: Element): boolean => {
        if (!isVisibleElement(anchor, 1, 1)) return false;
        const cls = typeof anchor.className === "string" ? anchor.className : "";
        if (/\b(?:btn|button|skip-link|skip-to-content|logo|brand|woocommerce-LoopProduct-link|product-item-link)\b/i.test(cls)) {
          return false;
        }
        return anchor.getAttribute("role") !== "button";
      };

      const linkGroups = [
        Array.from(document.querySelectorAll("main p a[href], article p a[href], main li a[href], article a[href], p a[href]"))
          .filter((a) => !a.closest("header, footer, nav")),
        Array.from(document.querySelectorAll("main a[href]")),
        Array.from(document.querySelectorAll("a[href]"))
          .filter((a) => !a.closest('header, footer, nav, [class*="announcement" i], [class*="topbar" i], [class*="promo-bar" i]')),
        Array.from(document.querySelectorAll("a[href]")),
      ];

      for (const group of linkGroups) {
        let matchedLink: DesignColorRoleValue | null = null;
        for (const anchor of group) {
          if (!isPlainTextLink(anchor)) continue;
          const value = getComputedStyle(anchor).color;
          const rgb = parseRgbFast(value);
          if (!rgb) continue;
          if (pageBgRgb && rgbDistance(rgb, pageBgRgb) < 45) continue;
          matchedLink = { value, source: describeElement(anchor), confidence: 0.88 };
          break;
        }
        if (matchedLink) {
          roles.link = matchedLink;
          break;
        }
      }
    }

    // 10. 字体家族清洗与可见字号层级
    const nextFallbackFontRe = /^["']?__([A-Za-z0-9_]+?)_Fallback_[0-9a-f]{5,10}["']?$/i;
    const nextPrimaryFontRe = /^["']?__([A-Za-z0-9_]+?)_[0-9a-f]{5,10}["']?$/i;
    const cleanFontStack = (raw: string | null | undefined): string | null => {
      if (!raw || !raw.trim()) return null;
      const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
      const out: string[] = [];
      const seen = new Set<string>();
      for (const part of parts) {
        if (nextFallbackFontRe.test(part)) continue;
        const match = nextPrimaryFontRe.exec(part);
        let item = part;
        if (match?.[1]) {
          const restored = match[1].replace(/_+/g, " ").trim();
          if (!restored) continue;
          item = /\s/.test(restored) ? `"${restored}"` : restored;
        }
        const key = item.replace(/^["']|["']$/g, "").trim().toLowerCase();
        if (!key || seen.has(key)) continue;
        seen.add(key);
        out.push(item);
      }
      return out.length ? out.join(", ") : null;
    };

    const pickScaleTarget = (selector: string): Element | null => {
      const candidates = Array.from(document.querySelectorAll(selector)).filter((el) => !isExcludedNode(el));
      return candidates.find((el) => isVisibleElement(el, 1, 1)) ?? candidates[0] ?? null;
    };

    const scale: PageDesign["scale"] = {};
    const scaleSelectors: [DesignTypographyScaleKey, string][] = [
      ["h1", "h1"], ["h2", "h2"], ["h3", "h3"], ["h4", "h4"], ["h5", "h5"], ["h6", "h6"],
      ["body", "body"], ["small", "small"], ["caption", "caption, figcaption, [class*=caption i]"],
    ];
    for (const [key, selector] of scaleSelectors) {
      const element = key === "body" ? document.body : pickScaleTarget(selector);
      if (!element) continue;
      const style = getComputedStyle(element);
      scale[key] = {
        size: style.fontSize,
        weight: Number.parseInt(style.fontWeight, 10) || 400,
        line_height: style.lineHeight,
        letter_spacing: style.letterSpacing,
      };
    }

    const headingEl = pickScaleTarget("h1, h2, h3, h4, h5, h6");
    const bodyFont = document.body ? cleanFontStack(getComputedStyle(document.body).fontFamily) : null;
    const headingFont = headingEl ? cleanFontStack(getComputedStyle(headingEl).fontFamily) ?? bodyFont : bodyFont;
    const monoEl = pickScaleTarget("code, pre, kbd, samp, [class*=mono i]");
    const monoFont = monoEl ? cleanFontStack(getComputedStyle(monoEl).fontFamily) : null;

    // 11. Logo 提取（排除导航下拉菜单商品缩略图，支持 JSON-LD Organization/Brand/Store/WebSite 回退）与 Favicon
    const isMenuThumbnailImg = (img: HTMLImageElement): boolean => {
      if (isExcludedNode(img)) return true;
      if (img.closest('nav ul, ul[class*="menu" i], [class*="dropdown" i], [class*="submenu" i], [class*="sub-menu" i], [class*="megamenu" i], [class*="mega-menu" i]')) {
        return true;
      }
      const hasExplicitLogoHint = Boolean(
        img.closest('[class*="logo" i]')
        || img.matches('.custom-logo, [class*="logo" i], [alt*="logo" i]'),
      );
      if (!hasExplicitLogoHint && img.closest('[class*="menu" i]')) return true;
      return false;
    };

    const resolveAssetUrl = (rawUrl: string | null | undefined): string | null => {
      if (!rawUrl) return null;
      const cleaned = rawUrl.replace(/\\\//g, "/").trim();
      if (!cleaned || /^data:image\/(?:gif|png|svg\+xml);base64,(?:R0lGOD|iVBORw0KGgoAAAANSUhEUgAAAAE)/i.test(cleaned)) {
        return null;
      }
      try {
        const resolved = new URL(cleaned, location.href);
        if (resolved.protocol === "http:" || resolved.protocol === "https:") return resolved.href;
      } catch {
        // 忽略非法 URL
      }
      return null;
    };

    let logo: string | null = null;
    const logoSelectors = [
      'header [class*="logo" i] img',
      'a[class*="logo" i] img',
      '[class*="logo" i] img',
      "img.custom-logo",
      'header img[alt*="logo" i]',
      'header a[href="/"] > img',
    ];
    for (const selector of logoSelectors) {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(selector)).filter((img) => !isMenuThumbnailImg(img));
      const ordered = [
        ...imgs.filter((img) => isVisibleElement(img, 8, 8)),
        ...imgs.filter((img) => !isVisibleElement(img, 8, 8)),
      ];
      for (const img of ordered) {
        const candidateUrl = resolveAssetUrl(img.currentSrc || img.getAttribute("src") || img.src);
        if (candidateUrl) {
          logo = candidateUrl;
          break;
        }
      }
      if (logo) break;
    }

    if (!logo) {
      const ldLogoCandidates: { priority: number; url: string }[] = [];
      const extractLogoValue = (rawLogo: unknown): string | null => {
        if (typeof rawLogo === "string") return resolveAssetUrl(rawLogo);
        if (rawLogo && typeof rawLogo === "object") {
          const obj = rawLogo as Record<string, unknown>;
          for (const key of ["url", "contentUrl", "@id"]) {
            if (typeof obj[key] === "string") {
              const resolved = resolveAssetUrl(obj[key] as string);
              if (resolved) return resolved;
            }
          }
        }
        return null;
      };
      const visitJsonLd = (node: unknown) => {
        if (!node) return;
        if (Array.isArray(node)) {
          for (const item of node) visitJsonLd(item);
          return;
        }
        if (typeof node !== "object") return;
        const record = node as Record<string, unknown>;
        const rawType = record["@type"];
        const types = (Array.isArray(rawType) ? rawType : typeof rawType === "string" ? [rawType] : [])
          .map((t) => String(t).replace(/^https?:\/\/schema\.org\//i, "").toLowerCase());
        const isHighTier = types.some((t) => ["organization", "brand", "store", "onlinestore", "corporation", "localbusiness"].includes(t));
        const isWebSite = types.includes("website");
        if (isHighTier || isWebSite) {
          const url = extractLogoValue(record.logo);
          if (url) ldLogoCandidates.push({ priority: isHighTier ? 2 : 1, url });
        }
        if ("@graph" in record) visitJsonLd(record["@graph"]);
        if ("publisher" in record) visitJsonLd(record.publisher);
        if ("brand" in record) visitJsonLd(record.brand);
        if ("organization" in record) visitJsonLd(record.organization);
      };
      for (const script of Array.from(document.querySelectorAll('script[type="application/ld+json"]'))) {
        const text = script.textContent?.trim();
        if (!text) continue;
        try {
          visitJsonLd(JSON.parse(text));
        } catch {
          // 尝试修复常见转义后重试，仍失败则跳过
        }
      }
      ldLogoCandidates.sort((a, b) => b.priority - a.priority);
      logo = ldLogoCandidates[0]?.url ?? null;
    }

    const extractFavicon = (): string | null => {
      const iconLinks = Array.from(document.querySelectorAll<HTMLLinkElement>('link[rel*="icon" i][href]'));
      let bestHref: string | null = null;
      let bestScore = -1;
      for (const link of iconLinks) {
        const rel = (link.getAttribute("rel") ?? "").toLowerCase();
        if (rel.includes("mask-icon") && iconLinks.length > 1) continue;
        const href = resolveAssetUrl(link.getAttribute("href") || link.href);
        if (!href) continue;
        const sizes = (link.getAttribute("sizes") ?? "").toLowerCase();
        const rawHref = (link.getAttribute("href") ?? "").toLowerCase();
        const sizeNumbers = [...sizes.matchAll(/(\d+)x\d+/g)].map((m) => Number.parseInt(m[1]!, 10));
        const maxSize = sizeNumbers.length ? Math.max(...sizeNumbers) : 0;
        const isStandardIcon = /\bicon\b/.test(rel);
        const mentions16 = maxSize === 16 || /(?:^|[-_.])16(?:x16)?(?:\.|$)/.test(rawHref);
        let score = 50;
        if (maxSize >= 32 || sizes === "any" || rawHref.endsWith(".svg")) {
          score = isStandardIcon ? 110 : 100;
        } else if (!mentions16) {
          score = isStandardIcon ? 85 : 75;
        } else {
          score = isStandardIcon ? 45 : 35;
        }
        if (score > bestScore) {
          bestScore = score;
          bestHref = href;
        }
      }
      return bestHref ?? resolveAssetUrl(document.querySelector<HTMLLinkElement>('link[rel~="icon"]')?.href) ?? null;
    };
    const favicon = extractFavicon();

    // 12. 组件摘要与软 404 检测、同源分类/产品链接动态发现
    const primaryOrFirstBtn = bestPrimaryEl
      ?? Array.from(document.querySelectorAll("button, [role=button], input[type=submit]")).find((el) => isVisibleElement(el, 1, 1))
      ?? null;
    const components: Record<string, Record<string, string | number>> = {};
    if (primaryOrFirstBtn) {
      const buttonStyle = getComputedStyle(primaryOrFirstBtn);
      components.button = {
        color: buttonStyle.color,
        background: buttonStyle.backgroundColor,
        radius: buttonStyle.borderRadius,
        padding: buttonStyle.padding,
      };
    }

    const titleText = (document.title || "").trim();
    const h1Text = (pickScaleTarget("h1")?.textContent || "").trim();
    const notFoundRe = /^(?:404(?:\s*[-–:|]\s*.*)?|.*?\b404\s+(?:not\s+found|error|page)\b.*|page\s+not\s+found|seite\s+nicht\s+gefunden|page\s+introuvable|página\s+no\s+encontrada)$/i;
    const isNotFoundPage = notFoundRe.test(titleText) || (Boolean(h1Text) && notFoundRe.test(h1Text));

    // 动态链接发现（用于未同步项目缺失分类页/产品页 URL 时自动补齐）
    const nonCommercePathRe = /^\/(?:contact|about|faq|help|support|privacy|terms|policy|policies(?:\/|$)|pages(?:\/|$)|blog|news|article|cart|checkout|account|mein-konto|customer|login|register|signin|search|wishlist|track|shipping|returns|warranty)/i;
    const assetExtRe = /\.(?:jpg|jpeg|png|gif|webp|avif|svg|ico|pdf|zip|css|js|mjs|json|xml|rss|txt|mp4|webm)$/i;
    const categoryPatternRe = /^\/(?:collections\/(?!all(?:\/|$)|vendors(?:\/|$)|types(?:\/|$)|frontpage(?:\/|$))[^/]+\/?$|product-category\/.+|kategorie\/.+|categoria-producto\/.+|categorie-produit\/.+|category\/.+|catalog\/(?!product\/).+|c\/.+)/i;
    const productPatternRe = /^\/(?:(?:collections\/[^/]+\/)?products\/[^/]+\/?$|product\/[^/]+|produkt\/[^/]+|produit\/[^/]+|producto\/[^/]+|item\/[^/]+|p\/[^/]+|catalog\/product\/view\/.+)/i;

    const currentOrigin = location.origin;
    const normalizePathForMatch = (pathname: string): string =>
      pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?(?=\/)/i, "") || "/";

    const currentComparable = `${currentOrigin}${location.pathname !== "/" ? location.pathname.replace(/\/+$/, "") : "/"}${location.search}`;

    const resolveCandidateHref = (anchor: Element): { url: string; cleanPath: string } | null => {
      if (isExcludedNode(anchor)) return null;
      const rawHref = anchor.getAttribute("href")?.trim();
      if (!rawHref || rawHref.startsWith("#") || /^(?:javascript|mailto|tel|sms|data):/i.test(rawHref)) return null;
      try {
        const parsed = new URL(rawHref, location.href);
        if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || parsed.origin !== currentOrigin) return null;
        parsed.hash = "";
        if (assetExtRe.test(parsed.pathname)) return null;
        if (/[?&](?:add-to-cart|add_to_wishlist|remove_item|action=add)/i.test(parsed.search)) return null;
        const cleanPath = normalizePathForMatch(parsed.pathname);
        if (cleanPath === "/" || nonCommercePathRe.test(cleanPath)) return null;
        const comparable = `${parsed.origin}${parsed.pathname !== "/" ? parsed.pathname.replace(/\/+$/, "") : "/"}${parsed.search}`;
        if (comparable === currentComparable) return null;
        return { url: parsed.href, cleanPath };
      } catch {
        return null;
      }
    };

    const catTier1: string[] = [];
    const catTier2: string[] = [];
    const prodTier1Real: string[] = [];
    const prodTier1Gift: string[] = [];
    const prodTier2Card: string[] = [];

    const pushUnique = (targetList: string[], seenSet: Set<string>, url: string) => {
      const key = url.replace(/\/+$/, "");
      if (!seenSet.has(key) && targetList.length < 15) {
        seenSet.add(key);
        targetList.push(url);
      }
    };
    const seenCats = new Set<string>();
    const seenProds = new Set<string>();

    for (const anchor of Array.from(document.querySelectorAll("a[href]"))) {
      const resolved = resolveCandidateHref(anchor);
      if (!resolved) continue;
      if (productPatternRe.test(resolved.cleanPath)) {
        if (/gift-?card/i.test(resolved.cleanPath)) pushUnique(prodTier1Gift, seenProds, resolved.url);
        else pushUnique(prodTier1Real, seenProds, resolved.url);
      } else if (categoryPatternRe.test(resolved.cleanPath)) {
        pushUnique(catTier1, seenCats, resolved.url);
      }
    }

    for (const anchor of Array.from(document.querySelectorAll('header nav a[href], nav a[href], [class*="nav" i] a[href], [class*="menu" i] a[href]'))) {
      const resolved = resolveCandidateHref(anchor);
      if (!resolved) continue;
      if (productPatternRe.test(resolved.cleanPath)) continue;
      pushUnique(catTier2, seenCats, resolved.url);
    }

    const cardLinkSelectors = [
      ".product-item-link",
      "a.woocommerce-LoopProduct-link",
      '[class*="product-card" i] a[href]',
      '[class*="product-item" i] a[href]',
      '[class*="product-tile" i] a[href]',
      "[data-product-id] a[href]",
      "main article a[href]",
    ].join(", ");
    for (const anchor of Array.from(document.querySelectorAll(cardLinkSelectors))) {
      const resolved = resolveCandidateHref(anchor);
      if (!resolved || categoryPatternRe.test(resolved.cleanPath)) continue;
      pushUnique(prodTier2Card, seenProds, resolved.url);
    }

    for (const anchor of Array.from(document.querySelectorAll(
      'main ul a[href], main ol a[href], main [class*="product" i] a[href], main [class*="grid" i] a[href], main [class*="items" i] a[href], main [class*="catalog" i] a[href]',
    ))) {
      const resolved = resolveCandidateHref(anchor);
      if (!resolved || !resolved.cleanPath.toLowerCase().endsWith(".html") || categoryPatternRe.test(resolved.cleanPath)) continue;
      pushUnique(prodTier2Card, seenProds, resolved.url);
    }

    if (probeEl) {
      probeEl.remove();
      probeEl = null;
    }

    const frequencies = (counts: Map<string, number>) => [...counts].map(([value, count]) => ({ value, count }));
    return {
      variables,
      colors: [...colorCounts]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0))
        .slice(0, 20),
      roles,
      fonts: { heading: headingFont, body: bodyFont, mono: monoFont },
      scale,
      spacing: frequencies(spacingCounts),
      radius: frequencies(radiusCounts),
      shadow: frequencies(shadowCounts),
      buttons,
      buttonPriorities,
      components,
      logo,
      favicon,
      discoveredLinks: {
        categories: [...catTier1, ...catTier2].slice(0, 12),
        products: [...prodTier1Real, ...prodTier1Gift, ...prodTier2Card].slice(0, 12),
      },
      isNotFoundPage,
    };
  });
}
