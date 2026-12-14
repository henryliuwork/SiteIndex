# 工作流 C · Desktop（Electron、系统集成、打包发布）

**负责目录**：`packages/desktop/`、`.github/workflows/`、`skills/`、`templates/`、根目录配置
**必读**：`docs/ARCHITECTURE.md`（全文）、`docs/WORKSTREAMS.md` §2（接口分工）、`packages/shared/src/api.ts`、`docs/PRD.md` §5.12–§5.14 与 §7–§8
**原则**：Windows 为主，macOS 兼容；安装与日常运行不需要管理员或 Node 环境；注册 Windows 系统计划任务需要一次 UAC 授权，拒绝或失败时改用软件常驻调度器；**禁止原生模块**。

技术：Electron（最新稳定版）、electron-vite、electron-builder（NSIS perUser + dmg universal）、chokidar、tsup（打包 cli.js）、playwright-core（浏览器检测，A 的 Job 调用）。

---

## M1 · 能安装、能打开

### C1 Electron 骨架

- [x] electron-vite：main、preload；开发时加载 `pnpm dev:ui` 的地址，生产加载 `packages/ui/dist/index.html`（`file://`，hash 路由）
- [x] 窗口：最小 1100×720、记住位置大小；Windows `titleBarStyle: "hidden"` + `titleBarOverlay`（高 38，颜色与标题栏一致）→ 原生圆角与系统按钮；macOS `hiddenInset`
- [x] 单实例锁（界面模式）；`--run-job` 模式不受单实例限制
- [x] 安全：`contextIsolation`、`sandbox`、CSP、外链只允许 http/https
- [x] `package.json` 加 `dev`、`build`、`typecheck`、`dist:win`、`dist:mac` 脚本

### C2 IPC 骨架

- [x] preload：用 `contextBridge.exposeInMainWorld("siteindex", api)` 暴露 `SiteIndexApi`，**只做 invoke 透传**；事件（onProgress / onFinished / onChanged）用 `ipcRenderer.on` 包装并返回 Unsubscribe
- [x] main：按命名空间注册 `ipcMain.handle("si:<ns>.<method>")`；错误统一转为 `SiteIndexError`
- [x] 契约测试：用类型保证 preload 暴露的对象 `satisfies SiteIndexApi`；单测遍历方法名与 handler 注册表一致
- [x] M1 期间 core 方法未就绪时返回 `NOT_IMPLEMENTED` 错误（界面显示占位）

### C3 打包与 CI

- [x] electron-builder：Windows NSIS（`oneClick: false`、`perMachine: false`、可改安装目录、桌面与开始菜单快捷方式、中文安装界面）；macOS dmg universal
- [x] `resources/`：`cli.js`（A 的 tsup 产物）、`skills/`、`templates/`、`schemas/`、字体
- [x] C-2：将 UI 构建产物中的字体文件复制到安装包 `resources/fonts/`；回归测试覆盖 Geist 与 Geist Mono 字体资源。实际字体文件随 B-1 的 UI 构建接入
- [x] `.github/workflows/release.yml`：tag `v*` → windows-latest 构建 exe、macos-latest 构建 dmg → 上传到 GitHub Release
- [x] CI 增加：每个 PR 在 windows-latest 上执行 `pnpm --filter @siteindex/desktop build`（不打安装包）以尽早发现打包问题
- [x] **验收（M1 集成）**：从 Actions 下载 exe，在 Windows 11 上安装、打开，看到 mock/占位的项目中心

## M2 · 系统集成全部完成

### C4 设置与本机状态

- [x] `%APPDATA%\SiteIndex\settings.json`（mac `~/Library/Application Support/SiteIndex/`）；首次启动生成 device_id、默认 device_name（计算机名）
- [x] 首次启动引导选择项目根目录（`settings.chooseDirectory`）
- [x] `ui-state.json`：列设置、每页条数（与 B 约定 `useColumnPrefs` 的存储适配，通过一个额外的 `uiState` IPC，走契约流程添加）
- [x] 设置读改写按文件路径串行化；原子写入使用唯一临时文件名；读取只在设置缺失、损坏或需要规范化时修复写回

