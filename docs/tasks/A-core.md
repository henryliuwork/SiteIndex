# 工作流 A · Core + CLI

### v0.11.0 · #926 Windows C8 测试稳定性
- [x] 仅为 C8 双次 daily 集成测试设置 40 秒 timeout（与既有集成测试预算一致）；两次同步和原业务断言保持不变，不调整全局预算

### 关键词台账数据修复（D 类，看板 #1021）
- [x] 关键词合并写入前 Schema 门禁、无效批次原文件保护与脱敏回归；同步 Agent 必填字段/枚举指引。范围见 `docs/plan/2026-12-10-v0108-keywords-patch.md`。

### v0.10.2 · PR 1（R 类热修，看板 #986）
- [x] 修复产品父 SKU 首图回退及视图重建、EDM 场景、媒体任务占位图遗漏；补真实父库存子项聚合回归。检查结果见 PR，安装包复验由 E 执行。

### v0.10.1 · PR 1（看板 #982）
- [x] 修复 auto 真实父 SKU 重复、子库存聚合与 Magento 占位图过滤；回归与检查结果见 PR，安装包验收由 E 后续执行。

**负责目录**：`packages/core/`、`packages/cli/`、`schemas/`、`fixtures/`、`reference/`
**必读**：`docs/DATA_SPEC.md`（全文）、`docs/ARCHITECTURE.md` §6–§10、`fixtures/README.md`、`reference/scripts/`（Python 参考实现，行为以它为准；1.1 新增部分以 DATA_SPEC 为准）
**原则**：纯 Node（≥ 20），不 import electron；所有输出与参考实现**逐字节一致**；所有路径来自 `@siteindex/shared` 的 `PATHS`。

建议依赖：`fast-xml-parser`（feed/sitemap）、`htmlparser2` + `css-select`（页面解析）、`ajv`（schema 校验）、`undici`/内置 fetch（抓取）、`p-limit`、`playwright-core`（仅 design/index-check，M3）、`tsup`（打包 cli.js）。

---

## M1 · 基础与每日同步

### A1 文件基础 `core/src/io/`
- [x] `atomicWrite(path, data)`：同目录临时文件 → fsync → rename；Windows `EPERM/EBUSY` 重试 10 次（200ms 递增）
- [x] JSONL 读写：按主键排序（`compareKeys`，不用 localeCompare）、键顺序固定、末尾换行，与参考实现逐字节一致
- [x] CSV 读写：表头来自 `CSV_HEADERS`，引号规则与 Python `csv` 模块一致
- [x] `index/.lock`：`wx` 创建、原子写入初始记录与 30 秒心跳、10 分钟僵尸锁回收；仅回收同主机且确认进程已退出的锁；通过用户本机状态目录中的不可变认领链串行化多个 Core 回收者，回收者崩溃后由下一认领者续接；失败时为自身 token 原子发布 `released` 状态，成功后发布 `completed` 状态，不删除或替换 claim 节点；同一句柄读取并核对路径 inode，覆盖 claim 路径 ABA；状态标记写入失败后仅当前模块已确认退出回收流程的自身 token 可在同进程重试时续接，活跃 token 仍 fail closed；空、损坏或未知认领状态及认领目录不可用时 fail closed。每个精确 stale-lock 快照最多遍历 1024 代，超限不动项目锁并返回 `LOCKED`；本机 recovery 记录按不同快照累计且 append-only 保留以避免 ABA，无自动 GC。超限维护恢复需先退出该用户的全部 SiteIndex/Core 进程，再清理本机 `lock-recovery` 目录后重试（不触碰项目数据）。项目 `.lock` 仍在项目目录以供其他设备观察，云盘同步不是跨设备原子互斥；非协作同步程序若恰在最后一次 `lstat` 后替换 `.lock`，Node 可移植 API 无法条件删除该路径。ABA 屏障测试通过暂停 claim 读取并手动替换路径模拟竞态窗口，不代表复现完整自然三进程交错。
- [x] `.runner.json` 读写；`assertRunner(project, deviceId, trigger)`（定时模式下非执行设备 → 退出码 5）
- [x] 云盘冲突副本检测（`DEFAULT_CONFLICT_PATTERNS`）
- **验收**：单测覆盖并发写同一文件、锁超时、冲突副本识别

