# loopautogo 自动化测试报告

> **历史命名说明**：本报告由测试工程师在更名前编写，正文中旧测试前缀/名称代表同一实现；
> 当前包名、工具名、RPC 与测试断言已统一为 `loopautogo`，更名后由 lead 重新运行全套。

> Lead 最终补充（15:04）：真实 UI 验收发现创建弹窗会隐式预填 Desktop 进程 cwd（DSH profile 目录），
> 已移除该回退并新增 `test/workspace-safety.test.js` 回归。最终独立复跑：**62 tests / 62 pass /
> 0 fail / 0 skipped / 0 cancelled**，耗时约 **13.7 s**。以下 61 项报告保留为测试工程师第二轮原始记录。

> Lead v0.2.0 补充（16:22）：新增 `test/templates.test.js`（13）与 `test/templates-rpc.test.js`（2），
> 覆盖 10 个内置模板、门禁 checklist/requireComment、自定义模板 CRUD/占位符/持久化/冻结快照与 RPC/工具权限。
> 测试工程师独立报告 **80 tests / 80 pass / 0 fail / 0 skipped / 0 cancelled**，耗时约 18.1 s；
> lead 第一轮全套 79/80，唯一失败是 `index.json` 尚固定在 0.1.0（发布流程的待刷新步骤，不是功能回归）。
> 提交 `1156b62` 后重新生成 index.json 并复跑：**80 tests / 80 pass / 0 fail / 0 skipped / 0 cancelled**，
> lead 实测耗时约 **15.8 s**（退出码 0）。

> Lead v0.2.1 补充（真实 Codex 修复）：新增 Codex argv 回归，断言 approval_policy="never" 与
> artifactDir `--add-dir`；全套 lead 独立复跑 **81 / 81 通过**，约 15.6 s。

- 日期：2026-12-24
- 环境：Windows，Node.js v26.15.1
- 测试框架：`node:test` + `node:assert/strict`，无第三方测试依赖
- 执行命令：`node --test --test-reporter=spec test/*.test.js`
- 最终结果（第二轮回归）：**61 tests / 61 pass / 0 fail / 0 skipped / 0 cancelled**，命令退出码 0，整轮墙钟耗时 **15.22s**（其中 engine 单文件 14.64s，低于 90s 目标）
- 范围：测试侧仅修改 `test/**` 与本文档，未修改生产源码、`package.json`、`client.js`、DSH profile，未安装插件。

## 测试文件

| 文件 | 测试数 | 最近单文件耗时 | 主要覆盖 |
| --- | ---: | ---: | --- |
| [test/planner.test.js](../test/planner.test.js) | 15 | ~0.17s | 对话提取、标准/快速模板 DAG、自定义工作流校验、脚本双重开关、提示词 |
| [test/engine.test.js](../test/engine.test.js) | 25 | ~14.64s | 真实引擎端到端、并发、返工与并行保护、失败重试、暂停/恢复/取消/删除、脚本、恢复、产物安全、截断与脱敏、真实 git 产物、设置持久化、DSH 权限选项 |
| [test/adapters.test.js](../test/adapters.test.js) | 18（含 6 个子测试） | ~1.80s | 四种 provider 进度解析、原生 CLI 解析/探测、`.cmd` 参数边界、假 Codex 可执行文件集成、`runProcess` |
| [test/bridge.test.js](../test/bridge.test.js) | 3 | ~2.82s | 同源/loopback 判定、真实 HTTP RPC 边界、人工审核流、工具审批权限边界与子 Agent 消息 |
| [test/helpers.js](../test/helpers.js) | — | — | 每测试独立临时 dataDir/workspace、有界轮询、run 状态诊断、错误断言、dispose 清理 |

每个测试都使用 `fs.mkdtemp(os.tmpdir() + '/loopforge-test-...')` 创建独立数据目录与工作区，`finally` 中逆序 `dispose()` 所有引擎并删除临时目录。最终全套运行后检查进程表，没有遗留测试用 `node`/`cmd` 子进程。

## 已验证契约

### Planner / 工作流

