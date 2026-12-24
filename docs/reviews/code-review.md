# LoopForge 独立代码审查（安全 + 正确性）

- 审查对象：`index.js`、`src/*.js`、`package.json`；`client.js` 仅做关键字核对，未做 UI/安全审查。
- 审查方式：静态阅读 + 已安装 DSH 0.3.0-rc.5（app.asar）源码核对 + Node 探针复现 + 真实回归测试（`node --test test/*.test.js`）。只读，仅写本文件。
- 结论：未发现 Critical（无鉴权绕过、无任意路径穿越、除显式授权脚本外无命令注入）。发现 2 个**阻塞级正确性缺陷**（I-1、I-2）和 4 个 Important。`npm test` 53/53 通过，但 I-1/I-2 均未被测试覆盖。

## Critical

无。

## Important

### I-1 [阻塞] 节点 prompt 丢失总体目标与对话上下文
- 位置：`src/engine.js:270`（`workflow: { nodes: workflow.nodes }`）与 `src/planner.js:462-466`。
- 触发/后果：每个 `startRun` 的快照只留 `nodes`，`goal/title/template/conversationContext/policy` 全丢。`buildNodePrompt` 读 `workflow.goal`、`workflow.conversationContext`，于是所有真实节点 prompt 的“总体目标”为空、对话约束永远到不了 CLI。mock 用 `run.goal` 单独渲染，测试 47 直接传完整 workflow，均掩盖此问题。
- 证据：探针 `generatePlan({goal:'PROBE_GOAL_XYZ',provider:'mock'})` → `run.nodes.builder.prompt` 含“# 总体目标\n\n\n”，`includes('PROBE_GOAL_XYZ') === false`（2026-12-24 14:29 当前代码）。
- 最小修复：`startRun` 快照完整 `{title,goal,template,source,conversationContext,policy,nodes,edges}`（或把 `run.goal/conversationContext` 显式传入 `buildNodePrompt`）；补一条“经 startRun 后 prompt 含 goal/对话”的断言。

### I-2 [阻塞] 暂停不生效：paused 期间最后一个节点完成仍把 run 标记为 succeeded
- 位置：`src/engine.js:516-521`（`allSucceeded → await _finalizeRun` 在 `if (run.status === 'paused') return` 之前）。
- 触发/后果：用户在最后一个节点运行期间暂停（`_pause` 允许），节点完成后 `_refreshStatus` 仍生成 FINAL_REPORT、`run.status='succeeded'`；随后 `resume` 报 RUN_ENDED，且被暂停的运行已自动终结、可被删除。与 DESIGN“paused 不调度、保持可继续”冲突。
- 证据：探针 quick 模板、mock 300ms，在 reporter 运行时 pause → 900ms 后 `status=succeeded, finalReport=true, nodes=succeeded,succeeded`。测试 25 只在两个节点中的第一个运行时暂停，未覆盖。
- 附加：`_tick` catch（`engine.js:448-455`）只排除 TERMINAL，paused 期间 persist 等异常会把暂停的运行改判 failed。最小修复：`_refreshStatus` 把 `paused` 检查放到 `allSucceeded` 之前；catch 中保留 paused 状态并只记错误事件。

### I-3 cancel/retry、gate 退回与旧进程重叠；deleteRun 可在旧进程存活时删目录
- 位置：`src/engine.js:360-385`（`_cancel` persist 后 abort 即返回）、`387-404`（`_retryRun` 立即重置并 tick）、`748-753`（rejectGate 对 running 目标只 abort 后直接置 pending）、`554`（controllers 键仅 `runId\0nodeId`，新 attempt 覆盖旧 controller）、`652`（旧 finally 仅在键仍指向自己时删除）、`1000`（deleteRun 只看 run.status 终态）。
- 触发/后果：`await control('cancel')` 返回时子进程树通常尚未退出（`runProcess` 只在 stdout/stderr `close` 后 settle，`killOwnedTree` 为异步）；立即 `retry` 后 attempt 2 在同一 workspace 启动，旧进程仍可能在写文件；旧 controller 已不可被跟踪/再取消。`deleteRun` 更可立刻 `rm -rf artifacts/<runId>`。rejectGate 对正在运行的下游节点同理，`_tick` 紧随其后重排。文件状态由 `_isLive` 保护不会被旧 Promise 写坏，但**进程与产物目录并不互斥**。
- 证据：探针（allowScriptNodes、脚本节点 `node hang.cjs`）在 `await engine.control(runId,'cancel')` 之后立刻检查 `controllers.size === 1`（旧 controller 仍在）；随后 retry，新 attempt 运行时映射中只剩新 controller（旧键被覆盖）。
- 最小修复：controller 按 attempt 保存；`_cancel`/rejectGate 对受影响的 running 节点等待其 controller settle（带上限，超时也须拒绝 retry/delete）；或引入 `cancelling` 状态，旧进程未确认退出前禁止 `_retryRun`、deleteRun、同节点重入。