### A2 feed 解析 `core/src/crawl/gmc-feed.ts`
- [x] XML（RSS/Atom，g: 命名空间）与 TSV（表头带空格）
- [x] 变体归组、sale_price 有效期、availability 映射（backorder→preorder，非标准→unknown）、重复 id、缺价格、URL 去跟踪参数、overrides
- **验收**：`fixtures/feeds/day1–4` 的解析结果等于 `fixtures/expected/snapshots/dayN.jsonl`

### A3 每日同步 `core/src/jobs/daily.ts`
- [x] 合并：首次基线、事件（restock/oos/price/new/removed）、`missing_as`、保护阈值（退出码 3，数据不变，runs 记 failed）
- [x] `daily_summary.csv`、日报 Markdown、`logs/runs.jsonl`
- [x] 分类计算：`categories.mode` = `url_rule` / `feed` / `manual`（DATA_SPEC §4.1），写入 `category` 与 `category_source`
- **验收**：黄金测试——依次跑 day1–4，每步与 `fixtures/expected/steps/dayN/` 一致，退出码一致（固定"今天"与时区见 fixtures/README）

## M2 · 全部 Job、查询服务与命令行

### A4 视图 `core/src/views/`
- [x] `views/products.jsonl`：**图片规则 feed 优先 → 手动（`ledgers/sku_media.csv`）→ none**，写 `image_source`/`feed_image_url`/`manual_image_url`
- [x] `views/sku_stock.jsonl`：在线率、`history_30d`（字符 i/o/p/u/-）
- **验收**：products 与 `fixtures/expected/project/index/views/products.jsonl` 一致（该黄金文件已按 feed 优先重新生成；fixtures 中只有 feed 图场景，manual 与 none 场景自行补单测）；sku_stock 补单测

### A5 每周同步 `core/src/jobs/weekly.ts`
- [x] sitemap index 展开、限速抓取（默认 1 req/s，可配置）
- [x] `seo/pages.jsonl`、`seo/issues.jsonl`（DATA_SPEC §5.8 规则表，长度规则用 shared/seo.ts 的 grade 函数）、`seo/links.jsonl`（排除导航/页脚）
- [x] `content/blog_index.jsonl`（日期来源、作者、404 处理）
- [x] `catalog/product_details.jsonl`、`catalog/categories.json`（url_rule 模式识别分类页）
- [x] `--only <step>`：只跑某一步（用于校验页"重新生成"）
- **验收**：用 http 服务托管 `fixtures/www/` 后结果与 `expected/project/` 一致；1.1 新表补单测

### A6 校验与修复 `core/src/validate/`
- [x] 按 DATA_SPEC §6 规则产出 `logs/validation.json`（`ValidationReport`）
- [x] 修复映射：`regenerate:{job}.{step}`、`autofix`（排序/去重/换行）、`restore_archive`、`delete_copy`
- [x] ajv 校验用 `schemas/`；补齐 1.1 新 schema（seo_page、seo_issue、seo_link、product_details、sku_stock、validation，并更新 site/category/sku_media/sku_tags/edm_campaign）
- **验收**：`fixtures/invalid/*` 退出码一致、每条期望错误都有对应项；人为损坏 links.jsonl → repair → 恢复

### A7 README、台账、分类、文件夹
- [x] README 区块解析/替换（`<!-- siteindex:auto:{id} -->`），6 个自动区块 + 用户区块保留
- [x] 台账 upsert/delete（keywords、sku_media、sku_tags、edm_campaigns、outreach），含规范化（大小写、www）
- [x] categories preview/apply（返回 `CategoryPreview`）
- [x] folders：create/describe（写 `_about.md`、`site.json.workspace_folders`，刷新 README folder-map），默认文件夹不可删（删除保护由 Desktop C 实现）
- [x] EDM 渲染（`edm render`，缺货跳过，`--allow-oos`）
- [x] 新建项目：`detect(url)`、`inspectFeed`、`createProject`（复制 `templates/project`、写 site.json、_about.md、首次 daily）

