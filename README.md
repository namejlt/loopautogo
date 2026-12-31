# loopautogo

[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-0.3.1%20%7C%200.4.0--rc.2-2563eb)](docs/COMPATIBILITY.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-0d9488.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.4.0-7c3aed)](CHANGELOG.md)

> 把 DeepSeek 对话变成可隔离并行、可人工审核、可自动返工、可恢复的持续研发交付流程。

`loopautogo` 是 DeepSeek Harness（DSH）原生本地 bundle，当前版本 **0.4.0**。同一安装包声明兼容
DSH `^0.3.0-rc.5 || ^0.4.0-rc.2`：0.3.1 的既有行为保留，0.4.0-rc.2 为本轮实际加载、页面与 RPC 验收宿主
（见 [COMPATIBILITY.md](docs/COMPATIBILITY.md)）。
产品名、工具名与界面入口保持 `loopautogo`；npm 包名遵循 DSH 生态常见的 `dsh-` 前缀，使用
**`dsh-loopautogo`**（仓库仍为 `namejlt/loopautogo`）。这样在 npm/Git 安装和插件列表中能直接被
识别为 DSH 插件，又不改变用户已经熟悉的工具与界面名称。

## 图片说明

![loopautogo 使用流程](docs/assets/usage-flow.svg)

> 图 1（功能示意，非界面截图）：对话入口 → 模板/执行器预填 → 隔离工作区并行 → 证据清单审批 →
> 产物、指标与脱敏诊断。

![loopautogo worktree 隔离与合并](docs/assets/worktree-flow.svg)

> 图 2（功能示意，非界面截图）：Git worktree 隔离写者、串行合并锁、检查点、冲突现场保留以及
> 审批成功后的原分支快进。

真实运行证据、已知限制与逐项闭环见 [VALIDATION.md](docs/VALIDATION.md) 和
[PRODUCTION_AUDIT.md](docs/PRODUCTION_AUDIT.md)。当前定位是**单用户、本地、可控仓库**的生产试点；
不把 Git worktree、同机进程或本地 JSON 持久化宣称为企业多租户或安全沙箱。

## 0.4.0 效率与交付

### 模型 / Effort、模板参数与启动预设

- 创建计划时可填模板声明的参数（UI 仅提交当前模板声明的变量；RPC `generatePlan.variables`，工具
  `plan_from_conversation.variables`）。模板参数、版本与单次替换规则沿用 0.3.0。
- 创建弹窗可填每计划的 **模型（可选）** 与 **Effort（可选）**（输入框；也可用 RPC `generatePlan.model` /
  `generatePlan.effort`），冻结在 `workflow.execution`，优先级为
  节点 `provider/model/effort` > 计划 `execution` > 设置中的 provider 模型 > 适配器默认。
  能力来自各 provider 的 `capabilities`（随 `state.providers` 返回）：显式请求未声明的模型/Effort 会在
  执行或重跑前以 `MODEL_UNSUPPORTED` / `EFFORT_UNSUPPORTED` 拒绝，不假装已传递。
  `mock` 为 freeform 模型与 Effort，并在结果中回显 requested/applied；`claude-code` 声明 Effort
  `low|medium|high|xhigh|max`；`codex` / `opencode` 只声明 freeform 模型；`dsh` 走 profile 路由，
  **不接受显式模型或 Effort**（历史设置里的 DSH `model` 仍可加载并记录降级，不改写你的设置文件）。
- 设置页可把已有计划/运行保存为 **启动预设**（名称必填，最多 50 个，存 `presets.json`）。预设冻结 workflow，
  不保存输出、节点状态、凭据或源对象引用；启动时重新校验工作流与工作目录。
  **“使用预设”只生成新的草稿计划（`draft:true`），不会自动启动**；需要再显式开始。
  “复制为草稿计划”（`duplicatePlan` / `duplicateRun`）同样只产生未启动的新计划，不复制节点状态。
  启动预设与复制在 RPC 中，模型工具没有这些动作。

### 节点重跑：先预览、再确认

- 仅管理页 / 同源 RPC：`previewNodeRerun` → `rerunNode`。只允许 **agent 节点**；运行仍有控制权或处于
  不可重跑状态、存在待决人工 gate 时拒绝（`RUN_ACTIVE` / `PENDING_GATE` / `RUN_NOT_RERUNNABLE`）。
- `changes` 只接受 `instructions`（1–30000 字符）、`provider`、`model`、`effort`（空串或 `null` 表示清空），
  其他字段 `INVALID_RERUN_CHANGES`。预览返回 `previewId`、`resetNodeIds`（目标及其全部下游）、
  `affectedNodes`、`retainedNodes`（不受影响、保留的节点）、`invalidatedApprovals`、
  `writeSideEffects:{requiresConfirmation,reasons}` 与 `expiresAt`。
