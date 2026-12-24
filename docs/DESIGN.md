# loopautogo 架构与实现

> 本文只描述当前仓库的实现（v0.2.1）。用户文档看 [README](../README.md)，验证看 [VALIDATION](VALIDATION.md)，发布流程看 [PUBLISHING](PUBLISHING.md)。

## 1. 目标与边界

`loopautogo` 是 DeepSeek Harness（DSH）的本地原生 bundle，负责把对话/文本需求变为持久化的多 Agent CLI 研发工作流：

1. 从对话或显式输入生成可冻结的 DAG（内置研发模板或自定义模板/工作流）。
2. 自动按依赖、并发上限调度 Claude Code、Codex CLI、OpenCode、DSH headless 或测试 mock。
3. 在人工 gate 暂停，仅用户可审批；可填写依据、按清单检查、退回上游返工并重新审核。
4. 保存每次尝试的状态/输出/错误/产物，成功后生成最终报告供预览和下载。

非目标：远程机器或容器沙箱、多租户/团队审批、拖拽流程画布、托管登录/凭据、Git 托管平台集成、第三方索引运营。原生文件权限与 CLI 自身沙箱提供隔离；项目目录共享不回滚。

## 2. 模块与职责

```text
index.js                 Host apply：构造 engine；注册 tools、webServer RPC、卸载清理
src/engine.js            OrchestratorEngine：计划/运行状态机、命令、审批、持久化、恢复、产物
src/templates.js         10 个内置研发模板的节点、边、角色、gate 策略
src/planner.js           对话事件提取、模板→DAG、DAG 校验、自定义模板实例化、节点提示词
src/settings.js          默认设置、运行时校验、权限枚举
src/adapters/index.js    AdapterRegistry 健康探测、按 provider 构造 argv/stdin、解析输出
src/adapters/process.js  无 shell 的原生 spawn、stdout/stderr 限长、取消进程树
src/adapters/mock.js     确定性本地替身：写契约文件、不调用模型
src/store.js             JsonStore 原子写（临时文件+rename队列）、safeJoin
src/tool.js              模型工具 loopautogo（无审批权限）
src/bridge.js            原生页面同源 JSON RPC + admission/来源头校验
client.js               DSH Web slot UI：管理页、对话入口、RPC 客户端、主题与双语词典
scripts/                 索引生成、语法检查、只读 ASAR 查询
test/*.test.js           node:test 单元/集成/真实子进程验收
```

`index.json`、`locale/*.json`、`cordis.patch.yml`、`package.json`、`icon.svg` 是 bundle 发布/发现面，见发布文档。

## 3. 数据模型与持久化

根目录 `$DSH_HOME/loopautogo`（可通过 bundle config `dataDir` 覆盖）。

- `settings.json`：`defaultProvider`、`maxParallel`、`nodeTimeoutSec`、`maxAttempts`、`autoStartPlans`、`allowScriptNodes`、`autoResumeInterrupted`、`defaultWorkspace`、`mockDelayMs`、`providers`。
- `templates.json`：`{schemaVersion:1, templates:[CustomTemplate]}`；最多 50 个，单模板原始 JSON ≤64 KiB。`CustomTemplate` 含 `id`、`title`、`description`、`workflow`、创建/更新时间。
- `plans/<planId>.json`：`title, goal, template, templateName?, workspace, source, conversationContext, policy, nodes, edges`。
- `runs/<runId>.json`：运行快照与运行状态。
- `artifacts/<runId>/...`：节点尝试产物与最终报告。

### Workflow 节点

统一规范化形式 `{id,title,type,role,instructions,dependsOn,artifacts,provider?,command?,rejectTo?,checklist?,requireComment?,maxAttempts?,timeoutSec?}`：

- `type`: `agent` | `human_gate` | `script`。
- `dependsOn`: 前向上游；`edges` 由同样的依赖规整生成。最多 32 节点、16 产物/节点。
- `artifacts`: `{id,name,path,mediaType,required}`，`path` 必须是安全相对路径；缺失 required 产物使节点失败。
- `human_gate`: `rejectTo` 必须是非人工祖先；`checklist` 仅 gate 可定义（≤12 条，每项 trim 后 1–300 字符，禁止重复）；`requireComment` 布尔仅 gate 有意义，非 gate 只容忍 `false`/未定义。`rejectTo` 是回退语义，不参与前向图判环。
- `script`: 必须同时 `settings.allowScriptNodes` 与 policy.allowScripts=true；内置模板/自定义模板不使用 script。
- `policy`: `maxParallel(1–8)`, `nodeTimeoutSec(10–7200)`, `maxAttempts(1–5)`, `allowScripts`。运行时并发取全局与快照的 min。