### C5 接 core

- [x] `createCoreService({ resolveProject, deviceId, cacheDir })` 接到 IPC；`projects.list` 扫描 projects_root 与 extra_projects（有 `index/site.json` 的文件夹）；接通 projects、overview、inventory、products、seo、content、edm、design、categories、readme、files core 方法；`seo.checkIndex` 通过 JobManager 在 utilityProcess 执行 `index-check`
- [x] chokidar 监听各项目 `index/`、`README.md`（防抖 1 秒）→ `core.invalidate(path)` + `projects.onChanged`
- [x] 导出 CSV：保存对话框 → 写文件 → 返回路径

### C6 Job 执行

- [x] 每个 Job 一个 `utilityProcess`（入口打包 core 的 `runJob`）；进度转发到 `jobs.onProgress`；cancel、正常完成或进程崩溃后，Desktop 在确认 utilityProcess 退出时仅清理其自有锁；`--run-job` 等待清理完成再退出
- [x] 同一项目同一时间一个 Job；`jobs.running`
- [x] **无界面模式** `SiteIndex.exe --run-job "<projectPath>" <job>`：不创建窗口，直接执行，完成后按设置发系统通知，退出码同 `EXIT`
- [x] 系统通知（失败通知 / 成功通知 / 缺货阈值）

### v0.1.1 · 新建项目初始化

- [x] `projects.create` 建档后认领本机执行设备，并由 utilityProcess 启动 `jobs.run({ job: "init" })`；返回实际 IPC runId
- [x] Core init 结束后执行 `schedule`：沿用系统计划任务与 UAC 流程，向界面推送进度，替换 `JobResult.steps` 的占位结果，再触发 `onFinished`
- [x] 检查向导选定的项目根目录；与默认根目录不同的项目写入 `extra_projects`，init 前不提前注册计划任务
- [ ] 安装 v0.1.1 后在 Windows 完整验收新建项目流程与向导 8 步结果

### C7 系统计划任务 `src/main/scheduler/`

- [x] Windows：按 ARCHITECTURE §9.1 生成 UTF-16LE XML（完整 whoami 用户、InteractiveToken、LeastPrivilege、每周几 / 每月几号、StartWhenAvailable、WakeToRun、IgnoreNew、PT2H）；先以普通权限运行 `schtasks /Create` / `/Delete`。遇到 `0x80070005` 时将全部项目任务变更合并到一个临时 PowerShell 脚本，提示一次 UAC 并以 `Start-Process -Verb RunAs -Wait` 执行，读取 JSON 并逐项核验结果
- [x] UAC 被拒绝或提权失败后切换软件常驻调度器；Windows 托盘退出菜单与登录自启仅在常驻模式启用。启动自动校正不弹 UAC，保留之前选定的模式并设置授权待更新状态
- [ ] 运行页显示“系统计划任务”/“软件常驻（关闭软件后不执行）”模式；提供“重新授权注册”按钮（等待 contract PR 与 B 的 UI 更新）
- [x] macOS：launchd plist（StartCalendarInterval 数组）→ `launchctl bootstrap gui/$UID`
- [x] `schedule.save`：写 site.json（core）→ 本机是执行设备时注册/更新系统任务；遇到权限错误时提示一次 UAC，根据授权结果继续系统任务或切换常驻；不是执行设备时只保存并提示
- [x] 添加已有项目在项目登记与摘要读取完成后立即返回；系统任务 reconcile 进入后台串行队列，项目中心已有的任务核验状态等待后台注册完成；注册器先比较现有配置、批量读取候选旧任务、并发执行独立任务操作，只对确实失败的变更发起一次 UAC
- [x] 软件启动时校正：执行设备上的项目，系统任务与 site.json 不一致时自动修正；如需提权，仅在运行页显示授权待更新，不自动弹出 UAC
- [x] v0.3.0 C-2：`schedule.listSystemTasks` 只读枚举 Windows 任务计划程序和 macOS LaunchAgents，返回任务状态、运行结果、下次触发、触发摘要、命令路径、项目归属与配置差异；Windows 提供上次运行时间，launchd 不提供上次运行时间时返回 `null`
- [x] XML 与 plist 生成快照测试（覆盖 Windows 用户身份、权限级别、UTF-16LE、唤醒和补跑设置）
- [x] **验收**：本机 Windows 实测工作日 17:44 计划经 UAC 保存，任务计划程序于 17:44 触发，`runs.jsonl` 在 17:44:03 写入 `trigger=schedule`。另一次在应用完全退出后，系统任务于 17:26 触发。合成项目没有 Feed 快照，Job 按预期记录为失败；计划触发验收通过。运行页与运行历史截图见 `packages/desktop/docs/screenshots/c7-windows-scheduler.png` 和 `packages/desktop/docs/screenshots/c7-windows-run-record.png`。
- **文档交接**：本 PR 描述提醒审核者同步更新 `docs/ARCHITECTURE.md` §9.1 中 Windows 注册、一次性提权与常驻回退方案

