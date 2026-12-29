import { projectTaskIdentity, type ProjectTaskContext } from "../task-instructions";

const edmSettingsInstruction = "读取 site.json.edm 的 platform、max_products、cooldown_days、discount_tiers、utm（source、medium、campaign_template）、sender_name、reply_to 和旧字段 image_priority，以及 site.json.integrations.mailchimp.audience。旧字段 image_priority 仅供核对，不覆盖逐 SKU 的“Agent 使用”选择。未指定来源时，优先使用有效手动首图，再使用有效抓取图。";

export function buildEdmPlanningInstruction(context: ProjectTaskContext): string {
  return [
    "# 本期 EDM 选品与出稿任务",
    projectTaskIdentity(context),
    edmSettingsInstruction,
    "读取当前项目的 siteindex-data、siteindex-edm-plan 与 siteindex-edm-build Skill；按 _site-index/workspace.json 解析 DATA_ROOT 及 workspace.paths，不使用其他项目或猜测路径。",
    "从 workspace.paths.edm.planner 读取已批准活动日期/主题/handles；策略、模板、运行配置和商品清单分别读取 workspace.paths.edm.strategy、edm.templates、edm.profile、edm.sku_index。结合 DATA_ROOT/views/products.jsonl、库存、近期 edm_campaigns 历史、SKU 标签与媒体；ERP 仅读取本项目已有且范围匹配的 DATA_ROOT/erp/snapshot.json。没有匹配的已批准活动条目时先询问，不自行生成 campaign_id、主题、日期或 handles。",
    "给出主推、辅助与排除商品，并逐项引用依据；只采用有效价格/图片、库存和最后核验时间，缺失如实标记。对用户已手动复制的 SKU 交接，直接使用其中的 SKU、商品名、商品 URL、有效图片 URL、价格/币种、库存、核验时间及待复核标记；不要求重复确认或重新选品。若没有预选 handles，但 planner 有已批准主题/日期，可结合项目数据自动选品；所用 handles 必须从本项目商品视图读取，不得猜测。冷却只统计 status=sent 且有效日期不晚于目标活动基准日的记录；日期优先 send_date，缺失时回退 date。排除 draft、scheduled 与未来记录。读取 site.json.edm.cooldown_days，缺失时按 DATA_SPEC 默认 21 天。其他信息按对应 Skill 和项目数据读取，不编造。",
    "本次用户或项目 README 指定的待审位置优先；否则，计划、邮件 HTML 和审核材料分别遵循 siteindex-edm-plan / siteindex-edm-build 与 workspace.paths.edm.planner / workspace.paths.edm.emails 映射。HTML 使用映射模板并以 -draft.html 结尾。不得覆盖原文、已批准日历或既有文件；发现冲突时按 Skill 规则停止并报告。同一待审位置附计划/草稿来源与审批检查项，不新增 ledger 字段。",
    "只生成本地草稿。不得发送、排期、发布、访问 Magento，或调用外部邮件平台。",
  ].join("\n\n");
}

export function buildEdmReviewInstruction(context: ProjectTaskContext): string {
  return [
    "# EDM 活动结果复核任务",
    projectTaskIdentity(context),
    edmSettingsInstruction,
    "读取当前项目的 siteindex-data 与 siteindex-edm-plan Skill，按 workspace.json 映射解析 DATA_ROOT、EDM 报告与计划目录。",
    "活动列表保留 ledger 原始 status。只有 status=sent 才归类为已发送；draft 与 scheduled 保留原状态，不能作为已发送结果。复核 sent 记录时，日期优先 send_date，缺失时回退 date；引用可确认的 campaign_id、有效活动日期、来源与取数时间。没有可验证的发送记录或指标时如实报告缺失，不推算指标、不查询外部邮件平台。冷却计算仅纳入有效日期不晚于目标活动基准日的 sent 记录，排除未来记录；读取 site.json.edm.cooldown_days，缺失时使用 DATA_SPEC 默认 21 天。",
    "本次用户或项目 README 指定的待审位置优先；否则，报告按 siteindex-edm-plan 与 workspace.paths.outputs 映射放置。不得覆盖既有报告或活动台账；不修改活动状态、不排期、不发送。",
  ].join("\n\n");
}