### I-4 DSH 权限选项 `read-only` 在默认安装下无效
- 位置：`src/settings.js:14-19`（dsh 提供 `read-only/workspace-write/danger-full-access`）、`src/adapters/index.js:285`（原样传 `--permission-mode`）。
- 触发/后果：已安装 DSH `dsh-permission-presets/src/index.ts:201-214` 默认预设表只有 `workspace-write` 与 `danger-full-access`；`read-only` 只是 sandbox mode。dsh-headless 用 `permissions.resolve(permissionMode)`，未知 preset 直接抛错 → 用户选了看似更安全的 `read-only` 后所有 DSH 节点启动即失败。默认值 `workspace-write` 可用。
- 最小修复：从 DSH 选项移除 `read-only`（或启动前探测部署实际预设）；用真实 `dsh --profile headless --json ...` 跑一遍确认 preset 与 `-` 参数行为。

### I-5 git 产物未脱敏，且脱敏正则漏掉常见凭据格式
- 位置：`src/engine.js:881-885`（`git-diff.patch` 原样写入）、`855-879`（git-status 原样）、`1137-1144`（`redactSecrets`）。节点 output/stderr/脚本 stdout 产物走脱敏，git 产物与 contract 产物不走。
- 触发/后果：(a) workspace 的 tracked 文件或未忽略配置文件含密钥时，`git diff --binary HEAD` 与 git-status 会把密钥写进持久化产物，并经 `read_artifact`/UI 暴露；与其余输出“已脱敏”的承诺不一致。(b) 正则漏掉 `github_pat_…`、`xox*`、`AIza…`、JWT `eyJ…`、PEM 私钥块、`Authorization: Basic …`、AWS secret（无 AKIA 前缀）、带引号值（`password: "…"` 因 `[^\s"']` 在引号处不匹配）；同时会误伤 `token: 12345678` 这类普通文本。
- 最小修复：git-status/diff 同样过 `redactSecrets`（或对 diff 中 `+` 行加 secret 检测并在产物上标注“未脱敏”）；补齐上述模式并对带引号值做分组替换；为每种模式加单测。contract 产物是否脱敏需在文档中明示。

## Minor

- M-1 持久化失败可让节点永久 running：`_executeNode` 由 `void` 启动（`engine.js:510`），`:585/:615/:649` 的 `_persistRun` 拒绝会成为未处理 rejection；若发生在成功分支的 `_isLive` 之前，catch 里 `_isLive` 已为 false（status 已改 succeeded）而直接 return，只剩 finally 重排 tick，而 `_tick` 末尾 persist 若继续失败则只写内存。修复：节点内 persist 用 try/catch 标记错误并重试/报 failed，避免裸 `void`。
- M-2 `plan_from_workflow` 不传 ctx：`src/tool.js:58` 调用 `planFromWorkflow(args, exec, engine)`，`:147-158` 给 `resolveWorkspace` 传 `null`，跳过 `workingDirectory.get(session)`（`:172-173`），只能靠 `session.header.cwd`/默认 workspace。修复：把 `ctx` 传入。
- M-3 `isSameOriginLoopback`（`src/bridge.js:134-159`）要求 socket 为回环地址，且 Host 必须是 `localhost/127.0.0.1/::1`。局域网/受信远程主机访问 DSH Web UI 时 LoopForge 全部 403。属已知本地插件取舍，但应在 README 明示；若需远程 UI，改为依赖 DSH 准入 + 可配置允许的 Host/Origin。
- M-4 对话提取只取用户轮次（`src/planner.js:15-47`），助手在对话中确认的架构/取舍不会进入 `conversationContext`，生成的任务可能丢失已达成约束。至少把近期助手结论性消息以较低配额附上，并在 UI 暴露“使用了哪些轮次”。
- M-5 `_openGate` 对同一轮所有就绪 gate 同时置 `waiting_approval`，允许并行多个待审 gate；RPC 可分别审批。行为自洽但无“同一运行只允许一个待审 gate”的约束，也未测试多 gate 并发审批。若产品要求串行审核，需要显式限制。

