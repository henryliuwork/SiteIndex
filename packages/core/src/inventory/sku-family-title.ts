import type { SkuRecord } from "@siteindex/shared";
import { compareKeys } from "../io/compare";

export type FamilyRecord = Pick<SkuRecord, "sku" | "status"> & Partial<Pick<SkuRecord,
  "title" | "parent_sku" | "product_id" | "url" | "handle" | "category" | "variant_title" | "attributes" | "source">>;

export function safeCommonSkuStem(skus: readonly string[]): string {
  const first = skus[0];
  if (!first) return "";
  const model = /^([A-Za-z]{2,8}\d{2,6}CP)(?=[-_]?[A-Za-z0-9])/i;
  const anchor = model.exec(first)?.[1];
  if (anchor && skus.every((sku) => model.exec(sku)?.[1]?.toLowerCase() === anchor.toLowerCase())) return anchor;
  const key = first.toLowerCase();
  let len = first.length;
  for (const sku of skus) {
    const other = sku.toLowerCase();
    let i = 0;
    while (i < len && key[i] === other[i]) i++;
    len = i;
  }
  // 型号或变体序号只能整段保留，不能在共同的首位数字处截断。
  if (len && /\d/.test(first[len - 1]!) && skus.some((sku) => sku.length > len && /\d/.test(sku[len]!))) {
    while (len && /\d/.test(first[len - 1]!)) len--;
  }
  return first.slice(0, len).replace(/[-_./\s]+$/u, "");
}

export function isPlausibleVariantStem(stem: string, skus: readonly string[]): boolean {
  const shortest = Math.min(...skus.map((sku) => sku.length));
  if (stem.length < 3 || stem.length >= shortest || stem.length < shortest * 0.5) return false;
  const letters = /^[A-Za-z]+$/.test(stem);
  let parents = 0;
  for (const sku of skus) {
    const rest = sku.slice(stem.length).replace(/^[-_./]/, "");
    if (letters && /^\d/.test(rest)) return false;
    if (/.+CP$/i.test(rest) && ++parents >= 2) return false;
  }
  return true;
}

const clean = (text: string) => /  |[^\S ]/u.test(text) ? text.trim().replace(/\s+/gu, " ") : text.trim();
const bracket = /(?:\(([^()]+)\)|\[([^\[\]]+)\]|（([^（）]+)）)$/u;
const separator = / [-–—|/:] |, /gu;
const twoWords = /[a-z][^a-z]+[a-z]/i;
const threeWords = /[a-z][^a-z]+[a-z]+[^a-z]+[a-z]/i;
const longTail = /(?:\S+\s+){4}\S/u;
const han = (text: string) => text.match(/\p{Script=Han}/gu)?.length ?? 0;

export function splitFamilyTitle(title: string) {
  const match = bracket.exec(title);
  if (match) return { stem: title.slice(0, match.index).trim(), tail: (match[1] ?? match[2] ?? match[3]!).trim() };
  let end = -1;
  let start = 0;
  let part;
  while ((part = separator.exec(title))) {
    end = part.index;
    start = separator.lastIndex;
  }
  return end < 0 ? null : { stem: title.slice(0, end), tail: title.slice(start) };
}

export function deriveFamilyTitle(titles: readonly string[], fallback: string): string {
  if (titles.length < 2) return fallback;
  const stem = splitFamilyTitle(clean(titles[0]!))?.stem;
  return stem && stem.length >= 6 && titles.every((title) =>
    splitFamilyTitle(clean(title))?.stem.toLowerCase() === stem.toLowerCase()) ? stem : fallback;
}

