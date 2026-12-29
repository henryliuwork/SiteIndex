export function GscSettingsCard() {
  return <section id="seo-gsc" className="si-gsc-settings" aria-labelledby="si-gsc-settings-heading">
    <h3 id="si-gsc-settings-heading">分析快照数据源（GSC / GA4）</h3>
    <span>已绑定的 Agent 将搜索与流量快照写入本地 analytics/gsc.json 与 analytics/ga4.json。SiteIndex 自动只读展示，无需在此连接账号。</span>
  </section>;
}
