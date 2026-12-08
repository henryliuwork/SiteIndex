/** Rejects unsafe URLs and Magento placeholders before choosing a product image. */
export function sanitizeProductImageUrl(value: string | null | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password
      || /\/Magento_Catalog\/images\/product\/placeholder\//i.test(url.pathname)
      || /\/static\/version\d+\/graphql\/_view\//i.test(url.pathname)) return null;
    return url.href;
  } catch { return null; }
}

export function productSourceImage(image: string | null | undefined, gallery: readonly string[] = [],
  normalize: (value: string | null | undefined) => string | null = sanitizeProductImageUrl): string | null {
  return [image, ...gallery].map((url) => normalize(sanitizeProductImageUrl(url))).find((url) => url !== null) ?? null;
}