### A8 查询服务 `core/src/service/`
- [x] 概览 SEO 提醒按规则汇总前 5 类，使用中文规则名并链接到软件内对应的开放问题筛选
- [x] v0.3.1 产品详情：`products.get` 返回父子分组的真实变体库存字段，按 SKU 稳定排序
- [x] 内容摘要返回博客缺 schema、无站内链接、链接缺货产品的真实计数，并与列表筛选使用同一判断
- [x] `createCoreService(ctx: { resolveProject(id): string; deviceId: string; cacheDir: string })` 覆盖 WORKSTREAMS §2 分配给 core 的项目、概览、库存、产品、SEO、内容、EDM、设计、README、分类、文件夹、文件、计划与执行设备方法；桌面专属方法留给 C
- [x] 已实现方法使用统一分页/排序/筛选/搜索和内存缓存；读取时比对索引文件指纹以识别外部写入，并暴露 `invalidate(projectPath)` 供 C 主动失效
- [x] SEO 规则设置查询：返回全量规则的中文名、说明、默认严重级别、开放问题数及忽略配置
- [x] `projects.detect`、`inspectFeed`、`create`；新建项目复制模板、写配置与工作区、触发首次 daily
- [x] `runJob(req: JobRequest, report: ProgressReporter): Promise<JobResult>` —— 统一入口、执行前检查、锁、runs.jsonl；daily、views、readme、weekly、monthly、validate、design、index-check 已接入
- [x] monthly、design、index-check 等 Job 在对应模块完成后接入统一入口
- **首批验收已通过**：用 `fixtures/expected/project` 覆盖 projects/inventory/products 查询与台账写入；1 万 SKU 合成数据下热缓存列表查询 < 50ms

### A9 命令行 `packages/cli/`
- [x] ARCHITECTURE §6 全部命令；`--json` 输出 `CliJsonOutput`；退出码用 `EXIT`
- [x] `tsup` 打包为单文件 `packages/cli/dist/cli.js`（C 把它放进 `resources/`）
- [x] `schedule list` 读 site.json；`schedule install/remove` 在命令行中只更新 site.json 并提示"打开 SiteIndex 软件后自动注册到系统"（系统注册只在 desktop 实现，避免 core 依赖操作系统）
- **验收**：每个命令有测试（用 fixtures 项目）；`node dist/cli.js query <p> products --json` 可用

## M3 · 浏览器相关与性能

### A10 design 与 index-check
- [x] 使用 `playwright-core`，`executablePath` 由调用方传入（C 负责检测系统 Edge/Chrome）；没有浏览器 → 退出码 7
- [x] design：首页/分类页/产品页（1440、390 宽）→ `design/tokens.json`、`brand.md`、截图
- [x] index-check：ARCHITECTURE §10.1（间隔 20–40 秒随机、单次 ≤ 50、遇验证码停止，剩余标未检查）
### A11 性能
- [x] 合成 1 万 SKU feed：daily（不含下载）< 30 秒；写 benchmark 脚本 `pnpm --filter @siteindex/core bench`

### 2026-10-27 · 数据索引聚焦（#113）
- [x] 新建项目不创建工作区文件夹、`_about.md` 或 `site.json.workspace_folders`；旧项目的文件和说明原样保留
- [x] README 停止生成 `folder-map`；旧标记内容保留，校验忽略该废弃区块
- [x] core 停止读取工作区文件夹；旧配置字段读取忽略、配置写回去掉；CLI 移除 folders 命令
- [x] 安装包中的 CLI 可从 `resources/app.asar.unpacked/node_modules` 载入 `playwright-core`

### v0.1.1 · 新建项目初始化
- [x] `projects.create` 只创建 `index/`、配置、README 与内置 skills，立即返回 init runId，不执行 daily
- [x] `runJob(init)` 按 daily → weekly → views + validate → README 执行；每步按 `INIT_STEPS` 报进度与中文结果，失败后继续独立步骤，schedule 由桌面端处理
- [x] 测试完整成功流程及 HTML feed 导致 daily 失败时 weekly 继续执行

## 交付给其他工作流
- 给 B：无直接依赖（B 用 mock）。但请在 M2 前把 `fixtures/expected/project` 保持最新，B 的 mock 数据从这里生成
- 给 C：`createCoreService`、`runJob`、`dist/cli.js`；每次改动签名先走契约流程

### Issue #127 · Magento weekly 与运行记录回归
- [x] Magento 产品页通过 Schema.org / 页面结构识别，并从评分、评论数、面包屑与图集 HTML 提取详情
- [x] Magento BlogPosting / Amasty 风格页面与 /blog、/news URL 规则进入 blog_index；测试 fixture 仅包含虚构结构片段
- [x] Core 锁在 partial 与异常时释放，Windows EPERM/EBUSY 短暂占用重试；旧心跳锁回收
- [x] init 的各步骤状态与中文原因写入 logs/runs.jsonl