- 预览凭证只存内存、**5 分钟有效、单次使用**，确认时必须提交同一 `runId/nodeId/changes` 与 `previewId`，
  否则 `RERUN_PREVIEW_INVALID`。涉及写节点、脚本或共享工作区时 `requiresConfirmation` 为真，须显式
  `confirmed:true`，否则 `RERUN_CONFIRM_REQUIRED`，UI 在确认前展示“副作用确认”。
- 确认后是一次**新 attempt**：重置范围为预览列出的下游闭包；旧产物保留为只读历史（标
  `active:false` / `inactiveReason:"node-rerun"`，不删除），旧节点历史尝试可见；待决审批被作废而不会自动通过，
  下游人工 gate 必须重新走审批；模型/Effort 变化清除旧会话绑定。写节点的旧分支在复用前归档保留，
  不回滚源分支或用户提交；旧改动与外部副作用**不会被撤销**。预算不重置。

### 只读预检与结构化失败摘要

- 预检入口 **只针对已有草稿/计划**：UI 在生成草稿后调用 `preflightPlan({planId})`；没有草稿时提示先生成草稿。
  预检只读，不调用模型、不写工作区：检查工作目录、Git 仓库/分支/HEAD/未提交改动/锁文件/未完成操作、
  执行器是否安装并启用、显式模型/Effort 能力、Token 预算与超时；`dirty`、锁文件等是**警告**而非新增阻断。
- 真正启动（`startRun`）时把预检结果保存到 `run.preflight`，不通过则保留原始错误。
- 节点失败时生成结构化 `failureSummary`（`schemaVersion:1`）：`kind/code/category/title/reason`、
  `retry:{scope,retryable}`、`evidence:{nodeId,attempt,provider,model,effort,exitCode,durationMs,artifactIds}`、
  `suggestions:[{code,label}]`，原始错误与产物不被替换；运行级也保存首个失败摘要。UI 展示原因、影响、
  建议与重跑范围，可一键进入节点重跑预览。

### 审批收件箱与页面存活期通知

- `approvalInbox({status:'pending'|'all'})` 从权威 run 派生所有待审人工关口：运行/节点标题、等待毫秒
  `waitingMs`、检查清单、`requireComment/requireChecklist`、产物入口与风险
  （`elevated`：工作流允许脚本、上游存在写节点、或使用共享工作区；否则 `normal`）。
  归档不隐藏收件箱；**不提供批量批准**，实际批准仍走 `approveGate` 原路径。
- 页面内收件箱持续更新；设置中的浏览器通知默认关闭，只有用户点击启用并授权后才生效，且**仅在页面存活、
  轮询检测到新的待审关口时**发浏览器 `Notification`。没有 Service Worker、后台推送或离页送达承诺；
  权限被拒时页面内收件箱仍更新。

### 交付、历史与清理

- 交付默认 **`local`**，不调用 `git push`/`gh`，沿用本地快进。只有显式把交付设置改为 `github`
  并在 UI 点“交付”或调用 RPC `deliverRun` 才走 GitHub 路径；模型工具没有推送/交付动作。
  GitHub 模式成功终局保留集成分支、**不自动快进原分支**；交付仅对 `succeeded` 运行可用。
- GitHub 交付把集成提交推到 `loopautogo/<runId>`（仅普通 `git push`，非 force）；`createDraftPr`
  默认 true 时用 `gh pr create --draft` 创建**草稿** PR，重复调用按运行标记复用已有 PR，不重复创建。
  命令白名单拒绝 `--force`/`--force-*`/`--delete`/`--mirror`/`--admin`/`--auto` 等，不自动 ready、
  不自动合并，也不执行 `gh pr merge`；“刷新交付状态”（`refreshDelivery`）只读查询 PR/审阅/CI，
  失败只降级 `run.delivery.refresh`，不改变 run 的 `succeeded`。
- `createIssue` 默认 false；创建交付 Issue 只是**显式**操作（UI 按钮 / RPC `createDeliveryIssue`），
  `deliverRun` 从不顺带创建；按运行标记查找并复用已有 Issue。
- 交付是旁路：成功或失败只更新 `run.delivery`（`disabled|succeeded|failed|degraded`）与原因，**不修改
  run 状态、提交、产物或证据**；缺 `gh`/未登录/remote 不可用等写入原因码，不删除本地提交与报告。
  配置中没有 Token/密码/私钥字段；不负责 GitHub 登录。本轮仅以 fake runner 自动化验证，未对真实远端写入。
- 历史查询 `queryRuns({q,status,archived,limit,cursor})`（`limit` 1–100，默认 20）返回摘要（含
  `archivedAt`/`pinned`）与 keyset `nextCursor/hasMore/total`；UI 支持搜索、状态/归档筛选与“加载更多”。
  `archiveRun`/`restoreRun`/`pinRun` 只改归档或置顶元数据，
  不改运行状态、不隐藏待审。
- 历史清理分两步：`previewCleanup({olderThanDays,keepPinned})` 只读列出候选（默认 30 天、保留置顶），
  排除非终态、仍受控、有待决 gate、置顶或未到期的运行，返回候选 ID、可释放字节与确认 token；
  `cleanupRuns({candidateIds,confirmToken})` 必须带该 token（5 分钟有效、单次使用），逐个复核后删除仍合格者，
  返回 `deleted` 与 `skipped[{id,reason}]`。**不会自动清理**；删除运行不删除审计日志。

