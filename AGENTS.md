# SiteIndex · 开发 agent 规则

你是 SiteIndex 的并行工作流之一（A / B / C / D / E）。开始任何工作前：

1. 读 `docs/WORKSTREAMS.md` §1，确认你是 **A（Core）/ B（UI 共享层）/ C（Desktop）/ D（UI 项目页面）/ E（真实项目验收）** 中的哪一个，以及你**只能修改的目录**
2. A/B/C 读各自任务清单 `docs/tasks/A-core.md` / `B-ui.md` / `C-desktop.md`；D/E 按当前收敛计划认领任务。v0.6.0 规范见 `docs/plan/2026-11-16-v060-ui-spec-roadmap.md`，v0.6.1–v0.6.5（UI 细节收口 + WooCommerce 全面支持）以 `docs/plan/2026-11-17-v061-v065-roadmap.md` 为准；**当前执行计划 v0.8.5（规范化收口：共享层界面规范、验收脚本规范、错误可诊断、小版本准入）以 `docs/plan/2026-11-26-v085-hardening-roadmap.md` 为准；**下一版 v0.9.0（抓取新品可靠性、搜索输入、表格排序与持久化、产品首图 Skill，v0.8.5 发布后开工）见 `docs/plan/2026-11-26-v090-crawl-table-skill-roadmap.md`**；**v0.10.0（数据可信度、Agent 工作区、待办闭环、导航与首次使用，v0.9.8 发布后开工）见 `docs/plan/2026-12-04-v0100-roadmap.md`**；v0.8.2（间距规范、概览模块化、设置保存可靠性）见 `docs/plan/2026-11-23-v082-spacing-overview-settings-roadmap.md`；v0.8.0 外框规范见 `docs/plan/2026-11-20-v080-ui-frame-spec-roadmap.md`；v0.7.0 / v0.7.5 见 `docs/plan/2026-11-18-v070-v075-roadmap.md`，目标模式运行手册（lead、汇报、缺陷流程）见 `docs/plan/2026-11-18-v07-lead-playbook.md`**；v0.3 表格标准仍以 `docs/plan/2026-11-05-v030-roadmap.md` 为参考；历史计划 `docs/plan/2026-10-30-v020-wave2-execution.md`、总计划 `docs/plan/2026-10-29-v020-convergence.md`、`docs/plan/2026-10-29-feedback-v2.md` 保留为需求背景
3. 按任务清单"必读"列表阅读 `docs/` 中的相关章节；数据格式以 `docs/DATA_SPEC.md` 为准，界面以 `design/demo/` 画板为准

## 项目一句话
SiteIndex 是一个专注 Windows 平台的本地桌面软件（下载安装包即可使用；自 2026-12-25 起暂停 macOS 构建与发包）。每台设备使用本机非同步目录中的独立标准化项目文件夹（README + index/ 数据 + _agent/skills；其他目录归用户自己管理，见 docs/decisions/2026-10-27-data-index-focus.md）；软件不支持通过云盘同步同一份项目。由软件负责确定性的数据工作（feed/sitemap 抓取、库存、SEO、校验、README、定时任务），由 Claude Code / Codex 等 agent 读取这些文件完成内容工作。

