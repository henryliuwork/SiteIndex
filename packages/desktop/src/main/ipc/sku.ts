import type { SkuGroupingConfig, SkuGroupingRule, SkuRuleExample, SkuRuleSuggestionOptions } from "@siteindex/shared";
import type { IpcHandlerImplementations } from "../ipc-registry.js";
import type { IpcContext } from "./context.js";

export function createSkuHandlers(context: IpcContext): IpcHandlerImplementations {
  return {
    "sku.previewGrouping": (...args) =>
      context.withProject(args[0], (id) => context.core.sku.previewGrouping(id, args[1] as SkuGroupingRule)),
    "sku.previewFamilies": (...args) =>
      context.withProject(args[0], (id) => {
        const config = args[1] as SkuGroupingConfig;
        return context.core.sku.previewFamilies
          ? context.core.sku.previewFamilies(id, config)
          : context.core.sku.previewGrouping(id, config.rule);
      }),
    "sku.suggestRule": (...args) =>
      context.withProject(args[0], (id) => {
        const examples = args[1] as SkuRuleExample[];
        const options = args[2] as SkuRuleSuggestionOptions | undefined;
        return options === undefined
          ? context.core.sku.suggestRule!(id, examples)
          : context.core.sku.suggestRule!(id, examples, options);
      }),
  };
}
