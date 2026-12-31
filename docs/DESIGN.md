# dsh-loopautogo 架构与实现（0.4.0）

> 当前实现说明。产品/工具/界面显示名为 `loopautogo`；npm/bundle 包名为 **`dsh-loopautogo`**。
> 使用看 [README](../README.md)，实测看 [VALIDATION](VALIDATION.md)，生产边界与闭环证据看
> [PRODUCTION_AUDIT](PRODUCTION_AUDIT.md)，发布看 [PUBLISHING](PUBLISHING.md)，DSH 兼容矩阵看
> [COMPATIBILITY](COMPATIBILITY.md)，升级/回滚看 [UPGRADING](UPGRADING.md)。

## 1. 目标、命名与边界

本地 DSH 原生插件把一段对话或文本需求变成可持久化、并行隔离、人工审批、结构化自动返工并可交付的多 Agent CLI 工作流。非目标：远程执行机、容器沙箱、多租户审批、拖拽流程设计、托管登录、通用 PR 托管平台集成。0.4.0 交付边界是默认 `local`，仅显式 opt-in 时推送分支并创建/复用**草稿** PR 或显式 Issue；不自动合并、不管理审阅流程、不代建登录。

**命名约定**：DSH 要求 bundle 包声明 `dsh.bundle.patch`、唯一的包/行名与 locale/meta/icon；`@deepseek-ai/dsh-*` 为官方核心命名，社区大量使用 `dsh-<name>`（如 `dsh-free-search`、`dsh-better-sidebar`、`dsh-context`）但非硬性要求（也有 `loopforge-dsh`、`superpowers-dsh`）。本项目选择包名 `dsh-loopautogo` 提升生态可发现性；产品名、工具名、slot key、数据目录和 RPC 保持 `loopautogo`，不在每次升级改用户入口。仓库仍为 `namejlt/loopautogo`。

## 2. 模块

```text
index.js                  Host apply：engine、tool、RPC、lifecycle
client.js                 DSH web React bundle：管理页、对话按钮、待审核提醒、locale、token-only外部样式
src/engine.js             OrchestratorEngine：DAG 调度、run/node 状态、gate、自动返工、恢复、产物、指标；
                          0.4 增加 providers capabilities、预检、预设/草稿复制、重跑预览/确认、收件箱、历史与清理、交付操作、节点日志
src/workspace-manager.js  Git worktree 隔离、节点提交/checkpoint、串行合并锁、rewind、快进清理
src/templates.js          10 个内置模板（工作区读写角色、feedbackTo、gate flags）
src/planner.js            对话提取、模板/DAG 校验、模板 params/version、占位符实例化、prompt
src/result-protocol.js    loopautogo-result fenced JSON 解析与规范化；prompt 协议文案
src/version.js            产品版本单一来源（诊断、报告与市场测试共用）
src/budget.js             usage 归一化/估算、run 指标、错误分类
src/settings.js           默认设置与校验、provider 权限枚举、notifications/delivery 默认值
src/adapters/index.js     探测、入口解析、argv/stdin、resume、输出 reducer、sessionId、capabilities（模型/Effort 声明）
src/adapters/process.js   spawn、流式回调、限长、心跳活动、进程树取消
src/adapters/mock.js      确定性流式替身：报告/结构化 pass，不调模型
src/store.js              原子 JSON 写队列 + safeJoin
src/tool.js               模型工具（无 approve/reject）
src/bridge.js             同源管理 RPC（有 approve/reject、diagnostics 及 0.4 管理动作，见 §11）
src/preflight.js          只读预检 runPreflightForWorkflow 与结构化失败摘要 buildFailureSummary
src/presets.js            启动预设规范化/校验（冻结 workflow，不保存输出/状态/凭据）
src/history.js            历史 keyset 分页、归档/置顶元数据、清理资格判定与预览（纯函数）
src/delivery.js           本地/GitHub 交付、草稿 PR 复用、只读刷新、显式 Issue；安全命令白名单与参数拒绝
src/extensions.js         受信任进程内扩展注册边界（provider/notifier/artifactCollector）；未接入 RPC/工具
src/audit.js              追加式 JSONL 审计与 previousHash/hash 链；敏感键替换/大字段省略
src/dsh-projection.js     projectRunForDsh(run) 只读冻结 DTO；未接入页面/ctx.jobs
scripts/build-market-index.mjs  DSH format-1 Git-pinned index
```

## 3. 数据模型与持久化

