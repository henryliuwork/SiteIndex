# 04-edm
任务：按已批准活动计划、实际商品数据与模板准备可审核邮件草稿；排期需人工确认，实际发送由用户手动完成。
Skill：规划用 siteindex-edm-plan，HTML 草稿用 siteindex-edm-build；只有审核通过的 `-ready.html` 才交给 siteindex-edm-mc-send，另行授权后创建平台草稿并回读。排期、取消或恢复均需逐项复述并再次确认；实际发送由用户手动完成。平台暂停状态若与台账不一致，只报告并先回读，不改成伪造状态。商品数据格式遵循 siteindex-data。
读取：按 workspace.paths.edm.planner / strategy / templates / emails 解析计划、策略、模板和草稿目录；商品与库存从 DATA_ROOT/views/products.jsonl、inventory/latest.jsonl 读取；历史使用 DATA_ROOT/ledgers/edm_campaigns.jsonl；ERP 快照可选且仅唯一匹配时使用。
冷却：仅 status=sent 且有效日期不晚于目标活动基准日的记录计入；日期优先 send_date，缺失回退 date。draft、scheduled、未来记录不计入已发送或冷却；站点配置 edm.cooldown_days，缺省按 DATA_SPEC 默认 21 天。
交接：页面复制资料只代表本次勾选商品，不含活动日期、主题、handle 或 campaign_id；这些值须从项目已批准的 planner/calendar 和商品视图核对，缺失时先问，不自行补造。
产出：用户或 README 指定的待审目录优先；否则使用 workspace.paths.outputs 审阅收件箱（若已映射）；未映射才用 workspace.paths.edm.emails。写入以 -draft.html 结尾的 HTML 与同名审阅清单，二者在同一位置。不覆盖原模板或已有草稿；campaign_id 按 DATA_SPEC 幂等登记，只写 schema 字段，SKU/模板来源/审批清单放在审阅材料，不增加台账字段。
发送：仅在人工审核草稿后另获明确授权，才创建 Mailchimp 草稿并回读；排期和发送始终由用户手动完成。手动发送后，只有按 campaign_id 匹配的真实导出或用户凭据并经用户明确要求时，才登记 sent、send_date 与可用指标；只读复盘不写台账。
待办：简报中的 EDM 项沿用原 `dedupe_key`、活动与商品对象，按现有批准计划/草稿流程处理。草稿、Mailchimp 回读和发送证据分开；人工执行后按同一对象复核，简报不自动改待办状态。
