import type { EdmCandidate, SkuImageRow } from "@siteindex/shared";
import { formatDateTime } from "../../components";
import { isPositivePrice } from "../products/merged-rows";

type HandoffCandidate = EdmCandidate & { product_url?: string | null };

const stockLabels: Record<EdmCandidate["stock_status"], string> = {
  in_stock: "有货",
  out_of_stock: "缺货",
  preorder: "预售",
  unknown: "未知",
};

function productUrl(candidate: HandoffCandidate | undefined): string {
  if (!candidate || !("product_url" in candidate)) return "未提供";
  const value: unknown = candidate.product_url;
  return typeof value === "string" && value.trim() ? value.trim() : "未提供";
}

function priceText(candidate: HandoffCandidate | undefined): string {
  if (!candidate) return "未提供";
  const min = isPositivePrice(candidate.price_min) ? candidate.price_min
    : isPositivePrice(candidate.price) ? candidate.price : null;
  const max = isPositivePrice(candidate.price_max) ? candidate.price_max : min;
  if (min === null || max === null) return "未提供";
  const currency = candidate.currency?.trim().toUpperCase();
  const amount = (value: number) => {
    if (!currency || !/^[A-Z]{3}$/.test(currency)) {
      return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }).format(value)}（币种未提供）`;
    }
    try {
      return new Intl.NumberFormat("en-US", { style: "currency", currency, currencyDisplay: "code" }).format(value);
    } catch {
      return `${new Intl.NumberFormat("en-US", { maximumFractionDigits: 3 }).format(value)}（币种待核验）`;
    }
  };
  if (min !== max) return `起价 ${amount(min)}（家族价格范围 ${amount(min)}–${amount(max)}）`;
  return amount(min);
}

function safeText(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim() || "未提供";
}

export function buildEdmAgentHandoff(
  projectName: string,
  selectedRows: readonly SkuImageRow[],
  candidates: readonly HandoffCandidate[],
): string {
  const candidatesBySku = new Map(candidates.map((candidate) => [candidate.sku, candidate]));
  const items = selectedRows.map((row) => {
    const candidate = candidatesBySku.get(row.sku);
    const title = safeText(candidate?.title || row.title);
    const imageUrl = candidate?.image_url?.trim() || "未提供";
    const stock = candidate ? stockLabels[candidate.stock_status] : stockLabels[row.stock_status];
    const checkedAt = candidate
      ? candidate.stock_checked_at ? formatDateTime(candidate.stock_checked_at) : "未记录"
      : "未提供";
    const edmReview = candidate?.exclude_edm
      ? "已标记不参加 EDM，请复核是否纳入。"
      : candidate?.edm_ready === false || Boolean(candidate?.readiness_issues?.length)
        ? "EDM 数据未满足准入条件或已过期，使用前请复核。"
        : null;
    return [
      `### ${title}`,
      `- SKU：\`${safeText(row.sku)}\``,
      `- 商品页 URL：${productUrl(candidate)}`,
      `- 有效图片 URL：${imageUrl}`,
      `- 价格：${priceText(candidate)}`,
      `- 库存状态：${stock}`,
      `- 最后库存核验：${checkedAt}`,
      ...(edmReview ? [`- 提醒：${edmReview}`] : []),
    ].join("\n");
  });

  return [
    "# 本期 EDM 选品交接",
    `项目：${safeText(projectName)}`,
    `以下 ${selectedRows.length} 个 SKU 来自 EDM 表格本次手动选择。请按项目现有 EDM 模板组织内容；“未提供”或“未记录”的字段不要推测补全。`,
    ...items,
  ].join("\n\n");
}