## 硬性规则
- **EDM 与 Agent 数据可信度规范（v0.12.0）**：默认按父商品/家族去重并保留子 SKU 追溯，仅变体定向活动逐子 SKU；显式逐 SKU 图片来源偏好（`feed` / `manual`）优先，无偏好时沿用原自动选图顺序（有效手动图优先于抓取图，feed/gallery 回退均过滤占位图），改父图不隐式覆盖子 SKU；仅聚合有效正价，保留 min/max 与代表 SKU，异价邮件展示起价，禁止父零价及 `0.00` 折扣价；无正价、库存未知/过期进入「待补全」，不得进入可发送候选，Agent 保留真实库存与最后有效核验时间。手动首图写入必须保留 `sku_media.csv` V2 的 `media_id` / `source_hash` 并刷新关联场景查询；weekly 库存变化须写 `stock_change` 后重算博客缺货关联，禁止反向改写历史；查询校验须接受合法 `superseded_by_feed`，数据不可用不得伪装为空列表或“无问题”。详见 `docs/plan/2026-12-08-v0104-patch.md`、`docs/DATA_SPEC.md` §3.3/§5.5/§5.12 与 `docs/DESIGN.md` EDM 页面规范。
- 只改自己工作流的目录；`packages/shared/` 的修改走 WORKSTREAMS §4 契约流程（单独 `contract/*` 分支与 PR）
- UI 页面归属：**B** 负责共享组件/全局样式、`ReadmePage`、`AppSettingsPage`，以及应用级 `ProjectCenterPage`、`NewProjectWizardPage`、`SkillsPage`；**D** 负责 `OverviewPage`、`ProductsPage`、`EdmPage`、`DesignPage` 等项目业务页及现有 D 页面。对应局部样式与 mock 命名空间随页面归属；详见 WORKSTREAMS §1/§5.1。
- 依赖方向：`ui → shared`；`cli → core → shared`；`desktop → core, shared`。ui 不得 import core/desktop；core 不得 import electron
- 禁止原生 Node 模块（better-sqlite3、sharp 等）；新增大型依赖需在 PR 中说明
- 路径常量一律用 `PATHS`；退出码用 `EXIT`；错误用 `SiteIndexError`
- core 输出必须与 `fixtures/expected/` 逐字节一致（排序用 `compareKeys`）
- **不要直接 push 到 `main`，不要合并自己的 PR**：提交 PR 后由审核者合并（WORKSTREAMS §3）
- 每个 PR：Windows CI 全部通过（本地通过不算）；自 2026-12-25 起不再跑 macOS CI 与 macOS 发包，也不要求 Ubuntu 开发与验收；改了依赖就同时提交 `pnpm-lock.yaml`；勾选任务清单；标题前缀 `[A]`/`[B]`/`[C]`/`[D]`/`[contract]`/`[docs]`
- 每个 PR 基于最新 `main` 开分支，不要叠在自己未合并的分支上
- **分支与 worktree 清理纪律**：不要随意新建 worktree 和 branch，仅按需新建；单个任务处理完毕并合并到 `main` 后，立即切回 `main`、快进同步并删除已合并的本地与远端任务分支（以及不再需要的 worktree 与临时验收/截图产物），避免过多遗留目录和分支占用磁盘空间
- **分层验证效率（2026-12-11 用户授权精简）**：本地按改动影响验证，不再要求所有 PR 重跑全仓与全站 UI。开发期只跑受影响单测及单包类型检查；最终 Windows 必需 CI 仍须全部通过。文档/注释只核对文档门禁与 diff；纯版本号只核对版本一致及相关版本测试；Core/CLI/Skill 改动验证直接调用链、相关 Schema/黄金文件，不跑未改动的 UI；局部 UI 开发期定向检查，最终 UI 改动提交前完整 `ui:check` 一次，共享 UI 同时检查直接使用页面。无产品 UI 改动的 PR 复用最近相同 UI 代码的报告，写明来源提交，不伪装为本 PR 重跑。完整单测和全仓类型检查由 CI 统一承担，只有跨包集成风险或明确失败才追加本地全量；无相关改动不得重复执行。
- **Lead 交付效率与禁止过度防御性编程**：先明确本轮行为、直接依赖和完成标准；作者负责实现与相关验证，Lead 做一次范围/关键逻辑审查并核对 CI，E 只复验本轮用户路径。证据按实际文件变化复用，不因文档更新或仅测试变化重跑 UI/重打候选包。重资源检查串行，CI 运行期间可并行准备文档与发布说明。只处理可复现且影响本轮交付的故障；不为假想风险增加锁、重试、兼容分支、抽象或新契约，不用泛化兜底掩盖失败。非阻塞事项记录后退出，不追加到本轮；每次重跑必须说明新变化或待判定原因。Lead 在已授权范围内处理普通实现与验收器问题，涉及产品决策、真实数据丢失、权限或超出范围才请用户裁决。详见 Lead 手册 §0。
- **项目文档同步门禁（v0.9.7）**：修改 `packages/shared/src/paths.ts`、数据表、任务类型或板块页面结构时，须同步更新 `packages/core/src/readme.ts` 与 `templates/` 中的 `README.md` / `AGENTS.md`，并通过 `pnpm check:docs`（已纳入 CI）。
- 小步提交，PR ≤ 600 行改动为宜；开工前 `git pull --rebase origin main`
- **仓库公开**：禁止提交密钥、token、Webhook、真实客户或订单数据
- 界面文案为中文；代码注释中文或英文均可
- **缺陷修复范围（v0.7.x 起）**：只修三类——本版本新引入的回归、数据错误或丢失、阻断安装与启动；且须先由 lead 归类并打 `v07-fix`。其余一律进 backlog，不得顺手修复；每个缺陷最多修 2 轮，修复 PR ≤ 200 行。详见 v0.7 手册 §5

