# LoopForge 核心编排源码规格（面向 DSH 轻量原生插件重建）

> 范围：只读分析 `D:\code\github\Tencent\LoopForge`（Go，模块名 `agentflow`）的源码与文档，产出可独立建模的规格。
> 引用格式：`internal/.../file.go:行号` 均相对 LoopForge 仓库根；**源码**=已读到的实现，**推断**=由实现归纳、未逐条运行验证，**建议**=给 DSH 插件（Node ESM）的移植方案，不是 LoopForge 现状。
> 关键结论：LoopForge 的 LOOP 是**持久化 Run 快照 + 单调度循环 + 每节点 goroutine** 的 DAG 执行器；“回退/返工”不是图上的环，而是**重置节点及其下游状态并带反馈重跑**；“gate”一词在源码里至少指四样不同的东西（见 §3）。

## 1. 运行模型：状态机与调度

### 1.1 数据模型（源码）

- `domain/run.go:10-56` `Run`：`WorkflowSnapshot`（冻结图）、`Nodes map[string]*NodeRun`、`Status`、`PauseRequested`、`CancelRequested`、`Generation`、`OwnerInstanceID/LeaseUntil`、`Artifacts`、`HumanContext`、`Revision`。
- `domain/run.go:162-200` `NodeRun`：`Status/Attempt/ReworkCount`、`Output/Error/Activity/Feedback`、`SessionID/ResumeSessionID`、`GateResult/RouteDecision`、`ChildRunID`、`Usage`、时间戳。
- `domain/workflow.go:39-90` `WorkflowNode`：`Type`、`AgentID/ExecutorID`、`Script/ScriptLanguage`、`ArtifactOutputs`、`JoinRule/DefaultTarget/RejectTo/OnFailure/RetryStrategy/MaxAttempts/MaxReworks/CarryOver` 等。
- `domain/workflow.go:131-146` 边 `WorkflowEdge{Source,Target,When,Condition}`；条件只有 `route|artifact` 两种声明式类型，**没有表达式语言**。

### 1.2 状态集合（源码路径，非枚举定义）

| 对象 | 实际值 | 证据 |
| --- | --- | --- |
| Run | `queued`（准入前）、`running`、`waiting`、`succeeded`、`failed`、`cancelled` | `node_execute.go:54,144-149,242`；`docs/api/orchestration.md:82` |
| NodeRun | `pending`、`running`、`waiting_approval`、`pending_input`、`succeeded`、`failed`、`cancelled`、`skipped` | `domain/run.go:108`；`node_execute.go:175,203,358`；`run_ops.go:390` |

**文档与代码差异**：API 文档把 Run 状态写成 `running|waiting|succeeded|failed|cancelled`（`docs/api/orchestration.md:82`），漏了 `queued`；源码中“暂停”不是独立 Run 状态，而是 `PauseRequested` 标志，调度循环停止分支后把活动节点转成 `waiting_approval`（`node_execute.go:152-155`；`node_outcome.go:349-361`）。README:46 说引擎“按顺序执行”节点，但 `node_execute.go:102-104` 明确写着分支就绪即并行、不等待最慢成员，实际是 DAG 并行（§2.4）。

### 1.3 调度循环（源码）

`node_execute.go:52-357` `execute(ctx, runID)` 是核心：

```text
claim/确认 ownsRun -> 起 lease 心跳 goroutine（续租失败或 runControlRequested 即 cancel）
loop:
  重读 RunProgress；终态/非归属/已取消/已暂停则退出或收敛
  reconcileNodeExecutions；missingRouteDecision -> 把缺路由决策的源节点判 failed
  propagateSkipped（同一状态锁内推导 skip）；continue
  ready = readyNodes(wf, run) 中不在 inflight 的节点
  若 ready 为空且有 inflight：等 wake/ctx/500ms，不结算（防止在分支运行中写终态）
  若 ready 为空且无 inflight：
     allSucceeded -> 可选 integration 合入 -> succeeded
     allRoutingFinished -> failed（所有汇合点被跳过）
     hasWaiting -> 停在 waiting（含等待人工/重试决策的节点）
  对每个 ready 节点起 goroutine executeNode；inflight 记录，完成后自删并 wake
```

