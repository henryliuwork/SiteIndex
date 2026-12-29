# SiteIndex v1.7.0 · 全站信息价值收口、项目任务与 Skill 中心重构及 UI/UX 深度优化路线图

> 日期：2026-12-29
> 版本目标：`v1.7.0`（Windows 桌面端与 CLI / MCP）
> 跟踪看板：#1187
> 范围：全站「信息价值与可操作性」清查收口（彻底消除无说明/无操作的死胡同信息与未接线功能）+ `ego-browser` 实测驱动的全局页与项目业务页 UI/UX 空间效率及交互一致性重构。

---

## 1. 核心架构决策与全站审计收口范围

### 1.1 全局「项目任务」页（`SchedulesPage` + Desktop `scheduler`）
1. **移除无价值的只读「系统计划任务」按钮与 `1 / N` 单条翻页卡片**：项目级计划配置与系统注册一致性统一由主表直接表达并操作，避免主表上方动态插入面板引起纵向跳动，同时消除页头按钮与表格列头重名歧义。
2. **「孤立任务」升级为“平时隐身、有残留主动提醒 + 一键全部清理”**：
   - 页面加载时静默检查 `schedule.listOrphans()`；无残留任务时不渲染任何孤立任务入口；
   - 检测到已删除/迁移旧项目遗留的系统计划任务时，顶部展示明确提示条，提供 **「一键全部清理」**（`schedule.removeOrphan` 支持传入任务名数组执行单次确认批量清理）与 **「查看明细」**（打开标准右侧 `<Drawer>` 完整列出全部残留任务路径、原因及逐条/批量清理操作）。
3. **主表体验与状态准确性修复**：
   - 列名统一为 **「调度状态」**；结合 `runtimeStatus.mode` 与 `project.is_runner` 消除首次进入时正常项目误显灰色 `运行模式未确认`、非本机项目状态前后矛盾的问题；当 `authorization_required` 为真时提供顶部「重新授权注册」入口；
   - 补齐 `每周抓取` 星期展示、`最近一次运行` 任务名称展示、行操作 **「立即运行」** 下拉菜单，统一表格 `--font-sans` + `tabular-nums` 字体并优化列宽，消除 `1280px+` 横向滚动条。

### 1.2 `Skill 中心`（`SkillsPage` + Desktop `skill-service`）
1. **100% 释放右侧技能说明阅读空间**：
   - 移除右侧原本上下夹击正文的常驻「安装位置」卡片与底部高行数 `.si-skill-io-grid`（解决 `siteindex-seo-audit` 19 条读取路径将说明正文挤压至 6 行的问题）；
   - 在技能详情卡片头部提供紧凑摘要按钮 **`数据读写 · X 读 / Y 写`**（只读技能显示 `X 读 / 只读`）与 **`安装位置 · 已装 A/B`**（有待更新目标时高亮提示），点击分别从右侧滑出标准 `<Drawer>` 查看完整路径（支持复制）或管理各项目与平台目录安装状态；
   - 「一键复制」按钮常驻置于 `阅读模式 | Raw 模式` 切换器旁，移除暴露绝对路径的低价值「复制安装说明」按钮；存在已退役旧版 Skill 残留副本时展示提示与打开目录指引。

### 1.3 Core 实装「项目待办 → 新建人工检查项」闭环（`packages/core`）
- 在 `packages/core/src/service/index.ts` 的 `todos.list` 与 `todos.update` 中实装 `readTodoRules(projectPath).customRules`：启用的自定义规则转化为稳定 `dedupe_key: "custom:<id>"` 的 `ProjectTodo` 条目，支持正常修改状态（待处理/进行中/已完成/已忽略）、填写备注与设置暂缓日期（Mock 层同步支持）。

### 1.4 全局页面体验与多项目扩展性收口（`ProjectCenterPage`、`AppSettingsPage`、`NewProjectWizardPage`）
- **项目中心**：改为 `<PageFrame kind="global" scroll="content">` 消除 `>= 3` 个项目时 `overflow: hidden` 截断与底部「最近运行」压扁至 `138px` 的缺陷；修复「下一个定时任务」跨全部项目取最早执行时间；修复开启 `auto_collect_products` 的无 Feed 项目误报黄框及 `同步成功` 徽标被染黄问题；补齐「待处理提醒」抽屉的目标 URL 展示、「最近运行」`skipped` 状态标签与「添加已有项目」文件夹选择按钮。
- **全局设置**：顶部分区切换统一为标准 32px `Segmented` 并支持 `?tab=skills` 直达；清理 `WordPress 图片托管凭据` 中过期的「图片上传尚未开放」横幅并将多条静态横幅收敛为 `InfoTooltip`；`Agent 平台` 展示内置平台目录并支持自定义平台改名与目录选择；支持 CLI 重新安装修复与 MCP 服务地址一键复制。
- **新建项目向导**：清空第一步预填的假域名 `shop.example.test`；按真实检测结果区分成功/缺失状态色；修复跳过 Feed 时误关自动采集、卖点未按回车丢字及第 4/5 步目录树预览不一致问题。

