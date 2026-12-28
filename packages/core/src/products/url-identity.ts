const STRIPPED_PRODUCT_QUERY = /^(?:utm_|mc_|attribute_|pa_|gclid$|gbraid$|wbraid$|srsltid$|fbclid$|_ga$|variant$|variant_id$|color$|size$|material$|pattern$|style$|option$|options$|variation_id$|child_id$|simple_id$|oid$|v$|sku$|selected_[a-z0-9_]+$|super_attribute(?:\[.*\])?$)/i;

/**
 * 归一化商品页面 URL 标识键：
 * - 仅接受无认证信息的 http/https URL，小写化协议与 host；
 * - 移除路径尾部 `/`（根路径保留 `/`）；
 * - 剥离常见变体与追踪查询参数（variant、color、size、attribute_*、pa_*、utm_* 等）；
 * - 保留 OpenCart route/product_id 等路由查询参数并按字典序排列。
 */
export function productPageUrlKey(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return null;
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== "http:" && url.protocol !== "https:") || url.username || url.password) return null;
    url.pathname = url.pathname.replace(/\/+$/u, "") || "/";
    for (const key of [...url.searchParams.keys()]) {
      if (STRIPPED_PRODUCT_QUERY.test(key)) url.searchParams.delete(key);
    }
    url.searchParams.sort();
    url.hash = "";
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname}${url.search}`;
  } catch {
    return null;
  }
}