根目录 `$DSH_HOME/loopautogo`；全部 JSON 经 `JsonStore` 单队列写临时文件后原子 rename（Windows 可重试）。

- `settings.json`：`defaultProvider:auto`、`maxParallel:2`、`nodeTimeoutSec:1800`、`maxAttempts:2`、`workspaceMode:auto`、`idleTimeoutSec:300`、`autoReworkMax:1`、`maxTokensPerRun:0`、`autoStartPlans:true`、`allowScriptNodes:false`、`autoResumeInterrupted:false`、`defaultWorkspace:""`、`mockDelayMs:120`、`providers.{claude-code,codex,opencode,dsh}.{enabled,executable,model,permission}`；0.4 新增 `notifications:{browser:false,sound:false}`、`delivery:{mode:'local',remote:'origin',createDraftPr:true,createIssue:false,watchChecks:false}`。保存 `validateSettings` 范围校验；旧文件缺省字段采用新默认，不改写旧文件。`delivery` 白名单不含 Token/密码/私钥；`sound`/`watchChecks` 当前仅保存，分别无声音播放/自动轮询行为。
- `presets.json`：启动预设（名称必填、最多 50 个），冻结 workflow；不保存输出、节点状态、凭据或源对象引用。`launchPreset` 只创建 `draft:true` 新计划。
- `templates.json`：`{version:1,templates:[{id,title,description,workflow,params,version,createdAt,updatedAt}]}`，最多 50 条、单 workflow ≤64 KiB。
- `plans/<id>.json`：规范化 `workflow {title,goal,template,templateName?,workspace,source,conversationContext,policy,nodes,edges,execution?}`；
  `execution:{model?,effort?}` 由创建时输入冻结，节点级 `provider/model/effort` 优先于计划级与设置默认。
- `runs/<id>.json`：完整冻结 workflow 与运行态（见下）；worktree 运行保存 `merges`，只读运行保存
  `readSnapshots`，都可以审计或重建。0.4 增加 `preflight`、`failureSummary`、`delivery` 与节点
  `failureSummary`/重跑 attempt 历史；旧 run 缺这些字段仍可加载。
- `audit/YYYY-MM-DD.jsonl`：追加式审计，`gate.approved`、`gate.rejected`、`node.rerun`、`run.cleanup`、
  `delivery.*`；每条带 `previousHash/hash`。删除 run 不删除审计。
- `artifacts/<runId>/...`：每次 attempt 契约文件、stdout/stderr、Git 信息及 final report。
- `worktrees/<shortRunId>/`：运行级 Git worktree；仅 Git 仓库且 `workspaceMode=auto`。

### Workflow / Node

```js
Node = {
  id, title, type:'agent'|'human_gate'|'script', role, instructions,
  dependsOn:[id], artifacts:[{id,name,path,mediaType,required}],
  provider?: 'auto'|'mock'|'claude-code'|'codex'|'opencode'|'dsh',
  command?, // script only, globally + policy 双重允许
  workspaceAccess?:'write'|'read', // gate 只能 read
  feedbackTo?: ancestorGateExcludedId, // agent 自动/人工返工目标
  maxAttempts?:1..5, timeoutSec?:10..7200,
  rejectTo?: nonHumanAncestorId, checklist?:[1..300 chars, <=12, 无重复],
  requireComment?: boolean, requireChecklist?: boolean // gate-only；requireChecklist 需非空清单
}
Edge = {from,to, when?:{route:string|string[]}, default?:true} // 最多一条 default/来源，default 与 when 互斥
```

`dependsOn` 由 `validateWorkflow` 与显式 edges 规范化；无条件边由 `(from,to)` 唯一；同一 pair 的完全一致重复静默去重，条件冲突拒绝。前向边必须 DAG（Kahn）；`rejectTo/feedbackTo` 是显式返工引用不参与判环，仅可指非人工祖先。每节点最多 16 产物，路径必须安全相对 POSIX 路径；未知引用/自依赖/非法 ID/非法枚举拒绝。旧工作流无 `when/default` 完全兼容。