### Issue #206 · 项目创建回归矩阵
- [x] 并发重复域名只允许一个项目创建；同品牌名的不同域名可分别创建

### CI #387 · 本机锁身份初始化竞态
- [x] 本机 host identity 先写入并 fsync 唯一临时文件，再通过独占 hard link 发布；竞争进程只读到完整 UUID，既有损坏身份仍 fail closed
- [x] 两个独立进程在临时文件写完后的发布点确定性同步；覆盖发布前/发布后崩溃恢复

### 2026-10-29 · 用户反馈 v2（#143）
- [x] A-2 父子 SKU 规则引擎与 `sku.previewGrouping`
- [x] SKU 碰撞预览仅上报规则推导父 SKU 与真实 feed SKU 重合的候选分组；不改变归组结果，无碰撞时省略字段
- [x] #270 库存父 SKU 展示行与 `parent_only`：保留独立 SKU、子 SKU 搜索命中父行，父行不写入视图或计算在线率
- [x] A-3 读取博客 sitemap 与 URL 前缀配置识别博客页
- [x] A-4 关注分类合并、去重并在库存摘要中标记
- [x] A-5 在线率范围 30/60/90/全部：Core 使用真实业务日期，CoreService API 覆盖所有范围与不足历史（A-5b）
- [x] A-6 从真实 price_change 事件生成价格历史，并按 30/60/90/全部筛选
- [x] A-7 SEO 问题分类扩充：生成稳定规则键、完整 issue_counts 与 rules 筛选
- [x] A-8 趋势图日期已核实，详见规划 §8.1
- [ ] A-9 去掉批量 index-check Job

### v0.2.0 收敛计划
- [x] `seo.ignore_rules` 允许省略 URL，以表达整类规则忽略的兼容数据契约
- [x] 新增 SEO 问题状态、项目取消登记、计划任务校验与孤儿清理的兼容契约，并统一 SEO 规则中文名
- [x] Core 实现 `seo.setIssueStatus` / `seo.setRuleIgnored`，状态与忽略配置原子写回并由 weekly 继承
- [x] A0a：以可选 `sku` 命名空间声明 `previewGrouping`，并登记 IPC invoke 与 pending handler 清单
- [x] A0b：单独扩大 `inventory.summary` 范围参数，保留 14 并支持 `30 | 60 | 90 | "all"`（#204）

### v0.3.1 · 产品 SKU 视图
- [x] A-2：按 `sku_grouping` 规则为 `products.list` 生成临时父行；父行统计子 SKU 总数与有货数，子行计数返回 `null`；支持 `parent_only`、独立 SKU 和碰撞回退，不改写旧黄金视图
- [x] 父 SKU 库存历史按子 SKU 的每日状态确定性聚合；在线率与最近库存变化从聚合历史计算，不改持久化视图或黄金文件
- [ ] A-3：EDM 图片表支持 `parent_only`
- [ ] A-4：产品详情返回父子 SKU 的库存 `variants[]`
- [ ] A-6：Core 实现 `seo.getRuleSettings`

## 本机运行测试的注意事项
- 全仓测试前先运行 `pnpm typecheck`：UI 的 `pretypecheck` 会从 fixture 生成本地 mock 数据，随后再运行 `pnpm test`。直接先运行 Vitest 可能因缺少该生成文件而使 UI 测试无法加载。
- Windows 本机在高负载下若出现临时目录 `EBUSY` 或测试超时，可用 `pnpm exec vitest run --maxWorkers=2 --minWorkers=1` 降低并发后复跑；待测试进程退出后再清理系统临时目录。本轮 4 worker 全仓运行通过，未复现 Core 测试清理或锁释放问题。

### v0.3.1 · EDM 图片表
- [x] A-3：EDM 图片表按 SKU 分组规则返回父行和未归组 SKU；父行搜索包含子 SKU，父行图片编辑同步到该组子 SKU

### v0.3.2 · Design Token v2
- [x] A-5：设计采样按颜色角色写入 value/source/confidence，无法识别的角色保留 null；采集 h1–h6/body/small/caption 与 heading/body/mono 字体、primary/secondary/outline 按钮；spacing/radius/shadow 按频率归一化并限制最多 6 项；更新 `index/design/brand.md` 摘要并用本地虚构静态页回归