- **每个就绪节点一个 goroutine，无显式每 Run 并行上限**（`node_execute.go:102-110,211-217`）；全局并发/机器配额在 Run 准入与 runner claim 层（本段未展开）。节点共享同一 Run 工作区，因此并行写文件没有自动隔离。
- 节点 goroutine 异常退出由 `reconcileNodeExecutions` 与 500ms 轮询兜底；终态/暂停前 `stopNodes` 取消并有限等待 `nodesWG`，避免“已结算但分支仍在跑”（`node_execute.go:111-118`）。
- **推断**：进程崩溃后靠持久化 Run + lease 归属恢复；单机 DSH 插件应改为“单写者 + 持久化 checkpoint”，不必照搬 owner/lease。

### 1.4 节点一次执行的真实顺序（源码）

`node_execute.go:490` `executeNode`（约 490-1640 行）的骨架：

1. 入口先 `Attempt++`（恢复续跑不重复加），清 `GateResult/RouteDecision`；对 `pending` 才算首次进入。
2. `Type=="approval"`：**不执行命令**，直接写 `waiting_approval`（基线对齐场景自动通过），等人工（`node_execute.go:603-629`）。
3. Agent 节点：按 `MaxIterations` 循环调用 CLI；若需要提交结果，prompt 追加“调用 submit_gate_result”的指令，并把本次结果路径传给进程（`node_execute.go:1126-1132`）。
4. 读取 Agent 提交的 `GateResult`；缺失时若可续会话，仅允许**补交一次**（`gateMissingRetryMarker`，`node_execute.go:1281-1328`）。
5. `applyGateResult`（`engine/gate_submit.go:90-109`）：`pass` 继续；`rework` 若配置了 `RejectTo` 则按 reject 回退，否则降级为 fail；`fail` 失败；`human` 转人工。
6. 成功路径顺序固定：**采集产物 → 产物契约校验 → 命令/MR 验证 gate → 必需的人工验证 gate → 路由**（`node_execute.go:1568-1626`）。任一步失败走节点失败策略。
7. 路由计算并落 `RouteDecision`；若节点仍有必需 manual gate，则 `waiting_approval`，否则 `succeeded`。

失败映射：CLI 达到 max turns → `ErrMaxTurns` → `waiting_approval` + `RecoveryState=retry_decision`（等人决定重试，不直接失败）；`failedAction=="human"` 或循环耗尽策略为 human → `waiting_approval`；其余 → `nodeFailed`（`internal/runtime/runner.go:184-197`；`node_execute.go` 失败分支）。**推断**：这使“agent 自评失败但需要人决定”和“硬失败”是两条不同状态路径。

### 1.5 人工动作 → 状态迁移（源码 `engine/run_ops.go`）

| 操作 | 允许的前置 | 结果/约束 | 行号 |
| --- | --- | --- | --- |
| Approve | 节点 `waiting_approval`；若为 `retry_decision`/恢复决策则拒绝批准 | 置 `succeeded`、追加 `decision.md` 产物、`gate.approved`、Run 回 `running`；带 `route` 时此刻才落路由 | 154-227 |
| Pass | 仅失败/暂停的 `script|command` 节点；Agent 不可 | 不重跑，视作通过继续下游 | 234-324 |
| Reject | 人工拒绝并指定 `targetId`（默认 `RejectTo`） | `target.ReworkCount++`、清目标及下游状态、写 `Feedback`、取消旧子 Run；受 `MaxReworks` 限制，且 target 不能是请求节点的下游 | 326-422 |
| Retry | `failed/cancelled/waiting`，或对 `succeeded` 的显式重放；显式节点要求上游已成功 | 重置下游、复活被取消的并行分支；保留会话；`MaxAttempts<=Attempt` 时抬高到 `Attempt+1` | 430-708 |
| DeclineRetry | `waiting_approval` 的引擎建议重试 | 转 `failed`、Run `failed` | 1167-1201 |
| Pause | 活动 Run | 只置 `PauseRequested`，不清工作区 | 116-152 |
| ResumePaused | `PauseRequested` 且为暂停态；普通人工 gate 仅清暂停标志，不等于批准 | 恢复时把 `ResumeSessionID=SessionID`、把人工补充追加进 Feedback | 735-925 |
| Cancel | 任意非终态 | 递归取消子 Run，等待中的同步终止 | 52-111 |
| RefreshRunSOP | 尚无路由决策/待决 GateResult | 才允许替换图快照 | 930-1052 |

