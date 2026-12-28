import type { SkuGroupingConfig, SkuGroupingRule, SkuRuleExample } from "@siteindex/shared";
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
      context.withProject(args[0], (id) => context.core.sku.suggestRule!(id, args[1] as SkuRuleExample[])),
  };
}