### Plan 与 Run

Plan 是已校验的工作流草稿。`startRun(planId)` 深拷贝完整 workflow 为 `run.workflow` 并建立 `run.nodes[id]`：

```text
Run: id, planId, title, goal, template, templateName?, workspace, source,
     policy, workflow(冻结), edges, status, nodes(运行时), events, gateHistory,
     reworkFeedback, artifacts, finalReport?, createdAt/startedAt/updatedAt/endedAt
NodeRun: status, attempt, provider, model, startedAt/endedAt/durationMs,
         output, stderr, error, lastError, exitCode, artifacts[ids], prompt,
         history[{attempt,status,provider,startedAt,endedAt,durationMs,error}], gate?
Gate: status pending|approved|rejected|cancelled, createdAt, decidedAt, decidedBy, comment, attempt
Artifact: id, nodeId, attempt, name, relativePath, mediaType, size, kind, active
```

- 运行状态：`running | waiting_approval | paused | succeeded | failed | cancelled`。
- 节点状态：`pending | running | waiting_approval | succeeded | failed | cancelled`。
- `waiting_approval`：至少一个 gate pending 且无运行中任务（其他分支可继续）。`paused` 期间不调度新节点，且不结算终态，直到恢复。
- `events` 最多 1,500 条，含 `seq/time/type/nodeId?/attempt?/message/data?`。节点 stdout 32,000 字符、stderr/error 8,000 字符；完整契约产物仍可在磁盘。

`JsonStore` 用单写队列 + 同目录临时文件原子替换（Windows EPERM/EACCES/EBUSY 重试）。发布模板快照、run 事件与状态更新均在内存变更后排队落盘；`flush()` 等待写链。读产物先按索引取 relativePath，再 realpath 前缀校验且拒绝越界/符号链接。

## 4. 内置模板与 Prompt

`src/templates.js` 以声明式 helper 定义 10 个模板（`standard`, `quick`, `bugfix`, `feature-spec`, `review-only`, `test-hardening`, `refactor`, `release-ready`, `security-audit`, `docs-maintenance`）。每个模板声明本地化名称/描述/bestFor/tags 与 DAG。

共同约束：

- 并行分支仅只读评审/验证；写项目的实现角色串行。只读分支仍可把报告写到各自 artifactDir。
- gate 前如有前置方案/审计，下游实现节点直接依赖对应前置文档 + gate，避免只依赖 gate 丢失文档正文。
- 前置方案/高风险处置 gate `requireComment:true`；最终验收/文档验收 false。退回始终必填。
- `stripApprovalGates(nodes)` 在 `includeApproval:false` 时删除 gate，并把下游依赖重连到 gate 的上游（递归、去重）。`review-only` 默认退回目标 `code_review`。

`planner.generatePlanFromBrief` 取模板、标题/目标、workspace、policy 并返回归一化 workflow。`buildNodePrompt` 包含角色、总体目标、原始对话上下文、当前节点指令、项目 cwd、本次尝试 artifactDir 绝对路径、直接上游输出摘要/产物名、返工反馈及交付契约；要求无人值守自主完成任务、报告如实证据、不泄露密钥。

### 对话提取

- 模型工具路径：`session.readEvents()`（兼容快照 fallback）→ `extractConversation()` 仅接受 `user/message` 且 `source.kind='user'` 或 `'agent-message'`；剥离子 Agent 路由前缀；移除运行时/技能目录/时间/审批提示，trim 与总/单条字符预算。
- Chat 按钮路径：客户端 `useChat` snapshot 的已加载 `legacy.nodes` → 仅 `user/steering` 与 `assistant` 的正文 text block；角色前缀合并，保留最近文本 ≤29,000 字符；排除 reasoning/tool/context。

### 自定义模板