- `extractConversation` 只接受显式的 `user` 或委派 `agent-message`；排除 runtime-context、approval、system-reminder、skill-catalog、time-context、assistant/tool 事件、无 `source.kind`、纯空白；数组中的文本正确拼接。
- 保留最近轮次并限制条数与总字符数；单条最新消息超过 `maxChars` 时截到最后 `maxChars` 个字符，总长度始终不超限。
- 标准模板：`architect → builder → (tester ∥ reviewer) → reporter → approval`；`approval.rejectTo='builder'`，无前向环。快速模板、`includeApproval:false` 的节点和边正确。
- 自定义工作流：规范化/去重 `dependsOn` 与 `edges`；32 节点边界；非法/重复 ID、未知依赖、自环、纯前向环、非法类型/provider、空指令均以 `INVALID_WORKFLOW` 拒绝。
- `rejectTo` 必须存在、非自身、是非人工祖先；人工关口必须有上游且退回目标不能是人工关口。
- 产物路径拒绝 `..`、绝对路径、盘符路径、空段、`.` 段、空字节；合法嵌套路径规范化。
- 脚本节点只有 `settings.allowScriptNodes === true` 且 `policy.allowScripts === true` 才通过校验，否则默认拒绝。
- `buildNodePrompt` 含目标、原始约束、节点指令、工作目录、尝试产物目录、上游输出与产物、返工意见、产物契约及“不得输出/读取/索取密钥”提示。

### Engine（全部经真实 `OrchestratorEngine`，执行器使用 mock 或真实脚本进程）

