import { Link, useParams } from "react-router-dom";
import type { ReactNode } from "react";
import type { PathKey, ProjectTodo, TodoManualHistoryEntry, TodoManualStatus } from "@siteindex/shared";
import {
  Button,
  Chip,
  Drawer,
  DrawerKeyValueList,
  DrawerList,
  DrawerSection,
  DrawerState,
  Input,
  Notice,
  Select,
  formatDateTime,
} from "../../components";

const statusLabels: Record<TodoManualStatus, string> = {
  open: "待处理",
  in_progress: "进行中",
  pending_review: "待复核",
  done: "已完成",
  ignored: "已忽略",
};

const statusTones: Record<TodoManualStatus, "neutral" | "info" | "warn" | "ok"> = {
  open: "warn",
  in_progress: "info",
  pending_review: "warn",
  done: "ok",
  ignored: "neutral",
};

const pathLabels: Partial<Record<PathKey, string>> = {
  skus: "SKU 主表",
  productDetails: "产品详情",
  inventoryLatest: "最新库存",
  seoPages: "SEO 页面",
  seoIssues: "SEO 问题",
  seoLinks: "站内链接",
  blogIndex: "博客索引",
  skuMedia: "手动首图",
  skuTags: "SKU 标签",
  edmCampaigns: "EDM 活动记录",
  productsView: "产品合并视图",
  skuStockView: "SKU 库存视图",
};


export function todoSourcePath(id: string, kind: string, key: string): string | null {
  const base = `/p/${encodeURIComponent(id)}`;
  const value = encodeURIComponent(key);
  if (["sku", "sku_group", "product", "skus", "productDetails", "inventoryLatest", "skuMedia", "skuTags", "productsView", "skuStockView"].includes(kind)) return `${base}/products?q=${value}&sku=${value}`;
  if (["seo_page", "seo_issue", "page", "url", "seoPages", "seoIssues", "seoLinks"].includes(kind)) return `${base}/seo?q=${value}`;
  if (["blog", "blog_post", "article", "blogIndex"].includes(kind)) return `${base}/content?q=${value}&article=${value}`;
  if (kind === "job") return `${base}/runs?job=${value}`;
  if (["run", "runs", "runLog"].includes(kind)) return `${base}/runs?run=${value}`;
  if (["campaign", "edm", "edmCampaigns"].includes(kind)) return `${base}/edm?q=${value}`;
  return null;
}

export interface TodoDetailDrawerProps {
  todo: ProjectTodo | null;
  selectedKey?: string | null;
  hasUnsavedChanges?: boolean;
  onClose: () => void;
  ruleName: string;
  draftStatus: TodoManualStatus;
  onDraftStatusChange: (status: TodoManualStatus) => void;
  draftNote: string;
  onDraftNoteChange: (note: string) => void;
  hasUpdateApi: boolean;
  isUpdating: boolean;
  onSaveStatus: () => void;
  onSaveNote: () => void;
  draftDeferredUntil?: string;
  onDraftDeferredUntilChange?: (value: string) => void;
  draftDeferReason?: string;
  onDraftDeferReasonChange?: (value: string) => void;
  onSaveDeferral?: () => void;
  onCancelDeferral?: () => void;
  enableDeferral?: boolean;
  statusOptions?: readonly { value: TodoManualStatus; label: string }[];
  statusSelectAriaLabel?: string;
  noteTextareaAriaLabel?: string;
  showSources?: boolean;
  history?: {
    available: boolean;
    loading: boolean;
    error: unknown;
    entries: readonly TodoManualHistoryEntry[] | undefined;
    onRetry: () => void;
    renderLabel: (entry: TodoManualHistoryEntry) => string;
    renderIcon?: (entry: TodoManualHistoryEntry) => ReactNode;
  };
  onCopyInstruction?: (todo: ProjectTodo, mode: "execute" | "review" | "deferred") => void;
}