`saveCustomTemplate` 校验 id/title/description/workflow，禁止 `script`，拒绝与内置 id 冲突；保存骨架时 provider 等动态字段可省略/以占位符替代。`instantiateCustomTemplate` 递归替换白名单字符串中的 `{{goal}}/{{title}}/{{conversation}}`（单次替换），填充默认 goal/title/workspace/policy/provider，再调用统一 `validateWorkflow`；返回 template=自定义 id 与 templateName。实例化结果写入 plan 快照，模板后续修改/删除不影响已有 plan/run。`deleteCustomTemplate` 内置模板返回 `BUILTIN_TEMPLATE_READONLY`。

## 5. 调度与人工门禁

`_tick(runId)` 串行化调度（`_ticking` set，重入标 `_tickAgain`）：

1. 对每个 pending 且全部依赖 succeeded 的节点：gate 直接 `_openGate`（attempt+1、gate pending、事件 gate/waiting）。
2. 非 gate 按 `min(settings.maxParallel, run.policy.maxParallel)` 启动到并发上限。`_startNode` 同步置 running/attempt+1/history，然后异步 `_executeNode`。
3. `_refreshStatus`：全成功→`_finalizeRun`；paused 保持 paused；有 running→running；无 running 时 failed 优先于 waiting gate；无 gate/failed 且仍 pending 保持 running 等待。
4. `_executeNode` 创建 `AbortController` + timeout timer；按 node.provider（或自定义模板实例化的 provider；`auto` 选择第一个启用可用 CLI）解析，生成 prompt，调用适配器；超时用 `timeoutError` abort。失败自动重试直到 maxAttempts，耗尽置 failed/error，运行最终 failed；成功则收集产物并 succeeded。
5. 每个节点结束 finally 从 controller map 删除并触发下一次 tick。

### 审批

- `approveGate(runId,nodeId,comment)`：仅 bridge；校验 gate pending、运行非终态、`requireComment` 时 comment 非空。写入 query `comment/decidedBy:'user'`、gateHistory、节点 succeeded，持久化后 tick。
- `rejectGate(runId,nodeId,{targetNodeId,comment})`：comment 必填；target 必须为 gate 的非人工祖先；计算目标及所有后代，若范围含 running 返回 `NODES_RUNNING` 且不改状态。否则重置目标及后代为 pending、清除当前输出/错误/gate、将相关旧 artifacts active=false、保留 history；追加 gateHistory/reworkFeedback；目标再次运行携带最新反馈。gate 再次到达时 attempt+1 并重新等待。
- `pause/resume/cancel/retry`：见 README；cancel 先置节点/run cancelled并持久化，再 abort 全部该 run controllers 并等待 done（上限10秒）；仍有 controller 时 `retry`/`deleteRun` 返回 `RUN_STOPPING`。retry 只重置 failed/cancelled 节点。run 真正卸载 `dispose()` 中断在途并保留可恢复状态。
- `_recoverRun`：启动加载时 running 节点回 pending/历史 interrupted；运行默认 paused（可配置 autoResume）；waiting/paused 保留；如果全部 succeeded 但缺 final report 则重新调度补报告。

## 6. CLI 适配与进程

- `AdapterRegistry.detectAll` 读设置、解析原生入口，5s `--version` 探测，缓存 15s；自动选择按 `claude-code → codex → opencode → dsh`。
- `resolveProvider`：显式可执行文件优先；Windows 上若只找到 `.cmd` shifter，内置 CLI 推导同目录 native 入口；`codex` 的 JS 包用 node.exe + codex.js；DSH 用 Electron exe + `--expose-internals <cli.js>` 且子进程 env `ELECTRON_RUN_AS_NODE=1`。`.cmd` wrapper 仅固定参数白名单使用；OpenCode 的 prompt argv 禁止走 wrapper。
- `buildInvocation`（见 README 表）：Claude stream-json stdin、Codex JSONL exec stdin、OpenCode argv json、DSH headless stdin。Codex 加 `approval_policy="never"` 与 artifactDir `--add-dir`；Claude/DSH 也把 artifactDir 加为额外可读/写目录；权限沿用用户配置，不默认 bypass。
- `runProcess` 使用原生 spawn（POSIX 独立进程组），分别消费 stdout/stderr 并限长（stdout 8 MiB 检测溢出，stderr保留尾部 96KiB），stdin 关闭 EPIPE 忽略。abort 时 Windows 直接 `taskkill.exe /PID <pid> /T /F` 等待 close 而非先杀根；POSIX 进程组 TERM→2.5s KILL。wrapper 参数有控制字符/元字符校验。
- `parseProviderOutput` 纯 reducer：Claude `result` 终态优先于 assistant text；Codex `turn.completed`+agent_message、`turn.failed` 失败；OpenCode text+step_finish 非 tool-calls；DSH final 且 reason.kind=completed。exited0 但缺成功终态/文本为空→PROTOCOL_ERROR。
- env 仅供子 CLI `LOOPAUTOGO_ARTIFACT_DIR`（指向尝试目录）；不修改全局登录配置。stderr 中可见 Codex 自身 WebSocket/MCP 可选服务噪声，不影响成功判定（终态+退出码）。