## Verified（实测/源码核对过）

- 路径与 ID 安全：`planner.js:5-6` 正则约束 node/artifact ID；契约路径拒绝绝对路径、盘符、`..`、反斜杠并归一化；runId/planId 仅作 Map 键，落盘文件名来自 `idFactory`；`readArtifact`（`engine.js:965-998`）对根与目标均 realpath 并 `isInside`；产物收集用 `lstat` 拒绝 symlink（测试 30/31）。
- RPC 认证链：`bridge.js:99-132` 先用 `connection.admit(req)`（与 rc.5 `connection` 服务的同步 `{peer}|{rejection}` 形态一致），再要求 POST、`content-type: application/json`、`x-loopforge: 1`、Host/Origin/sec-fetch-site 同源且回环；无 CORS 头，OPTIONS 不会被放行；body 512KiB 上限（`:161-196`）；测试 13/14 通过。无 Origin 的非浏览器请求被允许，但必须已通过 DSH 准入且为回环——可接受，建议在注释中写明威胁模型。
- 人工关口只在 RPC：模型工具 ACTIONS（`tool.js:7`）无 approve/reject/saveSettings；`engine.control`（`engine.js:326-335`）只有 pause/resume/cancel/retry；`approveGate/rejectGate`（`:681-771`）校验非终态、节点 `waiting_approval`、`gate.status==='pending'`、退回目标为非人工祖先。两个并发 approve 中第二个会因节点状态已在 `await _persistRun` 之前同步改写而得到 GATE_NOT_PENDING。测试 14/15 验证。
- 非脚本 provider 无命令注入：`spawn(shell:false)`；`.cmd/.bat` 包装器只允许 `[A-Za-z0-9_./:=@+-]` 参数（`adapters/index.js:291-295`；因此含空格/中文的 codex `-C` 或 opencode prompt 会得到 UNSAFE_WRAPPER 而不是注入）；`process.js:165` 的 `quoteCmdArg` 仅纵深防御。脚本节点需全局 `allowScriptNodes` 且 workflow `policy.allowScripts===true`（`engine.js:563`、`planner.js:387`），内置模板恒 false；`plan_from_workflow` 工具在管理员开启全局开关后可跑脚本，属显式授权路径。
- 平台契约：已安装 rc.5 `WebRoute` 为 `{kind,path,handler,auth?}`，`auth` 默认 `required`；`register` 返回 disposer。`index.js:36-50` 用法正确，没有重复 auth（内部 `connection.admit` 是插件自身额外的回环校验，不是与默认准入重复）。`tools.register` 接受原生 ToolDefinition 与 JSON Schema 子集（additionalProperties/description/enum/integer/boolean），`output.render(args,value)`、`isConcurrencySafe` 均被支持（测试/源码核对）。
- DSH 流协议：已安装 `dsh-headless/src/json-stream.ts:275-327` 输出 `text/thinking/status/tool_call/tool_result/session/{type:'final',sessionId,reason,text}`，`reason.kind==='completed'` 为成功；`adapters/index.js:429-464` 的终止帧与错误判定与该源码一致。其余三家解析器仅由合成事件测试（Claude 优先 result 文本、Codex 认 `turn.completed/turn.failed`、OpenCode 认 `step_finish` 非 `tool-calls` 原因）。
- 状态机其余部分：`_ticking/_tickAgain` 防止重入且每次完成/审批/退回/重试后必再 tick；`_openGate/_startNode` 同步改状态后再 `void _executeNode`，同一轮不会重复启动节点；`_isLive(run,nodeId,attempt)` 阻断过期 Promise 写 succeeded/failed/retry；approve/reject/pause/resume/cancel/retry/startRun 均在返回前 `await _persistRun`；回收（测试 29）把 running 节点改 pending、运行改 paused、保留 waiting_approval；手动 retry 沿用 attempt 递增并重置 failed/cancelled 节点。
- 回归测试：`node --test test/*.test.js` → tests 53 / pass 53 / fail 0（含真实进程：假 Codex 可执行文件、挂起脚本取消、stdin 中文、RPC 伪造请求、审批/退回/恢复/产物逃逸）。