### 节点日志、审计、扩展与 DSH 投影

- 节点面板按需“加载节点日志”（`getNodeLog`）：返回当前输出与 stderr，运行中仅有界 `liveLog`，
  脱敏并去除 ANSI，最多读取 120 KiB（超出截断并给出原始字节数），不读任意文件、不启动模型、不重复轮询。
- **审计**：`gate.approved`、`gate.rejected`、`node.rerun`、`run.cleanup`、`delivery.*` 追加写入
  `$DSH_HOME/loopautogo/audit/YYYY-MM-DD.jsonl`，每条带 `previousHash/hash` 哈希链；敏感键替为
  `[REDACTED]`，prompt/输出/正文等大字段不落审计，`details` 超长截断。批准人身份来自 DSH admission
  而非请求体（`host-peer` 可验证；旧本地通道标 `unverified-local`），`decidedBy:"user"` 只是兼容标签。
  本地哈希链不是外部不可抵赖存证，有文件写权限者仍可重写整条链。
- **扩展接口**：`src/extensions.js` 提供受信任进程内 `ExtensionRegistry`（`provider` / `notifier` /
  `artifactCollector`），校验 ID、保留名、重复注册、允许字段与函数类型，`notifyAll/collectAll` 隔离单个
  扩展的错误。它**不接受字符串/URL/模块路径加载代码**，没有 RPC 或工具入口，当前是代码级/可测试边界，
  不是第三方扩展市场。
- **DSH 投影**：`src/dsh-projection.js` 的纯函数 `projectRunForDsh(run)` 把 run 投影为深冻结只读 DTO
  （`schemaVersion:1`、`readOnly:true`、进度、节点摘要、待决 gate、产物相对链接、失败摘要可选），
  丢弃 prompt/instructions/输出/事件/绝对路径/凭据。它不写 `ctx.jobs`、不追加 Session 事件、不接收取消，
  当前仅库与测试可用，未接入页面或原生 Job。**run store 是唯一事实源**，双写 Job/Session 会漂移并产生
  插件控制之外的取消路径，所以本版不做双写。

默认关闭/显式启用清单：交付 `mode=local`、`createIssue=false`、`watchChecks=false`（仅保存的开关）、
浏览器通知关闭、清理不自动执行、GitHub 交付不使用 force、不自动合并、不自动创建 Issue；模型工具仍无
approve/reject、重跑、预设、推送或清理动作。

完整设计与边界见 [DESIGN.md](docs/DESIGN.md)，实测见 [VALIDATION.md](docs/VALIDATION.md)。

## 0.3.1 生产加固

- **只读节点副本隔离并显式失败**：Git 模式下只读节点运行在一次性独立本地 clone 中（单分支、
  `--no-hardlinks`、移除指向源仓库的 remote），不再使用与源仓库共享 git-dir 的 detached worktree；
  非 Git `shared` 模式使用带文件清单指纹（路径/类型/大小/mtime）的一次性快照。上游输出可见，但节点收尾
  会检查 Git 工作树（含 ignored）、HEAD/提交与 refs，或校验快照指纹；任何写入/提交/ref 变化都丢弃视图并
  让节点以 `READ_ONLY_VIOLATION` 失败，且发生在 `revise` 返工分支之前。它防普通本地工具误写，**不是**
  对抗恶意脚本直接访问源仓库路径的操作系统沙箱。
- **返工保留并行成果**：人工退回与自动返工真正重置目标及全部下游节点，先把旧下游贡献从集成树移除，
  再从回退后的状态重新执行；不相关的已合并写者仍被安全重放。重放失败先恢复集成树原 HEAD、不写审批
  决定、不重置任务。多个节点合并时保存可审计的合并记录。
- **并发、取消与审批竞态**：`maxParallel` 仍是跨独立运行共享的硬上限。中央同步 drain 维护进程内 FIFO
  等待队列：已有且仍合格的就绪 run 保持相对顺序，新就绪者排到队尾；每次从队首授一个名额，若该 run
  仍有本地 headroom/就绪工作则重新排尾。旧 waiter 一旦入队并持续合格，不会被持续新到的 run 反复插队
  （名额持续释放且运行最终收尾的正常推进条件下）；只有一个就绪 run 时可用满其余本地 headroom。这不是
  抢占、持久租约、墙钟延迟上界或跨主机调度。暂停/继续、取消、重试、删除、审批/退回、自动返工与最终
  结算共享 per-run 临界区；待生效的取消会阻止调度新节点。取消先提交 cancelled 状态，再等待进程树关闭，
  因此并发退回或自动返工不能把 cancelled 恢复成 running，也不能启动刚被重置的节点。
- **失败计量与重试安全**：CLI 失败/超时但已报告 usage 的尝试仍计入预算；OpenCode 多步 usage 累加。条件
  分支因上游失败被跳过时，手动重试会重新打开该分支并清理旧跳过产物。
