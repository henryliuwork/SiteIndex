# 04-edm
任务：规划活动并按选品资料和模板生成本地邮件草稿；发送或排期需用户明确授权。
Skill：siteindex-edm-plan、siteindex-edm-build、siteindex-edm-mc-send、siteindex-edm-manual-image。
读取：EDM 工作目录按 workspace.paths.edm.templates、edm.planner、edm.strategy、edm.emails、edm.profile、edm.sku_index 逻辑键；商品事实按 siteindex-data 从 DATA_ROOT 读取。
产出：草稿写入 workspace.paths.edm.emails，以 -draft.html 结尾；不覆盖已有文件，冲突则停止。