## 未验证风险与需求缺口

- U-1（高）真实 CLI 端到端未做：四个 provider 的真实 stdout 帧、权限拒绝时的退出码、大 prompt 的 stdin 行为、DSH `-` 读 stdin 与 `--profile headless`、Claude `auto/manual` 权限选项（仅据 cli-matrix 的 help 事实）都未跑过；目前只有 mock、假 Codex 和 `--version` 探测。OpenCode 无 stdin 契约，prompt>16000 字符直接 `PROMPT_TOO_LONG`（`adapters/index.js:280-282`），长对话无法跑 OpenCode，需要文档说明或截断策略。
- U-2（高）对话提取的真实 DSH 事件形状未在桌面会话中实测：`tool.js:106,272-284` 已改用 `session.readEvents()/snapshotEvents()/session.events()` 回退并按 `user/message`+`source.kind` 抽取；仅 fixture 测试，需在真实 GUI 会话验证 `readEvents()` 返回形态、分页、`session.header.cwd` 存在性。
- U-3（高）`client.js`（约 216KB，并行编写）未审：仅确认含 `approveGate/rejectGate/x-loopforge` 且无 `innerHTML/dangerouslySetInnerHTML`；浏览器端审批、产物下载、错误展示与 XSS 未验证。
- U-4（中）DSH 宿主内加载未实测：`ctx.inject` 回调/`ctx.effect` cleanup 在真实 apply/dispose 下的行为、`ctx.effect(() => () => engine.dispose())` 返回 Promise 是否被等待、`connectionContext.get('connection')` 是否总能取到服务（取不到则所有 RPC 503）均只在源码层推演。
- U-5（中）`connection.admit` 的 `{peer}|{rejection}` 是 rc.5 源码级事实，非公开契约；升级 DSH 后形态变化会让 RPC 全 503。`engines.dsh` 仅 `^0.3.0-rc.5`，建议加启动自检并在 UI 显示诊断。
- U-6（中）权限默认值偏宽：Claude 默认 `acceptEdits`、Codex/DSH `workspace-write`、OpenCode `safe`（未加 `--auto`）；`includeApproval:false` 与无 gate 的自定义 workflow 允许全自动运行、无人工把关。这是工具/调用方（含模型）可选择的显式开关，非提权绕过，但产品需确认“人工审核”是否应默认强制至少一个 gate。
- U-7（低）审批人身份仅为 `decidedBy:'user'` 字面量，没有真实操作者标识/审计（`approveGate` `engine.js:696`）；多用户共用一个 DSH 实例时无法区分谁批的。

## 可复核证据附录

以下均于 2026-12-24 14:29–14:31 在 `D:\code\github\loopautogo` 当前工作树执行，Node 用安装版 DSH 自带运行时（`ELECTRON_RUN_AS_NODE=1`）。