- 状态写回带 `Revision` 乐观并发守卫（`persistControlDecision`，`run_ops.go:15`）；部分 API 支持 `expected:{status,attempt,reworkCount}`，防恢复工作区期间状态已变导致过期重跑（`docs/api/orchestration.md:254`）。
- **回退不是图上的环**：`Reject`/`Retry` 通过“重置目标 + 其后代”并写 `Feedback` 让目标重新执行（`run_ops.go:326-422,430-708`）；`MaxReworks`/`MaxAttempts` 是硬上限。旧的已执行分支产物会标 `Stale`、不进入下游输入，但**共享工作区里已写的文件不会被回滚**（`docs/sop-conditional-routing.md:40-44`）。

## 2. 图、路由与并行

### 2.1 图校验与条件

- `WorkflowNode.Type` 注释与校验：`agent, script, approval, sop`，另有历史 `command`（`domain/workflow.go:56,101-106`）。README 把 “Preview build” 与节点类型并列（README:161-167），但结构体没有 preview 类型；源码只在运行后/preview 包中出现 `preview.*` 遥测（`node_execute.go:1708`）。**推断**：预览是运行后的交付能力/脚本节点用法，不是独立节点类型。
- 条件：`route`（匹配 `Values` 标签）或 `artifact`（声明过的产物名 + JSON Pointer + `Equals` 标量）（`domain/workflow.go:139-146`；`workflow_routing.go:213-262`）。JSON 产物解析失败 → 节点失败；字段缺失/不匹配 → 不选中。
- 每个 route 标签只能出现在源节点的一条出边上；未匹配且无默认分支 → 节点失败并报告可用/已提交标签（`docs/sop-conditional-routing.md:10-32`；`workflow_routing.go:277-279`）。校验入口 `ValidateWorkflowRouting` / `WorkflowRoutingWarnings`（`workflow_routing.go:387-560`）。

### 2.2 路由决策落盘

```go
// domain/run.go:246-249
type RouteDecision struct {
    Values RouteValues `json:"values,omitempty"`
    SelectedEdges map[string]bool `json:"selectedEdges"` // 边 key 含版本；旧数据用快照下标
    EdgeKeyVersion int `json:"edgeKeyVersion,omitempty"`
}
```

`decideRoute` 先遍历所有条件边写入 `SelectedEdges`（未选中也写 false），全不中再选 `DefaultTarget` 对应的边（`workflow_routing.go:213-281`）；`routeEdgeKey/routeEdgeSelected` 负责兼容旧下标（`workflow_routing.go:142-157`）。无条件边不写入决策，按正常边继续（`docs/sop-conditional-routing.md:26-29`）。决策以 `route.decided` 遥测记录。**建议**：DSH 里用 `Map<edgeId,boolean>` 并持久化，不要只存选中节点集合。

### 2.3 汇合（join）与跳过传播

`nodeReadiness`（`workflow_routing.go:319-378`）：

