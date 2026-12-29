# SiteIndex v1.6.0 · 更新说明阅读模式、运行页精简合并、全站复制指令统一与 SKU 推荐一键匹配路线图

> 日期：2026-12-29
> 版本目标：`v1.6.0`（Windows 桌面端与 CLI / MCP）
> 跟踪看板：#1179
> 范围：更新说明双格式（GitHub Atom HTML + GFM Markdown）阅读模式渲染、产品页标题冗余变体徽标清理、运行页四页签精简合并为三页签可操作工作台、EDM 搜索框宽度统一与「缺手动首图」快捷筛选、全站页头「复制指令」展开下拉按钮与悬浮 Tooltip 说明统一、父子 SKU 识别系统推荐勾选/一键匹配与手动归组工作区体验升级。

---

## 1. 全量审计与根因挖掘结论

### 1.1 更新说明阅读模式（Item 1）
1. **Desktop 更新源格式断层（`packages/desktop/src/main/update-service.ts`）**：
   - `electron-updater` 的 `GitHubProvider` 从 GitHub `releases.atom` 读取 `<content type="html">` 时，`info.releaseNotes` 返回的是 **GitHub 渲染后的 HTML 字符串**（如 `<h2>本版本改进</h2><ol><li><p><strong>...</strong></p></li></ol>`）；在多版本变更日志模式下还会返回 `ReleaseNoteInfo[]` 数组，而原 `typeof info.releaseNotes === "string"` 直接丢弃了数组格式。
2. **UI 阅读渲染器能力缺失（`packages/ui/src/components/release-notes-markdown.tsx`）**：
   - 原 `ReleaseNotesMarkdown` 仅为 90 行极简逐行解析器：既无法解析 GitHub Atom 传入的 HTML 标签（导致 `<h2>`、`<li>`、`<strong>`、`<code>` 原样作为文本露出），在传入 Markdown 时也不支持嵌套有序/无序列表（`1.` 下缩进 `- ` 会打断列表）、粗体内部嵌套行内代码（`**含 \`code\` 的粗体**` 原样露出反引号）、三级/四级标题字号区分、引用块 `>`、分隔线 `---`、代码块与表格。
   - 同时，「全局设置 → 关于」中的更新说明默认折叠在 `max-height: 220px` 的 `<details>` 内，侧栏底部 `UpdateReminder` 发现新版本时也没有直接查看更新说明的阅读浮层入口。
3. **最优处理方案**：
   - **C 流（`update-service.ts`）**：兼容提取 `string` 与 `ReleaseNoteInfo[]` 数组格式（过滤 `"No content."`，多版本自动拼接版本小标题）。
   - **B 流（`ReleaseNotesMarkdown` + `AppSettingsPage` + `UpdateReminder`）**：
     - 升级 `ReleaseNotesMarkdown` 支持 **GitHub HTML 白名单安全解析**（通过 `DOMParser` 递归映射 `h1`–`h5`、`p`、`ul`/`ol`/`li`、`strong`/`b`、`em`/`i`、`code`、`pre`、`blockquote`、`hr`、`br`、仅 `https?://` 外链 `a` 为 React 节点，零 `dangerouslySetInnerHTML`，杜绝 XSS）与 **完整 GFM Markdown 阅读模式**（对齐 `SkillMarkdown` 的标题、嵌套列表、行内嵌套格式、代码块、引用、分隔线与表格）；
     - 「全局设置 → 关于」在检测到新版本或更新就绪时默认展开阅读面板（可读高度提升至 `320px`）；侧栏底部 `UpdateReminder` 在有 `notes` 时提供「更新说明」Popover 阅读入口。

### 1.2 产品管理页移除标题旁冗余 `N 变体` 徽标（Item 2）
- **根因**：`packages/ui/src/pages/ProductsPage.tsx` 产品名称列（`id: "product"`）在父商品标题右侧额外渲染了 `<Chip tone="info">{product.variant_count} 变体</Chip>`，与表格独立的「有货变体」列（如 `2/2`）信息重复且挤压长标题展示空间。
- **方案（D 流）**：移除产品标题旁的 `{product.variant_count} 变体` 徽标，保留独立「有货变体」列与行抽屉「变体库存」明细。

