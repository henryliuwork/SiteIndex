/** Match the Article family independently of FAQ, including schema.org URLs. */
export function hasArticleSchema(types: readonly string[]): boolean {
  return types.some((type) => /article|blogposting/i.test(type));
}