### 1.5 项目业务页与设置页全量打磨（`Overview`、`Todos`、`Products`、`SEO`、`Content`、`EDM`、`Design`、`Runs`、`ProjectSettings`）
1. **消除主表刷新白屏闪空**：移除 `ProductsPage`、`SeoPage`、`ContentPage`、`ProjectTodosPage` 在 `DataTable` 上的 `isFetching ? [] : rows` 清空逻辑（统一 `ContentPage` 初始 `pageSize: 50`），发挥 `keepPreviousData` 零闪烁切换体验。
2. **淘汰最后 4 处旧版 `<DetailPanel>`**：将 `ContentPage`、`EdmPage`（放大主图预览并支持抽屉内直接编辑手动首图与切换图片来源）、`ProjectSettingsCategoriesPage`、`ProjectSettingsFilesPage`（支持抽屉内执行修复与打开所在目录）全部升级为标准 v0.9.8 `<Drawer>`（`DrawerSection` / `DrawerKeyValueList` / `DrawerFooter`）。
3. **死胡同修复、跨页深链与术语净化**：
   - **项目概览**：修复 `AgentAccessDrawer` `trailing` 属性恢复 CLI 复制按钮与 Skill 徽标，删除底部重复的裸 `<details>Agent 接入指令</details>`；GA4/GSC 均未接入时折叠为紧凑单行引导条；`非 SEO 提醒` 更名为可点击的 `运营待办`，补齐 `丢弃 N` 说明与校验跳转。
   - **项目待办**：抽屉内 3 个分散保存按钮合并为 `<DrawerFooter>` 单一保存动作；清除裸露的内部枚举名与 camelCase 路径键；补齐 `SummaryLine` 与非完整扫描引导动作。
   - **产品管理 & SEO & 内容 & EDM**：打通 `?q=&sku=` 与 `?job=` 跨页深链；修复产品趋势抽屉分类激活点与历史子 SKU 重置问题；SEO 抽屉修正外部 Google 查看按钮文案、移除无操作的重复候选折叠块、支持恢复单页忽略 URL 并补齐「孤立页面」筛选；内容页修复日历导出 CSV 空操作并接入本地 GSC 展现/点击；EDM 页增加 `exportSafetyBlocked` 人工核对恢复导出按钮、关闭冗余嵌套状态滚动框并默认显示库存列。
   - **设计规范 & 运行页 & 项目设置**：设计页未提取前展示带「立即提取设计规范」主按钮的引导空状态（消除误报警告），补充置信度说明、截图/品牌资源预览、CSS 变量搜索与页头 `复制指令`；运行页隐藏空闲无价值状态框、支持收起运行日志、补齐全部计数字段中文映射并确保所有任务完成后刷新项目业务缓存；项目设置修复「目标市场」吞逗号 Bug、补齐「EDM配置 → 图片托管方式」、串联页头「保存配置」与 README 未保存离开保护、修复「本地文件」`_site-index/*` 分组与分类候选侧栏限高，全面净化全站 `"Core"` / `"Token v2"` / `"unknown"` 等开发术语。

---

## 2. 工作流拆分与门禁计划

| 顺序 | PR / 分支 | 工作流归属 | 核心交付与验证门禁 |
|---|---|---|---|
| 1 | `PR-1 [docs]` `docs/v170-value-and-ux-roadmap` | `docs/` | 本计划文档，`pnpm check:docs` + Windows CI |
| 2 | `PR-2 [contract]` `contract/v170-schedule-batch-orphan-cleanup` | `packages/shared/` | `schedule.removeOrphan` 支持 `string \| readonly string[]` 批量清理，Windows CI |
| 3 | `PR-3 [A]` `a/v170-custom-todos-and-core-fixes` | `packages/core/` | `todos.list` / `todos.update` 实装 `custom_rules` 人工待办闭环及单测，Windows CI |
| 4 | `PR-4 [C]` `c/v170-scheduler-and-skills-enhancements` | `packages/desktop/` | `schedule.removeOrphan` 单次确认批量清理、Windows 差异字段中文映射、`skill-service` 项目名称展示及单测，Windows CI |
| 5 | `PR-5 [B1]` `b/v170-schedules-and-skills-redesign` | `SchedulesPage`、`SkillsPage`、`visual/`、`mock/schedule.ts` | 项目任务页去只读面板+残留任务一键清理抽屉+主表修复；Skill 中心 `数据读写`/`安装位置` 抽屉化与 `ui:check` 断言同步，单测 + Windows CI |
| 6 | `PR-6 [B2]` `b/v170-center-appsettings-wizard-polish` | `ProjectCenterPage`、`AppSettingsPage`、`NewProjectWizardPage`、`components/analytics-snapshots.tsx` | 项目中心多项目滚动与 KPI/误报修复、全局设置 `Segmented` 与平台/WordPress 打磨、新建向导修复、空分析条紧凑化，单测 + Windows CI |
| 7 | `PR-7 [D1]` `d/v170-overview-todos-runs-design-ux` | `OverviewPage`、`ProjectTodosPage`、`RunsPage`、`DesignPage`、`mock/todos.ts` | 概览抽屉修复与精简、待办单一保存与 `SummaryLine`、运行页全任务刷新与中文摘要、设计页空状态/截图预览/复制指令，单测 + Windows CI |
| 8 | `PR-8 [D2]` `d/v170-products-seo-content-edm-settings-drawers` | `ProductsPage`、`SeoPage`、`ContentPage`、`EdmPage`、`ProjectSettings*Page` | 4 主表无闪烁刷新、4 处 `DetailPanel` 升级标准 `Drawer`、深链打通、EDM 导出解锁、目标市场与 EDM 图片托管配置等收口，单测 + 4 视口 `ui:check` + Windows CI |
| 9 | `PR-9 [C]` `chore/v170-release` | `packages/desktop/`、`packages/cli/` | 版本号升级至 `1.7.0`，打标 `v1.7.0`，Windows 安装包构建发布与校验 |
