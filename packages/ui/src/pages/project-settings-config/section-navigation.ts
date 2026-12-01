export type ConfigGroupId = "basic-brand" | "sources-crawl" | "products-categories" | "content-marketing" | "integrations" | "files";
export type ConfigSectionId = "basic" | "brand" | "source" | "crawl" | "blog-recognition" | "sku-grouping" | "watched-categories" | "categories" | "seo" | "edm" | "integrations" | "files";
export type ConfigSectionLink = readonly [ConfigSectionId, string];

type ConfigSectionGroup = { id: ConfigGroupId; label: string; sections: readonly ConfigSectionLink[] };

export const configSectionGroups: readonly ConfigSectionGroup[] = [
  { id: "basic-brand", label: "基本与品牌", sections: [["basic", "基本信息"], ["brand", "品牌"]] },
  { id: "sources-crawl", label: "数据源与抓取", sections: [["source", "数据源"], ["crawl", "抓取"], ["blog-recognition", "博客识别"]] },
  { id: "products-categories", label: "产品与分类", sections: [["sku-grouping", "父子 SKU"], ["watched-categories", "关注分类"], ["categories", "分类识别"]] },
  { id: "content-marketing", label: "内容与营销", sections: [["seo", "SEO"], ["edm", "EDM"]] },
  { id: "integrations", label: "集成", sections: [["integrations", "集成与预留数据源"]] },
  { id: "files", label: "本地文件", sections: [["files", "本地文件校验"]] },
] as const;

export const configSectionLinks: readonly ConfigSectionLink[] = configSectionGroups.flatMap(({ sections }) => sections);

export const configSectionIds = configSectionLinks.map(([sectionId]) => sectionId);

export function configSectionsForGroup(groupId: ConfigGroupId): readonly ConfigSectionLink[] {
  const group = configSectionGroups.find(({ id }) => id === groupId);
  return group?.sections as readonly ConfigSectionLink[] ?? [];
}

export function configGroupForSection(sectionId: ConfigSectionId): ConfigGroupId {
  return configSectionGroups.find(({ sections }) => sections.some(([id]) => id === sectionId))!.id;
}

export function isConfigSectionId(value: string | null): value is ConfigSectionId {
  return configSectionIds.some((sectionId) => sectionId === value);
}

export function scrollToConfigSection(sectionId: ConfigSectionId, root: Pick<Document, "getElementById"> = document): boolean {
  const section = root.getElementById(sectionId);
  if (!section) return false;
  section.scrollIntoView({ block: "start" });
  return true;
}