- 入边源节点尚未终态 → 未就绪。
- 源节点 `succeeded` 但该边有条件/是默认边且未被 `RouteDecision` 选中 → 计为 skipped；`skipped` 上游也计 skipped。
- 无入边 → 就绪；`JoinRule=="none_failed_min_one_success"` 且有任一选中成功入边 → 就绪。
- 否则只要有 skipped 就 `skip=true`；`all_success`（默认）即“任一上游 skipped 则本节点 skipped”。`propagateSkipped` 递归传播（`workflow_routing.go:610`）。
- `validateJoinRule` 只接受空、`all_success`、`none_failed_min_one_success`（`workflow_routing.go:380-385`）；条件汇合仍用 `all_success` 会被警告（`workflow_routing.go:544-545`）。
- 重试/打回上游会**重新计算条件**；新路由未选中的旧分支结果标 stale 并排除出下游产物输入（`docs/sop-conditional-routing.md:40-44`）。

### 2.4 并行语义

- 源码明确“Branches run as soon as their dependencies succeed; no wave waits for its slowest member”（`node_execute.go:102-104`），每个 ready 节点立即起 goroutine；`inflight` 只是簿记，不是并发槽（`node_execute.go:105-110,211-219`）。
- 失败/等待的分支不会阻止其他分支完成，但 Run 不会在仍有 inflight 时结算（`node_execute.go:220-229`）；全部结束且存在 waiting → Run `waiting`，全部成功 → `succeeded`，所有汇合点都 skipped → `failed`。
- 节点共享工作区，路由切换只影响后续哪些节点运行，**不会撤销旧分支已写的文件**（`docs/sop-conditional-routing.md:40-44`）。**建议**：DSH 若要保持“回退后旧产物不污染”，需给每次 attempt 独立目录或显式快照/回滚，不能只靠状态标记。

## 3. 人工审核 / 人工输入（“gate”的四种含义）

| 概念 | 创建/来源 | 谁写 | 源码 |
| --- | --- | --- | --- |
| `approval` 节点 | 图中 `Type=="approval"`，带 `TaskPrompt`、可选 `Approvers` | 引擎置 `waiting_approval`，人工 API 决定 | `domain/workflow.go:41-48,56`；`node_execute.go:603-629` |
| Agent 的结构化 `GateResult` | Agent 调用进程内 MCP 工具 `submit_gate_result`，写文件；引擎读取 | Agent 只能“建议” pass/rework/fail/human；human 转人工，最终批准仍走 API | `domain/run.go:216-225`；`engine/gate_submit.go:45-109` |
| 人工验证 gate | 节点成功但配置了必需 manual gate（验证环节） | 引擎置 `waiting_approval("等待人工验证")` | `node_execute.go:1568-1626` |
| 命令/MR 验证 gate | `onFailure`/验证命令非零退出、MR 检查 | 引擎自动判失败或转人工（按 `failedAction`） | `node_execute.go` 验证段；`internal/engine/gate_mr.go` |

### 3.1 Agent 提交协议（源码）

- 工具只暴露一个 `submit_gate_result`；stdio JSON-RPC，MCP 进程从 `AGENTFLOW_GATE_RESULT_PATH` 拿结果路径（`internal/runtime/gate_mcp.go:17-50`；`engine/gatemcp/server.go:73-98`）。
- 结果文件路径：`.agentflow/gate-results/<safeRunnerPath(nodeID)>/attempt-<attempt>.json`（`engine/gate_submit.go` 的 `gateResultPath`）。**按 attempt 分文件**，旧 attempt 的结果不会冒充新 attempt。
- 字段：`decision` 仅 `pass|rework|fail|human`；`reason` 必填；`human` 必须带 `actionRequired`；`route` 仅 `pass|human` 可带，string 或 string[]（≤50 项、每项≤128 字符）；`title≤500`、`severity≤64`、`findings≤50`，reason/actionRequired/summary/evidence ≤4000 字节（`engine/gate_submit.go:45-84`；`engine/gatemcp/server.go:171-277`）。
- 写入用 `O_CREATE|O_EXCL`、0600，独占创建；已存在返回 “gate result already submitted”（`gatemcp/server.go:279-306`）。**这是防 Agent 重复/覆盖提交的关键幂等点**。
- 未知字段被拒绝；`route` 只在 `pass` 或 `human` 时有效。`human` 时节点 `Question()` 返回 `actionRequired`（`domain/run.go:202-214`），UI/API 把它当待人工回答的问题。

