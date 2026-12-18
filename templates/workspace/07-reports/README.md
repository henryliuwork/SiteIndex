# 07-reports · 日常简报、任务与报表
任务：生成每日经营简报、每周最多 5 项优先任务，或回答库存、趋势和运行状态问题。
Skill：简报、待办派工和同对象复核用 siteindex-data；库存趋势用 stock-report。
读取：先用 `siteindex todo brief <project> --period daily --json` 或 `siteindex todo brief <project> --period weekly --json`（一次选一个）。旧 CLI 未提供 brief 时，使用 `siteindex todo list <project> --json` 或 MCP `todo_list`，再查必要的本地事实；已支持的命令报错不能当成空待办。按 siteindex-data 读取 DATA_ROOT/inventory/、logs/、reports/、SEO/EDM 台账，以及适用的 GA4/GSC/ERP 快照。
产出：日报列出真实覆盖日期、来源窗口和更新时间，并区分人工处理、Agent 可做、待复核；周报按稳定 dedupe_key 去重、最多 5 项，逐项带证据、对象、行动和验收方法。Agent 可做只指现有 Skills 支持的本地分析/草稿，不代表代为外部写入、排期、发送或发布。扫描不完整、失败或数据未刷新时，不据缺项判已完成；简报与复核指令本身不修改待办状态。
保存：用户当次指定的位置优先，其次 README 约定位置，再按 workspace.paths.outputs、workspace.paths.reports.inbox 解析；冲突时停止，不建立固定新目录。只保存简报/审阅材料，不覆盖原始报表；重复运行沿用待办稳定键，不重复派发。