- **真实本机 Codex 闭环**：显式按需脚本 `scripts/real-codex-acceptance.mjs`（不纳入 `npm test`）在全新
  临时 Git 仓库中走“真实 Codex 写入 → 独立只读 clone 中的真实 Codex 验收 → 引擎人工关口 API → 快进
  合并”。本机 `codex-cli 0.179.0` 两次模型调用均一次成功并上报 usage，两份契约产物落盘。审批由脚本
  观察到 `waiting_approval` 后自动调用 `engine.approveGate`，**没有真人参与或真人来源校验**；
  `gate.decidedBy:'user'` 是引擎固定写入值，不能当真人批准证据。单机单次验收不等于通用模型质量、
  长上下文或成本承诺。
- **可清理、可诊断、可恢复**：显式 `deleteRun` 强制清理成功但未合入运行的私有 worktree/分支并聚合报告
  清理失败（保留运行记录供重试）；最终报告表头与列数一致；原子写入只重试可恢复的锁错误，耗尽后保留旧
  文件并显式失败；CLI `sessionId` 仅在同 provider 重试/返工时恢复，切换 provider 会清除旧绑定。

## 0.3.0 持续交付能力

### 从对话发起

- DSH 输入工具栏左侧的 **生成编排 / Orchestrate** 按钮读取当前对话已加载的用户/助手**正文**，
  自动跳转 loopautogo 并预填创建弹窗、简短目标、标题和 `source.sessionId`。
- 自动排除 reasoning、工具参数、工具结果、runtime-context、时间提示和技能目录。
- 对话有活动运行待审核时，会话头部还会出现 **待审核** 提醒入口，点击直达管理页。
- 模型工具 `loopautogo` 同样可以从 `user/message` 与子 Agent 委派任务轮次生成或启动编排。

### 并行隔离、检查点与冲突保留

- 在 Git 仓库且 `workspaceMode:"auto"` 时，每个运行有独立集成分支与 worktree；每个写节点/脚本在
  自己的 worktree、分支与 cwd 中执行；只读评审使用独立一次性 clone，能看到上游已合并输出，但其自身
  git-dir 与 refs 不共享源仓库。非 Git `shared` 模式为只读节点创建带清单校验的一次性快照。
- 节点完成在 run 级互斥锁内提交并合并到集成分支（`--no-ff` 保留节点提交）。记录 commit、分支、
  改动文件、`+insertions/-deletions` 和 checkpoint 事件。
- 人工审核通过、所有节点成功后，自动将集成提交 **fast-forward 到原分支**；等待审核期间原项目
  工作区保持不变。原分支脏或不能快进时保留集成分支/worktree 并明确说明。
- 两个并行写者修改同一文件会得到 `MERGE_CONFLICT`：失败节点的改动保留在私有分支与 worktree，
  原文件不被覆盖，冲突 checkpoint 与诊断可见。
- 非 Git 工作区自动回退 `shared` 模式并记录原因，不假装隔离。

### 实时活动、心跳与会话续跑

- Agent/脚本执行期间流式采集 stdout/stderr，尾部实时写入节点 `liveLog`（脱敏后最多 6,000 字符），
  写到 `logs` 事件与 `node/live` 活动；节点 3 秒心跳写 `heartbeatAt`，事件有 `lastActivityAt`。
- 空闲超时 `idleTimeoutSec`（默认 300 秒）在长时间无输出时中止节点，区别于总超时
  `nodeTimeoutSec`（默认 1,800 秒）。
- 适配器从 Claude Code / Codex / OpenCode / DSH JSON 事件提取 `sessionId`；重试、人工退回和
  自动返工尝试续用同一 CLI 会话（Codex `exec resume`，Claude/OpenCode/DSH 对应 resume 参数）。
  session id 只接受安全字符；不合法则回退为新会话。

### 结构化评审与有限自动返工

Agent 节点最终回复可附一个 `loopautogo-result` 代码块：

````markdown
```loopautogo-result
{"verdict":"pass","summary":"验收通过","route":["small"],"findings":[{"severity":"high","title":"边界用例缺失","evidence":"tests 未执行该分支","suggestion":"补充回归测试"}],"checks":[{"name":"单元测试","status":"passed","evidence":"9/9"}]}
```
````

- `verdict`: `pass` / `revise` / `fail` / `human`；`fail`/`human` 使节点失败并带原因，不伪装成功。
- 评审节点配置 `feedbackTo`（必须是非人工上游）后，`revise` 在 `autoReworkMax` 上限内自动重置
  目标及下游，附带 findings/证据进入上游新尝试；达到上限或未配置目标则保留状态并由人工判断。
- 自动返工计入 `autoReworks`、`autoReworkHistory`，不算人工退回；人工 gate 仍需用户审批。
- mock 执行器输出结构化 `pass`，无需模型费用即可验证路由、指标和界面。

### 条件路由、分支跳过与汇合