### 3.2 人类独占与权限（源码）

- 只有人类 API 能执行 approve/pass/reject/retry/decline-retry/resume/pause/cancel（`docs/api/orchestration.md:216-268`）；Agent 侧 MCP 只有 `submit_gate_result`，**不能调用批准接口**，也不能自行把 `human` 决策改成通过。
- `NodeApprovers{UserIDs,Roles}` 只收窄默认规则：指定用户仍需对 Run 所属项目有写权限，平台管理员始终可决定；空表示任何项目写者可决定（`domain/approvers.go:14-60`）。角色：owner/maintainer/member/responsible。
- 与 Issue 关联且执行被关闭/交付锁定的 Run，approve/pass/reject/retry 返回 409（`docs/api/orchestration.md:218`）。
- **推断**：在 DSH 中“人类独占”应落实为工具层隔离——agent 可调用的工具集里不存在 approve/reject，人工操作走独立命令/UI 通道，并校验操作者身份。

## 4. 产物：声明、采集、交付与安全

### 4.1 声明与采集

- 声明：`ArtifactContract{Name,Path,MediaType,Required}`，Path 相对节点工作区（`domain/workflow.go:122-129`）。无契约时把最终 Agent 输出作为 `result.md`；有契约则按契约逐项校验，required 缺失报错、optional 缺失跳过（`engine/artifacts.go:331-454`）。另自动收集 `repository-patch`（git diff，超 20MiB 跳过）（同文件）。
- 模型：`Artifact{ID,RunID,NodeID,Attempt,Name,Path,MediaType,Size,SHA256,Content,BlobID,Stale,RepositoryDir,CreatedAt}`（`domain/run.go:319-337`）。小内容内联，大内容存 blob（表 `run_artifact_blobs` + 分块，`internal/repo/run_artifact_blobs.go:26-37`；内联阈值 1MiB，`domain/artifact_blob.go:11-13`，SOP 产物上限 20MiB `domain/artifact_blob.go:9`）。
- 采集时机：节点成功路径先采集再校验/路由；失败时 `freezeAvailableArtifacts` 尽力保留已产出的可用产物（`engine/artifacts.go:294-322`）；上一 attempt 的 digest 会被记录，防旧文件复用冒充新产物（`engine/node_outputs.go:362-394`）。远控执行机器回报的输出还做过期 digest 校验（`engine/node_outputs.go:160-266`）。
- 交付：HTTP `GET /api/runs/{runId}/artifacts/{artifactId}`（`docs/api/orchestration.md:207-214`），UI 按产物元数据打开/下载；预览走 preview 子系统（独立服务，本插件不必照搬）。

### 4.2 路径与泄漏防护（值得直接借鉴）

- 输出路径 `artifactRelPath` 用 `path.Clean` 后拒绝 `.`、`..`、绝对路径、以 `../` 开头（`engine/node_outputs.go:333-342`）；输入路径固定 `.agentflow/inputs/<node>/<repoDir>/<name><ext>`（`engine/artifacts.go:102-109`）。
- `readRegularSource` 对源路径逐段 `Lstat`，拒绝符号链接并限制大小（`engine/artifacts.go:178-226`）；写回用 `os.Root` + `O_EXCL`（`artifacts.go:117-173`）；`removeUntrackedHostLeak` 清掉未被 git 跟踪的泄露副本（`artifacts.go:279-292`）。
- 工作区写入：只允许 `.agentflow/inputs/` 前缀、`SafeWorkspaceRelPath`、`os.Root`、temp+rename、0444 只读、sha256 校验、20MiB 上限（`internal/runtime/workspace_artifacts.go:115-184`）；恢复缺失产物用 hardlink 不覆盖（:214-249）；归档落地 `O_EXCL` 0600 temp→chmod/sync/close（:254-282）。
- 输入物化只写 manifest 文本、不把上游产物正文内联进 prompt（`engine/artifacts.go:27-66`），减少提示词注入面与上下文膨胀。