## 7. 产物与报告

- 每次尝试目录 `artifacts/<runId>/<nodeId>/attempt-N`。收集器逐契约 realpath/lstat 校验普通文件、限在 realBase；记录 meta。stdout.md 始终写入（标题/节点/尝试/执行器/模型+输出），stderr.log 如有则写，git status/patch 如为 Git 仓库且有内容则写。
- `redactSecrets`：PEM 私钥块、JWT、常见 API key/token（sk/pk/rk、gh*、github_pat_、Slack xox*、Google AIza、AWS AKIA/ASIA）、Authorization Basic/Bearer、键值 password/secret/token/api_key 等。对输出/错误/Git 文本使用；契约文件本身不改写。
- 最终 `_finalizeRun` 仅在全部节点 succeeded 后生成 `final/FINAL_REPORT.md`（目标、运行信息、节点表、人工审核记录、最终交付摘要取 reporter 或最后 agent、当前活动产物、各节点摘要）。`finalReport` 记录为该产物；旧尝试仍可审计但 inactive。
- `readArtifact` 只按 run.artifacts 索引定位，不存在/越界/超 4MiB 报错（大产物给本地路径）；文本可预览，二进制/图片 base64 下载。`deleteRun` 仅终态且无 controller，删除该 run 记录与 artifacts 目录。

## 8. RPC 与模型工具

### UI RPC：POST `/api/loopautogo/rpc`

同源 JSON；根据 action dispatch：

`state`（settings/providers/plans/templates/runs/pendingGates/suggestedWorkspace，可带 runId）、`getRun`、`getPlan`、`getTemplate`、`saveTemplate`、`deleteTemplate`、`generatePlan`、`startRun`、`control`、`approveGate`、`rejectGate`、`readArtifact`、`saveSettings`、`detectProviders`、`deletePlan`、`deleteRun`。

入口在 `ctx.inject(['webServer'])` 中用 `ctx.effect` 注册 `kind:'exact'` route；handler 校验已 admission 的 connection、loopback Host/socket、同源 Origin、非 cross-site、Content-Type JSON、`x-loopautogo:1`、≤512KiB。错误响应 `{ok:false,error:{code,message,details?}}`，HTTP 状态可用。

### 模型工具 `loopautogo`

动作：`plan_from_conversation`, `plan_from_workflow`, `templates`, `save_template`, `delete_template`, `start`, `status`, `list`, `control`, `artifacts`, `read_artifact`。`createLoopAutoGoTool` 的 JSON Schema 只开放这些动作；`execute` 直接调用 engine 公共计划/控制/读取方法，**没有 approve/reject 分支**。`plan_from_conversation` 自动 start 由 `settings.autoStartPlans` 或显式 `start`；`plan_from_workflow` 始终冻结为自定义计划；`read_artifact` 文本截 20,000 字符并给路径，二进制不返回 base64。工具结果经 `compactRun` 摘要（节点状态、attempt、门控、产物、事件尾部）。

Host `apply` 还注册 engine lifecycle 清理、错误诊断文件；Bundle 元数据在 `locale/*.json` 双语标题/描述和 `package.json` dsh 字段。

## 9. Web Client UI

