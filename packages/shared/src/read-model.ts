import type { ISODate, ISODateTime, Severity } from "./models";
import type { PathKey } from "./paths";

/** Read-only query data source. `kind` is a stable lowercase identifier, not a URL or credential. */
export interface ScenarioSource {
  kind: string;
  /** Optional display-safe label; do not include account identifiers, credentials, or raw service responses. */
  label?: string;
}

export type ScenarioDataQuality = "complete" | "partial" | "unreliable";

/** A sanitized data-quality issue; raw response bodies and credentials must never cross the API boundary. */
export interface ScenarioAnomaly {
  code: string;
  severity: "warning" | "unreliable";
  message: string;
  field?: string;
}

/** Shared provenance and quality metadata for read-only scenario results. */
export interface ScenarioResultMetadata {
  sources: ScenarioSource[];
  collected_at: ISODateTime | null;
  missing_fields: string[];
  quality: ScenarioDataQuality;
  anomalies: ScenarioAnomaly[];
}

/** JSON-serializable envelope; `data: null` means the query has no usable result. */
export interface ScenarioQueryResult<T> {
  data: T | null;
  metadata: ScenarioResultMetadata;
}

/**
 * User-maintained lifecycle for a rule finding; independent of whether the rule matches again.
 * open=待处理, in_progress=进行中, pending_review=待复核, done=已完成, ignored=已忽略.
 */
export type TodoManualStatus = "open" | "in_progress" | "pending_review" | "done" | "ignored";

/** Rule output. `dedupe_key` is an opaque, stable join key derived from rule and canonical subject identity. */
export interface TodoRuleFinding {
  dedupe_key: string;
  rule_id: string;
  subject: { kind: string; key: string; label?: string };
  title: string;
  detail?: string;
  severity?: Severity;
  /** Non-empty references to source records; path is a PATHS key resolved for the project's layout. */
  sources: [TodoRuleSourceReference, ...TodoRuleSourceReference[]];
  first_seen_at: ISODateTime;
  /** Updated only when this finding is observed, never from a partial or failed scan. */
  last_seen_at: ISODateTime;
}

/** Traceable reference to the source file and record that supports a rule finding. */
export interface TodoRuleSourceReference {
  path: PathKey;
  record_key: string;
  collected_at: ISODateTime;
}

/** Current manual state and note; rule regeneration preserves both. */
export interface TodoManualState {
  dedupe_key: string;
  status: TodoManualStatus;
  note: string | null;
  updated_at: ISODateTime;
  /** Persisted timestamp from a complete trusted scan that confirmed this finding was absent; cleared on reappearance. */
  absence_confirmed_at?: ISODateTime | null;
  /** Inclusive project business date for a deferred active decision. Omitted when not deferred. */
  deferred_until?: ISODate;
  /** Required together with deferred_until; user-maintained context for the decision. */
  defer_reason?: string;
}

/** Source evidence captured when a due deferral is moved to pending_review. */
export interface TodoReviewEvidence {
  /** Time of the complete scan that observed the finding. */
  observed_at: ISODateTime;
  /** Existing source keys and collection timestamps from the finding that triggered review. */
  sources: [TodoRuleSourceReference, ...TodoRuleSourceReference[]];
}

