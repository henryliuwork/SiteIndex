import type {
  DesignButtonVariant,
  DesignButtons,
  DesignColorRoles,
  DesignTypographyScaleKey,
  DesignTypographyScaleValue,
} from "@siteindex/shared";

export interface DesignTarget {
  kind: "home" | "category" | "product";
  url: string;
}

export interface DiscoveredLinks {
  categories?: string[];
  products?: string[];
}

export interface PageDesign {
  variables: Record<string, string>;
  colors: { value: string; count: number }[];
  roles: DesignColorRoles;
  fonts: { heading: string | null; body: string | null; mono: string | null };
  scale: Partial<Record<DesignTypographyScaleKey, DesignTypographyScaleValue>>;
  spacing: { value: string; count: number }[];
  radius: { value: string; count: number }[];
  shadow: { value: string; count: number }[];
  buttons: DesignButtons;
  buttonPriorities?: Partial<Record<DesignButtonVariant, number>>;
  components: Record<string, Record<string, string | number>>;
  logo: string | null;
  favicon: string | null;
  discoveredLinks?: DiscoveredLinks;
  isNotFoundPage?: boolean;
}

export const THIRD_PARTY_CSS_VAR_RE = /^--(?:osano|cc|cookie|cmplz|cky|borlabs|onetrust|ot|didomi|usercentrics|uc|iubenda|termly|trustarc|klaviyo|yotpo|jdgm|junip|loox|stamped|okendo|smile|gorgias|tidio|zendesk|intercom|crisp|tawk|livechat|hubspot|drift|trustpilot|shopify-accelerated|shopify-pay|shop-pay|tw|toast|toastify|swiper|slick|splide|glide|flickity|fancybox|pswp|plyr|mejs|wp-admin|woocommerce-coming-soon|elementor-editor)(?:$|[-_A-Z])/u;

const NEXT_FONT_FALLBACK_RE = /^["']?__([A-Za-z0-9_]+?)_Fallback_[0-9a-f]{5,10}["']?$/i;
const NEXT_FONT_PRIMARY_RE = /^["']?__([A-Za-z0-9_]+?)_[0-9a-f]{5,10}["']?$/i;

export function cleanFontFamilyStack(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  const parts = raw.split(",").map((part) => part.trim()).filter(Boolean);
  const cleaned: string[] = [];
  const seen = new Set<string>();
  for (const part of parts) {
    if (NEXT_FONT_FALLBACK_RE.test(part)) continue;
    const match = NEXT_FONT_PRIMARY_RE.exec(part);
    let formatted = part;
    if (match?.[1]) {
      const restored = match[1].replace(/_+/g, " ").trim();
      if (!restored) continue;
      formatted = /\s/.test(restored) ? `"${restored}"` : restored;
    }
    const dedupeKey = formatted.replace(/^["']|["']$/g, "").trim().toLowerCase();
    if (!dedupeKey || seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    cleaned.push(formatted);
  }
  return cleaned.length ? cleaned.join(", ") : null;
}

export function isWithinSite(candidate: string, baseUrl: string): boolean {
  try {
    const parsed = new URL(candidate);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.origin === new URL(baseUrl).origin;
  } catch {
    return false;
  }
}

export function normalizeComparableUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    const pathname = parsed.pathname !== "/" ? parsed.pathname.replace(/\/+$/, "") : "/";
    return `${parsed.origin}${pathname}${parsed.search}`;
  } catch {
    return rawUrl.trim();
  }
}

export function normalizeColorRgbKey(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const lower = raw.trim().toLowerCase();
  if (!lower) return null;
  const hexMatch = /^#([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(lower);
  if (hexMatch?.[1]) {
    const hex = hexMatch[1];
    if (hex.length === 3 || hex.length === 4) {
      if (hex.length === 4 && Number.parseInt(hex[3]! + hex[3]!, 16) === 0) return null;
      const r = Number.parseInt(hex[0]! + hex[0]!, 16);
      const g = Number.parseInt(hex[1]! + hex[1]!, 16);
      const b = Number.parseInt(hex[2]! + hex[2]!, 16);
      return `${r},${g},${b}`;
    }
    if (hex.length === 8 && Number.parseInt(hex.slice(6, 8), 16) === 0) return null;
    const r = Number.parseInt(hex.slice(0, 2), 16);
    const g = Number.parseInt(hex.slice(2, 4), 16);
    const b = Number.parseInt(hex.slice(4, 6), 16);
    return `${r},${g},${b}`;
  }
  const rgbMatch = /^rgba?\(\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})\s*(?:,|\s)\s*(\d{1,3})(?:\s*(?:,|\/)\s*(\d*\.?\d+%?))?\s*\)$/i.exec(lower);
  if (rgbMatch) {
    const alphaRaw = rgbMatch[4];
    if (alphaRaw !== undefined) {
      const alpha = alphaRaw.endsWith("%") ? Number(alphaRaw.slice(0, -1)) / 100 : Number(alphaRaw);
      if (!Number.isFinite(alpha) || alpha <= 0) return null;
    }
    return `${Number(rgbMatch[1])},${Number(rgbMatch[2])},${Number(rgbMatch[3])}`;
  }
  return lower;
}

export function responseStatusCode(response: unknown): number | null {
  if (!response || typeof response !== "object") return null;
  if ("status" in response) {
    const statusProp = (response as { status: unknown }).status;
    if (typeof statusProp === "function") {
      try {
        const code = Number((statusProp as () => unknown).call(response));
        return Number.isFinite(code) ? code : null;
      } catch {
        return null;
      }
    }
    if (typeof statusProp === "number" && Number.isFinite(statusProp)) {
      return statusProp;
    }
  }
  return null;
}