### 1.3 运行页 Tab 与冗余信息精简合并（Item 3）
- **根因**：`packages/ui/src/pages/RunsPage.tsx` 原有 4 个分段页签（`任务状态`、`定时计划`、`任务历史`、`Agent 活动`）：
  - 默认首屏 `任务状态` 实用性低：6 张任务卡片均为无按钮的纯静态 `<div>`（仅显示“上次运行：成功/尚未运行”），空闲状态框仅提示“从页头选择任务并立即运行”；同时「计划执行设备」与 `定时计划` 重复，各任务「上次运行状态」与 `任务历史` 重复，用户执行任务或调整定时需要在多个区域来回切换。
- **最优处理方案（D 流）**：
  - 将 4 个子页签精简合并为 **3 个高价值分段**（标准 32px `Segmented`，无计数徽标）：
    1. **`任务与计划`（`tasks`，默认首屏，合并原 `任务状态` + `定时计划`）**：
       - **实时运行状态与日志控制台**：运行中、启动中、本次会话刚结束（含失败告警）或存在实时日志时，顶部醒目展示进度条、「停止」按钮与深色实时日志控制台（`.si-run-state` + `.si-run-console`）；空闲无日志时收敛为紧凑单行状态提示，不再占用大块空白首屏。
       - **一体化任务与定时调度列表**：顶部状态条统一整合计划注册状态（保留 `data-testid="runs-schedule-plan-status"`）、运行模式与执行设备（非本机时直接提供「改为本机」按钮）；下方统一列出全部 6 项任务（5 项可定时任务保留 `<article className="si-schedule-row" data-testid="runs-schedule-row-{key}">` + 1 项按需任务 `刷新 README`），**每一行集中展示**：任务名称 + `InfoTooltip` 口径说明、定时策略与下次执行时间（按需任务标注手动触发）、上次运行结果，以及右侧直接可操作的 **「运行」** 按钮与（可定时任务的）**「编辑计划」** 按钮；底部保留「高级计划选项」折叠区。页头继续保留 `立即运行` 主按钮（满足 `ui:check` `S9`）。
    2. **`运行历史`（`history`）**：保留完整历史步骤明细、Feed 丢弃统计、`?run=` 深链自动切入展开与 `GUARD_ABORTED`「强制重试」保护（保留 `data-testid="runs-history-entry-*"`）。
    3. **`Agent 活动`（`agent`）**：保留外部 Agent 任务上报记录与产出目录一键打开。

### 1.4 EDM 页面搜索框宽度统一与「缺手动首图」快捷筛选（Item 4）
- **根因**：
  1. `packages/ui/src/pages/edm/page.css` 将 `.si-edm-toolbar .si-search-input` 硬编码为 `width: min(148px, 100%)`，远窄于全局标准 `--table-search-width`（`280px`）；
  2. `SkuImageFilters["view"]` 仅有 `"in_stock" | "no_feed" | "has_manual" | "none"`，缺少直接筛出「手动首图为空（`manual_image_url === null`）」的快捷胶囊，不便于运营批量补录手动首图。
- **最优处理方案（`[contract]` + `[A]` + `[B]` + `[D]`）**：
  - **`packages/shared/src/api.ts`**：`SkuImageFilters["view"]` 新增 `"no_manual"`；
  - **`packages/core/src/service/index.ts` & `packages/ui/src/mock/edm.ts`**：`edm.listImages` 支持 `view === "no_manual"`（过滤 `row.manual_image_url === null`）；
  - **`EdmPage.tsx` & `edm/page.css`**：搜索框宽度统一为 `width: min(var(--table-search-width), 100%)`（桌面端标准 `280px`，中窄视口弹性自适应，由共享 `FilterBar` 自动收纳溢出胶囊，保持工具栏单行零偏移）；`FilterBar` 内新增 **`缺手动首图`** 快捷筛选胶囊（支持 `?view=no_manual` URL 同步）。

