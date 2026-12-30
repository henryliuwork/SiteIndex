import { mockSkuFamilies } from "./sku";
import { isSkuGroupingActive } from "../pages/project-settings-config/sku-grouping-preview";
import type { InventoryEvent, ListQuery, ProductFilters, ProductFull, ProductView, SiteIndexApi } from "@siteindex/shared";
import { fixtures, productRows, productsByProject, projectConfigs, projectKey, recordsByProject, reply, rowsByProject, seoPages, selectRows, tagNamesByProject, tagsByHandle } from "./context";

const scenarioMetadata = (missing_fields: string[] = []) => ({
  sources: [{ kind: "mock-index" }], collected_at: null, missing_fields,
  quality: missing_fields.length ? "partial" as const : "complete" as const, anomalies: [],
});

function mockProductRows(id: string): ProductView[] {
  const base = productRows(id);
  const template = base[0];
  if (!template) return base;
  const key = projectKey(id);
  const covered = new Set(base.flatMap((product) => product.skus));
  const records = new Map(recordsByProject[key].map((record) => [record.sku, record]));
  const generated = rowsByProject[key].filter((stock) => !covered.has(stock.sku)).map((stock): ProductView => {
    const record = records.get(stock.sku);
    const handle = record?.handle ?? stock.sku.toLowerCase();
    return {
      ...template, handle, product_id: record?.product_id ?? stock.sku, source: "feed",
      title: stock.title, url: record?.url ?? `https://demo-store.example.test/products/${handle}`,
      category: stock.category, categories: [stock.category], skus: [stock.sku],
      price_min: stock.price, price_max: stock.price, compare_at_max: null,
      variant_count: 1, in_stock_variants: stock.stock_status === "in_stock" ? 1 : 0,
      row_kind: "single", parent_sku: null, stock_status: stock.stock_status, stock_since: stock.since,
      tags: tagsByHandle.get(id + ":" + handle) ?? [], rating: null, review_count: null,
      on_sale: false, is_new: false,
      restocked_at: null, price_dropped_at: null, first_seen: record?.first_seen ?? template.first_seen,
    };
  });
  return [...base.map((product, index): ProductView => ({ ...product, source: product.source ?? (index === 1 ? "page" : "feed") })), ...generated];
}

function familyRows(id: string, parentOnly: boolean): ProductView[] {
  const rows = mockProductRows(id);
  const key = projectKey(id);
  const config = projectConfigs[key].sku_grouping;
  if (!isSkuGroupingActive(config)) return rows.map(row => ({ ...row, row_kind: "single", parent_sku: null }));
  const families = mockSkuFamilies(id);
  const stocks = new Map(families.rows.map(stock => [stock.sku, stock]));
  const actualParents = new Map<string, ProductView>();
  const groups = new Map<string, ProductView[]>();
  const result: ProductView[] = [];
  for (const row of rows) {
    if (!row.skus.length) result.push({ ...row, row_kind: "single" });
    for (const sku of row.skus) {
      const stock = stocks.get(sku);
      if (parentOnly && families.children.has(sku)) {
        actualParents.set(sku, row);
        continue;
      }
      const parent = stock?.parent_sku;
      const child: ProductView = { ...row, skus: [sku], parent_sku: parent ?? null, row_kind: parent ? "child" : "single" };
      if (!parent || !parentOnly) result.push(child);
      else {
        const children = groups.get(parent) ?? [];
        children.push(child);
        groups.set(parent, children);
      }
    }
  }
  for (const [parent, children] of groups) {
    const skus = children.flatMap(child => child.skus);
    const prices = skus.map(sku => stocks.get(sku)?.price).filter((price): price is number => !!price && price > 0);
    const inStock = skus.filter(sku => stocks.get(sku)?.stock_status === "in_stock").length;
    result.push({ ...(actualParents.get(parent) ?? children[0]!), row_kind: "parent", parent_sku: null, product_id: parent, skus,
      variant_count: skus.length, in_stock_variants: inStock, stock_status: inStock ? "in_stock" : "out_of_stock",
      price_min: prices.length ? Math.min(...prices) : null, price_max: prices.length ? Math.max(...prices) : null });
  }
  return result;
}