## UI/UX 硬性规则
- **产品页价格/库存/来源规范（v0.10.3）**：父 SKU 优先聚合子 SKU 有效正价（`price > 0`），同价显示单价、异价显示区间；子 SKU 仅用自身有效正价，无有效正价统一显示 `—`，禁止 `0` / `0.00`。页面发现首图按 JSON-LD → OG/Twitter → `product_details.gallery` 回退，所有候选均经 `sanitizeProductImageUrl` 过滤；库存从 JSON-LD availability 与 HTML 信号提取并持续更新，不得硬编码 `unknown`。独立「来源」列显示 `Feed` / `页面发现`，保留工具栏内联「商品来源」筛选；「库存状态」只显示有货/缺货/已下架/预售，`unknown` 在产品页按缺货展示，来源与库存解耦。详见 `docs/DATA_SPEC.md` §5.2/§5.16 与 `docs/DESIGN.md` §3.5。
- 字体只用 `tokens.css` 中的 `--font-sans` / `--font-mono`，页面不得自行写 `font-family`。字体栈为 Geist（英文数字）→ Microsoft YaHei UI / PingFang SC（中文，系统字体）→ 随包 Source Han Sans SC（兜底，必须随 UI 打包，不依赖联网）。界面字重只用 400 与 600，不使用 500。
- 正文字号使用字号 token；正文为 13px，任何文字不得小于 11px。页面不得新增裸字号、裸色值或裸 px 间距；新样式先使用或扩展语义 token。
- 控件统一使用 `--control-height`（32px）或 `--control-height-compact`（28px）。输入框与同行按钮组合使用共享 `InputWithAction`，页面不得自行拼 flex 组合。
- Tab 只有项目导航 Tab（路由切换）和页内分段 Tab（内容切换）两种；不得新增第三层 Tab。窄窗口下项目导航 Tab 与页头操作按钮均收纳到“更多 ⋯”，禁止出现横向滚动条。
- **界面精简与提示原则**：`Avoid unnecessary secondary labels and descriptions. Let the layout do the explaining.` 尽量通过布局和标签本身让用户直观理解，不写冗余副标题或大段操作说明；确需解释时使用共享 `<InfoTooltip>`（圆形 `i` 图标 hover/focus 展示短句）。
- **表格顶部操作区规范（v0.9.5 / v0.9.6）**：采用固定两层结构——页内视角切换 `Segmented` 前置，工具栏固定“左：搜索 + 筛选 / 右：视图开关 + 列设置 + 统计计数”；**涉及表格内容的筛选条件必须直接内联展示在表格工具栏中（通过共享 `FilterBar` 在视口宽度不足时自动将溢出项收纳到「更多筛选」二级浮层），禁止默认把全部筛选项藏在单一弹窗中，也禁止在表格外部重复放置筛选条或重复筛选功能的摘要行**；运行、同步、导出、规则设置等整页级动作统一放右上角页头，不混入表格筛选条；**多选批量操作必须在表格工具栏原位切换，禁止在表格上方动态插入新行导致表格偏移**。
- **页内 Tab、概览数据条与 Drawer 统一样式（v0.9.5 / v0.9.6）**：页内水平分段（`Segmented`，含抽屉内分段）容器高 32px、内边距 2px、按钮高 28px 左右内边距 12px 居中对齐，与设置页左侧垂直导航统一采用浅品牌绿底（`--color-brand-soft`）+ 品牌深绿文字（`--color-brand-strong`，字重 600）激活态，禁止使用纯黑底胶囊，并由 `ui:check` S8 自动校验。**页面概览数据条（`SummaryLine`）**统一采用轻量级指标条样式（透明底、细 1px 竖向分隔线、柔和标签 + 600 等宽数字，激活态切换为浅品牌绿底与品牌色边框），不得使用重边框独立按钮盒与 `Segmented` 形成视觉混淆。全站 `Drawer` 统一采用独立浮层边缘样式（顶部距标题栏 12px、右侧与底部留白 14px、四周 1px 边框与 10px 圆角、柔和浮层阴影），内容区统一使用共享 `DrawerSection` / `DrawerMetricGrid` / `DrawerKeyValueList` 组织，严禁出现横向溢出裁切。
- **抽屉内部规范（v0.9.8）**：Drawer 内容区只用共享 `DrawerSection` / `DrawerMetricGrid` / `DrawerKeyValueList` / `DrawerList`，底部只用 `DrawerFooter`，加载、报错、空状态只用 `DrawerState`；宽度只有 standard / wide 两档；description 只允许对象标识，说明改用 `InfoTooltip`；整个抽屉只有内容区一个纵向滚动容器；有未保存修改时关闭须二次确认。断言 DR1–DR8 见 `docs/plan/2026-12-04-v098-drawer-spec-roadmap.md` §2.8。
- **全站非代码字体统一（v0.9.6）**：除命令行、代码块与日志外，页面主体、表格所有列、设计 Token 值与所有 Drawer 均统一使用 `--font-sans` 搭配 `tabular-nums`，禁止混用等宽字体或衬线字体。
- **项目页头「打开项目文件夹」（v0.9.5）**：统一位于共享 `ProjectHeader` 最右侧 32×32 圆形图标按钮（hover 显示「打开项目文件夹」），各项目页不再重复放置。
- 日期时间通过共享 `formatDateTime` 展示，跨年时带年份；禁止“今天 / 昨天”等相对前缀，并避免在同页重复显示同一时间信息。
- **页面外框（v0.8.0）**：页面只有两种外框，由共享 `PageFrame` 提供，页面不得自设顶部距离、`calc(100vh - …)` 或负 margin。**全局页**（项目中心、Skill 中心、定时任务、设置、新建向导）：标题行高 56px，上内边距 24px，不吸顶。**项目页**：项目头紧贴标题栏、上内边距 0、吸顶，单行高 48px（左导航 Tab、右页头操作），内容起点距项目头 16px；项目名、平台、最近运行时间只在侧栏项目项（两行：`项目名` / `平台 | MM-DD HH:mm`），页头不再显示域名与状态 chip。
- **滚动**：含表格的页面窗口与内容区都不滚动，只有表格体内部滚动；无表格的页面只有项目头下方内容区滚动；一个页面只允许一个纵向滚动容器。
- **D9 例外**：仅 `project-settings-config`、`project-settings-categories`、`project-settings-files` 允许页面内容区（`.si-page-frame-body`）纵向滚动，内嵌表格仍在表内滚动；外层 `.si-content`、`document`（html/body）、页面横向滚动和其他断言不豁免。
- **页头按钮**：高 32px、左右内边距 12px、按钮间距 12px、图标 16px；一级显示 1 主 + ≤2 次（按 `DESIGN.md` §3 页面按钮表），其余进“更多 ⋯”；只在实测宽度不足时才收纳，1280×800 起必须完整显示主按钮与全部次要按钮。
- **表格上方节奏与零偏移原则（v0.9.4）**：SummaryLine / 工具栏 / 表格之间统一 `--space-section-gap`（12px）；带边框表格内部的 `.si-data-table > .si-table-toolbar` 统一内边距 `--space-3`（12px）并保留底部分隔线，避免搜索框紧贴表格边框；搜索框与筛选按钮高 32px、间距 8px，不得靠页面私有 margin 调整。**禁止交互引起表格纵向偏移**：展开/选中筛选条件、勾选行或切换筛选状态时，不得在表格上方动态插入新行导致表格主体下移，筛选激活态与清除动作应内联显示在工具栏或浮层中。
- **表格列与字体统一（v0.9.4）**：选择框 → 标识列 → 名称列 → 状态 → 度量 → 时间 → 右侧固定操作列；有 SKU 的表格 **SKU 单独成列居首并左侧固定**；**业务表格内所有列（含 SKU、URL、分类、日期、数值等）统一使用 `--font-sans` 搭配 `tabular-nums`**，禁止同一表格内混用等宽/衬线与无衬线字体；数字右对齐并用等宽数字。InfoTooltip 内长串必须折行，不得溢出气泡。完整规范与 `ui:check` 断言见 v0.8.0 roadmap §3。
- **间距规范（v0.8.2）**：间距只用 4 的倍数 token；页面只用语义 token（`--gap-inline` 8、`--gap-group` 12、`--gap-block` 16、`--gap-page` 24、`--pad-control-x` 12、`--pad-chip-x/y` 12/4、`--pad-card` 16、`--gap-label-control` 4）。禁止裸 px 间距，组件内部对齐用 `gap` 不用 `margin`。控件高 32（紧凑 28）、左右内边距 12（紧凑 8）；相邻可交互控件间距 ≥ 8（页头按钮 12）；卡片之间 ≥ 16；**有边框、背景或指示线的元素，文字到边缘左右 ≥ 8、上下 ≥ 4**。完整矩阵与 `ui:check` 断言 S1–S10 见 v0.8.2 roadmap §3.1/§3.7；`spacing-baseline.json` 只减不增，迁移一页就删除该页条目。
- **项目导航 Tab**：纯文字 + 底部指示线；指示线 2px 品牌色，贴项目头底边，宽 = 文字宽 + 24px，文字垂直居中，文字到指示线 ≥ 12px；页内 `Segmented` 不使用下划线。
- **表头说明**：口径或时间窗不自明的列（如“持续”“30 天在线率”）用 `ColumnDef.meta.help` 在表头显示 `InfoTooltip`；价格、名称等自明列不加。整列无值的列默认隐藏。
- **共享样式传播**：修改样式前先 grep 使用位置；会被多页使用的必须放进共享组件或 token，不得写进页面私有 CSS。PR 描述必须有“影响面”表（使用位置、是否同步、至少 3 个不同页面的前后截图）；禁止只改被反馈的那一页。
- **设置保存可靠性（v0.8.2）**：保存成功必须以“写入后重新读取并比对一致”为准；UI 只提交被用户修改的字段，不得用空值（`""`、`[]`、`null`、缺失）覆盖已有非空值，清空必须显式（`clear`）；配置按字段深合并，禁止整块替换分区；保存携带 `revision`，文件已变化则拒绝并提示；不修改直接保存必须逐字节不变；升级、迁移与各任务不得改写用户字段；README 用户段缺标题时补出标题再写入，不得静默返回。多行输入框以原始文本为草稿，保存时才解析，关键词内部允许空格与回车换行。详见 v0.8.2 roadmap §5。
- **小样式问题**：只处理当前版本冻结审计清单内的可测量违例（v0.8.5 见 `docs/plan/2026-11-26-v085-audit-freeze.md`）；清单冻结后新发现的一律进 backlog，不得追加。`spacing-baseline.json` 保持空；`spacing-exceptions.json` 只减不增，每条须在 `DESIGN.md` 有对应条款；不得为通过检查放宽阈值或新增例外。
- **视口矩阵（v0.8.5）**：`ui:check` 对全部路由跑 4 个视口：1280×800@1、1920×1080@1、1536×864@1.25、1280×720@1.5（后两者对应 Windows 125%、150% 缩放）。
- **表格标准 T1–T6（v0.8.5）**：必显列（产品管理为 SKU、产品名称）不可隐藏，旧列缓存缺失时自动补回；列偏好仅在“保存”时落盘，“取消”不生效，未知列 id 迁移时丢弃；列顺序可拖拽且键盘可操作；数字列表头与数据同为右对齐，数据使用等宽数字；整列无值默认隐藏；含表格的页面一律使用共享 DataTable v2。详见 v0.8.5 roadmap §3.2。
- **错误可诊断（v0.8.5）**：设置、配置、README、定时任务相关错误必须携带 `ErrorDetail`（错误码、操作、脱敏命令、退出码、脱敏 stderr）；堆栈只写应用日志，不经 IPC 返回界面；脱敏须通过金丝雀测试，绝不输出凭据值或文件内容。禁止只报泛化的 “Error”。
- **验收脚本规范 H1–H10（v0.8.5）**：正常退出不强杀；每个设置项独立会话；等待状态不用固定 sleep；用 role 或 `data-testid` 定位；失败必留消息、堆栈、截图、控制台与最近一次 IPC；只用合成数据并清理；统一报告 schema；区分 `assertion_failed` 与 `harness_error`，后者不得推动产品代码修改；基线与候选包 SHA 校验；单一入口工作流。启动、退出、清理逻辑全仓只允许一份实现。详见 `docs/ACCEPTANCE.md` 与 v0.8.5 roadmap §3.4。
- **小版本准入（v0.8.5 起，适用于所有执行者，包括用户直接发起的 codex 会话）**：小版本（x.y.Z）只允许 R/D/B 类缺陷修复、冻结清单内的样式违例、依赖与版本号；行为改动必须有计划文档。任何发版必须有计划文档或补丁说明（`docs/plan/YYYY-MM-DD-vXYZ-patch.md`）、看板 issue、Windows CI、`ui:check` 输出与手册 §7 发布清单；同一工作日最多发布 1 个版本（B 类阻断除外）。
- **搜索输入（v0.9.0）**：输入过程中不得失焦、丢字符或被回填覆盖；防抖 250ms，输入法组合期间不触发，Enter 与清空立即触发；草稿保存原始文本，查询时才裁剪。**数据刷新不得卸载含输入控件的容器**：查询键变化用 `keepPreviousData`，表格与工具栏保持挂载。详见 v0.9.0 roadmap §3.2。
- **表格排序（v0.9.0，T7）**：可排序列点击必须生效，否则不得显示排序标识；客户端分页的页面在分页前排序，统一使用共享 `sortRows`。排序状态按（设备、项目、表）持久化，用户手动改变前一直保持，只持久化排序，不含搜索、筛选、页码。详见 v0.9.0 roadmap §3.3。
- **任务完成后刷新（v0.9.0）**：同步等任务结束后，该项目的产品、库存、EDM、SEO、内容列表查询必须失效重取，不得只刷新项目摘要。
- 涉及 UI 的 PR 必须附 `pnpm ui:check` 输出；样式扫描中新违规会使检查失败，日期/时间重复启发式只给人工复核告警。
- **板块页（SEO、内容、EDM、产品管理、概览）**：按 `docs/DESIGN.md` §3 的固定骨架组织；项目头之后最多一行可操作 `SummaryLine`，同一数字与时间不得重复，表格为首屏主体。SEO 的问题/页面/内链属于同一实体，应合并进页面表与行抽屉；其他页内分段仅用于不同实体，且无计数徽标。v0.7.5 迁移前先交合并矩阵，`ui:check` §3.5 指标必须达标。

## 常用命令
```bash
pnpm install
pnpm typecheck          # 全部包
pnpm test               # vitest
pnpm dev:ui             # 浏览器中运行界面（mock 数据）
pnpm dev:desktop        # Electron 开发模式
```

## 目录速览
| 路径 | 内容 |
|---|---|
| `docs/PRD.md` | 产品需求（MVP v1.1） |
| `docs/ARCHITECTURE.md` | 技术架构、命令行、计划任务、打包 |
| `docs/DATA_SPEC.md` | 项目文件夹与全部数据表规范、校验规则 |
| `docs/DESIGN.md` | 设计 token、组件、画板→路由 |
| `docs/WORKSTREAMS.md` | 分工、分支、契约流程、里程碑 |
| `design/demo/` | 21 个界面画板源码 |
| `packages/shared/` | 类型契约（`api.ts` = 界面可调用的全部接口） |
| `reference/` | Python 参考实现（行为基准） |
| `fixtures/` | 测试输入与黄金输出 |
| `schemas/` | JSON Schema |
| `skills/`、`templates/` | 分发给项目与 agent 的 skill 和项目模板 |