策略 `policy`：`maxParallel 1..8`、`nodeTimeoutSec 10..7200`、`maxAttempts 1..5`、`allowScripts`、`workspaceMode auto|shared`、`idleTimeoutSec 30..3600`、`autoReworkMax 0..3`、`maxTokensPerRun 0|1000..100000000`、`joinRule:'all_success'|'none_failed_min_one_success'`。`maxParallel` 是所有独立 run 共享的硬上限；实际并行不超过 `min(全局, 本 run policy)`。同一进程内 `_schedulerWaiters` 按观察到合格的顺序排 FIFO：旧 waiter 保持顺序，新到达排尾，获授权后仍合格则重新排尾；因此旧 waiter 持续合格时不会被持续新到达反复插队。单就绪 run 可用满本地 headroom。公平以名额持续释放且运行最终收尾为前提，不是抢占、墙钟延迟上界、持久租约或跨主机公平。

### 模板与参数

内置 10 个声明式模板（standard/quick/bugfix/feature-spec/review-only/test-hardening/refactor/release-ready/security-audit/docs-maintenance）。实现/测试/重构等写入节点 `workspaceAccess:write`；评审、测试验证、审计、汇总等 `read` 并给上游写者 `feedbackTo`。高风险/前置方案 gate 的 `requireComment`/`requireChecklist:true`。

自定义模板 `params` 最多 12 个 `{key,label,description,default,required}`，key 规则 `[A-Za-z][A-Za-z0-9_]{0,31}`，不得使用保留 `goal/title/conversation`；保存时 `validateCustomTemplateWorkflow` 用示例值实例化校验，新建 version=1，更新 existing 时 version+1，内置不可编辑删除。实例化 `instantiateCustomTemplate` 只替换允许 keys 的白名单占位符（同时内置三个），单次替换，输入值不再展开；未知变量/缺失 required 拒绝；实例化后再次 `validateWorkflow`，模板后续变化不影响已冻结计划。脚本节点不允许。

## 4. 调度、条件路由、重试与恢复

- `_tick(runId)` 串行化，重入标 `_tickAgain`；run 非 terminal/非 paused 且没有待生效取消时，先处理本 run 的条件路由、人工 gate 与预算暂停。预算允许时调用同步 `_drainGlobalSlots`：`collectEligible()` 重算跨 run 全局 running，筛选非终态、非暂停、无待生效取消、未超预算且有本地 headroom 的 run，解析条件路由/打开 gate（其它 run 新开的 gate 排入各自 `_tick` 以持久化），各取首 ready 自动节点；`syncWaiters` 保留仍在队列且合格的 waiter 相对顺序，再按 `runs` Map 顺序把新合格 run 排尾（名额已满也记录到达顺序）。drain 每轮取队首一个，`_startNode` 后若其仍合格会在下轮重新排到现有 waiter 之后；随后再次 collect/sync 直至全局 cap 满。`_schedulerWaiters` 仅在本进程内存中，单候选时可连续获得本地名额。该循环全同步，因此并发 tick 不能在同一 JS turn 内重复占用同一名额。
  1. `_resolveConditional` 在源节点状态终态后传播 `skipped`：边对 source.route 活跃判定为 when 命中或无 when 无条件；default 在无任何条件命中时活跃；对每个 pending 节点检查入边，all_success 需要所有源 succeeded/活跃，任一确为未选或 skipped 则跳；`none_failed_min_one_success` 仅在至少一条实际活跃入边来源 succeeded，且不存在 failed/cancelled 时允许部分成功，否则未选也跳过。skip 写 history/事件。
  2. 找 ready pending 节点；人工 gate ready 则 `_openGate`（attempt+1、waiting_approval、gate pending、事件）。
  3. 自动节点按 cap 启动；**预算**只在 auto ready 且无 in-flight 时把 run 停到 `paused`（`budgetExceeded=true`），不会把已到 ready 的人工 gate 隐藏；`resume` 若预算超限写 `budgetOverride=true` 后继续。
  4. `_refreshStatus`：paused 时冻结终态结算；全部 succeeded/skipped → finalize→succeeded；有 running 保持 running；无 running 时有 failed→failed；否则 waiting gate→waiting_approval。
- `_startNode` 复位临时字段并累加 attempt/history，异步 `_executeNode`。
- `_executeNode` 选 workspace、解析 provider、构造 prompt、调用适配器（resumeSessionId）、收集产物、解析结果、执行合并、更新状态。失败自动重试至 maxAttempts（非人工 gate）；失败日志、诊断、stderr 落盘。
- 取消请求先置 `_cancelRequested` 阻止新调度，并在 per-run 临界区内提交节点/运行 cancelled 和持久化；释放临界区后才 abort 捕获的 controller 并等待自建进程树关闭（最多 10 秒）。未收尾的 controller 保留于 map，阻止 retry/delete；dispose 同理，并把 running 节点退到 pending/interrupted 且 run paused。
- 自动恢复 `_recoverRun`：running 节点回 pending；run 默认 paused；waiting_approval/paused 保持；若全部节点已成功但缺报告则补 finalize。`autoResumeInterrupted` 可自动 tick。