### v0.4.0 · W0
- [x] A4-0：完成 WASM 图片转换、MCP stdio、库存核验器三个 spike；详细结论只记录在对应 PR 描述中
- [x] A4-1：准备 K4 契约 PR 描述草稿；等待 C 的契约清理合并及协调者通知后再开 PR
- [x] A4-2：K4 合并后重构 `resolveProjectLayout` / `pathsFor` 并为 legacy、workspace 两种布局分别补黄金测试
  - [x] validate：按布局生成校验路径，覆盖两套黄金输出与修复路径
  - [x] views：按布局生成视图路径并覆盖两套黄金输出
  - [x] Jobs / readme：按布局生成读写路径并覆盖两套黄金输出
  - [x] CLI skills 与 Core 台账：按布局路径写入，并覆盖 workspace 回归
### v0.4.0 · A4-3 工作区 Core 能力
- [x] A4-3：工作区检查、生成、空项目创建、导入检查、README/AGENTS.md 自动区块与布局校验
  - [x] workspace.check：忽略 .git 与系统元数据，稳定返回前 10 个冲突项
  - [x] workspace.create：按模板创建 workspace 目录、数据文件和 skills，初始化 README / AGENTS.md 自动区块；覆盖非空目录保护与失败回滚
  - [x] 新建 workspace 的 `.env` 为空且被 ignore，不生成空的 WordPress 凭据键；不读取或改写已有 `.env`
  - [x] projects.createWorkspaceOnly：创建空 workspace，不触发抓取；同域查重同时识别 legacy 与 workspace 数据目录及 Desktop 注册回调
  - [x] workspace.importCheck：校验 schema/表格格式；补缺失台账、manifest、自动区块与 CLAUDE.md（仅缺失时从模板独占创建，已有内容不改写）；缺少 site.json.workspace 时列出人工补充字段且不写回现有配置
  - [x] README 与 AGENTS.md 双文件自动区块；保留用户维护区，legacy 仍只刷新 README
  - [x] workspace validate 检查 .env 被 .gitignore 忽略，并保留 _site-index/edm/ 技能白名单

### v0.4.1 · K5 契约
- [x] 新增 media 后台 Job、`media.prepare` 异步入口及逐 SKU 结果类型；接口不接受或返回 WordPress 凭据
- [x] 扩展 feed 缺席原因、`feed_anomaly` 事件、WordPress 台账来源与尾部可选列；旧台账行仍可按旧字段读取
- [x] 加入 WordPress 配置、认证、权限、REST 与图片处理错误码；Desktop handler 留待 C 实现

### v0.4.1 · 库存核验
- [x] daily 在完整 feed 合并后核验缺席 active SKU；重用 loopback 假 feed / 产品页 / GraphQL 夹具覆盖 legacy 与 workspace；空 feed 与缺席比例保护在请求前短路，支持 GraphQL/page-text、404/410、限速与单次上限；游标在独立 Job 元数据文件持久化并公平轮转；GraphQL 错误/损坏响应与无 URL 失败保留原状态
- [x] 游标先记录待处理 SKU；events、inventory_latest、sku、daily_summary 采用可恢复的多文件输出事务，写入中断后回滚完整旧快照再重试，避免 404/5xx 之间产生 SKU、库存与事件不一致；CLI 子进程在事件已替换、库存尚未替换的提交点被强制终止后，新 CLI 进程恢复验证 legacy/workspace 的库存、游标与事件

### v0.4.1 · Core media Job
- [x] `runJob(job="media")`：凭据仅由 Core 内存上下文注入；WASM 将 WebP/AVIF 转为白底 JPEG；逐 SKU 记录；每次执行有唯一 runId，并在 `pathsForProject(...).jobLogsDir/<runId>.media.json` 原子写恢复 checkpoint；服从 K5 分区语义及 #438 虚构验收向量

- [x] Windows 项目创建锁遇到 EPERM / EBUSY 时仅在锁路径仍存在的情况下作为占用失败，禁止从歧义权限错误进入陈旧锁回收；覆盖锁路径缺失、活动锁、目录及 symlink/junction 的 fail-closed 回归（junction 权限不足时跳过）