### 1.5 全站统一「复制指令」展开按钮、精简文案与 Hover Tooltip 说明（Item 5）
- **根因**：各页面的 Agent 指令复制操作分散在 `更多 ⋯` 溢出菜单或冗长独立按钮中（如 EDM 页与待办页常态下 `更多 ⋯` 里仅有 2 条复制指令），既缺乏一目了然的入口，也没有解释每条指令发给 Agent 后的具体作用。
- **最优处理方案（B 流共享组件 + D 流各业务页接入）**：
  - **共享组件（`packages/ui/src/components/layout-primitives.tsx` & `project-header.tsx`）**：
    - 新增 `HeaderInstructionAction`（`{ label, description, onSelect, disabled? }`）与共享 `CopyInstructionsMenu`，在 `PageHeaderActions` / `ProjectHeader` 支持 `instructions?: readonly HeaderInstructionAction[]`；
    - 渲染标准 32px 次级展开按钮 **`复制指令`**（左侧 `Copy` 图标 + 文字 `复制指令` + 右侧 `ChevronDown` 展开箭头，`aria-expanded="true"` 时箭头旋转 `180deg` 并高亮激活态）；
    - 展开菜单内每项采用 **精简短标题**（4～8 字），鼠标悬停或键盘聚焦菜单项时通过 Radix `Tooltip` 展示该指令的一句话作用说明（`description`），点击即复制并弹出 Toast。
  - **全站接入矩阵（严守 `ui:check` `S9` 页头一级操作断言）**：
    - **EDM 页（`EdmPage`）**：`本期选品与出稿`、`活动结果复核`（常态下移除原仅含复制项的 `更多 ⋯`）；
    - **项目待办页（`ProjectTodosPage`）**：`每日经营简报`、`本周优先任务`（移除原仅含复制项的 `更多 ⋯`）；
    - **内容页（`ContentPage`）**：`内容选题规划`、`文章结果复核`（从 `更多 ⋯` 移入 `复制指令`）；
    - **SEO 页（`SeoPage`）**：`SEO 修复规划`、`页面结果复核`（从 `更多 ⋯` 移入 `复制指令`）；
    - **概览页（`OverviewPage`）**：`Agent 项目接入`、`更新 GA4 快照`、`更新 GSC 快照`（将原 `更多 ⋯` 中的接入指令与分析快照指令统一汇聚到页头 `复制指令`，同时保留卡片内快捷入口）；
    - **产品管理页（`ProductsPage`）**：`库存与价格异动简报`（页头新增 `复制指令`，抽屉内快捷入口保持兼容，确保 `1280×800` 下 `立即同步`、`趋势与分类在线率`、`导出 CSV` 完整展示）；
    - **README 页（`ReadmePage`）**：`维护项目说明`（替代原冗长按钮 `复制 README 编辑指令`，保留 `在编辑器中打开` 与 `刷新 README`）。

### 1.6 父子 SKU 识别：一键勾选/采纳系统推荐 + 手动指定归组区样式升级（Item 6）
- **根因**：
  1. Core `previewSkuFamilies` 已在 `unmatched_samples` 中返回 `suggested_parent`（系统推荐父项），但 `sku-grouping-editor.tsx` 右侧「Feed 未归组」列表仅支持逐条点击 `加入示例`，缺少勾选与一键批量采纳推荐父项能力；
  2. 原 `fillChild` 在同一父 SKU 已有子 SKU 时不会自动归并，反而新增重复的相同父 SKU 行；
  3. 左侧「手动指定归组」容器限高仅 `220px`，无组数/子 SKU 计数统计，无搜索过滤，手动归组条目较多时浏览与维护效率低。
