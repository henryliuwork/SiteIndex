import { useEffect, useState, type FormEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ErpConnectInput, ErpScope, ErpSnapshot, ProjectId, SiteIndexApi } from "@siteindex/shared";
import { api, apiErrorMessage } from "../api";
import { Button, Chip } from "./primitives";
import { Card, Notice } from "./layout-primitives";
import { Input } from "./form-controls";
import { useToast } from "./overlays";
import { formatDateTime } from "./utils";

type ErpApi = NonNullable<SiteIndexApi["erp"]>;

export const erpSnapshotQueryKey = (projectId: ProjectId) => ["erp-snapshot", projectId] as const;

const statusQueryKey = (projectId: ProjectId) => ["erp-status", projectId] as const;

const emptyCredentials: ErpConnectInput = {
  endpoint: "",
  username: "",
  password: "",
  brand: "",
  shop: "",
  country: "US",
};

function scopeText(scope: ErpScope): string {
  return `品牌 ${scope.brand} · 店铺 ${scope.shop} · 国家 ${scope.country}`;
}

function sameScope(left: ErpScope, right: ErpScope): boolean {
  return left.brand === right.brand && left.shop === right.shop && left.country === right.country;
}

function getErpApi(): ErpApi | undefined {
  return api.erp;
}

export function ErpConnectionPanel({ projectId }: { projectId: ProjectId }) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const erpApi = getErpApi();
  const [credentials, setCredentials] = useState<ErpConnectInput>(emptyCredentials);
  const [reconfiguring, setReconfiguring] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [connectError, setConnectError] = useState("");
  const [syncError, setSyncError] = useState("");

  useEffect(() => {
    setCredentials(emptyCredentials);
    setReconfiguring(false);
    setConnectError("");
    setSyncError("");
    setConnecting(false);
    setSyncing(false);
  }, [projectId]);

  const statusQuery = useQuery({
    queryKey: statusQueryKey(projectId),
    queryFn: () => erpApi!.status(projectId),
    enabled: Boolean(erpApi),
  });
  const snapshotQuery = useQuery({
    queryKey: erpSnapshotQueryKey(projectId),
    queryFn: () => erpApi!.snapshot(projectId),
    enabled: Boolean(erpApi),
  });

  const cachedSnapshot = snapshotQuery.data ?? null;
  const isConnected = statusQuery.data?.connected === true;
  const connectedScope = statusQuery.data?.scope;
  const snapshot = cachedSnapshot && connectedScope && !sameScope(cachedSnapshot.scope, connectedScope) ? null : cachedSnapshot;
  const showForm = reconfiguring || statusQuery.isError || (!statusQuery.isLoading && !isConnected);

  if (!erpApi) return null;

  const updateCredential = (field: keyof ErpConnectInput, value: string) => {
    setCredentials((current) => ({ ...current, [field]: value }));
  };

  const saveConnection = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (connecting) return;
    setConnecting(true);
    setConnectError("");
    try {
      const input: ErpConnectInput = {
        endpoint: credentials.endpoint.trim(),
        username: credentials.username.trim(),
        password: credentials.password,
        brand: credentials.brand.trim(),
        shop: credentials.shop.trim(),
        country: credentials.country.trim(),
      };
      const status = await erpApi.connect(projectId, input);
      queryClient.setQueryData(statusQueryKey(projectId), status);
      if (!status.connected) {
        const message = "ERP 连接验证未通过，请检查接口地址和账号信息。";
        setConnectError(message);
        toast.error(message);
        return;
      }
      await queryClient.invalidateQueries({ queryKey: erpSnapshotQueryKey(projectId), exact: true });
      setCredentials(emptyCredentials);
      setReconfiguring(false);
      toast.success("ERP 连接测试成功，设置已保存在本机。");
    } catch (cause) {
      const message = apiErrorMessage(cause, "ERP 连接失败，请检查填写内容后重试。");
      setConnectError(message);
      toast.error(message);
    } finally {
      setConnecting(false);
    }
  };

  const runSync = async () => {
    if (!isConnected || syncing) return;
    setSyncing(true);
    setSyncError("");
    try {
      const result = await erpApi.sync(projectId);
      queryClient.setQueryData(erpSnapshotQueryKey(projectId), result);
      await queryClient.invalidateQueries({ queryKey: erpSnapshotQueryKey(projectId), exact: true });
      toast.success(`ERP 同步完成，共读取 ${result.rows.length.toLocaleString("zh-CN")} 条。`);
    } catch (cause) {
      const message = apiErrorMessage(cause, "ERP 同步失败，请稍后重试。");
      setSyncError(message);
      toast.error(message);
    } finally {
      setSyncing(false);
    }
  };

  const cancelReconfigure = () => {
    setCredentials(emptyCredentials);
    setConnectError("");
    setReconfiguring(false);
  };

  return <Card label="ERP 连接" className="si-erp-connection-panel">
    <div className="si-erp-panel-header">
      <div className="si-erp-panel-title">
        <h2>ERP 连接</h2>
        {isConnected && <Chip tone="ok">已连接</Chip>}
      </div>
      {isConnected && !reconfiguring && <div className="si-erp-panel-actions">
        <Button type="button" variant="secondary" disabled={syncing} onClick={() => void runSync()}>{syncing ? "正在同步…" : "同步 ERP 数据"}</Button>
        <Button type="button" variant="ghost" onClick={() => setReconfiguring(true)}>重新配置</Button>
      </div>}
    </div>

    {statusQuery.isLoading && <p className="si-erp-inline-state" role="status">正在读取 ERP 连接状态…</p>}
    {statusQuery.isError && <Notice tone="error" title="ERP 连接状态读取失败" action={<Button type="button" size="small" onClick={() => void statusQuery.refetch()}>重试</Button>}>
      {apiErrorMessage(statusQuery.error, "请稍后重试。")}
    </Notice>}

    {isConnected && !reconfiguring && <div className="si-erp-connected-scope">
      <strong>已核对范围</strong>
      <span>{statusQuery.data?.scope ? scopeText(statusQuery.data.scope) : "接口未返回核对范围。"}</span>
    </div>}

    {showForm && <form className="si-erp-connection-form" onSubmit={(event) => void saveConnection(event)}>
      <div className="si-erp-form-grid">
        <div className="si-erp-form-field">
          <label htmlFor={`erp-endpoint-${projectId}`}>ERP 接口地址</label>
          <Input id={`erp-endpoint-${projectId}`} type="url" autoComplete="url" required value={credentials.endpoint} onChange={(event) => updateCredential("endpoint", event.target.value)} placeholder="https://erp.example.test/api" disabled={connecting} />
          <small className="si-erp-form-hint">HTTP 仅限可信内网，建议使用 HTTPS。</small>
        </div>
        <label htmlFor={`erp-username-${projectId}`}>登录名
          <Input id={`erp-username-${projectId}`} autoComplete="username" required value={credentials.username} onChange={(event) => updateCredential("username", event.target.value)} disabled={connecting} />
        </label>
        <label htmlFor={`erp-password-${projectId}`}>密码
          <Input id={`erp-password-${projectId}`} type="password" autoComplete={reconfiguring ? "new-password" : "current-password"} required value={credentials.password} onChange={(event) => updateCredential("password", event.target.value)} disabled={connecting} />
        </label>
        <label htmlFor={`erp-brand-${projectId}`}>品牌
          <Input id={`erp-brand-${projectId}`} required value={credentials.brand} onChange={(event) => updateCredential("brand", event.target.value)} disabled={connecting} />
        </label>
        <label htmlFor={`erp-shop-${projectId}`}>店铺
          <Input id={`erp-shop-${projectId}`} required value={credentials.shop} onChange={(event) => updateCredential("shop", event.target.value)} disabled={connecting} />
        </label>
        <label htmlFor={`erp-country-${projectId}`}>国家
          <Input id={`erp-country-${projectId}`} required value={credentials.country} onChange={(event) => updateCredential("country", event.target.value)} placeholder="US" disabled={connecting} />
        </label>
      </div>
      {connectError && <Notice tone="error" title="ERP 连接失败">{connectError}</Notice>}
      <div className="si-erp-form-actions">
        <Button type="submit" variant="primary" disabled={connecting}>{connecting ? "正在测试并保存…" : "测试连接并保存"}</Button>
        {isConnected && reconfiguring && <Button type="button" variant="ghost" disabled={connecting} onClick={cancelReconfigure}>取消</Button>}
      </div>
    </form>}

    <section className="si-erp-snapshot" aria-label="ERP 同步状态">
      <div className="si-erp-snapshot-heading">
        <div><strong>数据同步</strong></div>
        {snapshot && <span>上次同步 {formatDateTime(snapshot.synced_at)} · {snapshot.rows.length.toLocaleString("zh-CN")} 条</span>}
      </div>
      {syncError && <Notice tone="error" title="ERP 同步失败" action={isConnected && <Button type="button" size="small" disabled={syncing} onClick={() => void runSync()}>重试同步</Button>}>{syncError}</Notice>}
      {snapshotQuery.isLoading && <p className="si-erp-inline-state" role="status">正在读取 ERP 快照…</p>}
      {snapshotQuery.isError && <Notice tone="error" title="ERP 快照读取失败" action={<Button type="button" size="small" onClick={() => void snapshotQuery.refetch()}>重试</Button>}>
        {apiErrorMessage(snapshotQuery.error, "无法读取 ERP 快照。")}
      </Notice>}
      {snapshot && <p className="si-erp-snapshot-summary">上次同步完成：{snapshot.rows.length.toLocaleString("zh-CN")} 条记录。</p>}
      {!snapshot && !snapshotQuery.isLoading && !snapshotQuery.isError && <p className="si-erp-inline-state">
        {isConnected ? "尚未同步。点击“同步 ERP 数据”开始首次同步。" : "连接并核对范围后，可手动执行首次同步。"}
      </p>}
    </section>
  </Card>;
}