### C8 执行设备、文件夹、外壳操作

- [ ] `runner.claim`：写 `.runner.json`（core）+ 在本机注册计划任务 + 提示原设备的任务将自动跳过
- [x] 工作目录管理已取消：`folders.list/create/describe/remove` 仅为兼容契约返回空数组；`folders.open` 只打开项目根目录，既有目录与 `_about.md` 不变
- [x] `shell.openExternal` 只放行 http/https；`shell.copyText` 用 clipboard

### C9 Skill 分发 `skills/` + `src/main/skills/`

- [x] 新增 `siteindex-data` 基础 skill，并将 7 个场景 skill 改为数据读取、筛选判断和台账写入流程；所有 skill 版本为 `1.1.0`，不再指定固定成果目录
- [x] 所有 skill frontmatter 含 `version: 1.1.0` 与数据读写范围
- [ ] `skills.list/get/targets/install/syncAllProjects`
- [ ] 安装目标：项目 `_agent/skills/` + `manifest.json`、Claude Code（`%USERPROFILE%\.claude\skills`）、Codex、自定义目录
- [x] 删除 `templates/project/_about.md`；README 模板和生成样例移除 `folder-map` 与固定工作区目录规则

### C10 命令行安装与浏览器检测

- [ ] `settings.installCli`：Windows 写 `%LOCALAPPDATA%\SiteIndex\bin\siteindex.cmd` 并加入用户 PATH（注册表 `HKCU\Environment`，广播 WM_SETTINGCHANGE 或提示重开终端）；mac 写 `~/.local/bin/siteindex`
- [ ] `settings.detectBrowser`：按顺序找 Edge、Chrome（Windows 注册表/常见路径；mac `/Applications`）；把路径传给 A 的 design / index-check Job

## M3 · 发布

- [ ] macOS dmg 实测（arm64 + x64）
- [ ] 根 `README.md` 补充下载安装说明（SmartScreen"仍要运行"、mac 右键"打开"）、截图
- [x] 自动更新：Electron 主进程经 `electron-updater` 检查 GitHub Releases，用户确认后下载；Job 完成后退出安装；macOS 未签名时提供手动 Release 地址
- [x] 发布构建：GitHub publish 元数据、Windows `latest.yml`、macOS `latest-mac.yml` 与 zip、blockmap；tag 与 desktop version 一致才允许发布
- [ ] A/B/C 的 init、新建完成页和自动更新全部合并后，打 `v0.1.1` 正式 Release

### 发版步骤

1. 在 `packages/desktop/package.json` 将 `version` 改为目标版本（如 `0.1.1`），单独提交 PR 并等待合并，确保三系统 CI 全绿。
2. 从合并后的 `main` 打对应 tag（如 `v0.1.1`）并推送；Release workflow 会校验 tag 与 Desktop 版本相同。
3. 等 Release workflow 完成并将草稿发布为正式 Release。
4. 检查 Release 资产至少包含 `SiteIndex-Setup-{version}.exe`、`SiteIndex-{version}-universal.dmg`、`SiteIndex-{version}-universal.zip`、`latest.yml`、`latest-mac.yml` 和 `.blockmap`。
5. 发布 `v0.1.1` 后，将 Desktop 版本改为 `0.1.2` 并经 PR 合并，再发布 `v0.1.2` 测试版本；在 Windows 安装 `v0.1.1`，验证提示更新、手动下载、重启安装以及版本号变为 `0.1.2`。macOS 未签名版本仅验证手动下载入口。

