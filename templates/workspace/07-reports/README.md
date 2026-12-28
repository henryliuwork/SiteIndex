# 07-reports · 日常简报、任务与报表
任务：生成每日经营简报、每周最多 5 项优先任务，或回答库存、趋势和运行状态问题。
Skill：简报、待办派工和同对象复核用 siteindex-data；库存趋势用 siteindex-stock-report。
读取：先用 `siteindex todo brief <project> --period daily --json` 或 `siteindex todo brief <project> --period weekly --json`（一次选一个）。旧 CLI 未提供 brief 时，使用 `siteindex todo list <project> --json` 或 MCP `todo_list`，再查必要的本地事实；已支持的命令报错不能当成空待办。按 siteindex-data 读取 DATA_ROOT/inventory/、logs/、reports/、SEO/EDM 台账，以及适用的 GA4/GSC/ERP 快照。
产出：日报列出真实覆盖日期、来源窗口和更新时间，并区分人工处理、Agent 可做、待复核；周报按稳定 dedupe_key 去重、最多 5 项，逐项带证据、对象、行动和验收方法。Agent 可做只指现有 Skills 支持的本地分析/草稿，不代表代为外部写入、排期、发送或发布。扫描不完整、失败或数据未刷新时，不据缺项判已完成；简报与复核指令本身不修改待办状态。
保存：用户当次指定的位置优先，其次 README 约定位置，再按 workspace.paths.outputs、workspace.paths.reports.inbox 解析；冲突时停止，不建立固定新目录。只保存简报/审阅材料，不覆盖原始报表；重复运行沿用待办稳定键，不重复派发。

## 交接与重复运行

每次先读最近一份同类简报、对应待办历史、`DATA_ROOT/logs/agent_activity.jsonl` 和原对象的当前来源。旧简报只帮助继承人工决定与上次证据，不代替本次刷新。保留 `dedupe_key` 和原 SKU、URL、campaign 或待办对象；相同事项只更新交接材料，不重复派发。只有同一对象的刷新后证据满足原验收方法，才报告已验证。没有明确记录的人工决定、暂缓原因或实际执行结果不得自行补写。暂缓只按当前待办结果明确返回的日期、原因和历史执行；到期规则见 `siteindex-data`，不能把 `note` 当作暂缓字段。

## OpenMausBot 现有任务提示

以下是可复制到用户已经使用的 OpenMausBot 定期任务中的提示。此模板只提供任务指令，不创建或更改任何计划；执行时间由用户在现有任务能力中设置。每次任务均使用当前项目上下文中的已核实项目绝对路径，并遵循 `siteindex-data` 的统一审核规则。

### 每日异常

读取 `siteindex todo brief <project> --period daily --json`，检查最新运行和库存/SEO 来源新鲜度，列出开放事项与待复核项。合并相同页面的问题建议，但保留每个待办的原 key 与状态。说明来源时间、缺失项和需要人工决定的内容；不要因数据未出现就判定解决。

### 周一重点

读取 `siteindex todo brief <project> --period weekly --json`，承接上周交接稿和 todo history。只有该入口实际返回暂缓日期、原因和历史时才应用暂缓决定；若没有暴露，不猜测或伪造字段，说明限制并将有关决定留给人工核实。先按原 key 去重，最多列 5 项，`pending_review` 单列。为每项给出证据、负责人类型、下一步与同对象验收方法。

### 每周内容与 EDM

从本周有证据且未暂缓的待办中选择 SEO、内容和 EDM 工作。全站技术与分类/商品落地页 SEO 项交给 `siteindex-seo-audit`，博客文章更新或新草稿交给 `siteindex-blog-writer`，读取页面事实或原文并保留同一 URL 的复核步骤；EDM 交给 `siteindex-edm-plan` / `siteindex-edm-build`，只依据已批准日历、真实商品和有效 `sent` 记录。只生成本地审核稿，不发送、不排期、不发布；缺少批准信息或来源时列为待补充。

### 周五复盘

读取本周交接、todo history、Agent 活动日志、实际已发送 EDM 记录，以及可用 GA4/GSC 快照。核对人工已完成事项的同对象新数据与同口径时间窗；EDM 草稿不得算作已发送。缺少真实执行证据或刷新后结果的，保留待复核，不更改待办状态。

### 月度经营分析

仅使用项目内可核对的 GA4/GSC 窗口与汇总；ERP 仅在品牌、店铺、国家范围一致且网站 SKU 唯一匹配时引用。按来源原窗口比较，不把 30 天数据拆成日值、不补零、不推断因果。列出真实变化、未知来源和需要人工决定的事项。

## 统一交审

每份材料至少标明任务周期、项目对象、承接的原 `dedupe_key`、本次来源及时间窗、上次决定/证据（如有）、本次实际完成或未完成动作、输出路径、待人工决定和可观察的复核条件。只读分析、草稿与建议不改变待办状态；只有用户明确要求时才使用已有状态更新能力。工作确实完成后才调用 `siteindex agent log` 记录实际工作和相对输出路径。若 brief 或数据读取命令失败，报告错误，绝不当作空数据。不要将交审 Markdown 结构写成新的台账/API schema。