- 工作流 `edges` 支持 `{from,to,when:{route: string|string[]}}` 与 `{from,to,default:true}`；
  没有 `when`/`default` 的边无条件执行。每个源最多一条 default，default 不能与 when 同时声明。
- Agent 结果 `route` 命中出边标签才选择该分支；未选中的分支标 `skipped`（不调用执行器）。
- `joinRule:"all_success"`（默认）要求全部依赖成功；`none_failed_min_one_success` 允许至少一条
  实际选中的成功分支汇合，忽略被跳过分支，任何失败仍不会放行。
- 人工关口不能声明条件出边；向后兼容 0.2 的 `dependsOn` 写法（自动补无条件边）。

### 参数化自定义模板与版本

- 设置 → **研发流程模板库** 可新建/编辑/删除自定义模板 JSON，编辑版本号自动递增（新建 v1）。
- 模板可声明最多 12 个参数：

```json
[{"key":"audience","label":"目标读者","description":"交付对象","default":"开发者","required":false}]
```

- 在模板字符串中引用 `{{audience}}`；内建 `{{goal}}`、`{{title}}`、`{{conversation}}` 保留。
- 生成时通过 UI `variables`、RPC `generatePlan.variables` 或模型工具
  `plan_from_conversation` 的 `variables` 传值；必需参数缺失返回 `TEMPLATE_VARIABLE_REQUIRED`。
- 占位符单次替换，输入中的 `{{...}}` 不会被递归展开；未知变量拒绝；模板删除/更新不影响已冻结的
  plan/run 快照。内置模板只读。上限 50 个自定义模板、单模板 64 KiB，禁止 script 节点。

### 更严格的人工审核证据

- gate 支持 3–5 条 `checklist`（1–300 字符，拒绝重复项）和 `requireChecklist:true`。
- UI 展示必须逐项勾选的 checkbox，未完成不能通过；后端 `approveGate` 再次验证全部清单，
  绕过前端返回 `CHECKLIST_INCOMPLETE`。批准记录 `checkedItems` 到 gate 与 `gateHistory`。
- `requireComment:true` 的关口要求通过/退回均有审批依据；退回目标必须是非人工祖先，重置范围
  有运行中节点时返回 `NODES_RUNNING`。最终报告包含审核记录、勾选项、自动返工与 checkpoint。

### Token 预算、评审指标与诊断

- 记录每次、每节点、每运行输入/输出/总 Token（供应商 usage 优先，无 usage 时保守估算并标记）。
- `maxTokensPerRun` 默认 0 不限；达到上限后不再启动自动节点并将运行置 `paused`、
  `budgetExceeded:true`。用户 `resume` 显式记录 `budgetOverride:true` 后才能继续；人工 gate 仍可打开。
- `getMetrics`/RPC `getMetrics`/state.metrics 汇总运行总数、成功/失败/取消、成功率、平均耗时、
  Token、自动重试、人工退回、自动返工、预算暂停。
- UI 新增 **复制诊断信息**（运行详情与设置），输出脱敏 JSON：版本、traceId、状态、节点摘要、
  workspace/checkpoint、自动返工、Token；不包含进程环境、完整 prompt 或凭据。

## 安装与发现

环境：DeepSeek Harness `0.4.0-rc.2`（本轮验收宿主）或 0.3 系列 `^0.3.0-rc.5`（兼容范围与已验证边界见
[COMPATIBILITY.md](docs/COMPATIBILITY.md)）、Node.js 22+。无第三方运行时依赖、无构建步骤。

- **包名** `dsh-loopautogo`；**显示名/工具名/页面 key** `loopautogo`。
- **清单**：`package.json` 的 `dsh.bundle.patch`、`dsh.client`、`engines.dsh`；`cordis.patch.yml`
  插入 `id: loopautogo`, `name: dsh-loopautogo`。
- **市场索引**：[index.json](index.json)（DSH Plugin Market format 1，由
  [build-market-index.mjs](scripts/build-market-index.mjs) 生成），条目 `name:"dsh-loopautogo"`，
  固定到发布提交；图标、中英描述、版本、分类标签、关键词来自包元数据。

在 DSH **插件/Plugins → 发现/Discover → 管理索引源** 添加：

```text
git+https://github.com/namejlt/loopautogo.git
```

搜索 `loopautogo` 或 `dsh-loopautogo` 即可找到。也可从本地仓库安装，或调用 `plugin_manager`
`install_bundle`，`target` 传仓库目录或索引固定 Git 目标。当前安装行显示 `include:loopautogo`，
包依赖名 `dsh-loopautogo`。

数据目录保持 `$DSH_HOME/loopautogo`（产品名）；已存在的 0.2.x/0.3.x 设置、模板、计划与运行可继续加载，
新字段采用默认值。用户已保存的旧设置不会被静默改写；新安装默认节点超时为 1,800 秒。升级与回滚步骤见
[UPGRADING.md](docs/UPGRADING.md)。

## 快速使用