- [ ] 组织 PRD §8 的 8 个场景验收，记录在 issue `Milestone M3 集成`

## v0.2.0 · 收敛开发

- [x] C1 / #163：Windows 安装包的 CLI bundle 将 Core schema URL 指向同级 `resources/schemas/`；缺少预期路径模式或 schema 资源时让资源准备失败；覆盖路径重写单测并完成 Windows 安装版 CLI 与 `--run-job` fixture 验收。
- [x] C-IPC-TEST：preload invoke 覆盖测试按 `PENDING_HANDLERS` 校验；pending 方法可缺席或提前实现，契约外方法仍失败，事件方法保持完整性检查。
- [x] C3 / #92：正常界面启动先创建并加载主窗口，再后台校正系统计划；隐藏调度启动仍在退出/驻留决策前完成计划校正；覆盖窗口先于后台计划校正启动与后台错误处理的测试。

## 交付给其他工作流

## v0.1.10 · 项目登记与任务核验

- [x] `projects.remove` 只取消本机登记；根目录项目写入 `hidden_projects`，重新添加时恢复；取消登记后校正系统任务，授权失败仍保留取消登记并返回原因。
- [x] scheduler 校正时缺失项目路径记录警告并跳过；Windows 旧任务因授权拒绝而保留时，保存为孤立任务供后续查询与清理。
- [x] `schedule.verify` 检查任务存在、Windows 触发时间/日期和命令路径；repair 调用统一校正与授权流程并复核。
- [x] `schedule.listOrphans` 只枚举 SiteIndex 任务；`removeOrphan` 二次确认后仅删除所选孤立任务。
- [x] Core SEO 状态方法已合并；Desktop IPC 直通 Core，覆盖单条/批量状态与整类规则忽略/取消忽略。`PENDING_HANDLERS` 清理按契约流程另开 PR。
- [x] `seo.getRuleSettings` 通过 Desktop handler 与 preload bridge 转发到 Core；`PENDING_HANDLERS` 清理按契约流程另开 PR。

- 给 B：Electron 里的真实 `window.siteindex`；`uiState` 存储
- 给 A：浏览器路径、device_id、cacheDir 通过 `createCoreService(ctx)` 与 `runJob` 参数传入

## v0.4 · C4-0

- [x] 新增三个脱敏 EDM skill：`siteindex-edm-plan`、`siteindex-edm-build`、`siteindex-edm-mc-send`，版本为 `1.0.0`；逐行检查敏感信息，路径通过 `workspace.json` 逻辑键解析。
- [ ] 增加公开安全扫描脚本；初始仅告警。
- [ ] 按模板草案新增 `templates/workspace/`。

## v0.4 · C4-1（不依赖 A4-3 的部分）

- [x] `close_to_tray` 默认开、`launch_at_login` 默认关；保存与旧设置迁移已接入。
- [x] 托盘支持打开、下次计划、立即同步和退出；退出时有运行中 Job 会确认。
- [x] 技能目标新增 `agents-dir`（`~/.agents/skills`）；同步时保留版本高于内置版本的本地副本。
- [x] 从内置分发移除 `edm-builder`；发现已安装副本时返回退役状态，不自动删除或重装。
- [x] `workspace.check/create`、`workspace.importCheck` 已接入 Desktop IPC；导入检查有修复文件时立即失效 Core 项目缓存，目录监听负责变更通知。`PENDING_HANDLERS` 清理单独走 contract PR。
- [x] 打包资源脚本复制完整 `templates/` 与 `skills/`，Core 的 `templateDir` 相邻路径可解析 `templates/workspace/`；由 Desktop 资源测试覆盖。
- [x] `projects.createWorkspaceOnly` Desktop IPC：只创建空工作区，不启动 Job；按 `projects_root` / `extra_projects` 注册，支持 legacy 与 workspace 项目扫描、去重、解析和变更监听；同域并发创建串行检查。`PENDING_HANDLERS` 仍需等 handler PR 合并后经独立 contract PR 清理。
- [x] 空工作区创建后的设置登记写入失败时返回 `WRITE_FAILED`，说明已创建文件保留并指引“添加已有项目”恢复；Desktop 集成测试覆盖失败后恢复登记。

