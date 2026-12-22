import type {
  EdmCandidate,
  ProjectId,
  ProductSkuBrief,
  ScenarioDataQuality,
  SeoPageBrief,
  SeoRule,
  Severity,
} from "@siteindex/shared";
import type { CoreService } from "./service";

export type RemoteMcpToolName = "product_sku_brief" | "edm_candidates" | "seo_page_brief";

export interface RemoteMcpToolArgs {
  product_sku_brief: { sku: string };
  edm_candidates: { limit?: number };
  seo_page_brief: { url: string };
}

type RemoteMcpMetadata = {
  collected_at: string | null;
  quality: ScenarioDataQuality;
  missing_fields: string[];
};

type RemoteMcpResult<T> = { data: T | null; metadata: RemoteMcpMetadata };

type ProductSkuBriefData = {
  sku: Pick<ProductSkuBrief["sku"],
    "sku" | "product_id" | "title" | "variant_title" | "url" | "category" | "parent_sku" | "price" | "currency" | "status" | "updated_at"
  >;
  stock: Pick<NonNullable<ProductSkuBrief["stock"]>,
    "stock_status" | "since" | "online_rate_7d" | "online_rate_30d" | "last_change" | "last_change_at"
  > | null;
};

type EdmCandidateData = Pick<EdmCandidate,
  "sku" | "product_url" | "title" | "category" | "tags" | "stock_status" | "stock_checked_at" |
  "price" | "price_min" | "price_max" | "currency" | "image_source" | "exclude_edm" | "edm_ready" | "readiness_issues"
>;

type SeoIssueData = {
  rule: SeoRule;
  severity: Severity;
  status: "open" | "fixed" | "ignored";
  detail: string;
  first_seen: string;
  last_seen: string;
};

type SeoLinkData = { url: string; anchor: string; to_type: "product" | "collection" | "blog" | "page"; nofollow?: boolean };

type SeoPageBriefData = {
  page: Pick<SeoPageBrief["page"],
    "url" | "page_type" | "status_code" | "title" | "meta_description" | "h1" | "canonical" |
    "canonical_status" | "robots_meta" | "indexable" | "in_sitemap" | "google_indexed" | "index_checked_at" | "last_crawled"
  >;
  issues: SeoIssueData[];
  incoming_links: SeoLinkData[];
  outgoing_links: SeoLinkData[];
};

export interface RemoteMcpToolResultMap {
  product_sku_brief: RemoteMcpResult<ProductSkuBriefData>;
  edm_candidates: RemoteMcpResult<{ total: number; rows: EdmCandidateData[] }>;
  seo_page_brief: RemoteMcpResult<SeoPageBriefData>;
}

/** The real CoreService is assignable; the narrower view keeps this read-only boundary explicit. */
export type RemoteMcpService = {
  products: Pick<CoreService["products"], "skuBrief">;
  edm: Pick<CoreService["edm"], "candidates">;
  seo: Pick<CoreService["seo"], "pageBrief">;
};

function safeMetadata(metadata: { collected_at: string | null; quality: ScenarioDataQuality; missing_fields: string[] }): RemoteMcpMetadata {
  return {
    collected_at: metadata.collected_at,
    quality: metadata.quality,
    missing_fields: [...metadata.missing_fields],
  };
}