### 4.3 失败恢复 / 幂等思路

1. **attempt 级命名空间**：gate 结果路径、节点产物都带 attempt；旧 attempt 不可复用。
2. **独占创建**：gate 结果 `O_EXCL`，产物 staging `O_EXCL`，恢复时“存在则跳过/校验”而不是覆盖。
3. **内容寻址**：`SHA256` + size 记录在产物元数据；远控回报和重放校验 digest。
4. **状态修订守卫**：控制操作带 `Revision`（或 `expected`）条件写，冲突则拒绝。
5. **终态/暂停前先停分支**：取消并有限等待 inflight，避免半写状态被结算。
6. **租约与代际**：Run 有 `Generation/OwnerInstanceID/LeaseUntil`；DSH 单进程可简化为“恢复时校验状态与当前 attempt”。
7. **不自动撤销副作用**：回退只重置状态/标 stale；DSH 需明确告知或自行做文件快照。

## 5. CLI Agent 执行层（detect / exec / 解析 / 取消）

### 5.1 Provider 清单

- 运行时候选（`domain/agent.go:25-28`）：`claude-code`、`codex`、`codebuddy`、`mock`，以及 `AgentCLIKinds = opencode, cursor, agy, kimi, pi, dsh, zcode`（`internal/runtime/provider.go:160-178`）。
- 远程 runner 守护进程的探测清单更宽（`internal/runner/detect.go:36-51`）：`claude/codex/codebuddy/opencode/cursor-agent/agy/kimi/pi/dsh/zcode`，另内置 `mock` 与 `terminal`（`detect.go:185-204`）；**但旧 `providerArgv` 只实现了 claude-code/codex/codebuddy**（`detect.go:245-258`），其余走 `runtime` 的统一 AgentCLI 构造器（`provider_agentcli.go:172-331`）。**推断**：`runner/detect.go` 是兼容旧路径的探测/直调层，真正可执行 provider 以 `runtime` 的 `providers` map 为准。

### 5.2 detect（源码）