## Windows 原生标题栏桥接

- [x] preload 暴露 Desktop-only `window.siteindexWindow.setTitleBarOverlayColor("#RRGGBB")`；主进程仅接受来自主窗口主 frame 的六位十六进制颜色，仅更新 Windows 原生标题栏背景，关闭窗口时移除监听。
- [ ] B 在 Drawer 打开时设置遮罩混合色，关闭时恢复 `#FFFFFF`。

## v0.3 · #345 Windows 安装资源

- [x] Windows 自定义目录覆盖安装 v0.1.9 → v0.3.0；安装后两次重启均通过 CDP 确认加载 `resources/ui/index.html`。
- [x] `dist:win` 与 `dist:win:release` 增加两次静默自定义目录安装检查；核对全部 UI 文件与本次构建产物的 SHA-256，缺失或不一致时失败。
- [x] 将 UI 同时收进 `app.asar`；外置 `resources/ui` 缺失时主进程改载归档副本，双重加载都失败才进入 fallback。
- [ ] issue #345 的间歇性资源缺失根因未复现；继续收集安装器异常退出与覆盖安装证据。

## v0.4.1 · #422 / #423 Desktop 接入边界

- [x] #422：`before-quit` 等待 `jobs.shutdown()`；Desktop 对已启动的 Job 结束 utilityProcess、清理自有锁并将取消/崩溃作为失败结果返回。虚构双项目测试覆盖媒体凭据与进度/历史按项目隔离；不访问用户 vault。
- [x] #422：媒体能力闸保持关闭；`media.prepare` 在设置、凭据 accessor 与 utilityProcess 之前返回 `NOT_IMPLEMENTED`（PR #427）。
- [x] #422：主进程凭据 provider 按项目配置来源从本机加密 vault 取凭据；Windows packaged 合成 E2E 使用隔离 `LOCALAPPDATA` 与 Electron `safeStorage`，验证加密往返、跨进程重读、不同来源不共用凭据、媒体服务认证成功且 canary 不落盘。测试专用 HTTP 仅允许精确的 `127.0.0.1` 回环；生产不设置该覆盖。
- [x] #422：JobManager 的锁清理、合成历史写入与 `jobs.history` 查询统一按 Core 的 `pathsForProject()` 解析 legacy/workspace 布局；worker runId 也从对应 `site.json` 读取时区。退出、崩溃、跨项目凭据隔离测试覆盖两种布局；暂停/退出与布局解析并发时不会再启动 worker。
- [x] #422：非 media Job 的 Desktop 活动 runId 由 Core ID 加随机 Desktop UUID 组成；media Job 必须直接使用 Core 为该次执行生成的全局唯一 ID，保持 started、progress、finished/result 与取消映射一致，并拒绝重复活动 ID。不同项目同名 Job 可分别取消。finished 结果按 utilityProcess 归属并校验 Job 名；非 media 结果统一为 Desktop 活动 ID。media 结果转发前白名单化与脱敏；历史读取对 media RunLog 使用安全字段白名单、固定错误文案、不透传 steps/reason/未知字段，并仅保留无 userinfo/query/fragment 的 HTTP(S) image URL；legacy/workspace 测试覆盖隔离、锁清理与旧同日记录不被覆盖。
- [x] #439 Core 已合并 `onJobStarted` 与媒体 checkpoint。Desktop worker 现在仅用该回调 ID 发送媒体 `started`，progress/result 校验并沿用同一 ID；不会为媒体任务运行日期型 fallback。真实 Core 配置读取早退、缺失回调、结果 ID 不匹配与异常路径有 worker 执行层测试；Core started 后的异常会将请求 SKU 保守标为 `outcome_unknown`，并通过 worker→JobManager 消息路径测试，避免不完整 finished 被拒后遗留运行状态。JobManager 已覆盖媒体崩溃、双项目并发/取消、SKU 分区和先到 finished 事件。
- [x] #439 Desktop worker 接线的 Windows Electron 实测：utilityProcess 从构建输出与 `app.asar/out/main/job-worker.js` 各运行一次合成坏配置请求；真实 Core 在配置读取失败前发送 `media-<UUID>`，worker `finished` 沿用同一 ID，并将请求 SKU 标为未开始。`app.asar.unpacked` 中解包的 AVIF/WebP decoder、JPEG encoder、resize 四个 WASM 均从 Electron 中成功解析并 `WebAssembly.compile`；安装器检查也会验证这些文件。
- [x] 媒体 packaged E2E：contract PR #471 合并后的 Windows hosted run `43165959609` 使用原始 production UI、真实 readiness 与打包 app，完成 UI → preload → IPC → utilityProcess → Core → loopback fake service 九阶段验收；16/16 cases 通过，报告 artifact 可解析，canary scan 完整且无匹配。
- [x] 生产 readiness：Core 初始化完成且 `PENDING_HANDLERS` 已清除 `media.prepare` 后，Desktop 才开放真实 Job；#471 合并后该能力已开放。
- [ ] 尚未在测试 WordPress 实例上实测真实 HTTP、真实凭据、正式安装器安装后的 media Job 或实际进程崩溃后的 checkpoint 恢复；这些仍需后续验收。Hosted loopback 验收不替代真实 WordPress 与正式安装器验收。
- [x] #422 合成 packaged E2E 已验证 media Job 在 EDM 页外完成，并在 Runs 与 EDM 页恢复结果；#471 后续 hosted loopback 验收也通过。这些不替代真实 WordPress 与正式安装包验收。
- [x] #422/#471：preload 暴露 `media.prepare` 路由；生产 readiness 由 Core 初始化状态与 shared pending 标记共同控制。contract PR #471 已清理 pending 并通过 hosted packaged E2E。
- [x] #423：preload 暴露 `edm.exportIndex`。Core 后续提供只渲染、不写文件的 `edm.renderIndex`；Desktop 负责原生另存对话框与安全落盘，不把项目路径或 Markdown 内容返回 renderer。
- [x] #494：Desktop 注册 `edm.setDiscountTier` handler，并由 preload 透传 Core；验证数值设置、清除、Core 校验错误与项目不存在错误。保留 `PENDING_HANDLERS`，待 Desktop PR 合并后由独立 contract PR 清理。
- [ ] Desktop SKU 清单手动另存：仅接受 Core 渲染的全项目内容；新文件使用同目录临时文件、fsync 与 no-clobber 创建；项目内已有文件永不覆盖；项目外已有文件在当前实现无法提供安全条件替换时拒绝覆盖；返回仅含文件 basename 与统计的结果。当前 Desktop PR 增加 packaged renderer → preload → IPC 的虚构项目另存/取消/冲突验收，以及确定性硬链接竞争、目标目录与符号链接替换测试，待远端验证。`Core edm.renderIndex` 会在项目锁内先处理 daily 输出事务；若存在中断事务，打开另存可能恢复并改写事务涉及的库存输出文件，若只剩孤立事务材料也会清理它们。只有项目没有待恢复事务和孤立材料时，这一步不会改写项目文件。`edm.exportIndex` 的 pending 项待 Desktop PR 合并后由独立 contract PR 清理。

