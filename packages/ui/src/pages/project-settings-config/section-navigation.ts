export type ConfigGroupId =
  | "brand-info"
  | "data-crawl"
  | "content-processing"
  | "seo-config"
  | "edm-config"
  | "mcp-config"
  | "files";

export type ConfigSectionId =
  | "basic"
  | "brand"
  | "readme"
  | "source"
  | "crawl"
  | "blog-recognition"
  | "sku-grouping"
  | "watched-categories"
  | "categories"
  | "seo"
  | "seo-gsc"
  | "edm"
  | "integrations"
  | "mcp"
  | "files";

export type ConfigSectionLink = readonly [ConfigSectionId, string];

type ConfigSectionGroup = { id: ConfigGroupId; label: string; sections: readonly ConfigSectionLink[] };

export const configSectionGroups: readonly ConfigSectionGroup[] = [
  { id: "brand-info", label: "品牌信息", sections: [["basic", "站点与市场"], ["brand", "品牌定位"], ["readme", "项目说明（README）"]] },
  { id: "data-crawl", label: "数据抓取", sections: [["source", "商品数据源（GMC Feed）"], ["crawl", "站点地图与抓取策略"]] },
  { id: "content-processing", label: "内容处理", sections: [["sku-grouping", "父子 SKU 聚合规则"], ["blog-recognition", "博客内容识别"], ["watched-categories", "库存页重点关注分类"], ["categories", "分类设置"]] },
  { id: "seo-config", label: "SEO配置", sections: [["seo", "关键词与竞争监控"]] },
  { id: "edm-config", label: "EDM配置", sections: [["edm", "选品规则与促销档位"]] },
  { id: "mcp-config", label: "MCP配置", sections: [["mcp", "MCP 服务列表"], ["integrations", "外部工具绑定（LinkFlow）"]] },
  { id: "files", label: "本地文件", sections: [["files", "本地文件校验"]] },
] as const;

export const configSectionLinks: readonly ConfigSectionLink[] = configSectionGroups.flatMap(({ sections }) => sections);

export const configSectionIds = configSectionLinks.map(([sectionId]) => sectionId);

export function configSectionsForGroup(groupId: ConfigGroupId): readonly ConfigSectionLink[] {
  const group = configSectionGroups.find(({ id }) => id === groupId);
  return group?.sections as readonly ConfigSectionLink[] ?? [];
}

export function configGroupForSection(sectionId: ConfigSectionId): ConfigGroupId {
  // 分析快照是卡片内的深链锚点，不单列为导航区块。
  if (sectionId === "seo-gsc") return "seo-config";
  return configSectionGroups.find(({ sections }) => sections.some(([id]) => id === sectionId))!.id;
}

export function isConfigSectionId(value: string | null): value is ConfigSectionId {
  return value === "seo-gsc" || configSectionIds.some((sectionId) => sectionId === value);
}

export function scrollToConfigSection(sectionId: ConfigSectionId, root: Pick<Document, "getElementById"> = document): boolean {
  const section = root.getElementById(sectionId);
  if (!section) return false;
  section.scrollIntoView({ block: "start" });
  return true;
}
