# Changelog

本项目遵循 [Semantic Versioning](https://semver.org/lang/zh-CN/)。

## [Unreleased]

### 依赖

- `typescript` 5.7.2 → 5.9.3（范围内最新 5.x）：`npm run build`、`npm run typecheck`、`npm test` 125/125 通过。
- `tsup` 保持在 8.x（锁定到 8.5.1，`engines.node >= 18`）。**未升级到 9.0.0**：tsup 9 要求 `node ^22.18.0 || ^24.11.0 || >=26.0.0`，在分支上验证时本地 Node 24 构建通过，但 CI 的 `Node 18.19.0` 任务（Windows 与 Ubuntu）在 `npm run build` 步骤失败，与本项目 `engines >=18` 及 CI 矩阵（18/20/22/24）冲突；如未来放弃 Node 18/20 可重新评估。
- **TypeScript 7.1.2 未采用**：TypeScript 7 的原生编译器包只导出 `version` / `versionMajorMinor`，不再提供 JavaScript 编译器 API；`test/audit-web.test.ts` 依赖 `ts.createSourceFile` / `ts.ScriptTarget` / `ts.isFunctionDeclaration` / `ts.forEachChild`，实测 `npm run typecheck` 报 TS2339/TS2694，`npm test` 运行时报 `TypeError: Cannot read properties of undefined (reading 'Latest')`。待该测试改用其他解析方式或 TS 7 提供兼容 API 后再评估。
- `npm audit` 0 条。

## [0.8.3] - 2026-12-26

### 安全与依赖

- 通过 `overrides` 将 `tsup` 依赖树里的 `esbuild` 提升到 `^0.28.2`，消除 GHSA-g7r4-m6w7-qqqr（Windows 开发服务器任意文件读，low）；`npm audit` 由 1 条降为 0 条。
- 锁定文件刷新到当前范围内最新版本：`@types/node` 22.20.8、`tsx` 4.23.16。

### 测试

- `test/e2e.test.ts` 的启动前健康检查改为短暂重试（最多 30 × 100ms），修复并行跑全部测试文件时偶发的 `fetch failed`。
- `npm run build`、`npm run typecheck`、`npm test`（125 例）全部通过。

## [0.8.2] - 2026-12-25

### 修复

- **发布链路补丁**：`package.json` 的 `prepack` 改为 `npx tsup --no-clean`（0.8.1 的 `tsup clean` 会在 `npm pack` 时清空 `dist/`），并同步 `test/audit-release.test.ts` 的断言；本版本重新打 tag 让 Release workflow 重新产出 Windows exe 与 npm 包。
- **CI**：ubuntu + windows 继续作为门禁；macOS runner 在本账号上会被 GitHub 在启动前取消，暂时从矩阵移除（可本地 `npm test` 覆盖）。

## [0.8.1] - 2026-12-14

### 修复

- **macOS 上连接统计永远是 0**：`connectionStats()` 在非 Windows 平台只调用 `ss`，而 macOS 没有 `ss`，异常被吞掉后返回全零并缓存。现在 macOS 走 `netstat -an -p tcp`（状态在最后一列），Linux 仍优先 `ss` 并以 `netstat` 兜底；新增两个解析单测，覆盖 macOS 行格式与没有状态列的 UDP 行。
- CI 的 macOS 矩阵因此恢复绿色：`/api/connections` 在 macOS 上不再返回 `{listening: 0}`。

## [0.8.0] - 2026-11-20

全面修复审查中发现的阻断与高危问题。

### 修复

- **Web 控制台改为单文件内联**：删除 9 个从未被加载的外部脚本，修复首屏 `renderGroupFilter is not defined`、数据加载 `checkMemThreshold/checkMemLeak` 崩溃、设置面板 `loadIntegrationInputs` 崩溃；所有按钮重新可达
- **跨平台解析重写**：macOS/Linux 的 `lsof -F` 与 `ss -H` 正确读取 PID、进程名、本地地址；补充 Unix UDP；Windows 同端口多地址不再被错误去重
- **安全加固**：启动令牌、Host/Origin/Sec-Fetch-Site 校验、写操作 `application/json` 校验；Webhook 协议校验；CSP/X-Frame-Options/nosniff/Referrer-Policy；修复 text/plain CSRF 与批量 probe 绕过
- **SSE 与定时任务**：刷新间隔/暂停通过查询参数实时生效；定时器运行中可重建；`reportInterval` 不再依赖 `snapshotInterval`；快照/报告保留最近 200 个文件
- **数据与状态**：首次占用时间与最后端口快照持久化，重启后历史与占用时长更准确；配置原子写入并保留 `.bak`；CSV/Excel/Markdown 转义与编码修复
- **界面正确性**：修复表头/表体列错位、设置面板 DOM 嵌套、忽略端口无法恢复、导出当前列表不生效、复制终止命令硬编码 Windows
- **主题/i18n/无障碍/响应式**：暗/亮/高对比三态、自定义主色、英文表头与动态文案、输入框内快捷键冲突、弹窗焦点与 aria、移动端列隐藏与工具栏滚动
- **CLI**：`watch` 失败不再退出、扫描不重叠、`kill-port` 未监听返回非零、HELP 补齐 `free/check/html/xls`、未知选项提示
- **第二轮打磨**：弹窗焦点陷阱、排序表头键盘操作、刷新时保留焦点与滚动位置、令牌失效自动刷新、SSE 连接上限、令牌时序安全比较；CLI `check/kill-port` 处理同端口多进程；CI 增加 Windows matrix；新增 SECURITY / CONTRIBUTING / Issue / PR 模板

### 测试

- 测试扩至 **38 项**（11 单元 + 10 前端完整性 + 17 端到端），全部通过
- 新增 lsof/ss/Windows 解析 fixture、令牌/CSRF/Origin 负向用例、SSE 暂停、定时报告落盘、前端无外部脚本与关键函数完整性检查

## [0.7.0] - 2026-11-18

融合竞品优点。

### 新增

- **UDP 端口扫描**：TCP + UDP 双协议（借鉴 lsoff / somo / TCPView）
- **协议标识**：界面显示每个端口是 TCP 还是 UDP
- **进程树终止**：`devdeck kill <pid> --tree`（借鉴 fkill tree kill），Windows 用 `taskkill /T`
- **范围查找可用端口**：`devdeck free <起> <止>`（借鉴 get-port / portfinder），API `/api/suggest-port?start=&end=`

### 测试

- 测试扩至 **37 项**（7 单元 + 30 端到端），全部通过

## [0.6.0] - 2026-11-16

第五批十项功能。

### 新增

- **端口占用时长排行**：按占用时长排序 Top 15
- **搜索自动补全**：搜索框下拉建议（端口/进程）
- **进程工作目录显示**：详情展示工作目录
- **端口批量标签操作**：选中端口批量设置颜色
- **快照并排对比视图**：两个快照左右对比
- **端口数据备份到目录**：备份导出到指定目录
- **进程启动命令复制**：详情一键复制启动命令
- **端口占用预警**：启动时检查常用端口占用情况
- **定期健康报告**：按间隔生成健康报告到 `~/.devdeck-reports/`
- **快捷键自定义面板**：快捷键查看与自定义入口

### 测试

- 测试 **35/35**（7 单元 + 28 端到端），全部通过

## [0.5.0] - 2026-11-16

第四批十项功能。

### 新增

- **端口占用时间线**：基于 firstSeen 的占用时长甘特图
- **端口彩色标签**：端口可标记颜色，持久化保存
- **进程路径搜索**：搜索支持进程可执行路径
- **端口历史导出**：`/api/export-history`（JSON/CSV）
- **内存泄漏检测**：内存持续增长趋势告警
- **扫描性能统计**：`/api/stats`（次数/平均/最大/最小/P95）
- **监控仪表盘**：综合概览（统计 + 内存 Top5）
- **端口冲突解决助手**：`/api/suggest-port` 建议可用端口
- **Excel 导出**：SpreadsheetML 格式（`export -f xls`）
- **工作区保存**：保存/恢复当前视图状态

### 测试

- 测试扩至 **35 项**（7 单元 + 28 端到端），全部通过

### 修复

- `/api/export-history` 的 JSON 分支缺失导致请求挂起 → 补 else 分支
- ProcInfo/PortEntry 增加进程路径字段

## [0.4.0] - 2026-11-13

第三批十项功能。

### 新增

- **搜索增强**：备注内容纳入全文搜索
- **运行时长显示**：进程详情展示已运行时长
- **高对比主题**：暗/亮/高对比三态切换（无障碍）
- **自定义主色**：设置面板自定义主题主色
- **批量端口探测**：一次探测多个端口并展示结果
- **端口使用统计报表**：按分类/进程统计端口分布
- **收藏端口批量操作**：收藏夹面板，可批量终止
- **健康分趋势**：平均健康分历史折线
- **历史回放**：端口开/关事件时间线回放
- **收藏导入导出**：收藏列表可备份与恢复

### 测试

- 测试扩至 **31 项**（7 单元 + 24 端到端），全部通过

## [0.3.0] - 2026-11-13

第二批十项功能。

### 新增

- **活动连接统计**：`/api/connections`（LISTENING/ESTABLISHED/TIME_WAIT 等状态计数）
- **端口检查命令**：`devdeck check <端口>`，退出码 0=空闲 / 1=占用，便于脚本化
- **进程 CPU 时间**：进程枚举附带 CPU 累计秒
- **HTML 报告导出**：`export -f html`、`/api/export?format=html`，可分享的独立报告
- **定时自动快照**：按间隔自动保存端口快照到 `~/.devdeck-snapshots/`
- **内存阈值告警**：进程内存超阈值即通知
- **一键打开链接**：行内直接打开 `http://localhost:port` 并复制链接
- **收藏分组**：端口按自定义分组管理与筛选
- **端口变化 Webhook**：端口开/关时 POST 到自定义 URL
- **端口健康评分**：基于内存占用的 0-100 健康分

### 测试

- 测试扩至 **30 项**（7 单元 + 23 端到端），全部通过

## [0.2.0] - 2026-11-13

新增十项功能，强化可观测性与可操作性。

### 新增

- **TCP 连通性探测**：`/api/probe` + 前端弹窗，测延迟与可达性
- **系统信息面板**：`/api/sysinfo`（主机/CPU/内存/负载/IP）
- **按端口终止**：`devdeck kill-port <端口>`，`/api/kill` 支持 `port` 参数
- **Markdown 报告导出**：`export -f md`、`/api/export?format=md`
- **端口快照与对比**：保存当前列表并与上次快照对比新增/消失
- **资源排行榜**：内存占用 Top 10 条形图
- **配置导入/导出/重置**：设置面板一键备份、恢复、还原默认
- **自定义关注端口**：用户端口并入「常用开发端口」范围
- **操作审计日志**：终止/配置变更记录到 `~/.devdeck-audit.json`，`/api/audit` 可查
- **快捷键帮助与导航**：`?` 帮助面板，j/k 移动、x 勾选、Enter 详情

### 测试

- 测试扩至 **26 项**（7 单元 + 19 端到端），全部通过

### 修复

- e2e 改用独立端口，避免与已有服务冲突导致误判

## [0.1.0] - 2026-11-12

首个可发布版本。

### 功能

- **跨平台端口扫描**：Windows（netstat + PowerShell Get-Process）/ macOS、Linux（lsof / ss）
- **Web 图形控制台**：深色/亮色主题、响应式布局、中英文界面切换
- **实时监控**：SSE 推送优先、轮询兜底；可调刷新间隔或暂停
- **进程管理**：单个/批量终止、二次确认、友好错误提示
- **进程详情**：可执行路径、命令行、启动时间、父进程（CIM 可降级）
- **分类识别**：40+ 常见开发/数据库/缓存/中间件端口标签
- **筛选排序**：分类筛选、全文搜索、表头排序、收藏置顶、忽略列表、端口备注
- **可观测性**：占用时长、新端口 NEW 高亮、趋势折线、端口告警、浏览器通知
- **历史持久化**：端口变化记录保存到本地，重启保留
- **导出**：CSV（带 BOM）/ JSON，Web 与 CLI 双通道
- **CLI 命令**：ui / scan / watch / find / export / kill / help / version
- **单文件 exe**：内置 Node 运行时与 Web UI，无需安装 Node

### 工程

- TypeScript strict 模式，零运行时依赖
- 19 项自动化测试（7 单元 + 12 端到端）
- GitHub Actions CI（Node 20/22）
- npm 发布包 `devdeck-cli`（不含 exe）

### 性能与兼容性

- 进程枚举使用 PowerShell `Get-Process` 并带缓存（规避本机 `tasklist`/WMI 缓慢）
- CIM 字段（命令行/父进程）采用并行降级，失败不影响基础信息
- 仅监听 127.0.0.1，端口被占用时自动顺延
