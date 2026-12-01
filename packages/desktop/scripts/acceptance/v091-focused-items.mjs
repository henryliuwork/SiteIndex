export const V091_BASELINE_MODE = "compatibility-only";

export const V091_FOCUSED_ITEMS = Object.freeze([
  {
    id: 87,
    key: "daily-force-retry",
    baselineChecks: ["synthetic-project-loads", "daily-history-is-readable"],
    candidateChecks: ["guard-abort-is-structured", "history-exposes-exit-code", "cancel-does-not-run", "confirmed-retry-runs-once", "normal-guard-remains-active"],
  },
  {
    id: 88,
    key: "simple-sku-grouping",
    baselineChecks: ["legacy-advanced-rule-remains-readable", "source-skus-remain-unchanged"],
    candidateChecks: ["suffix-mode-groups-case-insensitively", "delimiter-mode-groups-before-first-separator", "no-self-child-or-source-mutation"],
  },
  {
    id: 89,
    key: "multiline-sitemap",
    baselineChecks: ["existing-sitemap-values-survive-upgrade"],
    candidateChecks: ["textarea-supports-multiple-lines", "focused-draft-saves", "restart-readback-matches"],
  },
  {
    id: 90,
    key: "six-project-settings-groups",
    baselineChecks: ["legacy-settings-load", "all-legacy-values-survive-upgrade"],
    candidateChecks: ["six-groups-are-available", "legacy-deep-links-resolve", "cross-group-drafts-survive-switching"],
  },
]);

export const V091_FOCUSED_ITEM_IDS = Object.freeze(V091_FOCUSED_ITEMS.map(({ id }) => id));
