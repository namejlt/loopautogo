# 验证记录

> **历史快照说明**：本文件记录的是插件更名前（`dsh-loopforge` / “LoopForge 编排台”）的功能验收，
> 其中的旧包名、工具名、RPC 路径、数据目录与 UI 文本是当时的真实证据，因此保留不改写。当前发布
> 身份已统一为 **loopautogo**（包名/工具名/界面入口/`x-loopautogo`/`/api/loopautogo/rpc`/
> `$DSH_HOME/loopautogo`）；更名、发布配置与重新安装验证见 [PUBLISHING.md](PUBLISHING.md)。

> 环境：Windows，DeepSeek Harness `0.3.0-rc.5`（desktop profile），Node `v26.15.1`。
> 日期：2026-12-24。证据来自本次会话实际命令、工具输出和生成文件；未运行的验证明确列在
> “未验证/限制”中，不把静态检查、安装或 mock 测试写成真实模型端到端。

## 1. 自动化测试（通过）

命令：

```powershell
cd D:\code\github\loopautogo
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
```

结果：

- 语法/manifest：`client.js`、`index.js`、`src/**`、`package.json`、`locale/*.json` 全部 OK。
- 测试：**62 tests / 62 pass / 0 fail / 0 skipped / 0 cancelled**，lead 最终独立复跑耗时约 **13.7 s**（退出码 0；测试工程师第二轮报告 61 项/15.22s，之后 lead 新增 1 项默认工作目录安全回归）。最终运行后检查进程表无测试 `node`/`cmd` 残留。
- 测试文件：`test/planner.test.js`、`test/engine.test.js`、`test/adapters.test.js`、`test/bridge.test.js`、`test/helpers.js`。

覆盖的关键行为：

| 范围 | 已验证 |
| --- | --- |
| 规划器 | 标准 6 节点 DAG 与 quick 3 节点；并行 tester/reviewer；人工 gate + rejectTo；自定义图规范化；纯前向环拒绝；未知依赖/非法 ID/非法返工目标拒绝；产物路径逃逸拒绝；脚本节点双重开关；提示词含目标/上游/返工/产物契约 |
| 对话提取 | 实际 DSH `user/message` 中 `source.kind='user'` 与 `agent-message`（剥离子 Agent 路由前缀）进入计划；runtime-context、approval、skill-catalog、time-context、undefined、纯空白、system-reminder 被排除；近期窗口与单条/总量预算 |
| 标准端到端 | mock 编排自动走到 `waiting_approval`（审批前绝不 succeeded）；显式通过后成功并生成 `FINAL_REPORT.md`，可读取文本、包含目标/节点/产物 |
| 并发 | 真实计时下 tester/reviewer 同时 running；全局/计划并发 `min` 生效（2/2、2/3、3/2、3/3） |
| 人工返工 | 空评论拒绝、非祖先目标拒绝；退回 builder 后仅其与后代重置、architect 保留；再次运行携带反馈；第二次关口 attempt=2；旧产物 active=false；第二次通过成功；报告含退回历史 |
| 失败/控制 | 没有可用可执行文件时失败并自动重试到 maxAttempts；运行 retry 增加尝试次数；暂停后在途收尾且不启动新节点；恢复可到 gate；取消中断在途；失败/取消可重试；终态才可删除；删除后产物目录消失 |
| 脚本/进程 | Windows 内联带引号 `node -e` 正常捕获 stdout；helper 脚本成功；取消/超时路径放弃时能终止自建进程树（含孙进程）并使 run settle；无残留测试 node 进程 |
| 恢复 | `dispose()` 模拟卸载后新 Engine 加载：运行节点回 pending、run paused、`run/recovered` 事件；resume 后完成到 gate；`waiting_approval` 跨重启保留 |
| 产物安全 | 未知/缺失/超限读取错误；symlink 目标 symlink 逃逸 attempt 目录被拒绝且不记录为可用产物；只读 active/inactive 语义 |
| 设置 | 保存/新实例读取往返；越界并发、相对 workspace、禁用默认 provider 等非法更新不改变状态；DSH 权限选项无 `read-only` 且校验拒绝，`workspace-write`/`danger-full-access` 可保存读回，codex `read-only` 仍有效 |
| CLI reducer | Claude/Codex/OpenCode/DSH 的成功终态、失败终态、退出 0 但空/无终态协议错误、中文/emoji、reasoning/tool 噪声不误当最终答案 |
| RPC/权限 | 回环同源检查；缺少 `x-loopforge` 403、跨站 Origin 403、错误 Content-Type 415、未知 action 400；真实 HTTP + 引擎 generate→start→wait→approve→succeeded→readArtifact；模型工具无 approve/reject 且不能代办 |
| 独立评审回归 | 完整 workflow 快照进入真实节点 prompt（goal + conversationContext）；最后节点运行中 pause 完成后保持 paused 无 finalReport，resume 才 finalize；cancel 返回即 controllers.size=0、可立即 deleteRun、目录清理；并行下游仍在运行时 rejectGate 返回 `NODES_RUNNING` 且状态不变；`redactSecrets` 八类模式；真实 git repo 的 status/diff 产物脱敏 |