- 模块 `window.__ModuleLoader__.load({id:'loopautogo', factory(require){ const React=require('react'); ... }})`；无 JSX/构建/第三方包。
- `inject:['slots','layout']`。`main` keyed slot key `loopautogo` 注册 `Page`；`sidebar.panellist` id `loopautogo` order35 注册图标+label；`conversation.input.left` id `loopautogo-chat-launch` order30 注册 `ChatLaunchButton`。均使用 `ctx.slots.inject(owner,()=>ctx.slots.register(...))`。可选 `ctx.inject(['locale'])` 订阅宿主语言，`navigator.language` fallback。
- `Page`：1500ms 轮询 `state`（设置页/无活动 run 时可跳过）；单 AbortController + 序号/in-flight 防重。顶部 tab 编排台/运行记录/设置；待审数徽标。`selectRun` 切 desk+获取 run。`openCreate` 和 `launchListeners/pendingLaunchDraft` 缓冲对话入口信息，页面挂载即消费并打开弹窗。`TemplateManager` 直接调模板 CRUD RPC、保存后刷新；`SettingsPanel` 使用 draft/dirty 状态和校验，执行器卡片显示 detect 健康。`SavedPlans` 展示无 run 的计划启动/删除；`RunsTable` 历史；`RunDetail` 用 `key=run.id` 隔离本地状态。
- `CreateRunDialog`：字段 textarea/title/workspace/template(select from state.templates)/provider(#state.providers)/includeApproval/startNow；种子 `initialDraft`（conversation/goal/title/sessionId）来自 Chat 按钮；生成 payload source.kind conversation(+sessionId)；调用 generatePlan 后可选 startRun；若生成成功但启动失败保留 planId 供仅重试启动。当前工作目录不默认 profile cwd。
- `ApprovalCard`：仅 pending gate 显示；通过/退回；退回目标由 run.workflow nodes 的 dependsOn 递归找非人工祖先，默认 rejectTo。`requireComment:true` 时通过也前端校验，后端仍强制；`checklist` 以提示列表显示，不自动判定。评审评论、目标、错误、busy 在请求期间锁定并保留。
- `DagBoard` 按依赖深度分层；同层 cards；状态、角色、执行器、attempt/time；选中显示 NodePanel(prompt/output/stderr/errors/feedback/artifacts)/EventTimeline。`ArtifactPanel` 按活动记录列，最终报告置顶；`ArtifactPreviewModal` 文本 `<pre>`、image data URL（仅 image/*，失败回退信息）、二进制提示路径；下载 base64→Blob→临时 a[download]→revoke，由浏览器另存对话框决定落点。
- 样式为 factory 内 CSS 字符串+组件 `<style>`，全部颜色映射到 `--dsw-alias-*` theme tokens（`color-mix` 派生），含 focus-visible、`prefers-reduced-motion`、响应式断点。ARIA labels/roles、对话框焦点/Esc、tabs 方向键/Home/End、Toggle aria-checked、错误 role=alert、toast role=status。ChatLaunchButton 独立小胶囊只使用主题 token。

## 10. 测试与验收

`node --test --test-reporter=spec test/*.test.js` 使用内置 runner，每测试独立 temp dataDir/workspace并 dispose 清理。测试文件：

- `planner.test.js`：对话提取/预算、模板、DAG/循环/路径/门禁校验、prompt。
- `templates.test.js`：10 模板目录/DAG/门控/剥 gate；门禁清单/requireComment 边界；自定义 CRUD、上限、占位符、provider/policy、持久化、删除不影响运行。
- `templates-rpc.test.js`：真实 HTTP RPC 模板 CRUD/跨站拒绝、模板运行、必填意见；工具模板动作/无审批权限。
- `engine.test.js`：真实 engine mock/脚本进程端到端、并行上限/分支并发、自动重试、退回重跑、暂停/取消/恢复、进程树、产物逃逸/脱敏/Git、设置校验、模板 gate 流程。
- `adapters.test.js`：四 CLI reducer、原生解析/健康探测、Codex argv（approval_policy、artifactDir）、假 Codex、runProcess。
- `bridge.test.js`：同源/认证、真实 HTTP RPC、人工审批权限边界、工具无法审批。
- `market-publish.test.js`：包/bundle 元数据、索引生成、版本与固定 Git 提交。
- `workspace-safety.test.js`：未设置默认 workspace 不隐式回退进程 cwd。

验证证据见 [VALIDATION.md](VALIDATION.md)。自动测试覆盖 mock、脚本子进程、假 CLI 和 bridge；真实 Codex CLI 的两次运行（世界地图项目 + 小任务契约收集）及真实 DSH UI 验收记录在其中，其它真实 CLI 的生成调用未验证。