- 回归：`node --test --test-reporter=tap test/*.test.js` → `# tests 53 / # pass 53 / # fail 0`。测试名覆盖：解析器 1-4、Windows/原生探测 5-9、进程与 abort 10-12、同源 13、RPC 与审批权威 14-15、标准模板 gate 16、并行 17-20、退回返工与旧产物归档 21、自动/手动重试 22-24、暂停/恢复/删除保护 25、脚本节点 26-28、dispose 恢复 29、产物越界 30-31、设置持久化 32、对话提取 33-38、计划/图校验/脚本授权/prompt 构造 39-47。
- I-1 探针（临时目录建 `OrchestratorEngine({mockDelayMs:300})` → `generatePlan({goal:'PROBE_GOAL_XYZ',template:'quick',provider:'mock',includeApproval:false})` → `startRun` → 等 `succeeded`）：`nodes.builder.prompt.slice(0,140)` 为“你是 LoopForge … # 总体目标\n\n\n# 当前节点…”，`includes('PROBE_GOAL_XYZ') === false`；同一 run 的 `run.goal === 'PROBE_GOAL_XYZ'`。与 `engine.js:270`、`planner.js:462` 对应。
- I-2 探针（同上 engine，quick 模板，两节点各 300ms；builder 开始约 50ms 后不操作，420ms 时 reporter 已在跑）→ `control('pause')` → 等 900ms：`run.status === 'succeeded'`、`Boolean(run.finalReport) === true`、节点状态 `succeeded,succeeded`。对应 `engine.js:516-521`。
- I-3 探针（`allowScriptNodes:true`、`mockDelayMs:300`、workflow `policy.allowScripts:true`，脚本节点 `node hang.cjs`，gate 后无依赖节点）：`await engine.control(runId,'cancel')` 返回后立刻 `engine.controllers.size === 1`；紧接着 `await engine.control(runId,'retry')` 并等待至 attempt 2 进入 running 时，映射中只有新 controller。说明 cancel 返回早于 `runProcess` settle，且旧 controller 失去可取消性。
- 平台源码核对路径（均在 `…\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\` 下）：`dsh-host-webserver/src/index.ts:117-125,520-527,631-643,780`（WebRoute/authPolicy required/authorize 流程）；`dsh-host-authentication-token/src/index.ts:77-86`（`ctx.connection.authentication.register` 与 `peers.admit/authenticateApi`）；`dsh-headless/src/json-stream.ts:262-327`（JSON 事件与 final 帧）、`dsh-headless/src/index.ts:375,424-428`（`permissions.set`、`permissions.resolve`、按 `reason.kind==='completed'` 决定退出码）；`dsh-permission-presets/src/index.ts:201-216`（默认 preset 仅两个）；`dsh-tools` 的 raw ToolDefinition 与 JSON Schema 子集（type/oneOf/properties/required/additionalProperties/items/enum/const/description/title/default/examples，`output.render(args,value)`，`isConcurrencySafe`）；`dsh-connection/src` 的 `admit(request)` 同步返回 `{peer}` 或 `{rejection}`、`connection` 为服务 id。

## 审查局限

- 未启动或改动真实 DSH 宿主去安装/启用本插件，未调用任何真实 `claude`/`codex`/`opencode`/`dsh` 推理（仅 `--version` 探测由测试与既有研究完成）；因此 U-1/U-2/U-4 是“代码与 rc.5 源码一致”，不是“运行已验证”。
- `client.js`、`locale/`、`scripts/` 和 `test/` 只作为辅助证据，未逐行审查；并发其他 agent 可能继续改动 `src/`，本报告以 14:31 工作树为准，复跑探针与测试即可确认是否仍适用。

## 建议交付门槛

1. 必须修：I-1（prompt 丢目标/上下文）、I-2（暂停仍自动成功），并补相应回归测试；修完重跑 53 项全部测试与上述两条探针。
2. 强烈建议同批修：I-3（取消/退回后旧进程未确认退出即可重试/删除）、I-4（DSH read-only 误导）、I-5（git 产物与脱敏正则）。
3. 上线前至少做一次真实桌面环境 E2E：安装/启用插件 → 在真实会话中生成计划 → 至少一个真实 CLI 节点跑通 → gate 通过/退回各一次 → 下载产物；OpenCode 长 prompt 与 DSH 权限 preset 单独验证。I-1/I-2 修复前不建议对外宣称“多 Agent CLI 编排可用”。