export function createProductsMock(): SiteIndexApi["products"] {
  return {
    list: (id, query: ListQuery<ProductFilters>) => reply(() => selectRows(
      familyRows(id, Boolean(query.filters?.parent_only)), query,
      (row) => [row.handle, row.title, row.product_id, row.skus, row.category, row.categories, row.tags].join(" "),
      (row, filters) => {
        const stock = filters.stock as ProductFilters["stock"];
        const tag = filters.tag?.trim().toLowerCase();
        const category = filters.category as string | undefined;
        return (!stock || (stock === "in" ? row.stock_status === "in_stock" : stock === "out" ? row.stock_status === "out_of_stock" : row.stock_status === "preorder" || row.stock_status === "unknown"))
          && (!filters.family_role || row.row_kind === filters.family_role)
          && (!filters.source || (row.source ?? "feed") === filters.source)
          && (!tag || row.tags.some((value) => value.trim().toLowerCase() === tag))
          && (!category || row.category === category || row.categories.includes(category));
      },
      "handle", (row) => row.handle,
    )),
    get: (id, handle) => reply<ProductFull>(() => {
      const product = familyRows(id, true).find(row => row.handle === handle && row.row_kind === "parent")
        ?? mockProductRows(id).find(row => row.handle === handle);
      if (!product) throw { code: "UNKNOWN", message: "找不到指定产品", detail: handle };
      const key = projectKey(id);
      const skuIds = new Set(product.skus);
      const skus = recordsByProject[key].filter(row => skuIds.has(row.sku));
      const variants = rowsByProject[key].filter((row) => skuIds.has(row.sku)).sort((left, right) => left.sku < right.sku ? -1 : left.sku > right.sku ? 1 : 0).map((row) => ({
        sku: row.sku,
        title: row.title,
        stock_status: row.stock_status,
        since: row.since,
        days_in_status: row.days_in_status,
        price: row.price,
        history_30d: row.history_30d,
        online_rate_30d: row.online_rate_30d,
      }));
      const seoPage = seoPages.find((page) => page.url === product.url);
      return {
        product, skus, variants, details: null,
        seo: seoPage
          ? { url: seoPage.url, title: seoPage.title, robots_meta: seoPage.robots_meta, schema_types: seoPage.schema_types, google_indexed: seoPage.google_indexed ?? null }
          : null,
      };
    }),
    skuBrief: (id, sku) => reply(() => {
      const record = recordsByProject[projectKey(id)].find((item) => item.sku === sku);
      const stock = rowsByProject[projectKey(id)].find((item) => item.sku === sku) ?? null;
      return { data: record ? { sku: record, stock } : null, metadata: scenarioMetadata(record ? stock ? [] : ["stock"] : ["sku"]) };
    }),
    changes: (_id, sku) => reply(() => ({
      data: fixtures.events.filter((event) => !sku || event.sku === sku).map((event): InventoryEvent => ({ ...event, type: event.type as InventoryEvent["type"] })),
      metadata: scenarioMetadata(),
    })),
    groupFamily: (id, sku) => reply(() => {
      const records = recordsByProject[projectKey(id)];
      const record = records.find((item) => item.sku === sku);
      const { rows } = mockSkuFamilies(id);
      const stock = rows.find((item) => item.sku === sku);
      const child_skus = rows.filter((item) => item.parent_sku === sku).map((item) => item.sku).sort();
      return { data: record ? {
        sku, role: stock?.parent_sku ? "child" as const : child_skus.length ? "parent" as const : "single" as const,
        parent_sku: stock?.parent_sku ?? null, child_skus, collision: null,
      } : null, metadata: scenarioMetadata(record ? [] : ["sku"]) };
    }),
    setTags: (id, handle, tags) => reply(() => {
      tagsByHandle.set(id + ":" + handle, [...new Set(tags)]);
      tags.forEach((tag) => tagNamesByProject[projectKey(id)].add(tag));
      return tagsByHandle.get(id + ":" + handle) ?? [];
    }),
    listTags: (id) => reply(() => [...tagNamesByProject[projectKey(id)]].sort().map((tag) => ({ tag, products: mockProductRows(id).filter((row) => row.tags.includes(tag)).length }))),
    createTag: (id, tag) => reply(() => { tagNamesByProject[projectKey(id)].add(tag); return [...tagNamesByProject[projectKey(id)]].sort().map((item) => ({ tag: item, products: mockProductRows(id).filter((row) => row.tags.includes(item)).length })); }),
    deleteTag: (id, tag) => reply(() => {
      tagNamesByProject[projectKey(id)].delete(tag);
      for (const product of mockProductRows(id)) {
        const current = tagsByHandle.get(id + ":" + product.handle) ?? product.tags;
        tagsByHandle.set(id + ":" + product.handle, current.filter((item) => item !== tag));
      }
      return [...tagNamesByProject[projectKey(id)]].sort().map((item) => ({ tag: item, products: mockProductRows(id).filter((row) => row.tags.includes(item)).length }));
    }),
    exportCsv: (id) => reply("mock:/exports/" + id + "-products.csv"),
  };
}