1. 在 DSH 对话中讨论需求，点击 **生成编排** 或让 Agent 调用 `loopautogo` 工具。
2. 在创建弹窗选模板、执行器、项目目录；复杂任务建议真实 CLI + 已有 Git 仓库。
   可选填模板参数、模型与 Effort（留空用默认或 profile 路由）；生成草稿后可先点“预检配置”（只读）。
3. 在编排台观察实时日志/心跳、并行 DAG、worktree/共享标记、Token、指标；节点失败时查看结构化失败摘要，
   按需“加载节点日志”。
4. 停在人工 gate 时在审批收件箱/审批卡检查证据，逐项勾选 requireChecklist 清单，写审批依据并通过或退回。
   可在页面启用浏览器通知（仅页面存活期间、需授权）。
5. 成功后查看/下载 `FINAL_REPORT.md`、节点契约产物；需要排障时复制脱敏诊断。
   需要重试某节点时先“重跑此节点”预览受影响下游与副作用，再确认；旧 attempt 只读保留。
6. 可在设置中把计划/运行保存为启动预设，用“使用预设”生成新草稿；历史页可查询/归档/置顶，
   “清理历史”先预览候选再确认。交付默认仅本地，GitHub 草稿 PR 需显式配置并点击交付。

### 10 个内置模板

`standard` 标准交付、`quick` 快速执行、`bugfix` 缺陷修复、`feature-spec` 规格驱动特性、
`review-only` 只读多视角评审、`test-hardening` 测试加固、`refactor` 安全重构、
`release-ready` 发布就绪、`security-audit` 安全审计、`docs-maintenance` 文档维护。

模板内置只读/可写角色约定、并行只读评审、前置方案审批和高风险处置审批；高风险/方案 gate
设置 `requireComment` 与 `requireChecklist`，最终普通验收不强制通过评论。实现、测试、评审节点
直接依赖前置文档与人工 gate，避免审批后丢失上游方案正文。

### 工具动作

`plan_from_conversation`、`plan_from_workflow`、`templates`、`save_template`、`delete_template`、
`start`、`status`、`list`、`control`（pause/resume/cancel/retry）、`artifacts`、`read_artifact`、
`diagnostics`。工具没有任何 approve/reject 动作；人工审批只存在管理界面同源 RPC。

## 执行器

| provider | 调用要点 | 默认权限 |
| --- | --- | --- |
| `claude-code` | `-p --output-format stream-json --verbose --input-format stream-json --permission-mode <mode> --add-dir <artifactDir>`；可 `--resume` | `acceptEdits` |
| `codex` | `exec --json -s <mode> --config approval_policy="never" --add-dir <artifactDir> --skip-git-repo-check -C <workspace> -`；resume 用 `exec resume` + config 沙箱 | `workspace-write` |
| `opencode` | `run --format json --thinking --dir <workspace>`，`--` 传 prompt；`--session` 续会话 | `safe` |
| `dsh` | `--profile headless --json --permission-mode <mode> --approval-policy never --add-dir <artifactDir> -`；`--session-id` | `workspace-write` |
| `mock` | 进程内确定性，流式输出 + 结构化 pass；不调用模型 | — |

- 权限模式：Claude `acceptEdits|auto|bypassPermissions|manual|dontAsk|plan`；Codex
  `read-only|workspace-write|danger-full-access`；OpenCode `safe|auto`；DSH `workspace-write|danger-full-access`。
- Codex 非交互调用显式 `approval_policy="never"` 仍保留所选 `-s` 沙箱；CSwitch/外部代理与模型认证不在插件内。
- Windows 从 npm/nvm shim 推导原生入口（`.exe`、`node.exe + codex.js`、DSH Electron）；用户显式路径优先。
  OpenCode prompt 超 16,000 字符报 `PROMPT_TOO_LONG`。
- 插件不读取/导出凭据，不自动登录；`installed/version` 不代表额度或认证可用。真实模型服务可能返回限流/配额
  错误（例如上游 503），节点会如实失败并保留 stderr 与诊断。

