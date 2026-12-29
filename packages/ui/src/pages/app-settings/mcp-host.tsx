import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Copy, RefreshCw, X } from "lucide-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { McpHostKey, McpHostStatus, ProjectId } from "@siteindex/shared";
import { api, apiErrorMessage } from "../../api";
import { Button, Card, Chip, ConfirmDialog, InfoTooltip, Input, Notice, Select, formatDateTime, useToast } from "../../components";
import "./mcp-host.css";

const statusQueryKey = ["mcp-host", "status"] as const;
const projectQueryKey = ["mcp-host", "projects"] as const;
type McpHostProtocol = "http" | "https";
type McpAccess = NonNullable<McpHostKey["access"]>;

function keyAccess(key: McpHostKey): McpAccess {
  return key.access ?? "basic";
}

function endpointProtocol(endpoint: string | null): McpHostProtocol | null {
  if (!endpoint) return null;
  try {
    const protocol = new URL(endpoint).protocol;
    return protocol === "https:" ? "https" : protocol === "http:" ? "http" : null;
  } catch {
    return null;
  }
}

export function McpHostSettings() {
  const host = api.mcpHost;
  const toast = useToast();
  const queryClient = useQueryClient();
  const statusQuery = useQuery({ queryKey: statusQueryKey, queryFn: () => host!.status(), enabled: Boolean(host), refetchOnWindowFocus: false });
  const projectsQuery = useQuery({ queryKey: projectQueryKey, queryFn: () => api.projects.list(), enabled: Boolean(host), refetchOnWindowFocus: false });
  const status = statusQuery.data;
  const projects = projectsQuery.data ?? [];
  const running = Boolean(status?.endpoint);
  const actualProtocol = endpointProtocol(status?.endpoint ?? null);
  const [address, setAddress] = useState("");
  const [port, setPort] = useState("9601");
  const [protocol, setProtocol] = useState<McpHostProtocol>("http");
  const [access, setAccess] = useState<McpAccess>("basic");
  const [keyLabel, setKeyLabel] = useState("");
  const [projectId, setProjectId] = useState<ProjectId | "">("");
  const [busy, setBusy] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<McpHostKey | null>(null);
  const [oneTimeConfig, setOneTimeConfig] = useState<{ label: string; endpoint: string; token: string; text: string } | null>(null);
  const selectedProtocol = running ? actualProtocol : protocol;

  useEffect(() => {
    const addresses = status?.addresses ?? [];
    setAddress((current) => addresses.includes(current) ? current : addresses[0] ?? "");
  }, [status?.addresses]);
  useEffect(() => {
    if (actualProtocol) setProtocol(actualProtocol);
  }, [actualProtocol]);
  useEffect(() => {
    setProjectId((current) => projects.some((project) => project.id === current) ? current : projects[0]?.id ?? "");
  }, [projects]);

  const updateStatus = (next: McpHostStatus) => queryClient.setQueryData(statusQueryKey, next);
  const normalizedPort = Number(port);
  const validPort = Number.isInteger(normalizedPort) && normalizedPort >= 1 && normalizedPort <= 65535;
  const availableAddresses = status?.addresses ?? [];

  const start = async () => {
    if (!host || !address || !availableAddresses.includes(address) || !validPort || busy) return;
    setBusy("service");
    try {
      const input = { address, port: normalizedPort, ...(protocol === "https" ? { protocol } : {}) };
      updateStatus(await host.start(input));
      toast.success("MCP 服务已启动。只有选定项目的密钥可以读取数据。");
    } catch (error) {
      toast.error("启动 MCP 服务失败：" + apiErrorMessage(error, "请检查地址和端口后重试。"));
    } finally {
      setBusy(null);
    }
  };

  const stop = async () => {
    if (!host || busy) return;
    setBusy("service");
    try {
      updateStatus(await host.stop());
      setOneTimeConfig(null);
      toast.success("MCP 服务已停止，项目授权密钥仍保留。下次需要手动启动。");
    } catch (error) {
      toast.error("停止 MCP 服务失败：" + apiErrorMessage(error, "请稍后重试。"));
    } finally {
      setBusy(null);
    }
  };

  const createKey = async () => {
    const project = projects.find((item) => item.id === projectId);
    const endpoint = status?.endpoint;
    const label = keyLabel.trim();
    if (!host || !project || !endpoint || !label || busy) return;
    setBusy("create-key");
    try {
      const result = await host.createKey({ label, projectId: project.id, access });
      queryClient.setQueryData<McpHostStatus>(statusQueryKey, (current) => current
        ? { ...current, keys: [...current.keys.filter((key) => key.id !== result.key.id), result.key] }
        : current);
      const text = JSON.stringify({
        mcpServers: { siteindex: { type: "http", url: endpoint, headers: { Authorization: `Bearer ${result.token}` } } },
      }, null, 2);
      setOneTimeConfig({ label, endpoint, token: result.token, text });
      setKeyLabel("");
      setAccess("basic");
    } catch (error) {
      toast.error("创建项目密钥失败：" + apiErrorMessage(error, "请稍后重试。"));
    } finally {
      setBusy(null);
    }
  };

  const revokeKey = async (key: McpHostKey) => {
    if (!host || busy) return;
    setBusy(`revoke:${key.id}`);
    try {
      await host.revokeKey(key.id);
      queryClient.setQueryData<McpHostStatus>(statusQueryKey, (current) => current
        ? { ...current, keys: current.keys.filter((item) => item.id !== key.id) }
        : current);
      toast.success(`已撤销“${key.label}”的项目密钥。`);
    } catch (error) {
      toast.error("撤销项目密钥失败：" + apiErrorMessage(error, "请稍后重试。"));
    } finally {
      setBusy(null);
    }
  };

  const copy = async (text: string, success: string, failure: string) => {
    try {
      await api.shell.copyText(text);
      toast.success(success);
    } catch {
      toast.error(failure);
    }
  };

  return <>
    <Card className="si-app-settings-card si-mcp-host-card">
      <h2>局域网与 VPN MCP 服务</h2>
      <Notice tone="info" title="默认关闭，只允许私网访问">
        客户端只能读取密钥绑定项目的只读数据。启动时选择服务返回的私网地址；主机需保持在线。HTTPS 模式的客户端首次连接需信任服务器证书，不要关闭证书验证。
      </Notice>
      {!host && <Notice tone="warn" title="当前桌面端暂不支持 MCP 服务">此版本没有提供 MCP Host 接口，服务不会启动，也不会修改网络设置。</Notice>}
      {host && statusQuery.isLoading && <span role="status" className="si-mcp-host-inline-state">正在读取 MCP 服务状态…</span>}
      {host && statusQuery.isError && <Notice tone="error" title="MCP 服务状态读取失败" action={<Button onClick={() => void statusQuery.refetch()}>重试</Button>}>{apiErrorMessage(statusQuery.error, "请稍后重试。")}</Notice>}
      {host && status && <>
        <div className="si-mcp-host-status-row">
          <strong>服务状态</strong>
          <Chip tone={running ? "ok" : "neutral"}>{running ? `运行中 · ${actualProtocol === "https" ? "HTTPS" : actualProtocol === "http" ? "HTTP 明文" : "协议未知"}` : "已停止"}</Chip>
          {running ? <div className="si-mcp-host-address"><span className="si-mcp-host-endpoint">{status.endpoint}</span>
            <Button size="small" icon={<Copy size={14} />} onClick={() => void copy(status.endpoint!, "已复制连接地址。", "复制连接地址失败，请重试。")}>复制地址</Button>
          </div> : <span className="si-mcp-host-muted">未启动；停止后授权密钥会保留。</span>}
          <Button size="small" disabled={Boolean(busy)} icon={<RefreshCw size={14} />} onClick={() => void statusQuery.refetch()}>刷新</Button>
        </div>

        {running ? <div className="si-mcp-host-actions">
          <Button variant="danger" disabled={Boolean(busy)} onClick={() => void stop()}>{busy === "service" ? "处理中…" : "停止服务"}</Button>
        </div> : <div className="si-mcp-host-start-row">
          <label className="si-mcp-host-field"><span>私网 / VPN 地址</span>
            <Select ariaLabel="MCP 服务地址" value={address} disabled={availableAddresses.length === 0 || Boolean(busy)} options={availableAddresses.map((item) => ({ value: item, label: item }))} placeholder="没有可用地址" onValueChange={setAddress} />
          </label>
          <label className="si-mcp-host-field"><span>端口</span>
            <Input aria-label="MCP 服务端口" type="number" min={1} max={65535} step={1} value={port} onChange={(event) => setPort(event.target.value)} />
          </label>
          <label className="si-mcp-host-field"><span>连接模式</span>
            <Select ariaLabel="MCP 服务连接模式" value={protocol} disabled={Boolean(busy)} options={[{ value: "http", label: "HTTP 简易模式" }, { value: "https", label: "HTTPS" }]} onValueChange={(value) => setProtocol(value as McpHostProtocol)} />
          </label>
          <Button variant="primary" disabled={Boolean(busy) || !address || !validPort} onClick={() => void start()}>{busy === "service" ? "启动中…" : "启动服务"}</Button>
          {availableAddresses.length === 0 && <p className="si-mcp-host-inline-state">没有可用的私网或 VPN 地址，暂时无法启动。</p>}
        </div>}

        {selectedProtocol === "http" && <Notice tone="warn" title="HTTP 明文模式">请求和授权密钥会以明文传输；仅在可信内网或已加密的 VPN 中使用。</Notice>}
        {selectedProtocol === "https" && !running && <Notice tone="info" title="HTTPS 加密模式">客户端需要信任服务端公钥证书；证书会在服务启动后显示。</Notice>}

        {running && actualProtocol === "https" && status.certificatePem ? <details className="si-mcp-host-certificate">
          <summary>服务器公钥证书（客户端信任用）</summary>
          <p>仅用于验证服务端身份；不要跳过 HTTPS 证书校验。</p>
          <pre><code>{status.certificatePem}</code></pre>
          <Button size="small" icon={<Copy size={14} />} onClick={() => void copy(status.certificatePem!, "已复制服务器公钥证书。", "复制证书失败，请重试。")}>复制证书</Button>
        </details> : running && actualProtocol === "https" ? <Notice tone="warn" title="HTTPS 证书尚未返回">暂时无法复制服务器公钥证书，请重试检查服务状态。</Notice> : null}

        <section className="si-mcp-host-keys" aria-labelledby="si-mcp-host-keys-title">
          <header><h3 id="si-mcp-host-keys-title">项目访问密钥</h3><span>每把密钥只授权一个项目，可分别撤销。</span></header>
          {projectsQuery.isLoading && <span role="status" className="si-mcp-host-inline-state">正在读取已登记项目…</span>}
          {projectsQuery.isError && <Notice tone="error" title="项目列表读取失败" action={<Button onClick={() => void projectsQuery.refetch()}>重试</Button>}>{apiErrorMessage(projectsQuery.error, "请稍后重试。")}</Notice>}
          {!projectsQuery.isLoading && !projectsQuery.isError && projects.length === 0 && <Notice tone="info" title="暂无已登记项目">先在项目中心添加项目，再创建项目访问密钥。</Notice>}
          {projects.length > 0 && <div className="si-mcp-host-create-key">
            <label className="si-mcp-host-field"><span>密钥名称</span><Input aria-label="密钥名称" value={keyLabel} placeholder="例如：备用电脑" onChange={(event) => setKeyLabel(event.target.value)} /></label>
            <label className="si-mcp-host-field"><span>授权项目</span><Select ariaLabel="授权项目" value={projectId} disabled={Boolean(busy)} options={projects.map((project) => ({ value: project.id, label: project.name }))} placeholder="选择项目" onValueChange={(value) => setProjectId(value as ProjectId)} /></label>
            <div className="si-mcp-host-field"><span>授权范围 <InfoTooltip label="授权范围说明" content="基础只读可查 SKU 摘要、SEO 页面摘要和 EDM 候选。运营只读还可查项目概览、商品、库存变化、ERP、SEO 问题、内容、EDM 历史、GA4、Search Console 和待办。" /></span><Select ariaLabel="MCP 密钥授权范围" value={access} disabled={Boolean(busy)} options={[{ value: "basic", label: "基础只读（3 项）" }, { value: "operations", label: "运营只读（13 项）" }]} onValueChange={(value) => setAccess(value as McpAccess)} /></div>
            <Button disabled={!running || !projectId || !keyLabel.trim() || Boolean(busy) || projectsQuery.isLoading || projectsQuery.isError} onClick={() => void createKey()}>{busy === "create-key" ? "创建中…" : "创建密钥"}</Button>
            {!running && <small>启动服务后才能生成包含连接地址的客户端配置。</small>}
          </div>}
          {access === "operations" && projects.length > 0 && <Notice tone="warn" title="运营只读包含敏感项目数据">会开放 13 项查询，包含 ERP、流量与待办等运营信息；仍只读且只限所选项目。旧密钥权限不变，可另建运营密钥。</Notice>}
          {status.keys.length > 0 ? <div className="si-mcp-host-key-list">
            {status.keys.map((key) => {
              const project = projects.find((item) => item.id === key.projectId);
              const scope = keyAccess(key);
              return <div className="si-mcp-host-key" key={key.id}>
                <div className="si-mcp-host-key-copy"><div className="si-mcp-host-key-title"><strong>{key.label}</strong><Chip tone={scope === "operations" ? "warn" : "neutral"}>{scope === "operations" ? "运营只读 · 13 项" : "基础只读 · 3 项"}</Chip></div><span>{project?.name ?? "项目不可用"} · 创建于 {formatDateTime(key.createdAt)}</span></div>
                <Button size="small" variant="danger" disabled={Boolean(busy)} onClick={() => setRevokeTarget(key)}>{busy === `revoke:${key.id}` ? "撤销中…" : "撤销密钥"}</Button>
              </div>;
            })}
          </div> : <span className="si-mcp-host-muted">尚未创建项目访问密钥。</span>}
        </section>
      </>}
    </Card>

    <ConfirmDialog open={Boolean(revokeTarget)} onOpenChange={(open) => { if (!open) setRevokeTarget(null); }} title="撤销项目密钥？" description={`撤销后，此密钥将无法再连接${revokeTarget ? `“${revokeTarget.label}”` : "该项目"}。现有客户端配置不会自动删除。`} confirmLabel="撤销密钥" tone="danger" onConfirm={() => revokeTarget ? revokeKey(revokeTarget) : undefined} />

    <Dialog.Root open={Boolean(oneTimeConfig)} onOpenChange={(open) => { if (!open) setOneTimeConfig(null); }}>
      <Dialog.Portal>
        <Dialog.Overlay className="si-dialog-overlay" />
        <Dialog.Content className="si-confirm-dialog si-mcp-secret-dialog">
          <div className="si-mcp-secret-heading"><Dialog.Title className="si-dialog-title">设备连接配置（仅显示一次）</Dialog.Title><Dialog.Close asChild><button type="button" className="si-mcp-secret-close" aria-label="关闭一次性配置"><X size={16} aria-hidden="true" /></button></Dialog.Close></div>
          <Dialog.Description className="si-dialog-description">{oneTimeConfig?.label} 的访问令牌只在这次创建后显示。请复制并安全保存；关闭后无法再次查看。</Dialog.Description>
          <Notice tone="warn" title="配置包含敏感密钥">复制后只交给此授权项目的可信客户端；需要分享时先确认接收方。若丢失，请撤销并重新创建。</Notice>
          <pre className="si-mcp-secret-config"><code>{oneTimeConfig?.text}</code></pre>
          <div className="si-mcp-secret-copy-actions">
            <Button onClick={() => oneTimeConfig && void copy(oneTimeConfig.endpoint, "已复制连接地址。", "复制连接地址失败，请重试。")}>复制连接地址</Button>
            <Button onClick={() => oneTimeConfig && void copy(oneTimeConfig.token, "已复制访问密钥，请安全保存。", "复制访问密钥失败，请重试。")}>复制访问密钥</Button>
          </div>
          <div className="si-dialog-actions">
            <Button onClick={() => setOneTimeConfig(null)}>关闭并隐藏密钥</Button>
            <Button variant="primary" onClick={() => oneTimeConfig && void copy(oneTimeConfig.text, "已复制完整连接配置，请安全保存。", "复制配置失败；密钥仍只在此窗口可见。")}>复制完整配置</Button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  </>;
}