- `lookupCLI`：先 `exec.LookPath`，再查 `~/.local/bin`、`~/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 与 `~/.nvm/versions/node/*/bin`（`detect.go:66-101`）；存在且可执行才报告，缺失不是错误。
- `probeVersion`：`<binary> [VersionFlags] --version`，**5 秒超时**，取输出首行、去空白、截 128 字符（`detect.go:206-228`）。zcode 没有可靠 `--version`，改用 `--output-format stream-json --mode yolo` 探测兼容性（`detect.go:48-50,138-141`）。
- 支持显式 `extraBinaries` 覆盖；extra kind 按字典序追加（`detect.go:110-183`）。managed CLI 安装/自动更新与凭据绑定属于服务端/runner 耦合。

### 5.3 exec（源码）

- 控制面 `runtime/runner.go:125-182`：`OwnProcessGroup=true`；`adapter.openSOPInput` 可写 stdin；`execCtx` 从父 ctx 派生；**空闲 stall watchdog** 默认 30 分钟（`AGENTFLOW_SOP_NODE_STALL_TIMEOUT`，0 关闭；每 `min(timeout/4,30s)` 检查，无输出则 cancel，`runner.go:19-36,148-170`）。**没有统一的每节点墙钟超时**；超时主要靠 stall + 人工/上层取消。
- `runtime/runner.go:175-228` 拿 `adapter.VisibleOutput()`；`adapter.Failed()` 时 max-turns 映射为 `ErrMaxTurns`（不是普通错误）；无终态 result 但进程 0 退出时，不武断失败，交给 gate 验证（注释称 CodeBuddy 常见）。
- 远程 runner 层（`internal/runner/exec.go`）：`cancelGrace=10s`（:25）；任务有续租（20s 超时）、控制通道（5s 超时）与事件批处理（:51-175,152-161）；轮询 idle 也做 stall 停止（:143-145,483-485）。
- 命令参数构造：`claude-code` 基础 `-p --output-format text <prompt>`；`codex` `exec --skip-git-repo-check <prompt>`；`codebuddy` `-y --permission-mode bypassPermissions --setting-sources user -- <prompt>`（`runner/detect.go:245-258`）。控制面 provider 会改写/补强：Claude 强制 `--permission-mode bypassPermissions`、加 `--verbose`、`--strict-mcp-config`、`--plugin-dir`、`--resume`（`provider_claude.go:58-81`）；Codex 加 effort `-c`、hook trust、`resume <session>` 子命令（`provider_codex.go:37-71`）；CodeBuddy 用 `-p --input-format stream-json --output-format stream-json`（`provider_codebuddy.go:55-84`）。
- AgentCLI 示例：cursor `-p --output-format stream-json --stream-partial-output --trust --force --approve-mcps`；agy `--output-format stream-json --dangerously-skip-permissions --disable-slash-commands`；kimi `--output-format stream-json`（可 `--agent-file`）；pi `--mode json --session-id`；dsh `--profile headless --json --permission-mode <mode> --approval-policy never`；zcode `--output-format stream-json --mode yolo --no-color --disallowed-tools ...`（`provider_agentcli.go:203-329`）。
- **长 prompt**：单参数 >96KiB 时不放 argv（Linux `MAX_ARG_STRLEN`），改用 prompt 文件让 CLI 自读，或 stdin（Claude/CodeBuddy、部分 AgentCLI），或原生 attach（`provider.go:105-142`；`provider_agentcli.go:333-371`）。DSH 插件应直接采用“stdin 或文件引用”而不要赌 argv 长度。

### 5.4 输出解析

- 解析器种类：`protocolGeneric`、`protocolAnthropic`（Claude `--output-format stream-json` 事件流：`system init`、`stream_event`、`assistant`、`result` 等）、`protocolCodex`（JSONL）、`protocolTranslated`（先把各 CLI 原生行翻译成 Claude 风格再解析）（`internal/runtime/protocol.go:17-26,280-302,320+`）。
- 统一产出 `VisibleOutput`：终态 result 文本；无 result 时退化为最后的 assistant 文本（`protocol.go:47-51,71+`）。工具调用/用量/会话 ID 被抽成遥测事件，而非把整段 stream-json 当结果存库。
- **建议**：DSH 只实现 2-3 个实际使用的 adapter（至少 generic JSONL + 一个主 CLI），解析成 `{text, sessionId, finished, failed, maxTurns, events[]}`；不要照搬全部 provider 的私有协议。

### 5.5 应移植 / 可简化 / 不移植

| 类别 | 内容 |
| --- | --- |
| **必须移植** | 持久化 Run/Node 状态与 attempt；DAG ready/join/skip 与路由决策落盘；重置+Feedback 的回退模型与上限；人类独占操作与幂等/乐观并发；结构化 gate 结果 + 独占写；产物契约、路径校验、sha256/大小限制、attempt/stale 标记；CLI argv 构造、stdin/文件长 prompt、进程组取消与 stall watchdog、流式 JSON 解析、session resume |
| **可简化** | 用单进程事件循环/每分支 `Promise` 代替 goroutine+轮询；用文件 JSON checkpoint 代替 GORM/MySQL；用 `AbortController` + `tree-kill` 代替 Go ctx/进程组；用固定目录 + `fs.open(...,'wx')` 代替 `os.Root`（仍须校验 realpath 前缀）；租约/owner 可去掉，改成单写者锁；遥测只留 node/route/gate/artifact 事件 |
| **明确不移植** | Docker/远程 runner 调度与机器池、runner 注册/心跳/任务 claim、managed CLI 安装与自动更新、Codex/Claude 账号登录刷新、Git 凭据绑定、MCP 凭据托管、Gongfeng/GitHub 集成与合入、preview 服务、Issue/交付锁、数据库分块 blob 表、前端设计系统（`design.md` 是前端设计约定，不是编排架构） |

## 6. 给 DSH 插件的最小数据模型（建议）

```ts
type Run = {
  id: string; status: 'queued'|'running'|'waiting'|'succeeded'|'failed'|'cancelled';
  graph: { nodes: NodeDef[]; edges: EdgeDef[] };       // 创建时冻结为 snapshot
  nodes: Record<string, {
    status: 'pending'|'running'|'waiting_approval'|'pending_input'|'succeeded'|'failed'|'cancelled'|'skipped';
    attempt: number; reworkCount: number; feedback?: string;
    gateResult?: GateResult; routeDecision?: { values: string[]; selectedEdges: Record<string, boolean> };
    output?: string; artifacts: ArtifactRef[]; error?: string; sessionId?: string;
  }>;
  pauseRequested: boolean; cancelRequested: boolean; revision: number;
};
type GateResult = { decision: 'pass'|'rework'|'fail'|'human'; reason: string; actionRequired?: string;
  route?: string[]; summary?: string; findings?: Finding[] };
type ArtifactRef = { name: string; path: string; mediaType?: string; size: number; sha256: string;
  nodeId: string; attempt: number; stale?: boolean; blobPath?: string; inline?: string };
```

```text
// 调度伪代码（对应 node_execute.go:135-260）
while (run is live):
  if cancelRequested: stopAll(); finish('cancelled'); break
  if pauseRequested: stopAll(); parkActiveAsWaitingApproval(); break
  markSkippedByJoin(run)
  ready = nodes where all incoming resolved by success/selected-or-skip rules and not inflight
  if ready: for n of ready: spawn(executeNode(n))
  if no inflight and no ready:
     if allSucceeded: finish('succeeded'); break
     if allRoutingFinished: finish('failed'); break
     if anyWaiting: save(); park('waiting'); break
  await wake()  // 节点完成时自删 inflight 并唤醒

// executeNode(n)
n.attempt++; clear gate/route
if n.type == 'approval': n.status='waiting_approval'; return
loop up to maxIterations:
  result = runCliOrScript(n)            // AbortSignal + stall watchdog
  gate = readGateResult(n.attempt)      // 不存在且可续会话：只补交一次
  if gate: switch applyGateResult(gate): pass→break; human→park; fail→fail; rework→reject(n.rejectTo)
validate artifacts (contract required/optional) → command gate → manual gate → route decision
if needsManualGate: n.status='waiting_approval' else n.status='succeeded'
```

实现时最易踩的坑：① 把“approval 节点”与“Agent 提交的 GateResult”当成一个状态；② 回退只改节点状态却不隔离旧产物/旧 attempt；③ 条件 join 仍按 all_success 导致下游被静默 skip；④ 长 prompt 塞 argv；⑤ 只杀子进程不杀进程树；⑥ 用普通写覆盖 gate 结果；⑦ 忽略 CLI 退出码 0 但无 result、或 max-turns 需要人工决策的情况。

## 7. 关键风险与未核实点

- **文档口径**：README/API 文档偏产品视角，术语“按顺序/通常状态/gate”与源码不完全一一对应；本文件以源码行号为准，标注推断处仍需实现前复核。
- **未逐行展开**：`node_execute.go` 约 1887 行，本文覆盖其骨架与关键分支（approval、gate 读取、验证顺序、路由）；验证命令的细分策略、`sop` 子运行、preview 产物路径未完整展开，移植时按需回读对应行。
- **并行写共享工作区**：LoopForge 本身不解决分支间文件冲突（路由切换也不撤销写入）；DSH 若要强一致，应加每 attempt 工作目录或写锁，这是超出原实现的增强。
- **安全边界**：LoopForge 的 `os.Root`/逐段 Lstat/`O_EXCL`/硬链接恢复是服务端强校验；Node 插件需用 `fs.realpath` + 目录前缀 + `O_EXCL` 重建等价约束，不能只做字符串 `..` 过滤。
- **凭据/沙箱**：LoopForge 的 CLI 凭据绑定、私有 HOME、Docker 隔离均未纳入本规格；DSH 若直接在本机执行 CLI，需另行定义权限模式与用户确认，不可默认 `bypassPermissions`。