## 设置

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| `defaultProvider` | `auto` | 第一个启用且可用的真实 CLI，或显式 mock/CLI |
| `maxParallel` | 2 | 1–8；跨运行全局硬上限，实际并发 = min(全局, 计划 policy)；就绪 run 进入进程内 FIFO 分配名额 |
| `nodeTimeoutSec` | 1800 | 10–7200；总执行超时，中止自建进程树 |
| `maxAttempts` | 2 | 1–5；失败/超时自动重试，不占人工退回或自动返工预算 |
| `workspaceMode` | `auto` | auto：Git 仓库用 worktree；shared：共享目录兼容模式 |
| `idleTimeoutSec` | 300 | 30–3600；无输出空闲中止；独立于总超时 |
| `autoReworkMax` | 1 | 0–3；`feedbackTo` 评审节点的自动返工上限 |
| `maxTokensPerRun` | 0 | 0 不限，或 1000–100000000 Token；超限暂停，resume 记录 override |
| `autoStartPlans` | true | 工具未显式给 start 时自动运行 |
| `allowScriptNodes` | false | 全局允许 script 节点（默认禁止）；计划 policy.allowScripts 也需为 true |
| `autoResumeInterrupted` | false | Host 重启后默认 paused 等待用户；true 自动续跑 |
| `defaultWorkspace` | 空 | 绝对路径；UI 不自动使用主进程 cwd（例如 DSH profile 目录） |
| `mockDelayMs` | 120 | 0–10000；mock 延迟仅演示/验收 |
| `notifications.browser` | false | 页面存活期浏览器通知；需用户在页面点击授权，不承诺离页送达 |
| `notifications.sound` | false | 设置结构中保留的开关；当前页面未接入声音播放 |
| `delivery.mode` | `local` | `local` 或 `github`；默认不调用 git push/gh |
| `delivery.remote` | `origin` | GitHub 交付使用的远端名称，校验为安全名称 |
| `delivery.createDraftPr` | true | GitHub 模式下创建/复用草稿 PR；不自动 ready/合并 |
| `delivery.createIssue` | false | 是否允许显式创建交付 Issue；`deliverRun` 从不隐式创建 |
| `delivery.watchChecks` | false | 仅保存的开关；CI 状态只通过显式“刷新交付状态”只读查询 |

执行器可单独启用、覆盖 native 可执行文件、模型、权限模式；设置保存到 `$DSH_HOME/loopautogo/settings.json`。
每计划/节点的模型与 Effort 受 provider 声明的 `capabilities` 校验；`dsh` provider 的显式模型/Effort 会被拒绝。
交付设置只保存上面列出的模式、远端名与布尔开关，不保存 Token、密码或私钥。

## 数据布局

```text
$DSH_HOME/loopautogo/
├─ settings.json
├─ templates.json                 # 自定义模板含 version 与 params schema
├─ presets.json                    # 启动预设（冻结 workflow，不含输出/状态/凭据）
├─ plans/<planId>.json
├─ runs/<runId>.json              # 完整 workflow、节点、事件、metrics、diagnostics、checkpoints
├─ audit/YYYY-MM-DD.jsonl          # 追加式操作审计，previousHash/hash 哈希链；删除 run 不删除审计
├─ worktrees/                     # Git 隔离分支的集成与节点 worktree（成功后清理）
└─ artifacts/<runId>/<nodeId>/attempt-N/  # contract 产物、stdout、stderr、Git diff/status
   └─ final/FINAL_REPORT.md       # 最终交付报告（含审核记录、自动返工、checkpoint 证据）
```

- `JsonStore` 单独写队列 + 临时文件原子替换；stdout 限 32 KiB、stderr 8 KiB、事件限 1,500；
  节点与日志会脱敏明显密钥模式；**契约文件由 CLI 写入，不修改其内容**，不要把密钥写进提示词。
- 产物读取按索引 + realpath 前缀验证；拒绝符号链接逃逸与越界；页面读取上限 4 MiB，更大会给出本地路径。
- Git diff/status 在节点 worktree 内、提交前捕获，落入节点 attempt 目录；二进制 diff 为 base64。

## 安全边界

- **审批仅用户**：没有工具 action、没有 control op 能审批；requireComment 与 requireChecklist 由引擎强制。
- **新增能力仍只在管理页同源 RPC**：预设、重跑、预检、历史清理、交付动作均不在模型工具 action 中；
  扩展注册不接受 RPC/工具/字符串代码加载。
- **RPC**：同源 `POST /api/loopautogo/rpc`，DSH admission + 回环 + Host/Origin 同源 + 非 cross-site +
  `x-loopautogo:1` + 512 KiB 上限；非回环远程访问拒绝。批准/重跑/交付/清理的 actor 由 admission 给出，
  请求体中的 `actor`/`decidedBy` 被忽略；旧本地通道标 `unverified-local`，不能冒充可验证的 DSH peer。
- **取消**：自建进程树终止并确认收尾，仍有 controller 时拒绝 retry/delete，防止旧进程写新产物目录。
- **恢复/删除**：重载保留待审核和暂停状态；显式删除会清理该 run 自有 worktree/分支与产物（包括成功但
  未合入的私有结果），不删除原项目；清理失败则保留记录并返回错误供重试。
- **预算 pause 不隐藏人工关口**：预算耗尽仍打开 ready gate；只有继续调度自动节点前才暂停。
- **重跑不回滚外部世界**：只撤销插件自己的待审记录并把旧产物降为历史；源分支、用户提交、外部副作用不撤销，
  有写者/脚本/共享工作区时需额外确认，重置后的 gate 不自动通过。
- **交付安全边界**：默认 `local`；GitHub 模式仅显式触发、仅 `succeeded` 运行、仅普通推送与草稿 PR/显式 Issue，
  命令参数白名单拒绝 force/delete/admin/auto 等；交付失败只写 `run.delivery`，不改变 run 成功或删除本地证据。
  真实 GitHub 认证、远端分支保护与组织策略不在插件内验证或绕过。