## 2. 多 Agent CLI 只读探测（通过）

`AdapterRegistry.detectAll` 在最终代码上的实测（只运行 `--version`，不登录、不发模型请求）：

| provider | installed/available | version | 解析到的原生入口 |
| --- | --- | --- | --- |
| claude-code | true / true | `2.1.355 (Claude Code)` | `…\@anthropic-ai\claude-code\bin\claude.exe` |
| codex | true / true | `codex-cli 0.179.0` | `…\nvm\.nodejs\node.exe` + `…\@openai\codex\bin\codex.js` |
| opencode | true / true | `1.19.6` | `…\opencode-ai\bin\opencode.exe` |
| dsh | true / true | `0.3.0-rc.5` | `DeepSeek Harness.exe --expose-internals …\dsh-desktop-host\lib\cli.js`（仅子进程 env 设 `ELECTRON_RUN_AS_NODE=1`） |
| mock | true / true | `built-in` | 进程内确定性替身 |

帮助事实与来源见 [CLI 矩阵](research/cli-matrix.md)。实际参数构造针对本机 help 核对；例如
DSH headless 没有 `--model`，适配器不会注入。仅解析到 `.cmd` 且参数可能被 cmd 二次解释时，
适配器拒绝不安全的 prompt 传递并提示配置原生入口。

## 3. 真实 DSH 安装与 Host 入口（通过）

- 安装命令：`plugin_manager install_bundle`，`target = D:\code\github\loopautogo`。
- 结果：`application: "applied"`、`enabled: true`、`bundle: "dsh-loopforge"`、`version: "0.1.0"`；
  profile 依赖为 `link:D:/code/github/loopautogo`，`node_modules/dsh-loopforge` 符号链接指向本工作区。
- `plugin_manager list_plugins`：`entryId: "include:loopforge"`, `moduleName: "dsh-loopforge"`,
  `enabled: true`, `fiberPhase: "active"`, `patchId: "loopforge"`。
- `cordis_inspect` Host `Runtime.getVersion` = `0.3.0-rc.5`；`Config.listConfigs` 可看到
  `include:loopforge` 行（无 Config schema 的正常 `status: absent`，不是加载失败）。
- 安装日志里 `cpu-features` 的 install script 警告与三个 LSP 包的 `failed to import` 是 profile
  既有环境问题，不影响 `dsh-loopforge` 的 `application: applied` 与 active；本插件自身无依赖/安装脚本。

### 模型工具实际可见并可调用

在新的 DSH 子 Agent 会话中实际调用 `loopforge`：

1. `action="list"` 返回：0 runs、0 plans；可用 providers `mock, claude-code, codex, opencode, dsh`。
2. 另一个真实子 Agent 从自身会话自动提取任务消息（无需传 `goal` 或 `conversation`）调用
   `action="plan_from_conversation"`、`template="quick"`、`provider="mock"`、`start=false`：
   返回 `plan_my16ijr7_091478`，`title` 来自对话文本、`source.kind="conversation"`、
   `source.excerpt` 含实际委派文本、`nodeCount=3`、未创建 run。落盘计划已核对含 3 节点与完整来源摘录。
   该验证暴露并修复了两个真实集成问题：子 Agent 的任务消息 source.kind 为 `agent-message`；
   DSH Session 不暴露 `events` 数组，应调用异步 `readEvents()`（兼容旧 snapshot fallback）。