export function TodoDetailDrawer({
  todo,
  selectedKey,
  hasUnsavedChanges,
  onClose,
  ruleName,
  draftStatus,
  onDraftStatusChange,
  draftNote,
  onDraftNoteChange,
  hasUpdateApi,
  isUpdating,
  onSaveStatus,
  onSaveNote,
  draftDeferredUntil = "",
  onDraftDeferredUntilChange = () => undefined,
  draftDeferReason = "",
  onDraftDeferReasonChange = () => undefined,
  onSaveDeferral = () => undefined,
  onCancelDeferral = () => undefined,
  enableDeferral = false,
  statusOptions,
  statusSelectAriaLabel = "更新待办状态",
  noteTextareaAriaLabel = "编辑待办备注",
  showSources = true,
  history,
  onCopyInstruction,
}: TodoDetailDrawerProps) {
  const { id = "demo" } = useParams();
  const dirty = hasUnsavedChanges ?? Boolean(todo && (draftStatus !== todo.state.status || draftNote !== (todo.state.note ?? "")));
  const sourceLink = (kind: string, key: string, label: ReactNode) => {
    const to = todoSourcePath(id, kind, key);
    return to ? <Link to={to} onClick={(event) => { if (dirty && !window.confirm("放弃未保存的修改并打开来源？")) event.preventDefault(); }}>{label}</Link> : label;
  };
  const options = statusOptions ?? (Object.entries(statusLabels) as [TodoManualStatus, string][]).map(([value, label]) => ({ value, label }));
  const subjectText = todo ? (todo.finding.subject.label ?? todo.finding.subject.key) : "";

  return (
    <Drawer
      open={Boolean(selectedKey ?? todo)}
      hasUnsavedChanges={dirty}
      onOpenChange={(open) => { if (!open) onClose(); }}
      title={todo?.finding.title ?? "待办详情"}
      description={todo ? `${ruleName} · ${statusLabels[todo.state.status]}` : undefined}
      width="wide"
    >
      {!todo && <DrawerState empty emptyTitle="待办已不在最新结果中" />}
      {todo && (
          <div className="si-todo-detail">
            <DrawerSection title="状态与备注" actions={onCopyInstruction && todo.state.deferred_until
              ? <Button size="small" disabled={dirty || isUpdating} onClick={() => onCopyInstruction(todo, "deferred")}>复制暂缓说明</Button>
              : onCopyInstruction && todo.state.status === "pending_review"
              ? <Button size="small" disabled={dirty || isUpdating} onClick={() => onCopyInstruction(todo, "review")}>复制复核指令</Button>
              : onCopyInstruction && (todo.state.status === "open" || todo.state.status === "in_progress")
                ? <Button size="small" disabled={dirty || isUpdating} onClick={() => onCopyInstruction(todo, "execute")}>复制执行指令</Button>
                : undefined}>
            <DrawerKeyValueList
              items={[
                { label: "当前状态", value: <Chip tone={statusTones[todo.state.status]}>{statusLabels[todo.state.status]}</Chip> },
                { label: "规则来源", value: ruleName },
                { label: "对象", value: <>{sourceLink(todo.finding.subject.kind, todo.finding.subject.key, subjectText)} <span className="si-muted">({todo.finding.subject.kind})</span></> },
                { label: "首次发现", value: formatDateTime(todo.finding.first_seen_at) },
                { label: "最近发现", value: formatDateTime(todo.finding.last_seen_at) },
                { label: "备注", value: todo.state.note?.trim() || <span className="si-muted">尚无备注</span> },
              ]}
            />
            {todo.finding.detail && <p>{todo.finding.detail}</p>}
            {hasUpdateApi ? (
              <div className="si-todo-edit-controls">
                <div className="si-todo-edit-field">
                  <span>更新状态</span>
                  <div className="si-todo-edit-row">
                    <Select
                      ariaLabel={statusSelectAriaLabel}
                      value={draftStatus}
                      options={[...options]}
                      onValueChange={(value) => onDraftStatusChange(value as TodoManualStatus)}
                      disabled={isUpdating}
                    />
                    <Button
                      size="small"
                      variant="primary"
                      disabled={isUpdating || draftStatus === todo.state.status}
                      onClick={onSaveStatus}
                    >
                      {isUpdating ? "正在保存…" : "保存状态"}
                    </Button>
                  </div>
                </div>
                <div className="si-todo-edit-field">
                  <label htmlFor="si-todo-note-edit">备注</label>
                  <textarea
                    id="si-todo-note-edit"
                    aria-label={noteTextareaAriaLabel}
                    className="si-todo-note-input"
                    rows={4}
                    value={draftNote}
                    disabled={isUpdating}
                    onChange={(event) => onDraftNoteChange(event.target.value)}
                    placeholder="补充处理说明；留空保存会清除备注"
                  />
                  <div className="si-todo-edit-actions">
                    <Button
                      size="small"
                      variant="primary"
                      disabled={isUpdating || todo.state.note === (draftNote.trim() || null)}
                      onClick={onSaveNote}
                    >
                      {isUpdating ? "正在保存…" : "保存备注"}
                    </Button>
                  </div>
                </div>
              </div>
            ) : (
              <Notice tone="warn" title="待办编辑接口尚未接入">
                当前运行环境可以读取待办，但还没有提供状态与备注保存方法；编辑内容未启用。
              </Notice>
            )}
          </DrawerSection>

          {enableDeferral && hasUpdateApi && todo.state.deferred_until ? (
            <DrawerSection title="暂缓决定">
              <DrawerKeyValueList items={[
                { label: "暂缓至", value: todo.state.deferred_until },
                { label: "原因", value: todo.state.defer_reason || <span className="si-muted">未提供</span> },
              ]} />
              <Notice tone="info" title="暂缓期间不派发">证据不足或扫描不完整时保留此决定；满足到期复核条件后由 Core 转为待复核。</Notice>
              <div className="si-todo-edit-actions">
                <Button size="small" disabled={isUpdating} onClick={onCancelDeferral}>{isUpdating ? "正在保存…" : "取消暂缓"}</Button>
              </div>
            </DrawerSection>
          ) : enableDeferral && hasUpdateApi && !todo.state.deferred_until && (todo.state.status === "open" || todo.state.status === "in_progress") ? (
            <DrawerSection title="暂缓决定">
              <div className="si-todo-edit-field">
                <label htmlFor="si-todo-deferred-until">暂缓至</label>
                <Input
                  id="si-todo-deferred-until"
                  type="date"
                  value={draftDeferredUntil}
                  disabled={isUpdating}
                  onChange={(event) => onDraftDeferredUntilChange(event.target.value)}
                />
              </div>
              <div className="si-todo-edit-field">
                <label htmlFor="si-todo-defer-reason">原因</label>
                <textarea
                  id="si-todo-defer-reason"
                  aria-label="暂缓原因"
                  className="si-todo-note-input"
                  rows={2}
                  value={draftDeferReason}
                  disabled={isUpdating}
                  onChange={(event) => onDraftDeferReasonChange(event.target.value)}
                  placeholder="说明暂缓原因"
                />
              </div>
              <div className="si-todo-edit-actions">
                <Button
                  size="small"
                  variant="primary"
                  disabled={isUpdating || !draftDeferredUntil || !draftDeferReason.trim()}
                  onClick={onSaveDeferral}
                >
                  {isUpdating ? "正在保存…" : "保存暂缓"}
                </Button>
              </div>
            </DrawerSection>
          ) : null}

          {showSources && todo.finding.sources.length > 0 && (
            <DrawerSection title="规则依据" meta={`${todo.finding.sources.length} 条`}>
              <DrawerList
                ariaLabel="规则依据列表"
                items={todo.finding.sources.map((source, index) => ({
                  key: `${source.path}-${source.record_key}-${index}`,
                  primary: sourceLink(source.path, source.record_key, <strong>{pathLabels[source.path] ?? source.path}</strong>),
                  secondary: <><span>{source.path}</span> · <span>记录：{source.record_key}</span> · <small>数据采集于 {formatDateTime(source.collected_at)}</small></>,
                }))}
              />
            </DrawerSection>
          )}

          {history && (
            <DrawerSection title="操作记录">
              {!history.available ? (
                <Notice tone="warn" title="操作记录接口尚未接入">当前运行环境可以显示待办状态，但没有提供历史查询方法。</Notice>
              ) : (
                <DrawerState
                  loading={history.loading}
                  loadingLabel="正在读取操作记录…"
                  error={history.error}
                  errorLabel="操作记录读取失败"
                  onRetry={history.onRetry}
                  empty={!history.loading && !history.error && !history.entries?.length}
                  emptyTitle="暂无操作记录"
                  emptyDescription="状态或备注调整、规则重新命中后会显示在这里。"
                >
                  {history.entries && history.entries.length > 0 && (
                    <DrawerList
                      ariaLabel="待办操作记录"
                      items={history.entries.map((entry) => ({
                        key: entry.event_id,
                        primary: (
                          <span className="si-todo-history-primary">
                            {history.renderIcon?.(entry)}
                            <span>{history.renderLabel(entry)}</span>
                          </span>
                        ),
                        secondary: formatDateTime(entry.changed_at),
                      }))}
                    />
                  )}
                </DrawerState>
              )}
            </DrawerSection>
          )}
        </div>
      )}
    </Drawer>
  );
}