## #440 · Windows hosted 安装验收隔离复核

- [x] 首次 hosted run `43046081311`：基线安装通过，失败发生在 v0.4.0 安装后启动；DevTools 已监听，但 60 秒内 CDP target 列表为空，因此没有进入凭据/UI 流程，尚不能仅凭该结果断定为资源缺失或 AppData 路径问题。
- [x] Hosted run `43057045355` 在安装前 preflight 失败：junction 目标尚未创建就被 `realpath` 检查，结果被误判为越界。现改为创建目标后检查，再 unlink junction、核验目标并安全清理。
- [x] Candidate 的 packaged main 输出实际 Electron `appData`、`userData`、home/temp 与子进程环境的 containment/reparse 布尔值；候选 preload IPC 再读同一诊断。v0.4.0 基线没有该 IPC，只能由传入环境和合成 `settings.json` 的项目根回读验证，不声称已直接读取旧版 `app.getPath()`。
- [x] Runs `43059610977`、`43061317419` 与 `43062554716` 曾在 v0.4.0 启动阶段没有 renderer/page target；进程存活且 CDP endpoint 可达，关闭托盘后仍失败。
- [x] 根因为只改 `APPDATA` 不会重定向 Windows roaming Known Folder。验收脚本将 runner 用户的两个 AppData shell-folder 值临时指向 `RUNNER_TEMP` profile，启动前验证并在结束后反序恢复；恢复失败时不清理 profile。受控测试覆盖部分写入失败与恢复失败。
- [x] Run `43064308714`（head `2b11f4c`）完整通过：v0.4.0 隔离设置回读、覆盖升级候选版、packaged IPC 及 71/71 checks；候选 main/preload 各 10 项路径检查通过、凭据流程 17 项状态、4 次重启、206 个文件零 canary 命中。属于较早 head 历史证据。
- [x] head `2665aa8` 的 Run `43065627800` 三系统 CI 通过，但 Windows hosted acceptance 在凭据 UI 区域定位处失败；该结果未计为 packaged acceptance 通过。
- [x] 用 CIM 只记录实际安装进程 exe 是否在隔离根内；扫描 appData、LocalAppData vault、合成项目数据、隔离 profile 的 TEMP/TMP 和生成的 summary artifact，覆盖 UTF-8、UTF-16LE、base64 与 Basic 认证组合，只报告类别和数量，不记录路径或命中值；不扫描安装器二进制或 GitHub runner 的其他临时文件。
- [x] Windows runner AppData shell-folder 重定向、containment/reparse 检查、fail-closed registry 查询与反序恢复测试；恢复失败时拒绝删除隔离 profile。
- [x] 隔离凭据扫描只记录匹配类别/计数；精确 credential region 名称采用有界稳定等待，持续缺失、重复和未稳定超时均失败。
- [x] Junction 负向用例、临时根清理前 containment 复核与删除后目标不存在检查。
- [x] head `4962f466f2d179d6ff044e28f5e281afe18aa008` 的 run `43075389702`（基于 #435 合并前的 `08804a5`）Windows packaged acceptance 通过 71/71：17 次凭据状态检查、3 次保存、2 次删除、4 次重启；209 个隔离文件零 canary 命中；添加已有项目 41 ms。该 run 是历史证据，不代替当前基线验收。
- [ ] #435 合并后已将本 PR 变基到 main `de157b92c46fdfd2a465e7f50b4ccd3a0aef634a`；最新 head 的三系统 CI 与 packaged acceptance 尚待完成。