3. 说明：新注册工具对已存在的父会话/部分新子 Agent 的初始工具清单可能要到下一轮或通过
   `plugin_console_tool_search/activate` 才出现；这是 DSH 动态工具目录的行为。新会话/刷新后
   会正常进入工具列表；工具本身在注册时的 registry 中可见且可执行。

### 活 RPC 路由与认证边界

- 最终代码注册 `POST /api/loopforge/rpc`（`webServer` 默认 `required` admission，handler 再加
  回环+同源+自定义头校验）。
- 从普通 Node 直接访问真实 GUI origin（无浏览器凭证）：`state` → **401 unauthorized**；
  伪造 `Origin: http://evil.test` → **403 forbidden**。说明未认证/跨站请求在到达业务处理前被拒绝。
- `test/bridge.test.js` 用真实 `createRpcHandler` + HTTP server + 真实 Engine（模拟 Host admission）
  验证了同源带凭证请求的完整读写路径，以及缺少客户端头/跨站/Content-Type 等拒绝路径。
- **真实页面已验证（14:49 后用户明确授权桌面访问）**：最终管理页在真实 DSH Desktop 窗口加载，
  带凭证的同源 fetch 成功完成 state/generatePlan/startRun/approveGate/rejectGate/readArtifact/
  saveSettings/detectProviders 等全部读写；完整交互记录见 [真实界面端到端验收](UI-E2E-REPORT.md)。

## 4. 管理界面真实交互验收（通过；位图截图受 provider 限制）

- 最终 `client.js`：`node --check` 通过（216 KB 左右，单文件无构建、无第三方依赖，仅 `require('react')`）。
- `cordis_inspect` Client `Slots.listSubTree(root="sidebar.panellist")`：`loopforge` occupant
  `active: true`, `order: 35`（最终 UI 的 order；早期 staging 占位为 80，因此证明最终 client 已由 HMR 加载）。
- `Slots.listSubTree(root="main")`：`main` occupant `key: "loopforge"`, `active: true`。
- 静态检查：无硬编码 hex/rgb/hsl、无 `dangerouslySetInnerHTML`、无 iframe、无 Harness 内部 UI 包；
  唯一 `document.body.appendChild(a)` 是下载完成时临时下载锚点，随即移除；13 个 `--dsw-alias-*` 主题 token。
- 组件覆盖：三标签、空态流程、从对话创建弹窗、DAG 分层与并行列、节点详情/提示词/输出/stderr、
  人工审核卡（评论/退回目标/焦点）、事件时间线、产物预览/下载、运行历史、完整设置/执行器健康、
  loading/error/empty/toast、键盘 Esc/焦点、role switch/alert/status、prefers-reduced-motion。

### 14:51–14:59 真实窗口端到端（全部通过）

用户随后明确要求“请安装插件验证”，CUA 对该窗口的访问获批。通过 Windows UI Automation 在已安装
DSH 窗口中实际执行并观察：

1. 点击侧栏 **LoopForge 编排台**，空态/三 Tab/主 CTA 正常渲染。
2. 打开创建弹窗，填 104 字需求与测试工作目录，选 **快速执行**、**mock**，关闭“生成后立即运行”。
   生成后出现 **已保存但未启动的计划（1 个）** 卡片，含标题/模板/节点数/时间/路径/启动/删除——
   验证了本轮修复的 P1 死路。
3. 点击启动：自动跑完实现与交付，停在 `2/3 · 待审核`，人工审核卡、DAG、节点详情、输出、4 个当前产物、事件 10 条正确显示。
4. 点退回并空评论确认：出现“退回返工必须填写具体的修改意见。”且不改变状态。
5. 填返工意见退回：toast 确认；再次停在第 2 次审核，三个节点 Attempt 2，节点详情显示返工反馈原文和“第 2 次尝试”的输出，事件含退回→重跑→等待。
6. 填通过意见通过：`3/3 · 100%`、状态成功、`FINAL_REPORT.md`（3.22 KiB）置顶、事件 22 条含审核通过/生成报告/运行成功。
7. 预览报告：全文渲染，正确包含节点 attempts `2/2/2`、退回 builder 与通过两条 gate 历史、交付摘要、活动产物清单；无脚本注入。
8. 点下载：DSH 打开原生 Windows Save Dialog，默认 `FINAL_REPORT.md`；保存后
   `C:\Users\Administrator\Downloads\FINAL_REPORT.md` 3301 bytes，与磁盘报告一致，无残留下载临时文件。