### v0.4.1 · EDM SKU 清单导出
- [x] #423 Core 内部 `edm.renderIndex` 只读确定性渲染并返回内容与统计，覆盖 legacy/workspace；保留追踪 query 剥离、仅保留精确匹配导出 SKU 的 variant 参数，其余 query/fragment 显示确认提示；Core service 不创建或覆盖固定清单，Desktop 的另存流程仍独立；折扣档按 canonical SKU 独立选择并以项目币种小数位进行十进制 half-up 舍入，CLI `edm export-index` 显式输出且不覆盖不同内容的已有目标

### v0.4.1 · #480 本机项目存储策略
- [x] A：导出已知云同步根分类器；未知路径不标记为本机；在 Core 项目创建、workspace 创建/导入修复、Job、台账、EDM、runner 与 CLI skills 写入口执行写入前阻断；已登记项目保持只读可查看并在摘要上标记；用虚构路径夹具证明同名前缀目录不会误判

### v0.5.0 · W0 shared contract
- [x] A：新增只读场景查询的 JSON 元信息 envelope，以及待办规则结果、人工状态和复核历史分离类型；旧 API 签名保持不变

### v0.5.0 · SEO 场景只读查询
- [x] 契约：可选 `seo.pageBrief` / `seo.issueCandidates` / `seo.internalLinkContext`，并加入 CLI 查询目标
- [x] Core + CLI：只读复用 SEO 页面、问题、链接与 weekly 运行记录；metadata 标明来源、最近一次成功 weekly 的采集时间、缺失、超过 14 天的过期状态与异常
- [x] Core + CLI：只读支持 `products.skuBrief`、`products.changes`（SKU 或项目级）、`products.groupFamily`，复用目录、库存视图、事件、分组配置与 daily 运行记录；家族 members 仅列真实 feed SKU 并附其库存视图或 null，派生父 SKU 不生成库存；如实返回来源、采集时间、缺失和异常

### v0.5.0 · EDM 本地情景查询
- [x] Core + CLI：`edm-candidates` 按目录、库存、图片、SKU 标签、折扣配置与 EDM 活动台账输出稳定事实行；`edm-media-gaps` 识别缺图和不兼容图；`edm-campaign-safety` 只检查本地 SKU、库存、币种、图片、折扣与冷却期，缺失来源返回 needs_review，不发送邮件、不做 AI 排序

### v0.5.0 · MCP 只读场景查询
- [x] CLI：`siteindex mcp --project <路径>` 通过官方 MCP TypeScript SDK 提供标准 stdio；注册 SEO 页面摘要/问题候选/内链上下文、SKU 摘要/变化/家族、EDM 候选/图片缺口/活动安全检查九项只读工具，不开放台账、Job、媒体上传或其他写入工具

### v0.5.1 · 工作区迁移元数据补齐
- [x] `workspace.importCheck` 仅在元数据缺失且有有效清单来源时，把 `workspace.version`、目录列表与 EDM 预设补入 `site.json`；保留其他配置；损坏或冲突时保持原文件并报告

### v0.5.2 · 可选 GMC Feed
- [x] 未配置 Feed 时，init 将 daily 标记为 skipped 并继续 weekly/视图索引；独立 daily 同样返回 skipped，不改写已有库存文件，真实 Feed 请求失败仍按失败记录

### v0.5.2 · #163 CLI schema 路径
- [x] Core schema 读取兼容源代码、仓库内 CLI bundle 与 Windows 安装包 `resources/cli.js` 旁的 `resources/schemas/`；使用虚构路径测试覆盖安装包与本地 bundle 布局

### v0.5.2 · #155 Windows 测试稳定性
- [x] Windows 项目路径创建与同目标并发创建测试显式使用 15 秒 timeout，避免全仓并发负载下默认 5 秒超时导致清理阶段 EBUSY/ENOTEMPTY

### v0.7.0 · 场景查询验收

- [x] A-0：九个只读场景查询的 shared/Core 返回结构一致，契约缺口为零；主线基线测试数见 #646
- [x] A-1：九个查询的合成黄金结果逐字节比对，并覆盖缺失索引、单页缺失及大项目 EDM 行数限制
- [x] A-2：记录 1 万 SKU / 5 万页面合成项目下九个查询的耗时（九项均低于 2 秒）

### v0.8.2 · README 保存可靠性