## #461 · Hosted 候选摘要与凭据隔离判定

- [x] 将 E #461 的 fail-closed oracle 接入 Windows hosted 验收最终摘要；只写 `passed` 与固定 failure code，不写 canary 原文。
- [x] 摘要记录候选版本、冻结的验收代码 commit、Release tag commit、EXE asset ID/SHA256、Release workflow run、Windows artifact ID/digest 与 latest.yml 校验状态；hosted dispatch 缺少任一 pin 时失败。
- [x] 保持 workflow token 最小只读权限（`actions: read`、`contents: read`）；dispatch 参数只使用公开 commit、asset ID 和摘要，不传真实凭据。
- [x] `media.prepare` contract 顺序：contract PR #471 在 pending 已清除的 PR head 上通过 Windows hosted packaged-dir check。原始 production EDM UI → preload → IPC → utilityProcess → Core → loopback fake service 覆盖成功/部分失败、401/403 停批、提交后响应丢失、429/503、跨页与进程重启恢复；报告九阶段与 16 个 case 全通过，五类凭据编码扫描 fail-closed。
- [x] “应用重启”验收按终态 `outcome_unknown`、进程退出、新 packaged process 从持久化 history 恢复、用户确认后避免重复 POST；不声称支持重启时仍运行中的 Job 实时重挂。以上已由 #471 hosted acceptance 覆盖。
- [ ] hosted fake service 仅绑定 `127.0.0.1` 并使用虚构数据；它不证明生产 HTTPS 策略或真实 WordPress。真实 WordPress/真实凭据仍须在任何公开 Release 前完成验收。