- 标准模板自动跑完 reporter 后停在 `waiting_approval`，`finalReport` 不存在；等待后仍不自动通过；`control('approve')` 是非法操作；只有显式 `approveGate` 后成功。
- `startRun` 返回并持久化完整 workflow 快照（含 `goal` 与 `conversationContext`）；真实 quick 运行的 builder/reporter prompt 均含唯一目标标记、唯一对话上下文标记及对应章节，而不是只验证 mock 输出。
- 成功后所有节点 `succeeded`，各 Agent 节点的契约与 stdout 产物 active，最终报告 active 且可读，正文含目标、节点表、审核意见和产物链接。
- `tester` 与 `reviewer` 真正同时 `running`，builder 的 `endedAt` 早于二者 `startedAt`；标准模板最大并发不超过 2。
- 四分支自定义工作流验证 `min(全局, 计划)`：`(2,3)→2`、`(3,2)→2`、`(3,3)→3`，观测到的并发峰值恰好等于上限且从未越界。
- 人工退回：空/纯空白评论、非关口节点、不存在目标、自身/未知退回目标均拒绝且不改变状态；默认 `rejectTo` 退回 builder 后，builder/tester/reviewer/reporter/approval 在拒绝快照中全部 `pending`，architect 保持成功。
- 返工后 builder 及下游/关口为 attempt 2、architect 仍为 1；`reworkFeedback` 保留意见。第二次通过后旧 attempt 产物 active=false、新 attempt 产物 active，最终报告反映第 2 次尝试、返工意见、审批记录且不链接旧 builder 产物。
- 指向不存在可执行文件的 Codex 节点自动尝试到 `maxAttempts=2` 后节点/运行 failed，history 两次且状态 `retrying/failed`，错误含配置路径；手动 run retry 执行 attempt 3，attempt/history 继续增长。
- 禁用 provider 返回可解释“已禁用”错误；未知 provider 在工作流校验时拒绝，`resolveProviderForNode` 亦区分 `PROVIDER_DISABLED`/`UNKNOWN_PROVIDER`。
- 运行中取消后节点/运行 cancelled；重试使被中断 builder 进入 attempt 2 并成功；此前 pending 的 reporter 首次执行 attempt 为 1。
- 运行中暂停：在途 architect 收尾为 succeeded，run 保持 paused，builder 不被调度（等待后仍 pending、attempt 0）；resume 后到达 gate。
- quick 模板在最后一个自动节点 reporter 正在运行时 pause：reporter 收尾为 succeeded 后 run 仍保持 paused，`finalReport`/`endedAt`/报告产物均不存在；等待 100ms 仍不变；resume 后才 succeeded 并生成可读最终报告。
- `waiting_approval` 属活跃运行，`deleteRun` 返回 `RUN_ACTIVE`/409；取消后全部节点终态，approve/reject 被 `RUN_ENDED`/409 拒绝；删除后 `getRun` 404，run JSON 与 artifacts 目录均删除。
- 人工关口等待审核时，同一上游的并行 slow-branch 仍在 running：`rejectGate` 以 `NODES_RUNNING`/409 拒绝并报告 `slow-branch`；随后读取 run，状态仍 running，foundation 仍 succeeded、gate 仍 waiting_approval/pending、三者 attempt/history 均未重写，`gateHistory=[]`、`reworkFeedback={}`。
- Windows 下带双引号的 `node -e "console.log('script-ok')"` 脚本成功，stdout 与 stdout 产物均含 `script-ok`；无 gate 的纯脚本/自动工作流生成最终报告。helper 脚本正常路径与取消路径均真实启动子进程。
- 挂起 `node hang.cjs` 被 cancel 后，3 秒内进程树关闭、`controllers` 清空、运行 cancelled；实测约 0.45s。
- 新回归用挂起 `hang-cancel.cjs` 在 `await control('cancel')` 返回瞬间检查 `engine.controllers.size===0`，随后无需轮询即可 `deleteRun` 成功、getRun 404、artifacts 目录不存在；取消 elapsed 小于 3s，直接覆盖旧进程与 delete/retry 的竞争窗口。
- 运行中 dispose 模拟卸载：运行中节点回 pending/interrupted、history 标 interrupted、run paused，写回 `run/recovered`。新引擎同 dataDir 加载后保持 paused 与 interrupted，resume 后从 builder attempt 2 继续到 gate。
- 在 `waiting_approval` 再次重启后仍停在该状态、gate 仍 pending；之后仍可审批成功并生成报告。
- 产物读取：未知 ID `ARTIFACT_NOT_FOUND`/404；删文件后 `ARTIFACT_MISSING`/404；超过 4 MiB `ARTIFACT_TOO_LARGE`/413 且含路径/大小信息；`safeJoin` 拒绝 `..` 与绝对路径。
- 脚本节点在产物目录创建指向外部文件的符号链接，收集阶段以“逃出产物目录”失败且不登记契约产物（本机符号链接创建成功，非跳过分支）。
- 32 KiB 以上 stdout 在 run 状态中截断并保留截断标记；明显 `sk-...` 凭据在 run JSON 与 stdout 产物中均被 `[REDACTED_KEY]` 替换；完整执行日志仍保留在 stdout 产物（脱敏后）。
- 导出的 `redactSecrets` 直接验证：`github_pat_`、`xoxb-`、`AIza...`、JWT、多行 PEM 私钥、Authorization Basic、带引号 `password` 分别被对应标记替换，原明文不存在，前后普通日志保留，普通中文/emoji 日志原样不变。
- 真实临时 git 仓库由脚本节点修改已跟踪文件（写入上述多类假凭据）并新增未跟踪文件；成功运行后 active 的 `git-status.txt` 与 `git-diff.patch` 可读，status 列出两类变更，diff 含变更内容及全部脱敏标记且不含任一假凭据明文。
- 设置保存后新实例读回一致；并发/重试/超时/mockDelay 越界、非整数、相对工作目录、禁用默认 provider、非布尔脚本开关、未知权限模式均以 `INVALID_SETTINGS` 拒绝且不改变当前设置。
- DSH 的 `providerPermissionOptions.dsh` 不含 `read-only`，保留 `workspace-write`/`danger-full-access`；`providers.dsh.permission='read-only'` 被 `INVALID_SETTINGS` 拒绝且已存值不变，两个受支持值均可保存、跨实例持久化；codex 的 `read-only` 仍有效。

### Adapters / 进程

