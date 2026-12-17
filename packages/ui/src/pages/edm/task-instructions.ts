import { projectTaskIdentity, type ProjectTaskContext } from "../task-instructions";

export function buildEdmPlanningInstruction(context: ProjectTaskContext): string {
  return [
    "# 本期 EDM 选品与出稿任务",
    projectTaskIdentity(context),
    "读取当前项目的 siteindex-data、siteindex-edm-plan 与 siteindex-edm-build Skill；按 _site-index/workspace.json 解析 DATA_ROOT 及 workspace.paths，不使用其他项目或猜测路径。",
    "从 workspace.paths.edm.planner 读取已批准活动日期/主题/handles；策略、模板、运行配置和商品清单分别读取 workspace.paths.edm.strategy、edm.templates、edm.profile、edm.sku_index。结合 DATA_ROOT/views/products.jsonl、库存、近期 edm_campaigns 历史、SKU 标签与媒体；ERP 仅读取本项目已有且范围匹配的 DATA_ROOT/erp/snapshot.json。没有匹配的已批准活动条目时先询问，不自行生成 campaign_id、主题、日期或 handles。",
    "给出主推、辅助与排除商品，并逐项引用依据；只采用有效价格/图片、库存和最后核验时间，缺失如实标记。对用户已手动复制的 SKU 交接，直接使用其中的 SKU、商品名、商品 URL、有效图片 URL、价格/币种、库存、核验时间及待复核标记；不要求重复确认或重新选品。其他信息按对应 Skill 和项目数据读取，不编造。",
    "计划写入用户/README 指定的待审位置，否则 workspace.paths.edm.planner；邮件 HTML 使用映射模板，写入 workspace.paths.edm.emails，以 -draft.html 结尾。同一审核位置附上计划/草稿来源与审批检查项；遵循 Skill 的不覆盖与冲突停止规则，不新增 ledger 字段。",
    "只生成本地草稿。不得发送、排期、发布、访问 Magento，或调用外部邮件平台。",
  ].join("\n\n");
}

export function buildEdmReviewInstruction(context: ProjectTaskContext): string {
  return [
    "# EDM 活动结果复核任务",
    projectTaskIdentity(context),
    "读取当前项目的 siteindex-data 与 siteindex-edm-plan Skill，按 workspace.json 映射解析 DATA_ROOT、EDM 报告与计划目录。",
    "只复核本项目已有且状态明确为 sent 的活动；草稿、已排期和状态未确认的记录不能当作已发送。使用 DATA_ROOT/ledgers/edm_campaigns.jsonl 及已有本地活动报告，引用可确认的 campaign_id、活动日期、来源与取数时间。没有可验证的发送记录时明确报告数据缺失，不推算指标、不查询外部邮件平台。",
    "报告放入 README/用户指定的待审目录，或映射的 workspace.paths.outputs；保留既有活动台账，不修改状态、不排期、不发送。",
  ].join("\n\n");
}