## v0.4.1 · #480 已知云同步目录防护

- [x] 项目创建、空工作区创建、添加已有项目与应用导入检查在 Core 写入或登记前调用本机存储位置检查；已知云同步目录返回 `PROJECT_CLOUD_SYNC_UNSUPPORTED`，不会初始化文件、登记设置或启动 Job。导入只读检查仍允许；用户主动取消登记仍可执行。
- [x] JobManager 在锁、运行记录、设置/路径解析及 utilityProcess 启动前拦截已知云同步项目；`--run-job` 与托盘/驻留 Job 共用该入口。
- [x] 系统调度校正跳过已知云同步项目，不创建、删除或改写其 Windows 任务/macOS LaunchAgent。Windows 同时检查已保存任务路径，因此目录临时不可用时仍保留任务名和调度路径；显式移除项目仍注销任务。软件驻留调度与托盘下次运行摘要仅纳入本机项目。
- [x] Skills 单项安装与全项目同步在写入前检查项目存储位置；批量同步先检查全部目标，遇到已知云路径时不改动任何项目 Skill 或 manifest。macOS 调度器持久化项目路径；已知云项目短暂离开 catalog 时重新分类并保留 LaunchAgent，显式取消登记仍可删除。托盘“立即同步”项目筛选另行跟进。
- [x] 虚构路径注入测试覆盖创建/导入/addExisting/Job 早期拒绝、Windows 云项目任务保留和显式移除、macOS LaunchAgent 保留；未知位置继续按现有行为处理，不宣称识别所有云服务。
- [x] 本机 `pnpm typecheck` 与定向 Desktop 测试通过：6 个测试文件、82 项；未在真实云盘目录写入或移动项目数据。

## v0.5 · Project Todo IPC

- [x] preload 暴露 `todos.list/update/history`；Desktop handler 在项目登记校验后直通 `CoreService.todos`。虚构本地项目通过 preload → IPC → Core 往返验证列表、状态/备注更新和历史记录；不按设备筛选待办。
- [ ] `PENDING_HANDLERS` 保留至此 Desktop 接线 PR 合并后，再通过独立 contract PR 清理。

## v0.8.2 · 设置保存

- [x] C-1：`settings.json` 支持 revision、dirty_paths、显式 clear 与写后读回；旧调用兼容，合成双会话复现 #744。
- [x] C-1：`projects.updateConfig` IPC 透传第三参数，让 #743 的 Core revision、dirty_paths、clear 保护到达项目设置页。
- [x] C-3：从 G8.2-2 通过的 main 开独立版本分支，统一 Desktop、CLI、MCP 为 0.8.2，供 G8.2-3 生成无 tag 的 Windows 候选安装包；版本 PR 待 G8.2-4 合并。

## v0.12.0 · EDM 图片来源 IPC

- [x] preload bridge 与 Desktop `edm.setImageSource` 仅转发所选 SKU 的 `feed` / `manual` 来源；覆盖 Core 校验错误与项目不存在，不传播到兄弟 SKU。
- [x] 在 Desktop 接线 PR 中清除该方法的 `PENDING_HANDLERS` 标记，并更新 shared 契约预期。
- [x] Windows packaged media acceptance 覆盖凭据未配置时 URL 复制与上传按钮门槛、Electron 剪贴板逐行 URL 比对，以及 post-lost 对应运行历史恢复；使用合成 loopback 数据，不代表真实 WordPress 实机验收。