- Claude：result 优先于 assistant；错误 result 失败；缺 result 不成功；空/噪声输出失败；中文与 emoji 保留。
- Codex：`turn.completed + agent_message` 成功，`command_execution` 的工具输出不混入正文；`turn.failed` 失败；缺终止事件、空/噪声失败。
- OpenCode：`text + step_finish(reason=stop)` 成功；error 事件失败；`reason=tool-calls` 不算终态；空/噪声失败。
- DSH：`final(reason.kind=completed)` 成功；`failed` final 失败；只有 text 没有 final 失败；空/噪声失败。
- 真实机器上 `detectAll(...,{force:true})` 对 Claude Code、Codex、OpenCode 均 installed/available 且 version 非空（缺失环境时子测试明确 skip）。
- 真实机器上三者都解析到原生入口（非 `.cmd`）：Claude `claude.exe`、Codex `node.exe + codex.js`、OpenCode `opencode.exe`；缺失时 skip。
- Windows 显式 `.cmd` 返回 `wrapper=true`；经 `runAgentProvider` 传含 `&`/重定向的 OpenCode prompt 时以 `UNSAFE_WRAPPER` 拒绝，未生成 sentinel 文件。
- 假 Codex `.cjs` 作为原生入口真实启动：正常 JSON 成功并返回中文/emoji；退出 0 的空输出和噪声输出均映射为 `PROTOCOL_ERROR`。
- `runProcess` 分别收集 stdout/stderr；非零退出码保留输出；UTF-8 中文/emoji stdin 原样回显；abort 挂起直接子进程在 3 秒内 settle，`aborted=true`。

### Bridge / Tool

- `isSameOriginLoopback`：127.0.0.1、localhost、`[::1]` 同源真；跨源、端口不同、`Origin:null`、`cross-site`、非 loopback Host、伪造 localhost 后缀 Host、无 Host、非 loopback remote、缺 remote 均假。
- 真实 `http.createServer` + `fetch`：缺 `x-loopforge` → 403 `MISSING_CLIENT_HEADER`；跨站 Origin 或 `sec-fetch-site:cross-site` → 403 `FORBIDDEN_ORIGIN`；错误 Content-Type → 415；未知 action → 400；坏 JSON → 400 `INVALID_JSON`；合法 state → 200。
- 经 RPC：generatePlan → startRun → 轮询 `waiting_approval` → 跨站 reject/approve 不改变 gate → 空/空白/数字/超长 comment 被拒绝且 gate 仍 pending → 合法 approveGate → 轮询 succeeded → readArtifact 返回最终报告文本。
- 工具 action enum 不含 approve/reject/approveGate/rejectGate，control op 只有 pause/resume/cancel/retry；描述含 “cannot approve”/“NEVER auto-approve”。
- `plan_from_conversation` 从会话事件只取真实需求、忽略 runtime/approval/assistant；支持仅含委派 `agent-message` 的子 Agent 会话，剥离 “Agent … sent a message:” 前缀；`start:false` 只存 plan。
- 工具伪造 approve/approveGate/reject/rejectGate 均 `BAD_REQUEST`，control approve 为 `INVALID_OPERATION`，gate 始终 pending；只有 UI 侧引擎方法审批后成功。
- 工具 `status`（含无 runId）、`list`、`artifacts`、`read_artifact` 均工作，读最终报告返回文本与绝对路径。

## 开发过程中发现并已修复的生产问题

以下均由测试通过真实引擎/进程复现，已由实现方在会话中修复，当前回归通过；测试侧未放宽断言。

### 1. Windows 脚本节点内联带引号命令丢失 stdout

- 复现：`allowScriptNodes=true` + custom script 节点 `command: 'node -e "console.log(\'script-ok\')"'`；修复前运行 succeeded，但 `node.output === '脚本执行完成（无标准输出）'`，stdout artifact 无 `script-ok`。
- 根因：`runScriptNode` 向 `runProcess` 传 `cmd.exe /d /s /c <带引号 command>` 时未用 Windows verbatim 参数，Node spawn 再次转义导致实际 node 脚本为空/丢输出。
- 修复：仅 Windows 调用 `runProcess` 时传 `windowsVerbatimArguments: true`。
- 回归：`an inline quoted node -e script produces stdout and a stdout artifact` 断言 run 成功、`node.output` 含 `script-ok`、stdout artifact 文本含 `script-ok`。

### 2. 取消挂起脚本后进程树残留、`runProcess` 永不 settle