- **最优处理方案（D 流：`sku-grouping-editor.tsx` + `project-settings-config/page.css`）**：
  1. **系统推荐勾选与一键批量匹配**：
     - 在右侧「Feed 未归组」面板识别所有带 `suggested_parent` 的可采纳项，顶部提供推荐批量操作条：**`全选推荐`** 复选框 + **`一键匹配全部推荐（N）`** 主动作按钮 + 部分勾选时的 **`匹配已勾选（M）`** 按钮；
     - 每条带 `suggested_parent` 的未归组行提供左侧复选框、醒目的 `推荐父项：{suggested_parent}` 标识与右侧 `采纳推荐` 按钮（无推荐父项的行显示 `加入手动归组`）。
  2. **同父项智能去重归并（`mergeExamplePairs`）**：
     - 单条采纳、一键批量匹配与批量粘贴统一走同父项归并逻辑：若目标 `parent` 已存在于手动归组列表，自动将新 `child` 去重追加至该行的子 SKU 列表；若该 `child` 曾绑定旧父项则自动迁移至新父项，避免同子 SKU 多父项冲突。
  3. **手动指定归组工作区升级**：
     - 标题栏实时展示 `已配置 X 组 · Y 个子 SKU` 统计徽标；
     - 当配置行数较多（`>= 4` 行或搜索激活）时提供内联快速搜索框（按父/子 SKU 实时过滤定位，编辑不丢失全量行）；
     - 列表容器升级为结构化表格卡片样式，最大高度提升至 `360px`，每行清晰展示序号、父 SKU 输入框、子 SKU 输入框（附当前行子 SKU 数量角标）与紧凑移除按钮。

---

## 2. 工作流拆分与验证门禁

| 顺序 | PR / 分支 | 工作流归属 | 核心改动与验证门禁 |
|---|---|---|---|
| 1 | `PR-1 [docs]` `docs/v160-ux-consolidation-roadmap` | `docs/` | 本计划文档，`pnpm check:docs` + Windows CI |
| 2 | `PR-2 [contract]` `contract/v160-edm-no-manual-filter` | `packages/shared/` | `SkuImageFilters.view` 扩展 `"no_manual"`，全仓 `typecheck` + Windows CI |
| 3 | `PR-3 [A]` `a/v160-edm-no-manual-filter` | `packages/core/` | `edm.listImages` 支持 `"no_manual"` 筛选及单测，Windows CI |
| 4 | `PR-4 [C]` `c/v160-updater-release-notes` | `packages/desktop/` | `update-service.ts` 兼容 `string` 与 `ReleaseNoteInfo[]` 更新说明提取及单测，Windows CI |
| 5 | `PR-5 [B]` `b/v160-reading-notes-and-copy-instructions` | `packages/ui/src/components/`、`styles/`、`mock/`、`AppSettingsPage`、`ReadmePage` | `ReleaseNotesMarkdown` HTML+GFM 阅读模式、`AppSettingsPage`/`UpdateReminder` 阅读展示、共享 `CopyInstructionsMenu` + `ProjectHeader` `instructions` 接线、`ReadmePage` 迁移、`mock/edm.ts` `"no_manual"` 支持，单测 + Windows CI |
| 6 | `PR-6 [D]` `d/v160-pages-ux-consolidation` | `ProductsPage`、`RunsPage`、`EdmPage`、`SeoPage`、`ContentPage`、`OverviewPage`、`ProjectTodosPage`、`ProjectSettingsConfigPage` | 产品页去冗余变体 Chip、运行页 4→3 Tab 合并与行内一键运行、EDM 搜索框 280px 与 `缺手动首图` 胶囊、业务页 `复制指令` 统一接入、SKU 一键推荐匹配与手动归组区升级，单测 + 4 视口 `ui:check` + Windows CI |
| 7 | `PR-7 [C]` `chore/v160-release` | `packages/desktop/`、`packages/cli/` | 版本号升级至 `1.6.0`，打标 `v1.6.0`，Windows 安装包构建发布与校验 |
