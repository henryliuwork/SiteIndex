# 05-affiliate
任务：准备外链与联盟合作候选、简报、对外素材和绩效分析；外部联系与台账收录由用户确认。
Skill：siteindex-link-prospect；数据格式遵循 siteindex-data。
读取：用户指定方向与市场，结合 DATA_ROOT/site.json 与 DATA_ROOT/ledgers/outreach.jsonl 对已有合作域名去重（可选对接已配置的 LinkFlow）。
产出：候选与审核材料写入 README 约定或用户指定位置；仅在 LinkFlow 录入成功或用户明确确认收录名单后，才通过 `siteindex ledger upsert <project> outreach --rows <file|-> --json` 更新 DATA_ROOT/ledgers/outreach.jsonl。
