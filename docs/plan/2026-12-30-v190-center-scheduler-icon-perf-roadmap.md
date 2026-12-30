# SiteIndex v1.9.0 · 项目中心合并、计划任务 COM 韧性、退役 Skill 一键清理、Data Index 图标与悬停性能路线图

日期：2026-12-30
关联看板：#1202
目标版本：`v1.9.0`（Windows 桌面端）

## 1. 背景与目标

1. **Windows 计划任务韧性与可诊断性**：在安装有终端安全防护软件（拦截 `schtasks.exe` 命令行工具并返回 `-1`）或中文代码页（CP936/GBK）的 Windows 设备上，计划任务残留枚举与状态核验不能因 `schtasks.exe` 被拦截或编码覆盖而报 `计划任务操作失败。（UNKNOWN）`。
2. **Skill 中心退役副本闭环清理**：历史版本退役/更名的旧版 Skill 目录需支持一键安全清理并同步修剪 `manifest.json`；用户手动关闭提示条后需按退役名称集合持久化记忆，不重复打扰。
3. **合并「项目中心」与「项目任务」为统一 `项目中心`**：精简全局侧栏导航，在 `项目中心` 内通过 `项目列表 | 定时调度 | 最近运行` 三视图统一承载项目管理、行内立即运行、页内抽屉编辑定时任务与零纵向偏移的按需残留任务治理，旧路由 `/schedules` 自动重定向。
4. **Data Index 品牌与桌面端图标同步 + 项目页鼠标悬停卡顿根治**：
   - 统一采用 **Data Index（数据库层叠 + 索引检索放大镜徽标）** 视觉符号，同步更新左上角侧边栏 `.si-brand-mark`、`favicon.svg` 与桌面端/安装包多尺寸 `build/icon.ico`（`16..256`）及 `build/icon.png`（`512×512`）。
   - 根治项目页鼠标移动掉帧：顶层单一 `<Tooltip.Provider>`（`delayDuration=100`、`disableHoverableContent`）、轻量 `CopyableCell`、30 天趋势条 `80ms` 悬停防抖与单例浮层互斥、移除 Sticky 列跨行 `opacity` 合成层抖动、`DataTable`/`FilterBar`/`SummaryLine` 观察器减负，以及各项目业务页局部渲染与悬停状态隔离。

## 2. 工作流分工与边界

| 工作流 | 改动范围 | 核心交付 |
|---|---|---|
| `[docs]` | `docs/plan/2026-12-30-v190-center-scheduler-icon-perf-roadmap.md`、`docs/DESIGN.md` | 本计划文档与全局页规范同步 |
| `[contract]` | `packages/shared/src/{api,ipc-methods}.ts` | `skills.cleanRetired` 类型契约与 IPC 通道声明 |
| `[C]` | `packages/desktop/**` | `Schedule.Service` COM 读写与 GBK 解码器接线修复、`listOrphans` 韧性与诊断透明化；`skill-service.ts` `cleanRetired()` 白名单安全清理；Data Index 多尺寸 `icon.ico` / `icon.png` 生成与挂载；`1.9.0` 版本号与安装包发布 |
| `[B]` | `packages/ui/src/{components,styles,App.tsx}`、`ProjectCenterPage`、`SkillsPage`、`mock/{skills,schedule}.ts`、`visual/**` | 统一 `项目中心`（三视图 + 项目卡立即运行 + 定时配置抽屉 + 零偏移残留清理 + `/schedules` 重定向）；`SkillsPage` 一键清理与关闭持久化；左上角与 Favicon Data Index 图标同步；共享层鼠标悬停性能优化 |
| `[D]` | `packages/ui/src/pages/{ProductsPage,EdmPage,SeoPage,ContentPage,RunsPage,ProjectTodosPage,ProjectSettingsConfigPage}*` | 抽屉时间线悬停与 Recharts 隔离、单实例 `FilterBar`、按需挂载行内 `Select`/`Popover`、页面级共享 Mutation、`O(1)` GSC URL 映射、空闲态轮询收敛 |

## 3. 验收标准

- Windows 下即使 `schtasks.exe` 被安全软件拦截（退出码 `-1`）或 `\SiteIndex` 目录尚未创建，`schedule.listOrphans`、`verify`、`listSystemTasks` 均通过 `Schedule.Service` COM 正常完成且不产生裸 `UNKNOWN` 报错。
- `SkillsPage` 点击「一键清理」并确认后仅删除内置 `RETIRED_SKILLS` 白名单内的旧版目录并更新 `manifest.json`；仅点击关闭按钮时重进页面不再重复弹出同一批退役提示。
- 左侧导航不再单独显示「项目任务」，访问 `/schedules` 自动跳转 `/?view=schedules`；`项目中心` 三个分段视图在 4 个标准视口（`1280×800@1`、`1920×1080@1`、`1536×864@1.25`、`1280×720@1.5`）下均通过 `pnpm ui:check` 全部断言（单滚动容器、零横向溢出、DR1–DR8、S1–S10、T1–T7）。
- `packages/desktop/build/icon.ico` 包含 `16, 24, 32, 48, 64, 128, 256` 完整尺寸帧，与左上角 `.si-brand-mark` 及 `favicon.svg` 图形一致。
- 全仓 `pnpm check:docs`、受影响单测、4 视口 `pnpm ui:check` 与 Windows CI 全部通过，发布 `SiteIndex-Setup-1.9.0.exe`。
