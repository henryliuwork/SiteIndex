import type { SkuRecord } from "@siteindex/shared";
import { compareKeys } from "../io/compare";

export type FamilyRecord = Pick<SkuRecord, "sku" | "status"> & Partial<Pick<SkuRecord,
  "title" | "parent_sku" | "product_id" | "url" | "handle" | "category" | "variant_title" | "attributes">>;

const clean = (text: string) => /  |[^\S ]/u.test(text) ? text.trim().replace(/\s+/gu, " ") : text.trim();
const bracket = /(?:\(([^()]+)\)|\[([^\[\]]+)\]|（([^（）]+)）)$/u;
const separator = / [-–—|/:] |, /gu;
const twoWords = /[a-z][^a-z]+[a-z]/i;
const threeWords = /[a-z][^a-z]+[a-z]+[^a-z]+[a-z]/i;
const longTail = /(?:[a-z]+[^a-z]+){5}[a-z]/i;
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

const variant = /\b(?:red|green|blue|black|white|gray|grey|yellow|pink|purple|orange|brown|beige|silver|gold|bronze|copper|navy|teal|clear|natural|multicolor|xs|s|m|l|xl|xxl)\b|[红绿蓝黑白灰黄紫橙粉金银]色|\d+\s*(?:pack|pk|pcs|set|ct|件|装)|\d+(?:\.\d+)?\s*(?:oz|ml|l|inch|in|ft|cm|mm)\b/i;
type Entry = { row: FamilyRecord; title: string; tail: string; key: string };

function variantEvidence(entries: Entry[]) {
  const category = entries[0]!.row.category?.trim();
  if (!category || entries.some(({ row }) => row.category?.trim() !== category)) return false;
  const distinct = (values: string[]) => values.every(Boolean) && new Set(values.map((v) => v.toLowerCase())).size === values.length;
  return distinct(entries.map(({ row }) => row.variant_title?.trim() ?? ""))
    || distinct(entries.map(({ row: { attributes: a } }) =>
      [a?.color, a?.size, a?.material, a?.pattern].map((s) => s?.trim()).join("|").replace(/^\|+$/, "")))
    || distinct(entries.map(({ tail }) => variant.test(tail) ? tail : ""));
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
    const parts = splitFamilyTitle(title);
    const entry = { row, title, tail: parts?.tail ?? "", key };
    entries.push(entry);
    if (!parts) continue;
    const { stem, tail } = parts;
    if (stem.length < 6 || stem.length < title.length * 0.55 || !tail || tail.length > 36 || longTail.test(tail)
      || (!twoWords.test(stem) && han(stem) < 4)) continue;
    const batch = explicit.get(stem);
    if (batch) batch.push(entry);
    else explicit.set(stem, [entry]);
  }
  for (const { title, row } of entries) {
    if (explicit.has(title)) byTitle.set(title, byTitle.has(title) ? "" : row.sku);
  }

  function tryGroup(stem: string, batch: Entry[], separated: boolean) {
    const members = separated && !byTitle.size ? batch : batch.filter(({ row }) => available(row.sku));
    const real = separated && byTitle.get(stem);
    const parent = real && available(real) ? real : undefined;
    if (!members.length || (members.length < 2 && !parent)) return;
    const first = members[0]!.row;
    let prefix = members[0]!.key;
    let shortest = prefix.length;
    for (let index = 1; index < members.length; index++) {
      const key = members[index]!.key;
      shortest = Math.min(shortest, key.length);
      let i = 0;
      while (i < prefix.length && prefix[i] === key[i]) i++;
      prefix = prefix.slice(0, i);
    }
    prefix = prefix.replace(/[-_./\s]+$/u, "");
    // 只有一个变体时，不能把它自身的完整 SKU 当成共同前缀。
    if (members.length === 1 && parent) {
      if (!prefix.startsWith(parent.toLowerCase())) return;
      prefix = parent.toLowerCase();
    }
    const affinity = prefix.length >= 3 && prefix.length >= shortest * 0.5;
    if (prefix.length < shortest * 0.6 && /^[a-z]+$/.test(prefix)
      && members.every(({ row }) => /^\d{2,}$/.test(row.sku.slice(prefix.length)))) return;
    if (!affinity && !(separated && /^[a-z0-9]{2}/.test(prefix) && (threeWords.test(stem) || han(stem) >= 6)
      && variantEvidence(members))) return;
    const existing = bySku.get(prefix);
    const inCluster = existing && members.some(({ row }) => row.sku === existing);
    const key = parent || (inCluster ? existing : !existing && affinity ? first.sku.slice(0, prefix.length)
      : first.handle?.trim() || first.product_id?.trim());
    if (key && available(key) && (key === parent || !active.has(key) || members.some(({ row }) => row.sku === key))) {
      add(key, members.map(({ row }) => row.sku));
    }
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
