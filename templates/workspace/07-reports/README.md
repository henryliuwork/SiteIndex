# 07-reports · 报表与分析
任务：读取用户提供或工作区已有的原始报表，回答库存、趋势和运行状态问题。
Skill：stock-report。
读取：按 siteindex-data 解析 DATA_ROOT/inventory/、logs/、reports/；需要流量或搜索表现时，可读取 `DATA_ROOT/analytics/ga4.json`、`DATA_ROOT/analytics/gsc.json` 中与问题时间范围匹配的聚合数据。入口使用 workspace.paths.reports.inbox，不主动扫描其他目录。
产出：默认在对话中交付；保存仅用 README 约定或用户指定位置，不修改原始报表。