- [x] #745 Core：缺少用户段标题时补写；读取和保存用户段时保留 README 自动区块；虚构项目覆盖保存与 refresh 读回
- [x] #745 Core：`readme.get().missing_user_blocks` 按固定顺序报告缺失用户段，标题存在但正文为空不误报；保存补齐后不再报告

### v0.8.2 · 项目配置保存可靠性

- [x] #743 Core：项目配置按字段深合并、dirty paths 与 revision 冲突校验、显式清空保护、写后读回及空保存字节不变；虚构项目回归

### v0.8.2 · 升级后用户字段保留

- [x] A-2：v0.8.0 虚构配置与 README 样例执行 daily、weekly、monthly、readme、validate；每步后配置字节及三个用户段保留。轻量 `tech.json` 缺少政策/联系字段时 README 正常生成

### v0.8.5 · Core 错误诊断

- [x] A-2：`projects.updateConfig` 与 `readme.*` 失败带脱敏 `ErrorDetail`；可选 logger hook 只接收脱敏堆栈；金丝雀不出现在返回错误或日志中。Desktop IPC 与应用日志接线由 C 完成
- [x] A-3：配置保存、README 与升级任务回归保持 I1–I8 覆盖；虚构数据测试通过

### v0.9.0 · 抓取新品可靠性（G9.0-0）

- [x] A-1 诊断：C1–C11 使用合成 loopback 测试；记录 B1–B4 根因与 P6 保护路径证据，测试未改生产行为

#### G9.0-1 · 实现

- [x] A-2a（B1）：weekly sitemap 按 `lastmod` 优先保留较新的 URL；记录 `sitemap_urls`、`crawled`、`truncated`，截断时返回 `partial` 和说明
- [x] A-2b（B2）：daily Feed 丢弃计数写入运行记录
- [x] A-4（P7）：weekly 对账 200 个合成产品页；完整 JSON-LD SKU/价格以 `source: "page"` 入 SKU 库并记为未知库存，缺字段生成高优先级 `catalog_gap`；daily 按 SKU 或归一化 URL 让 Feed 接管并保留旧历史

### v0.9.1 · 抓取重试与 SKU 规则

- [x] A1：daily 移除比例保护失败在 JobResult、最终进度与 runs.jsonl 中保留具体中文原因和结构化 `exit_code`；force 仍为单次请求且未改变阈值
- [x] A2：regex 分组支持可选 `case_insensitive`（默认 false）；唯一真实父 SKU 保留 feed 拼写，大小写候选歧义输出 collisions；配置 schema、产品场景与 EDM 读取均保留该字段

### v0.11.0 · EDM 商品页链接

- [x] `edm.candidates` 返回受现有安全规则清理的 `product_url`：单品用自身链接，家族优先真实父链接、否则用有效代表 SKU 链接；未知或不安全链接返回 `null`

### v0.12.0 · EDM 首图来源偏好

- [x] Core：逐 SKU 保存 feed/manual 显式偏好；手工图清空恢复 feed；虚拟父行使用只记录偏好的 V3 台账行，子 SKU 设置互不传播
- [x] Core：EDM 图片列表、候选与清单渲染统一使用来源解析；读取 V1/V2/V3，媒体 Job、校验修复与 CLI 台账写回 V3 并保留旧元数据及偏好

### v0.17.0 · Agent 待办简报
- [x] CLI：新增 `todo brief` 日/周简报；复用待办扫描状态、来源与手工生命周期，展示可用概览和 GA4/GSC 汇总；不自动写入人工状态或备注

### v1.0.0 · P0-1 待办复核契约
- [x] Contract：为现有待办状态增加可选暂缓日期/原因、显式取消与证据化复核历史；到期按项目业务日，完整旧状态与备注保持兼容
- [x] Core/CLI：支持暂缓与取消；仅完整扫描中同一待办的到期后新来源证据可转待复核；待办简报跳过暂缓项

### v1.0.0 · P0-2 ERP SKU 对应确认
- [x] Core：`saveErpSnapshot` 接受 scope 绑定的用户确认批次，按 scope 持久化；同次同步精确复核权威映射、冲突、证据缺失与 shared 分配；legacy/workspace 布局及失败保留旧数据回归

### v1.1.0 · Operations MCP 只读查询
- [x] Core：导出 13 项只读 operations MCP 查询与参数映射；统一过滤后分页，基于项目本地索引、已验证 GA4/GSC 快照和当前 scope ERP 快照；不触发 Job、待办扫描、远程请求或写入