- **清理与审计**：清理必须预览 + 确认 token、只删仍合格候选、不自动执行；审计本地脱敏并链式哈希，
  不是防篡改外部存证，也不替代仓库/主机级访问控制。

## 开发与验证

```powershell
npm run check                            # 语法检查（含 client.js）
node --test --test-reporter=dot --test-concurrency=2 test/*.test.js
npm run market:index                     # 代码提交后刷新索引（见 PUBLISHING.md）
```

0.4.0 最终实跑 `npm test`（`--test-concurrency=2`，spec）总 **188**、**188 pass / 0 fail / 0 skip**（约
98.6 s）；`npm run check` 全绿。代码提交 `af6433a596d3dfd43fa72b9f1fc258a861442b7a` 后，
`npm run market:index` 已生成 `index.json`（version `0.4.0`、commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、
engines `^0.3.0-rc.5 || ^0.4.0-rc.2`），`market-publish` 3/3；`npm pack --dry-run` 成功
（`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed / 1.0 MB unpacked / 47 files）。索引与发布验收记录随后提交为
`f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 并已推送至 `origin/main`（`5a2bd46..f7cd9d1`）；annotated tag
`v0.4.0` 指向该提交并已推送；[GitHub Release v0.4.0](https://github.com/namejlt/loopautogo/releases/tag/v0.4.0)
已创建（id `505586113`，中英文混合摘要，写明 188/188、真实 DSH 0.4 mock 验收与未做真实模型/GitHub 写入/npm
发布的边界）。`npm publish` 仍未执行（`npm whoami` 为 `ENEEDAUTH`）。
真实 DSH 0.4.0-rc.2 验收仅 mock；详见 [VALIDATION.md](docs/VALIDATION.md)、
0.3.1 的 [PRODUCTION_AUDIT.md](docs/PRODUCTION_AUDIT.md) 与 [DESIGN.md](docs/DESIGN.md)。
发布规则见 [PUBLISHING.md](docs/PUBLISHING.md)，变更见 [CHANGELOG.md](CHANGELOG.md)，
升级/回滚见 [UPGRADING.md](docs/UPGRADING.md)。

## 已知限制

- 隔离依赖 Git + clean HEAD；非 Git、到冲突或无法快进时明确回退或保留现场，不实现自动冲突解决/强制推送。
- 只读副本、写者 worktree 和本地脚本进程都不是操作系统安全沙箱；同用户恶意脚本仍可能直接改写源仓库、
  网络或凭据。需要抗恶意执行时应在独立 OS 账户/容器/受管 runner 中运行并限制挂载与网络。
- `maxParallel` 的 FIFO 公平只覆盖当前本机进程内被 scheduler 观察到的连续就绪 run：不抢占已在执行的
  节点，不保证墙钟等待时间上界或优先级，重启后队列不保留，也不是跨主机租约。节点若长期不释放名额，
  等待仍会持续；需要严格延迟 SLA 或多租户配额时应使用外部队列/租约系统。
- 并行写节点各自隔离，但合并顺序为完成顺序；存在语义冲突（不同文件但相互依赖）仍由评审/人工发现。
- 自动返工仅基于结构化 `feedbackTo` 与有限上限；不会代替人工验收，也不会无限循环优化。
- 定位仍是单机本地编排器：尚未实现跨主机 worker 租约/fencing、通用外部副作用幂等账本、绑定提交 SHA 的
  独立合并审批以及多租户强隔离。GitHub 交付仅按运行标记/idempotent 复用草稿 PR 与 Issue，不覆盖用户仓库中
  其它自动化；无人值守运行前应先在目标仓库以小规模、可回滚任务验收。
- **生产使用边界**：无人值守的全自动合并只适合有评审关口、可回滚提交且外部副作用可控的任务；
  需要独立网络/凭据隔离、审计不可抵赖或高可用队列时，不要把本插件直接当作受管执行平面。
- 未实现多用户/远程执行器/团队配额/知识库/MCP 策略中心/图形化模板画布；当前专注本地持续交付底座。
  扩展注册与 DSH 只读投影是代码级边界，未接入页面/原生 Job；无第三方扩展市场。
- 0.4.0 在真实 DSH 0.4.0-rc.2 隔离 profile 的页面/RPC 验收全部使用 **mock 执行器**，未调用真实模型；
  未做浏览器通知授权与离页送达、真实 GitHub 远端 push/PR/Issue 或真实 `gh` 写操作验收（本机未安装 `gh`，
  交付仅以 fake runner 测试）。清理只做预览/确认令牌测试与页面入口验证，不代表已在真实用户数据上执行删除。
- 0.3.1 的真实 DSH UI 与真实本机 Codex 验收（脚本自动调用 `approveGate`，非真人证据）仍是历史证据；
  0.3.x 兼容范围未在 0.4.0-rc.2 宿主的本次验收中重新做真实模型回归。真实模型只验证过单机小任务，
  生产灰度仍应按仓库控制权限、预算和验收。

## License

[MIT](LICENSE)