export function readRemoteMcpTool(
  service: RemoteMcpService,
  projectId: ProjectId,
  name: "product_sku_brief",
  args: RemoteMcpToolArgs["product_sku_brief"],
): Promise<RemoteMcpToolResultMap["product_sku_brief"]>;
export function readRemoteMcpTool(
  service: RemoteMcpService,
  projectId: ProjectId,
  name: "edm_candidates",
  args: RemoteMcpToolArgs["edm_candidates"],
): Promise<RemoteMcpToolResultMap["edm_candidates"]>;
export function readRemoteMcpTool(
  service: RemoteMcpService,
  projectId: ProjectId,
  name: "seo_page_brief",
  args: RemoteMcpToolArgs["seo_page_brief"],
): Promise<RemoteMcpToolResultMap["seo_page_brief"]>;
export async function readRemoteMcpTool(
  service: RemoteMcpService,
  projectId: ProjectId,
  name: RemoteMcpToolName,
  args: RemoteMcpToolArgs[RemoteMcpToolName],
): Promise<RemoteMcpToolResultMap[RemoteMcpToolName]> {
  if (name === "product_sku_brief" && "sku" in args) {
    const result = await service.products.skuBrief(projectId, args.sku);
    return {
      data: result.data ? {
        sku: {
          sku: result.data.sku.sku,
          product_id: result.data.sku.product_id,
          title: result.data.sku.title,
          variant_title: result.data.sku.variant_title,
          url: result.data.sku.url,
          category: result.data.sku.category,
          parent_sku: result.data.sku.parent_sku,
          price: result.data.sku.price,
          currency: result.data.sku.currency,
          status: result.data.sku.status,
          updated_at: result.data.sku.updated_at,
        },
        stock: result.data.stock ? {
          stock_status: result.data.stock.stock_status,
          since: result.data.stock.since,
          online_rate_7d: result.data.stock.online_rate_7d,
          online_rate_30d: result.data.stock.online_rate_30d,
          last_change: result.data.stock.last_change,
          last_change_at: result.data.stock.last_change_at,
        } : null,
      } : null,
      metadata: safeMetadata(result.metadata),
    };
  }

  if (name === "edm_candidates") {
    const requestedLimit = "limit" in args ? args.limit : undefined;
    const limit = Math.min(requestedLimit ?? 20, 50);
    const result = await service.edm.candidates(projectId, { limit });
    return {
      data: result.data ? {
        total: result.data.total,
        rows: result.data.rows.map((row) => ({
          sku: row.sku,
          product_url: row.product_url,
          title: row.title,
          category: row.category,
          tags: [...row.tags],
          stock_status: row.stock_status,
          stock_checked_at: row.stock_checked_at,
          price: row.price,
          price_min: row.price_min,
          price_max: row.price_max,
          currency: row.currency,
          image_source: row.image_source,
          exclude_edm: row.exclude_edm,
          edm_ready: row.edm_ready,
          readiness_issues: row.readiness_issues ? [...row.readiness_issues] : undefined,
        })),
      } : null,
      metadata: safeMetadata(result.metadata),
    };
  }

  if (name === "seo_page_brief" && "url" in args) {
    if (!service.seo.pageBrief) {
      throw Object.assign(new Error("当前 Core 不支持 SEO 页面简报查询。"), { code: "CORE_METHOD_UNAVAILABLE" });
    }
    const result = await service.seo.pageBrief(projectId, args.url);
    return {
      data: result.data ? {
        page: {
          url: result.data.page.url,
          page_type: result.data.page.page_type,
          status_code: result.data.page.status_code,
          title: result.data.page.title,
          meta_description: result.data.page.meta_description,
          h1: result.data.page.h1,
          canonical: result.data.page.canonical,
          canonical_status: result.data.page.canonical_status,
          robots_meta: result.data.page.robots_meta,
          indexable: result.data.page.indexable,
          in_sitemap: result.data.page.in_sitemap,
          google_indexed: result.data.page.google_indexed,
          index_checked_at: result.data.page.index_checked_at,
          last_crawled: result.data.page.last_crawled,
        },
        issues: result.data.issues.map((issue) => ({
          rule: issue.rule,
          severity: issue.severity,
          status: issue.status,
          detail: issue.detail,
          first_seen: issue.first_seen,
          last_seen: issue.last_seen,
        })),
        incoming_links: result.data.incoming_links.map((link) => ({
          url: link.from,
          anchor: link.anchor,
          to_type: link.to_type,
          nofollow: link.nofollow,
        })),
        outgoing_links: result.data.outgoing_links.map((link) => ({
          url: link.to,
          anchor: link.anchor,
          to_type: link.to_type,
          nofollow: link.nofollow,
        })),
      } : null,
      metadata: safeMetadata(result.metadata),
    };
  }

  throw new Error("Unsupported remote MCP tool request.");
}
