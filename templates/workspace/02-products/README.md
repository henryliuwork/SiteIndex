# 02-products
任务：准备商品标签、首图资料和库存分析，不直接改价、库存或上下架。
Skill：sku-media-enrich、siteindex-edm-manual-image、stock-report。
读取：按 siteindex-data 解析 DATA_ROOT/catalog/、views/、inventory/ 与允许台账。分析销量时读取可选的 DATA_ROOT/erp/snapshot.json，注明范围和日期。仓库状态不能代替网站库存。
`DATA_ROOT/erp/confirmed-mappings.json` 由 SiteIndex 在用户明确确认后按项目与 scope 维护；Agent 不直接编辑此文件，且它不能代替核对当前 scope 的 snapshot。
产出：台账经对应 Skill 更新；其他文件仅写 README 约定或用户指定位置，冲突则停止。
