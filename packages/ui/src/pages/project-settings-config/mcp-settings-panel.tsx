import { useMemo, useRef, useState } from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ProjectId, ProjectMcpServerSummary } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { ApiErrorNotice, Button, Chip, ConfirmDialog, InfoTooltip, Notice, useToast } from "../../components";
import { parseStandardMcpServersJson } from "../../mock/mcp-servers";

const MCP_JSON_PLACEHOLDER = `{
  "mcpServers": {
    "my-mcp-server": {
      "command": "npx",
      "args": ["-y", "@example/mcp-server"],
      "env": {
        "SITE_SCOPE": "my-project"
      }
    }
  }
}`;

export const mcpServersQueryKey = (projectId: ProjectId) => ["mcp-servers", projectId] as const;

function validateMcpJsonDraft(rawText: string, editingName: string | null): string | null {
  if (!rawText.trim()) return null;
  try {
    const parsed = parseStandardMcpServersJson(rawText);
    if (editingName && parsed.length !== 1) {
      return "编辑单条 MCP 服务时，JSON 中只能包含 1 个服务配置。";
    }
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "MCP JSON 格式无效。";
  }
}

export function McpSettingsPanel({ projectId }: { projectId: ProjectId }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const mcpApi = api.mcpServers;

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingName, setEditingName] = useState<string | null>(null);
  const [jsonText, setJsonText] = useState("");
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [loadingEditName, setLoadingEditName] = useState<string | null>(null);
  const [testingName, setTestingName] = useState<string | null>(null);
  const [pendingDeleteName, setPendingDeleteName] = useState<string | null>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const listQuery = useQuery({
    queryKey: mcpServersQueryKey(projectId),
    queryFn: () => mcpApi!.list(projectId),
    enabled: Boolean(mcpApi?.list),
  });

  const liveError = useMemo(() => validateMcpJsonDraft(jsonText, editingName), [editingName, jsonText]);
  const displayedError = liveError || submitError;

  const openAddDialog = () => {
    setEditingName(null);
    setJsonText("");
    setSubmitError("");
    setDialogOpen(true);
  };

  const openEditDialog = async (name: string) => {
    if (!mcpApi || loadingEditName) return;
    setLoadingEditName(name);
    try {
      const rawJson = await mcpApi.getJson(projectId, name);
      setEditingName(name);
      setJsonText(rawJson);
      setSubmitError("");
      setDialogOpen(true);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, "读取 MCP 服务配置失败。"));
    } finally {
      setLoadingEditName(null);
    }
  };

  const handleSave = async () => {
    if (!mcpApi || submitting) return;
    if (!jsonText.trim()) {
      setSubmitError("请粘贴标准 mcpServers JSON 配置。");
      return;
    }
    if (liveError) {
      setSubmitError(liveError);
      return;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const next = await mcpApi.upsertJson(
        projectId,
        jsonText,
        editingName ? { previousName: editingName } : undefined,
      );
      queryClient.setQueryData<ProjectMcpServerSummary[]>(mcpServersQueryKey(projectId), next);
      await queryClient.invalidateQueries({ queryKey: mcpServersQueryKey(projectId), exact: true });
      setDialogOpen(false);
      toast.success(editingName ? "MCP 服务配置已更新。" : "MCP 服务已添加。");
    } catch (cause) {
      const message = apiErrorMessage(cause, "保存 MCP 服务失败。");
      setSubmitError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleTest = async (name: string) => {
    if (!mcpApi || testingName) return;
    setTestingName(name);
    try {
      const result = await mcpApi.test(projectId, name);
      queryClient.setQueryData<ProjectMcpServerSummary[]>(mcpServersQueryKey(projectId), (current) =>
        current?.map((item) => item.name === name ? {
          ...item,
          last_test: {
            ok: result.ok,
            tested_at: result.tested_at,
            message: result.message,
            server_name: result.server_name,
            server_version: result.server_version,
            tool_count: result.tool_count,
            latency_ms: result.latency_ms,
          },
        } : item),
      );
      await queryClient.invalidateQueries({ queryKey: mcpServersQueryKey(projectId), exact: true });
      if (result.ok) {
        const tools = result.tool_count != null ? `（${result.tool_count} 个工具）` : "";
        toast.success(`MCP 服务「${name}」连接测试通过${tools}。`);
      } else {
        toast.error(`MCP 服务「${name}」连接测试未通过：${result.message}`);
      }
    } catch (cause) {
      toast.error(apiErrorMessage(cause, `MCP 服务「${name}」连接测试失败。`));
    } finally {
      setTestingName(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!mcpApi || !pendingDeleteName) return;
    const targetName = pendingDeleteName;
    try {
      const next = await mcpApi.remove(projectId, targetName);
      queryClient.setQueryData<ProjectMcpServerSummary[]>(mcpServersQueryKey(projectId), next);
      await queryClient.invalidateQueries({ queryKey: mcpServersQueryKey(projectId), exact: true });
      toast.success(`已删除 MCP 服务「${targetName}」。`);
    } catch (cause) {
      toast.error(apiErrorMessage(cause, `删除 MCP 服务「${targetName}」失败。`));
    }
  };

  const servers = listQuery.data ?? [];

  return (
    <section className="si-config-card is-span-2" id="mcp" aria-labelledby="mcp-heading">
      <div className="si-config-card-header">
        <div className="si-config-heading-inline">
          <h2 id="mcp-heading">MCP 服务列表</h2>
          <InfoTooltip
            label="MCP 服务配置说明"
            content="支持标准 mcpServers JSON（STDIO 命令行或 HTTP/SSE 端点）。环境变量与请求头仅保存在本机，不写入公开项目 site.json。"
          />
        </div>
        <Button type="button" variant="primary" disabled={!mcpApi} onClick={openAddDialog}>
          添加MCP
        </Button>
      </div>

      {!mcpApi ? (
        <Notice tone="info" title="当前桌面环境暂未启用 MCP 服务管理">
          请更新桌面应用后添加与测试项目级 MCP 服务。
        </Notice>
      ) : listQuery.isLoading ? (
        <div className="si-query-loading" role="status">正在加载 MCP 服务列表…</div>
      ) : listQuery.isError ? (
        <ApiErrorNotice label="MCP 服务列表加载失败。" error={listQuery.error} onRetry={() => void listQuery.refetch()} />
      ) : servers.length === 0 ? (
        <p className="si-config-empty">尚未添加 MCP 服务。点击右上角「添加MCP」粘贴标准 JSON 配置即可接入。</p>
      ) : (
        <div className="si-mcp-server-list" role="list" aria-label="已添加的 MCP 服务">
          {servers.map((server) => {
            const isTesting = testingName === server.name;
            const isLoadingEdit = loadingEditName === server.name;
            const testInfo = server.last_test;
            return (
              <div className="si-mcp-server-item" role="listitem" key={server.name}>
                <div className="si-mcp-server-main">
                  <div className="si-mcp-server-title-row">
                    <strong>{server.name}</strong>
                    <Chip tone="info">{server.transport.toUpperCase()}</Chip>
                    {server.disabled && <Chip tone="neutral">已禁用</Chip>}
                    {testInfo ? (
                      <Chip tone={testInfo.ok ? "ok" : "danger"}>
                        {testInfo.ok
                          ? `连接正常${testInfo.tool_count != null ? ` · ${testInfo.tool_count} 个工具` : ""}`
                          : "连接失败"}
                      </Chip>
                    ) : (
                      <Chip tone="neutral">未测试</Chip>
                    )}
                  </div>
                  <span className="si-mcp-server-target" title={server.target}>{server.target}</span>
                  {(server.env_keys.length > 0 || server.header_keys.length > 0 || testInfo?.message) && (
                    <div className="si-mcp-server-meta">
                      {server.env_keys.length > 0 && <span>环境变量：{server.env_keys.join("、")}</span>}
                      {server.header_keys.length > 0 && <span>请求头：{server.header_keys.join("、")}</span>}
                      {testInfo?.message && (
                        <span>
                          最近测试：{testInfo.message}
                          {testInfo.latency_ms != null ? `（${testInfo.latency_ms} ms）` : ""}
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="si-mcp-server-actions">
                  <Button
                    type="button"
                    size="small"
                    disabled={isLoadingEdit || isTesting}
                    onClick={() => void openEditDialog(server.name)}
                  >
                    {isLoadingEdit ? "读取中…" : "编辑"}
                  </Button>
                  <Button
                    type="button"
                    size="small"
                    disabled={isTesting || isLoadingEdit}
                    onClick={() => void handleTest(server.name)}
                  >
                    {isTesting ? "测试中…" : "测试"}
                  </Button>
                  <Button
                    type="button"
                    size="small"
                    variant="danger"
                    disabled={isTesting || isLoadingEdit}
                    onClick={() => setPendingDeleteName(server.name)}
                  >
                    删除
                  </Button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <DialogPrimitive.Root open={dialogOpen} onOpenChange={(open) => { if (!submitting) setDialogOpen(open); }}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="si-config-json-overlay" />
          <DialogPrimitive.Content
            className="si-config-json-dialog"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              editorRef.current?.focus();
            }}
          >
            <div className="si-panel-heading">
              <DialogPrimitive.Title className="si-dialog-title">
                {editingName ? `编辑 MCP 服务 · ${editingName}` : "添加 MCP 服务"}
              </DialogPrimitive.Title>
              <DialogPrimitive.Close asChild>
                <Button size="small" type="button" disabled={submitting} aria-label="关闭 MCP 配置弹窗">
                  关闭
                </Button>
              </DialogPrimitive.Close>
            </div>
            <DialogPrimitive.Description className="si-config-json-description">
              粘贴标准 mcpServers JSON（支持 STDIO command/args/env 或 HTTP/SSE url/headers）。
            </DialogPrimitive.Description>
            <textarea
              ref={editorRef}
              className="si-config-json-editor"
              aria-label="MCP 服务 JSON"
              placeholder={MCP_JSON_PLACEHOLDER}
              value={jsonText}
              onChange={(event) => {
                setJsonText(event.target.value);
                if (submitError) setSubmitError("");
              }}
              spellCheck={false}
            />
            {displayedError && (
              <p className="si-form-error" role="alert">
                {displayedError}
              </p>
            )}
            <div className="si-config-json-actions">
              <DialogPrimitive.Close asChild>
                <Button type="button" disabled={submitting}>取消</Button>
              </DialogPrimitive.Close>
              <Button
                type="button"
                variant="primary"
                disabled={submitting || Boolean(liveError)}
                onClick={() => void handleSave()}
              >
                {editingName
                  ? (submitting ? "保存中…" : "保存")
                  : (submitting ? "添加中…" : "添加")}
              </Button>
            </div>
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>

      <ConfirmDialog
        open={Boolean(pendingDeleteName)}
        onOpenChange={(open) => { if (!open) setPendingDeleteName(null); }}
        title="删除 MCP 服务？"
        description={
          pendingDeleteName
            ? `确认移除当前项目的 MCP 服务「${pendingDeleteName}」？删除后不可恢复。`
            : "删除后不可恢复。"
        }
        confirmLabel="确认删除"
        tone="danger"
        onConfirm={handleConfirmDelete}
      />
    </section>
  );
}