- 复现：脚本节点命令 `node hang.cjs`（`setInterval(()=>{},1000)`）；start → 等 running → cancel。修复前 3 秒后 `engine.controllers.size` 仍为 1，遗留 `node.exe` 孤儿并占用 stdout 管道，测试清理临时目录报 `EBUSY`。直接调用 `runProcess`（cmd + `/d /s /c` + 80ms 后 abort）同样 3 秒不返回。
- 根因：旧 `killOwnedTree` 先发 `cmd /c taskkill /PID <root> /T /F`，随即 `child.kill()` 杀根 cmd；taskkill 遍历前根已死，孙 node 成孤儿且 `close` 不触发。
- 修复：直接启动 `System32\taskkill.exe /PID <pid> /T /F`，taskkill 成功时等 close（仅带根进程兜底与 emergency 定时器）；taskkill 失败才兜底杀根。
- 回归：`cancelling a hanging script terminates the owned process tree within three seconds` 要求 cancel 后 3 秒内 controllers 清空且运行 cancelled；最终运行 ~0.45s，全套结束无残留 node/cmd 测试进程。命中断言前失败时，测试 fixture 另有 6s 自退出安全网并在断言失败前等待清理，不降低 3s 要求。

### 3. `extractConversation` 接受无 `source.kind` 的消息

- 复现：`[{type:'user/message', data:{content:'no source'}}]` 修复前返回 turn。
- 修复：只接受显式来源。按最新设计修订，允许 `kind='user'` 或委派 `kind='agent-message'`（剥离 `Agent … sent a message:` 前缀）；runtime-context、approval、skill-catalog、time-context、tool、undefined 仍排除。
- 回归：planner 的无类型/runtime/approval/skill-catalog/time-context 排除测试、agent-message 剥离测试；bridge 的委派子 Agent 仅含 agent-message 也能 `plan_from_conversation`。

### 4. `extractConversation` 保留纯空白用户轮次

- 复现：`source.kind='user'`、`content:[{type:'text',text:'   '}]` 修复前返回 `{role:'user',text:'',at}`。
- 修复：先 `trim` 再判空。
- 回归：`extractConversation ignores whitespace-only user turns` 断言返回 `[]`。

### 5. `extractConversation` 的 `maxChars` 不限制单条最新消息

- 复现：单条 `'近'.repeat(200)`、`{maxChars:50}` 修复前返回 200 字符。
- 修复：单条超限时保留最后 `maxChars` 个字符，并按剩余预算裁剪，累计总数恒 `<= maxChars`。
- 回归：`extractConversation caps a single oversized newest turn at maxChars` 断言长度不超过 50；多轮预算测试仍断言保留最近轮次与总预算。

### 6. 首轮交付后独立 review 发现并修复的 5 组缺陷

以下问题由独立 review 验证、实现方修复；测试侧本轮只追加/更新断言，未放宽旧断言。所有新增回归在修复后的生产代码上通过。