const variant = /\b(?:red|green|blue|black|white|gray|grey|yellow|pink|purple|orange|brown|beige|silver|gold|bronze|copper|navy|teal|clear|natural|multicolor|ivory|cream|tan|turquoise|maroon|olive|khaki|xxs|xs|s|m|l|xl|xxl|xxxl|[2-5]xl|small|medium|large|mini|standard|plus|tall|short|wide|narrow|single|double|triple|left|right|warm|cool)\b|[红绿蓝黑白灰黄紫橙粉金银]色|\d+\s*(?:(?:pack|pk|pcs|set|ct|count|pair)s?\b|件|装|只|个)|\d+(?:\.\d+)?\s*(?:(?:oz|ml|l|gal|lb|lbs|kg|g|inch|in|ft|cm|mm|m|w|v|ah)\b|"|'')/i;
type Entry = { row: FamilyRecord; title: string; tail: string };

export function isVariantLabel(value: string) {
  return variant.test(value);
}

function variantEvidence(entries: Entry[]) {
  const categories = new Set(entries.map(({ row }) => row.category?.trim() || "uncategorized"));
  if (categories.size > 1) return false;
  const distinct = (values: string[]) => values.every(Boolean) && new Set(values.map((v) => v.toLowerCase())).size === values.length;
  return distinct(entries.map(({ row }) => row.variant_title?.trim() ?? ""))
    || distinct(entries.map(({ row: { attributes: a } }) =>
      [a?.color, a?.size, a?.material, a?.pattern].map((s) => s?.trim()).join("|").replace(/^\|+$/, "")))
    || distinct(entries.map(({ tail }) => !longTail.test(tail) && isVariantLabel(tail) ? tail : ""));
}

// 显式主干只匹配一次。其余标题按词界生成至多三个候选，长主干优先，避免全库两两比较。
export function groupByTitle(active: ReadonlyMap<string, FamilyRecord>, ids: string[],
  available: (sku: string) => boolean, add: (parent: string, members: string[]) => void) {
  const entries: Entry[] = [];
  const byTitle = new Map<string, string>();
  const bySku = new Map<string, string>();
  const explicit = new Map<string, Entry[]>();
  for (const sku of ids) {
    const key = sku.toLowerCase();
    bySku.set(key, sku);
    if (!available(sku)) continue;
    const row = active.get(sku)!;
    const title = clean(row.title ?? "").toLowerCase();
    if (!title) continue;
    byTitle.set(title, byTitle.has(title) ? "" : sku);
    if (row.source === "page") continue;
    const parts = splitFamilyTitle(title);
    const entry = { row, title, tail: parts?.tail ?? "" };
    entries.push(entry);
    if (!parts) continue;
    const { stem, tail } = parts;
    if (stem.length < 6 || stem.length < title.length * 0.55 || !tail || tail.length > 36 || longTail.test(tail)
      || (!twoWords.test(stem) && han(stem) < 4)) continue;
    const batch = explicit.get(stem);
    if (batch) batch.push(entry);
    else explicit.set(stem, [entry]);
  }

  function tryGroup(stem: string, batch: Entry[], separated: boolean) {
    const members = batch.filter(({ row }) => available(row.sku));
    const real = separated && byTitle.get(stem);
    const parent = real && available(real) ? real : undefined;
    if (!members.length || (members.length < 2 && !parent)) return;
    if (!variantEvidence(separated ? members : members.map((entry) =>
      ({ ...entry, tail: entry.title.slice(stem.length).trim() })))) return;
    const first = members[0]!.row;
    const skus = members.map(({ row }) => row.sku);
    const prefix = safeCommonSkuStem(parent && skus.length === 1 ? [parent, ...skus] : skus);
    if (parent && skus.length === 1 && prefix !== parent) return;
    const affinity = isPlausibleVariantStem(prefix, skus);
    if (skus.filter((sku) => /.+CP$/i.test(sku)).length >= 2) return;
    if (!affinity && (!separated || !/^[a-z0-9]{2}/i.test(prefix) || (!threeWords.test(stem) && han(stem) < 6)
      || (/^[a-z]+$/i.test(prefix) && skus.some((sku) => /^[-_./]?\d/.test(sku.slice(prefix.length)))))) return;
    const existing = bySku.get(prefix.toLowerCase());
    const page = existing && active.get(existing)?.source === "page" ? existing : undefined;
    const key = parent || (affinity && (!existing || page) ? page || prefix : first.handle?.trim() || first.product_id?.trim());
    if (key && available(key) && (key === parent || key === page || !active.has(key) || skus.includes(key))) add(key, skus);
  }

  for (const [stem, batch] of explicit) tryGroup(stem, batch, true);
  const candidates = new Map<string, Entry[]>();
  const remaining = entries.filter(({ row }) => available(row.sku));
  for (const entry of remaining.sort((a, b) => compareKeys(a.title, b.title))) {
    const title = entry.title;
    let end = title.length;
    for (let i = 0; i < 3; i++) {
      end = /\p{Script=Han}/u.test(title[end - 1]!) ? end - 1 : title.lastIndexOf(" ", end - 1);
      if (end < 12 || end < title.length * 0.65) break;
      const stem = title.slice(0, end).trimEnd();
      if (!threeWords.test(stem) && han(stem) < 6) break;
      const batch = candidates.get(stem) ?? [];
      batch.push(entry);
      candidates.set(stem, batch);
    }
  }
  for (const [stem, batch] of [...candidates].sort(([a], [b]) => b.length - a.length)) {
    if (batch.length > 1 && batch.some((entry) => entry.title !== batch[0]!.title)) tryGroup(stem, batch, false);
  }
}