/** Append-only review event. Note, status, deferral, and evidence remain explicit and serializable. */
export type TodoManualHistoryEntry =
  | {
      event_id: string;
      dedupe_key: string;
      action: "status_changed";
      from_status: TodoManualStatus | null;
      to_status: TodoManualStatus;
      changed_at: ISODateTime;
    }
  | {
      event_id: string;
      dedupe_key: string;
      action: "note_changed";
      note: string | null;
      changed_at: ISODateTime;
    }
  | {
      event_id: string;
      dedupe_key: string;
      /** A renewed rule match reopens a completed todo for human review. */
      action: "rule_reopened";
      from_status: "done";
      to_status: "pending_review";
      rule_id: string;
      /** Timestamp when a complete trusted scan confirmed this rule finding was absent. */
      absence_confirmed_at: ISODateTime;
      changed_at: ISODateTime;
    }
  | {
      event_id: string;
      dedupe_key: string;
      /** to_deferred_until=null explicitly cancels; a deferral change does not change status. */
      action: "defer_changed";
      from_status: TodoManualStatus;
      to_status: TodoManualStatus;
      from_deferred_until: ISODate | null;
      to_deferred_until: ISODate | null;
      from_defer_reason: string | null;
      to_defer_reason: string | null;
      changed_at: ISODateTime;
    }
  | {
      event_id: string;
      dedupe_key: string;
      /** Only a due active decision with fresh evidence from a complete scan enters review. */
      action: "defer_reviewed";
      from_status: "open" | "in_progress";
      to_status: "pending_review";
      deferred_until: ISODate;
      defer_reason: string;
      evidence: TodoReviewEvidence;
      changed_at: ISODateTime;
    };

/** Current rule result joined to its separately stored manual lifecycle. */
export interface ProjectTodo {
  finding: TodoRuleFinding;
  state: TodoManualState;
}

/** Only complete means all required rule sources were read and trusted for absence conclusions. */
export type TodoRuleScanStatus = "not_run" | "complete" | "partial" | "failed";

export interface TodoRuleScanSummary {
  /** complete means every required rule source was readable, complete, and trusted for absence conclusions. */
  status: TodoRuleScanStatus;
  evaluated_at: ISODateTime | null;
}

/** Snapshot of current findings plus the scan quality needed to interpret missing findings safely. */
export interface ProjectTodosResult {
  items: ProjectTodo[];
  scan: TodoRuleScanSummary;
}

/** At least one manual field must be supplied; note=null clears the note and deferred_until=null cancels deferral. */
export type UpdateTodoManualInput =
  | { dedupe_key: string; status: TodoManualStatus; note?: string | null; deferred_until?: never; defer_reason?: never }
  | { dedupe_key: string; status?: never; note: string | null; deferred_until?: never; defer_reason?: never }
  | { dedupe_key: string; status?: never; note?: never; deferred_until: ISODate; defer_reason: string }
  | { dedupe_key: string; status?: never; note?: never; deferred_until: null; defer_reason?: never };

export type TodoRuleModule = "products" | "seo" | "blog" | "edm" | "runs" | "custom";

/** A built-in or user-defined todo detection rule shown in the Todo rule configuration drawer. */
export interface TodoRuleConfigItem {
  id: string;
  name: string;
  module: TodoRuleModule;
  description?: string;
  /** Detailed human-readable rule judgment logic / threshold criteria. */
  condition?: string;
  severity: Severity;
  builtin: boolean;
  enabled: boolean;
}

/** Payload persisted to project todoRules JSON. Built-in rules can be toggled; custom rules can be created/edited/deleted. */
export interface SaveTodoRulesInput {
  disabled_builtin_ids: string[];
  custom_rules: Omit<TodoRuleConfigItem, "builtin">[];
}

export type InventoryTimelineRange = 30 | 60 | 90 | 180 | 365 | "all";

export interface InventoryTimelineSegment {
  start_date: string;
  end_date: string;
  /** Dominant status for this day or period ("i"=in_stock, "o"=out_of_stock, "p"=preorder, "."=no_data, "u"=unknown). */
  code: "i" | "o" | "p" | "u" | ".";
  in_stock_days: number;
  out_of_stock_days: number;
  preorder_days: number;
  unknown_days: number;
  no_data_days: number;
  /** Optional concise note of events that occurred in this day/period. */
  events?: string[];
}

export interface InventorySkuTimeline {
  sku: string;
  range: InventoryTimelineRange;
  granularity: "day" | "period";
  start_date: string;
  end_date: string;
  online_rate: number | null;
  segments: InventoryTimelineSegment[];
}

export interface SeoIndexHistoryEntry {
  url: string;
  checked_at: string;
  indexed: boolean;
  previous_indexed: boolean | null;
  changed: boolean;
  source?: "browser" | "manual";
}