9. 设置页真实渲染策略与四个 CLI 版本/路径健康卡；将并发 2→3 显示 dirty，保存后 toast“设置已保存。”，
   `settings.json maxParallel=3`；随后恢复为 2 再保存，磁盘回到默认值，未遗留测试设置。
10. 运行记录页显示该运行：成功、进度 3/3、mock、耗时 1m 26s、产物 5、打开/删除；最终页面留在已完成运行详情。

磁盘事实：运行 `run_my17go5t_95e7ba` succeeded，`artifacts=9`（4 个尝试1归档 inactive + 5 个当前活动），
`gateHistory=2`。演示运行与下载副本有意保留供用户直接检查。完整逐时观察、UI 文案和磁盘对账见
[UI-E2E-REPORT.md](UI-E2E-REPORT.md)。

**实机额外发现并修复**：首版弹窗会把 Desktop 主进程 cwd（DSH profile 目录）预填为工作目录，存在让
真实 Agent 误改 profile 的风险。已移除 `defaultWorkspace` 的进程 cwd 隐式回退，新建弹窗必须由用户显式
输入项目绝对路径；工具仍用来源 Session 的 workingDirectory。修复后新增 `workspace-safety.test.js` 回归并达到 62/62 通过，重新加载插件后
15:03 实测新弹窗工作目录为空，且已完成运行成功从磁盘恢复。

### 仍未完成的视觉证据

- `win.getScreenshot()` 多次返回 `WINDOW_CHANGED`（窗口 bounds 始终 1920×1040，但 CUA 截图 provider
  在捕获时报告尺寸变化）。因此**没有保存位图截图，未人工目检像素级间距、色彩对比度、浅/深主题外观、
  窄视口响应式**；功能、渲染控件/文字、状态反馈、真实读写和下载均已实际验证，不是静态推断。

## 5. 未验证 / 已知风险

1. **真实模型生成 smoke 未执行**：未用已登录的 Claude Code/Codex/OpenCode/DSH 发起任务，避免
   未经明确的小预算确认而产生模型费用或写入用户项目。因此 stdin/stream-json 实际握手、真实
   权限模式交互、模型输出是否符合 reducer 预期、取消在真实 CLI 下的进程树行为均属待实测。
   首次真实使用建议选无重要未提交改动的测试仓库 + 最保守可用权限（Claude `acceptEdits`/Codex、
   DSH `workspace-write`/OpenCode 不加 `--auto`）+ 小任务。
2. **位图视觉证据**：功能交互验收通过，但截图 provider `WINDOW_CHANGED`，未做像素级浅/深色与响应式目检；
   若视觉有具体问题需提供窗口截图或控制台错误。
3. **真实 Desktop authenticated fetch**：已由真实管理页数据读写确认通过，不再是未验证项。
4. **并行写共享工作区**不隔离/不回滚；标准模板只在实现完成后并行只读 Test/Review。自定义 DAG
   若并行写同目录需自行分区。
5. `git diff` 只采已跟踪文件相对 `HEAD` 的二进制差异，未跟踪文件仅列名；产物页内读取 ≤4 MiB。
6. 数据目录为 `$DSH_HOME/loopforge`（基于环境/HOME，不导入可能不可解析的内部 home-paths 包）；
   未实现多用户 ACL/远程访问，仅本地回环。

## 6. 独立评审

- 代码/安全审查：[code-review.md](reviews/code-review.md)
- UI/UX 审查：[ux-review.md](reviews/ux-review.md)
- 处理台账：[RESOLUTION.md](reviews/RESOLUTION.md)。代码审查的阻塞项 I-1/I-2 与重要项 I-3/I-4/I-5 全部修复，
由 7 项新增回归与 lead 独立探针验证，加上真实 UI 验收发现的默认工作目录安全回归，全套 62/62 通过；UX 的 P1 未启动计划死路、删除确认跨运行泄漏、
  aria-checked、tabs 键盘与 locale/sidebar 注入已修，轮询做了安全性降频；随后已由真实窗口交互验收验证功能闭环。