- **I-1 运行缺少完整工作流快照，真实节点提示词丢失目标与对话约束**：修复前经 `startRun` 出来的运行未保存完整 workflow，依赖快照构造的真实 prompt 无法包含总体 goal 与 `conversationContext`（mock 输出不依赖 prompt，旧端到端测试未暴露）。回归 `startRun snapshots the complete workflow and embeds goal and conversation context in real node prompts` 在 `startRun` 返回值立即断言完整快照，并检查成功运行里 builder/reporter 实际保存的 prompt 同时含唯一 goal 标记、唯一上下文标记与两个章节标题。
- **I-2 暂停期间最后一个自动节点收尾会越过暂停直接结算**：修复前 quick 模板在 reporter running 时 pause，reporter 完成后可能把 run 置为 succeeded 并生成 finalReport。回归 `pausing while the last automatic node is in flight freezes finalization until resume` 在 reporter running 时暂停，等待其 succeeded 后断言 run 仍 paused 且无 finalReport/endedAt/report 产物，稳定 100ms 后 resume 才成功并生成含目标的报告。
- **I-3 取消提前返回与并行返工竞争**：修复前 `control('cancel')` 可能在子进程仍收尾时返回，留下 deleteRun/retry 竞争窗口；`rejectGate` 也可能在待重置集合有 running 并行节点时继续改写状态。回归 `cancelling a hanging script waits for process closure so deleteRun is immediately safe` 在 cancel Promise 返回瞬间断言 `controllers.size===0`，随即 deleteRun 成功且目录已删；回归 `rejectGate refuses to reset a gate target while a parallel descendant is still running` 在 gate waiting_approval、slow-branch running 时断言 `NODES_RUNNING`/409，并核对 attempt/history/gate 状态、gateHistory、reworkFeedback 完全未被修改。
- **I-4 DSH 暴露了不支持的 `read-only` 权限**：修复前 DSH 选项包含 `read-only`，选择后无法通过设置校验。回归 `DSH permission options exclude read-only and settings validation enforces the exposed presets` 断言公开选项不含 `read-only`，`saveSettings` 以 `INVALID_SETTINGS` 拒绝且保留原值；接受并持久化 `workspace-write`/`danger-full-access`，新实例读回一致；codex 的 `read-only` 不受影响。
- **I-5 git 状态/差异产物可能写出明文凭据**：修复前自动收集的 git status/diff 未走脱敏。回归 `redactSecrets masks common credential shapes while preserving surrounding log text` 逐类验证导出纯函数的输出；回归 `git status and diff artifacts redact secrets written by a real script node` 在真实临时 git 仓库写入多类假凭据，断言 active git 产物存在、可读且无任何明文、全部标记存在，同时 status 真正记录了已跟踪修改与未跟踪文件。

本轮新增回归未发现新的生产缺陷；未运行真实模型生成。

## 契约对齐说明

- 取消后的运行再审批：现行实现返回 `RUN_ENDED`/409（比泛化 `GATE_NOT_PENDING` 更明确）；测试按现行契约断言 approve 与 reject 均被拒绝且不改变状态。
- 被取消的 quick 运行中，reporter 尚未开始（pending、attempt=0），重试后首次执行因此是 attempt=1；只有被中断的 builder 从 attempt=1 重跑为 attempt=2。测试已按此语义断言。
- 手动 run retry 不重置累计 attempt：`maxAttempts=2` 的节点在 attempt 2 失败后，手动 retry 只再执行 attempt 3 一次，不会获得新一轮两次自动重试。当前任务只要求 attempts 继续增加，测试已锁定“继续增长”；若产品期望手动重试重新获得完整自动重试预算，这是仍需产品决策/实现的语义风险。

## 未覆盖项与环境限制

- 真实 `timeoutSec` 到期：planner/validator 最小 10 秒，为保持套件快速未真等 10 秒；已覆盖读取归属、进程取消、3 秒终止上限与挂起脚本清理。
- `autoResumeInterrupted=true` 时 Host 重启自动继续：未单独覆盖；已覆盖默认 paused 的人工 resume 以及在途节点 interrupted 恢复。
- 事件环形上限（运行事件 1500 条）未压力测试；节点 stdout 的 32 KiB 截断与凭据脱敏已覆盖。日志/错误字段各分支截断未逐一枚举。
- git 自动产物已用真实临时仓库覆盖已提交 tracked 文件修改、未跟踪文件以及 status/diff 脱敏；未覆盖 staged-only、重命名、二进制大 diff、submodule 或 Git 钩子场景。
- 真实 Claude Code / Codex / OpenCode / DSH 的模型生成、登录认证与网络调用未运行（按任务要求避免真实生成）；已做本机安装/版本探测、原生入口解析、四类 canned 进度解析、假 Codex 原生入口真实 spawn，以及 `.cmd` 参数注入边界。
- HTTP bridge 只做 node:http 真实回环服务与 fetch 协议测试；DSH 注入的 `getConnection.admit` 失败/拒绝分支未单独起服务覆盖（正常 peer 准入路径已用真实 handler 覆盖）。浏览器 UI 渲染、真实 DSH 网页安装与下载未由本套件覆盖。
- 跨平台：本报告结果仅实测 Windows；测试代码对原生入口有 Windows 条件断言、`.cmd` 包装器测试非 Windows 会显式 skip、缺失 CLI 的探测子测试会明确 skip。其他平台未执行。