## 5. 结构化评审与人工 gate

Agent 最终文本由 `parseStructuredResult` 解析最后 fenced ```loopautogo-result JSON：`verdict pass|revise|fail|human`、`summary`、`route[]`、`findings[{severity,title,evidence,suggestion}]`、`checks[{name,status,evidence}]`；字段长度限制，severity/verdict case-insensitive 标准化。

- `fail` → 抛 `AGENT_REPORTED_FAILURE`；`human` → `AGENT_REQUESTED_HUMAN`；节点可自动重试。
- `revise` 且 def.feedbackTo、上限内：`_maybeAutoRework` 在 per-run 临界区内重验 run/attempt 仍 live，记录 findings 到 run.diagnostics、自动重置目标及所有下游（同退回语义）、不把评审节点标成功、不合并其改动、追加 `autoReworks/autoReworkHistory/reworkFeedback[kind=auto_review]`；事件 `review/auto-rework`；下一 tick 重跑。若目标/下游或共享工作区此时仍有运行中节点，返工以 `REWORK_BUSY` 失败关闭：**不会把评审节点标 succeeded，更不会把 revise 当作验收通过**，检查点/审批记录不被改写，等待运行收尾后可显式重试批准或再评估。达到上限或未配置目标时保留成功结果（verdict 在 UI 可见）由人工处理；后者是人工责任边界，不等同于自动通过。
- `approveGate(runId,nodeId,comment,{checkedItems})`：仅 bridge；要求 pending waiting gate、非终态；requireComment 强制非空；requireChecklist 强制 `checkedItems` 覆盖全部 checklist（重复输入去重）；记录 checkedItems 到 gate/history；节点 succeeded，继续调度。
- `rejectGate(runId,nodeId,{targetNodeId,comment})`：comment 必填；target 必须非人工祖先；目标+后代有 running 返回 `NODES_RUNNING` 不改状态；重置目标+全部后代、旧 artifacts active=false、清 gate/output/error、feedback 入队、run 非暂停恢复；worktree 运行回退目标及其下游的贡献，并重放无关且已合并的写者成果。`approveGate`、`rejectGate`、`control(pause|resume|cancel|retry)`、`deleteRun`、自动返工与最终结算共用 per-run 临界区 `_gateQueues`，所以异步 Git 回退或结算期间不存在双重裁决、取消后被复活或旧节点重启。人工 gate 是唯一可终结验收的批准。

## 6. Git worktree 与产物

`WorkspaceManager.prepareRun` 用 `git rev-parse` 判定 Git 工作区且有 base HEAD；auto 模式下在 dataDir/worktrees 建集成 worktree + 分支 `loopautogo/<short>/integration`，run.workspaceInfo `{mode:'worktree',available:true,repoRoot,originalBranch,baseCommit,runRoot,integration,integrationPath,integrationBranch,worktrees,commits,merges}`。否则 shared + reason。

- `acquireNode`：write 节点从当前 integration HEAD 建独立分支/worktree（重试时 reset/clean 原 worktree）。read 节点**不复用 live integration**：Git 模式每次重建独立一次性本地 clone（`git clone --no-hardlinks --single-branch --branch integration` 到 `worktrees` 对应节点目录，随后移除指向源仓库的 origin，记录 `isolatedClone/startCommit/startRefs`），不共享源仓库 git-dir/refs；共享模式使用按 run/node 确定的 disposable snapshot（`readSnapshots`）并记录路径/类型/大小/mtime 清单。节点 cwd 写 `node.workspace/workspacePath/workspaceAccess`。
- `finishNode`：write 节点在私有 worktree `git add -A` 并 `--no-verify` 提交（有改动）；记录 `node.checkpoint={commit,branch,changedFiles,insertions,deletions,merged}`，并对成功合入追加 `workspaceInfo.merges`；在 manager 串行锁下把分支 `--no-ff` 合到 integration；冲突则 abort、保留冲突分支/worktree，`{conflict:true,error,branch,commit}`；engine 标节点 MERGE_CONFLICT failed 并写冲突 checkpoint（保留现场供人处理）。`node/merged`/`node/merge_failed` 事件。只读 Git 节点在 `_executeNode` 解析结果后、进入 revise 返工分支前校验工作树（含 ignored）、HEAD/commits 和 refs，任一变化都删除 disposable clone 并返回 `{readOnlyViolation:true,files}`；共享模式比较清单指纹。engine 记 `node/readonly_violation` 并以 `READ_ONLY_VIOLATION` 失败，不改 integration/源工作树。这是误写检测，不是抗恶意同用户脚本的 OS 沙箱。
- `rewindToNode(run,nodeId,resetIds)`：人工退回/自动返工以目标写节点的 `startCommit` 为基线，把 `resetIds` 当 Set/可迭代集合（始终含目标），丢弃目标及全部下游的旧 merge 记录；对基线之后、集合之外且已合并写者的 merge commit 按原 merge 信息重新应用。开始时记住原 integration HEAD；回放/查找基线任一步失败则尝试恢复原 HEAD 并抛错，engine 不写 gate 决定、不重置任务。旧节点分支保留用于审计，后续重跑 acquire reset 分支。此重放只覆盖插件自己的已合并写者，不是通用冲突合并器或跨主机日志。
- `finalizeRun`：若原项目当前 checkout 干净且原分支可快进到 integration，`merge --ff-only`；否则返回 merged:false/reason并保留集成分支/worktree。成功状态后不再自动反复合并。`deleteRun` 清理 manager 自有 worktree/branch，不触碰原项目非纳入内容。
- 收集器在节点 worktree 写 `artifacts/<run>/<node>/attempt-N/<contract>`；stdout.md/stderr.log（脱敏/限长）；若工作区是 Git repo，`git status` 和 `git diff --binary HEAD` 写 git-status.txt/git-diff.patch。realpath 前缀/普通文件检查拒绝逃逸和符号链接。最终 `FINAL_REPORT.md` 含工作区/最终快进状态、Token、节点结果、人工审核与勾选项、自动返工/checkpoint、跳过分支、产物。

## 7. 实时流、心跳与 CLI 适配

- `runProcess` 原生 spawn 并回调 onStdout/onStderr/onActivity/onSpawn；引擎 `onChunk` 累积 liveOutput/liveStderr 并合并 `node.liveLog`（脱敏尾部），约每 900ms 发 `node/live` 且 500ms 防抖落盘；3 秒 heartbeat timer 写 heartbeatAt；总超时 timer 和空闲 timer 控制 abort。finally 清理所有 timer/controller。
- 适配器解析 `sessionId`：Claude system init/result session_id；Codex thread.started thread_id；OpenCode session/sessionID；DSH session 事件。安全字符白名单后只在**同一 provider** 的下次尝试传给：Claude `--resume`；Codex `exec resume <id> -`（sandbox/approval/artifact writable roots 通过 `-c`）；OpenCode `--session`；DSH `--session-id`。不合法或 provider 切换会清掉旧绑定并新开会话，防止把另一执行器的会话 ID 误用。Codex resume 不传 `-s/--add-dir` 而是 config `sandbox_mode`、`sandbox_workspace_write.writable_roots`，普通执行 `--config approval_policy="never" --add-dir artifactDir -s mode`。Claude/DSH 普通执行也 `--add-dir artifactDir`；OpenCode 不变。返回 reducer 行输出结构化 sessionId/resumed。OpenCode 多步 usage 累积。
- mock：按 delay 分块回调 onStdout 流式输出，正文末尾附合法 `verdict:pass`，契约报告写 artifactDir；会话/预算/路由零模型验证。

## 8. Token、指标、诊断与 RPC

- `normalizeUsage` 优先 provider usage（input/output/total 等字段兼容），无则基于 prompt+output 字节数/4 估计并标 estimated；失败/超时的 CLI 尝试只要已报告 usage 仍计量，避免用失败或取消逃过预算。engine 每次 attempt 累加 `run.metrics={tokens:{input,output,total,estimated,reported},estimatedCostUsd,nodeRuns,reworks,retries,byNode}`；node.metrics/tokenUsage；run.usage 别名。
- `getMetrics()`：total/succeeded/failed/cancelled/successRate/avgDurationMs/totalTokens/inputTokens/outputTokens/totalRetries/manualReworks/autoReworks/budgetPauses；state.metrics 实时包含。
- `getDiagnostics(runId?)`：无 runId 时返回 product/version/metrics/providers健康/安全 settings 子集/recent runs trace；有 runId 返回 traceId、metrics、diagnostics（≤150 条）、workspace、checkpoints、autoReworks、nodes 摘要/error/checkpoint、活动 artifacts；深层 JSON 文本再 redactSecrets，不含 prompt/env。
- RPC 原 0.2/0.3 面 + `diagnostics({runId?})`、`getMetrics`；`saveTemplate.params`；`generatePlan.variables`；`approveGate.checkedItems`。
  0.4 新增（均在 `src/bridge.js`，模型工具没有这些动作）：`generatePlan.model/effort`、
  `savePreset`/`listPresets`/`deletePreset`/`launchPreset`、`duplicatePlan`/`duplicateRun`、
  `previewNodeRerun`/`rerunNode`、`preflightPlan`、`approvalInbox`、`getNodeLog`、
  `queryRuns`/`archiveRun`/`restoreRun`/`pinRun`/`previewCleanup`/`cleanupRuns`、
  `deliverRun`/`refreshDelivery`/`createDeliveryIssue` 及 `saveSettings` 的 `notifications`/`delivery` 字段。
  管理页桥保持同源 + admission 认证；`getState` 返回 `settings/providers(含 capabilities)/plans/runs/...`。
  审批/重跑/交付/清理的 actor 由 admission 给出，请求体中的标签被忽略。

## 9. Web UI（client.js）

模块 id `dsh-loopautogo`；slots：`main:loopautogo` Page，`sidebar.panellist:loopautogo order35`，`conversation.input.left:loopautogo-chat-launch` ChatLaunchButton，`conversation.session.header.utilities:loopautogo-pending-review` PendingReviewIndicator（4s 轮询 state.pendingGates，>0 才显示待审核按钮，点击 layout.selectPanel）。可选注入 locale 同步。

Page state 轮询、创建弹窗、SettingsPanel、TemplateManager（version/params JSON 编辑并校验）、RunDetail（工作区/checkpoint/Token 指标条/预算 banner、自动返工摘要）、DAG nodes（skipped/verdict/条件标签 if）、NodePanel（liveLog、lastActivity/heartbeat、sessionId、workspaceAccess/Path、checkpoint diff统计、result findings/checks/route、usage、prompt、输出；0.4 增加按需“加载节点日志”与失败摘要）、ApprovalCard（requireChecklist 勾选、comment/checkedItems RPC）、MetricsSummary、DiagnosticsControl（run/设置复制脱敏诊断，失败显示 textarea）、ArtifactPanel/下载不变。
0.4 页面新增：模板参数表单（仅提交当前模板声明的 `variables`）、创建弹窗的模型/Effort 输入（可选、留空走默认/profile 路由）、保存预设与“使用预设”（只生成草稿）、复制为草稿计划、重跑弹窗（预览→副作用确认→确认重跑，展示受影响/保留节点与历史尝试）、只读预检入口（需已有草稿）、失败摘要与建议、审批收件箱（等待时长/风险/清单/产物；启用浏览器通知需授权，仅页面存活期生效）、交付面板（模式/远端/草稿 PR/Issue 开关与显式交付/刷新/建 Issue 按钮，注明不自动合并）、历史搜索/状态/归档/加载更多/归档/置顶/清理预览与确认、节点日志按需加载。颜色仅 `--dsw-alias-*` tokens；中英字典；键盘/a11y/响应式/prefers-reduced-motion。仍为后续的体验：原生 DSH in-session subagent executor / 原生 Job 投影、@搜索/知识库、更多 UI 语言、浏览器离页通知、第三方扩展市场。

## 10. 验证

`npm run check` 做语法检查（含 `client.js`）；测试用
`node --test --test-reporter=dot --test-concurrency=2 test/*.test.js`。0.4.0 最终实跑 `npm test` 总 **188**、
**188 pass / 0 fail / 0 skip**（约 98.6 s），`npm run check` 全绿；代码提交
`af6433a596d3dfd43fa72b9f1fc258a861442b7a` 后 `npm run market:index` 生成 `index.json`（version `0.4.0`、
commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines `^0.3.0-rc.5 || ^0.4.0-rc.2`），
`market-publish` 3/3。`npm pack --dry-run` 成功（`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed / 1.0 MB unpacked /
47 files）。索引与发布验收记录作为第二笔提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 已推送至
`origin/main`（`5a2bd46..f7cd9d1`），annotated tag `v0.4.0` 指向该提交并已推送；GitHub Release 已创建
（id `505586113`，<https://github.com/namejlt/loopautogo/releases/tag/v0.4.0>）；`npm publish` 仍未执行
（`npm whoami` 为 `ENEEDAUTH`）。命令、分文件覆盖与索引状态见 [VALIDATION.md](VALIDATION.md) §1–2。历史 0.3.1
的 118 项全绿及 `test/v04-hardening.test.js` 26 个顶层加固用例见 VALIDATION 的历史记录。显式按需的
`node scripts/real-codex-acceptance.mjs` 不属于自动测试，其关口审批由脚本自动调用 `approveGate`，不是真人
参与证据；0.4.0 的真实 DSH 0.4.0-rc.2 验收仅用 mock 执行器，真实模型/GitHub/gh 写操作未验证。证据与限制见
[VALIDATION.md](VALIDATION.md) 与 [PRODUCTION_AUDIT.md](PRODUCTION_AUDIT.md)。`market-publish.test.js` 在
`index.json` 生成前旧版本会失败；本轮代码提交后已运行 `npm run market:index` 并复测 3/3，`index.json` 已随
第二笔提交 `f7cd9d1` 推送，tag/Release 已完成；本次 release closure 文档修订随后提交，不改 tag 指向，
`npm` 发布仍为外部阻塞（两步流程与 npm 复现步骤见 [PUBLISHING.md](PUBLISHING.md)）。

## 11. 0.4.0 架构增量

### 11.1 数据流与状态所有权

- **唯一事实源是 run store**：0.4 的收件箱、失败摘要、重跑预览、历史分页、交付与清理都从已持久化的
  plan/run 派生或只写回对应记录；页面只持有展示/表单状态与短命 UI 状态。`launchPreset`/`duplicatePlan` /
  `duplicateRun` 只新增草稿计划；`deliverRun`/`refreshDelivery`/`createDeliveryIssue` 只改 `run.delivery`
  （及事件/审计），不改 run 状态、提交、产物或证据。
- **规范化顺序**：创建 `generatePlan` →（可选）`preflightPlan` 只读检查 → `startRun` 冻结 workflow/预检结果 →
  节点执行/重试 → gate/返工/重跑（新 attempt） → finalize/`FINAL_REPORT.md` → 显式交付 →（可选）只读刷新。
  重跑预览只产生内存 `previewId` 与闭包描述，确认时才在 per-run 临界区内重置节点并追加 attempt；预览过期、
  被并发修改或 run 不再是可重跑状态时拒绝，不落半截状态。
- **执行配置优先级**：节点 `provider/model/effort` > 计划 `workflow.execution.{model,effort}` > 设置中 provider
  默认模型 > 适配器默认。`state.providers[].capabilities` 是能力声明来源；显式但不支持的值在启动/重跑前拒绝。
  `dsh` provider 不接受显式 model/effort，历史设置中的 DSH model 仍加载并记录降级。
- **持久化**：沿用 `JsonStore` 临时文件 + 原子 rename；审计为独立追加文件。新增的 `presets.json`、
  `run.preflight/failureSummary/delivery`、节点 `failureSummary` 都向后兼容旧文件（缺省即不存在/取默认）。

### 11.2 安全边界

- **RPC 面**：仍仅同源回环 + DSH admission + Host/Origin/`x-loopautogo:1` + 512 KiB；新增动作不放松鉴权，
  仍不进模型工具。审批人身份取 admission（可验证 peer），旧本地通道标 `unverified-local`；
  `decidedBy:"user"` 仅兼容标签，不是身份证据。
- **重跑**：仅 agent 节点、非 active、无待决 gate；`changes` 仅 `instructions/provider/model/effort`；
  预览凭证 5 分钟、单次、绑定同一 run/node/changes；写节点/脚本/共享工作区 `requiresConfirmation`，
  必须 `confirmed:true`。旧审批作废，下游 gate 重新审批；旧产物只读保留、旧分支归档，不回滚源分支/用户提交/
  外部副作用，预算不重置。
- **交付**：默认 `local`；GitHub 需显式设置与显式触发，且 run 必须 `succeeded`；仅普通 `git push`
  到 `loopautogo/<runId>`（绝不 force/delete/mirror/admin/auto），草稿 PR 由 `gh` 创建/复用；
  `createIssue` 默认 false 且只由显式 `createDeliveryIssue` 执行；命令 `execFile` 无 shell、禁交互、
  有界超时/输出，参数禁 `--force*`/`--delete`/`--mirror`/`--admin`/`--auto` 等。交付失败映射为
  `failed`/`degraded` 并保留原因码，不改变 run 成功，不删本地提交/报告。插件不保存 GitHub Token/密码/私钥，
  不代建登录，也不绕过仓库保护/组织策略；真实 GitHub/`gh` 写操作本轮未验收。
- **清理/扩展/投影**：清理必须预览 + 5 分钟单次 token，逐项复核并跳过不合格项，不自动执行；
  `ExtensionRegistry` 仅受信任进程内注册（校验 ID/重复/允许字段与函数），不接受字符串/URL/模块路径加载，
  无 RPC/工具入口；`projectRunForDsh` 深冻结 DTO，丢弃 prompt/输出/事件/绝对路径/凭据，只读不写 DSH Job。

### 11.3 扩展、审计与可观察性

- **扩展边界**：`provider` 扩展进入 `getState().providers` 的自定义条目（`custom:true`、`source:'extension'`），
  `notifier`/`artifactCollector` 通过 `notifyAll`/`collectAll` 隔离单个扩展错误；当前未接入任何 RPC、工具、
  页面或后台 worker，属于代码级/库边界，非第三方扩展市场。
- **审计**：`createAuditLog` 写日文件 `audit/YYYY-MM-DD.jsonl`，哈希链 `sha256(previousHash+"\n"+canonicalJson(record))`，
  起于 64 个 `0`；敏感键（pass/secret/token/api key/authorization/cookie/credential/private key 等）替为
  `[REDACTED]`，prompt/messages/content/stdout/stderr/instructions/output 等大字段记为 `[omitted]`，
  字符串/数组/深度截断，`details` 超过 4000 字符改为 `{truncated,length,preview}`。覆盖审批通过/拒绝、
  节点重跑、运行清理与交付动作。它是本机可重写文件，不是外部不可抵赖存证；删除 run 不删除审计。
- **节点日志**：`getNodeLog` 只读当前持久化输出/stderr（运行中有界 `liveLog`），脱敏去 ANSI，≤120 KiB，
  报告截断与原始字节数；不读任意路径、不启动模型、不轮询。

### 11.4 交付幂等与失败语义

- 交付分支名 `loopautogo/<runId>`（不安全 ID 退化为 slug + 哈希前 12）；首次推送记录
  `knownCommits`（≤100）。若远端目标分支已存在且其 SHA 不在 `knownCommits`（且不等于本次集成提交），
  返回 `REMOTE_BRANCH_CONFLICT`，不自作主张覆盖；远端已含集成提交则跳过 push。设置中的 `remote` 与已有
  `run.delivery.remote` 不一致时 `DELIVERY_RECORD_MISMATCH`。
- 草稿 PR 幂等：PR body 带运行标记 `<!-- loopautogo:run:<markerId> -->`，`gh pr list` 命中即复用
  （必要时通过 `pr edit` 补标记），否则 `gh pr create --draft`；Issue 同理按标记在 `gh issue list --state all`
  中复用，未显式创建则不会出现。所有交付动作在进程内按 run 串行（`_deliveryLocks`），失败只写
  `run.delivery`：`failed`（尚未推送/建 PR）或 `degraded`（已有推送/PR 但后续步骤失败），保留先前字段与原因码，
  绝不回滚 run 成功、不删本地提交/产物/报告。
- `deliverRun` 成功不代表已合并：GitHub 模式只保留集成分支与草稿 PR，原分支不自动快进；`refreshDelivery`
  只读 `gh pr view`（字段逐级降级），失败只影响 `run.delivery.refresh`，不改变 run。
- 本地 `mode=local` 时 `deliverRun` 返回 `{mode:'local',status:'disabled'}`；旧版成功终局快进逻辑与
  `deleteRun` 的私有 worktree/branch 清理保持 0.3.1 行为。

### 11.5 通知：只承诺页面存活期

- 浏览器通知默认关闭（`notifications.browser=false`）；页面内审批收件箱始终轮询更新。用户点击启用后调用
  `Notification.requestPermission`，仅当授权且页面存活、轮询发现新的 pending 关口（key=runId:nodeId:attempt）
  时发 `Notification`；权限被拒/页面关闭/休眠不承诺送达。没有 Service Worker、后台推送、邮件或站长轮询；
  `notifications.sound` 仅保存，当前页面未播放声音。
