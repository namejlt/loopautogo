# LoopAutoGo 0.4.0 效率与交付版：实现设计

- 日期：2026-12-31
- 依据：`docs/PRODUCT_ANALYSIS_2026-12-31.md`（用户已批准并要求完整实现）
- 基线：`5a2bd46` / 0.3.1 / 118 项 Node 测试
- 目标宿主：DSH `0.4.0-rc.2`；同一安装包继续接受 `0.3.0-rc.5` 及以上 0.3 预发布

## 1. 原则与范围

1. 先恢复真实可用：版本门、隔离 profile 宿主冒烟、模板运行参数、安装升级证据。
2. 日常效率优先：启动预设/草稿复用、单节点与下游重跑、审批收件箱、预检、模型与推理强度。
3. 团队交付可选且显式：默认完全本地；只有用户显式配置并触发时才调用 `gh`，永远只创建草稿 PR，不自动 ready/merge。
4. 不牺牲既有安全语义：人工 gate 仍只存在于同源 RPC；模型工具没有审批、重跑、推送、删除历史等动作；默认不开启网络出口或自动清理。
5. 不双写 DSH 原生 Job/Session 状态。原生融合本期只交付只读 DTO 投影与边界结论。

## 2. 数据与 API 契约

所有新增字段可选，旧 plans/runs/settings 原样可读；RPC 继续返回 `{ok:true,value}` 或
`{ok:false,error:{code,message,details?}}`。

### 2.1 执行配置与能力

- 优先级：节点 `provider/model/effort` > plan `workflow.execution` > settings provider 默认 > adapter 默认。
- 每个 adapter 声明 `capabilities({...})`：模型是 freeform/enumerated、可用 effort、是否支持 model/effort、是否支持 resume。
- 显式请求未声明能力时在任何执行/重跑前拒绝 `MODEL_UNSUPPORTED` / `EFFORT_UNSUPPORTED`；不得假装参数已传递。
- DSH 当前 adapter 不声明 model/effort：历史 settings 的 DSH model 继续可加载但记录 `applied:'profile-default'` 与 degradation；显式节点/运行级 DSH model/effort 被拒绝。
- mock adapter 回显 requested/applied，用于证明未掉包。只声明经过实现和测试的能力；实际 CLI 版本差异写入验证记录。
- session 续跑绑定 `{provider,model,effort}`；任一改变清除旧绑定，不跨配置 resume。

### 2.2 启动预设与复制

- `presets.json`：`{version:1,presets:[{id,title,description,workflow,execution?,createdAt,updatedAt,source}]}`。
- RPC：`savePreset`、`deletePreset`、`launchPreset`、`duplicatePlan`、`duplicateRun`。
- 预设保存冻结 workflow，不保存输出、状态、凭据或源 plan 引用；启动时重新验证目录和 provider。
- 复制 plan/run 只生成 `draft:true` 的新 plan，默认不启动；run 只复制 workflow/execution，不复制节点状态。

### 2.3 节点级恢复与可控重跑

- 仅 RPC：`previewNodeRerun(runId,nodeId,changes)`、`rerunNode(runId,nodeId,changes,{previewId,confirmed})`。
- `changes` 只含 `instructions/provider/model/effort`。预览返回 `{previewId, expiresAt, resetNodeIds, preservedNodeIds, warnings, requiresConfirmation, fingerprint}`；token 内存保存、短时有效、单次使用。
- `resetNodeIds = target ∪ descendants(target)`。run 必须终态或 paused，且没有控制器/运行中节点/待决 gate；否则 `RUN_BUSY`。
- 重跑是追加式新 attempt：保留 attempt 计数、history、旧 artifacts（标 inactive 不删除）与其他节点；清除重置范围的当前状态。旧写者分支在复用前重命名保留，不回滚源分支/用户提交。
- 有 write/script/shared 影响时 `requiresConfirmation:true`，调用方必须显式 `confirmed:true`；警告说明“旧改动与外部副作用不会被撤销”。人工 gate 不会因重跑被自动通过，重置后的下游需要重新走 gate。
- 预算不重置；session 绑定在新配置变化时删除。

### 2.4 预检与结构化失败摘要

- `preflightPlan(planId)` 只读，不调用模型、不写工作区；启动时保存 `run.preflight`。
- 检查 workspace、provider installed/enabled、认证未知、git 分支/HEAD/脏状态/锁文件、预算/超时。dirty/锁是警告而非新增强制阻断，保留现有兼容行为。
- 运行/节点当前失败派生 `failureSummary`：`{schemaVersion:1,kind,code,category,title,reason,retry:{scope,retryable},evidence:{nodeId,attempt,artifactIds,rawError},suggestions:[{code,label}]}`。原始 error/artifact 永不替换。

### 2.5 审批收件箱、通知与身份

- `approvalInbox({status})` 从权威 run 派生所有 pending gates，带 run/node 标题、等待时长、清单、风险与产物入口；不提供批量批准。
- 设置 `notifications: {browser:false, sound:false}`。页面存活时，对新增 pending gate 发浏览器 Notification（已授权时）并显示持久未读计数；不声称关页可达。
- `bridge` 的 admission 结果附带不可伪造 actor：DSH peer 为 `{kind:'host-peer',principalKind,peerId,verified:true}`，旧本地通道为 `{kind:'unverified-local',verified:false}`。请求体中的 actor/decidedBy 一律忽略。
- gateHistory/重跑/交付/清理记录 actor 与 source；`decidedBy:'user'` 仅为兼容角色标签。新增追加式 `audit/YYYY-MM-DD.jsonl`，带 previousHash/hash 链，删除 run 不删除审计。

### 2.6 可选 GitHub 交付

- 设置 `delivery:{mode:'local'|'github',remote:'origin',createDraftPr:true,createIssue:false,watchChecks:false}`，默认 local。
- 仅 RPC：`deliverRun(runId)`、`refreshDelivery(runId)`、`createDeliveryIssue(runId,{title,body?})`。Model 工具无这些动作。
- GitHub 模式成功终局保留 integration branch，不先 fast-forward 本地原分支；使用无 shell 的 `git`/`gh`，禁止交互提示，超时与输出上限。推送 `loopautogo/<runId>`，`gh pr create --draft`；重复调用查询同一 head branch 的已有 PR 并复用，不 force push。CI 只读刷新，不影响 run 成功状态。
- 缺少 `gh`/登录/认证/remote 时写入 `run.delivery.status='failed'|'degraded'` 与原因，不改变已成功的 run，不删除本地提交/报告/证据。

### 2.7 历史、归档与清理

- `queryRuns({status,q,archived,limit,cursor}) -> {items,nextCursor,hasMore}`，稳定倒序 keyset 分页；items 为摘要，不含完整 events/artifacts，支持标题/目标/id 搜索与状态过滤。
- `archiveRun/restoreRun` 只设置 `archivedAt`；归档不改状态、不隐藏审批收件箱。
- `previewCleanup({olderThanDays,keepPinned})` 只读列出终态、无控制器/无待决 gate、未固定、未归档?（允许归档）的候选与容量；`cleanupRuns({candidateIds,confirmToken})` 必须带预览 token，只删除候选中仍符合条件者。物理删除默认不自动。

### 2.8 可扩展接口与 DSH 投影

- 代码级 `ExtensionRegistry` 支持受信任进程内 provider/notifier/artifact collector 注册，不通过 RPC/工具加载代码；保留 ID 与重复校验。仅提供可测试注册边界，不宣称第三方市场。
- `projectRunForDsh(run)` 纯函数返回只读 DTO（id/status/进度/产物链接/失败摘要）；不调用 `ctx.jobs`、不追加 Session 事件、不接收取消写回。文档说明为何不双写。

## 3. 文件边界

- 后端核心：`src/engine.js`、`src/bridge.js`、`src/settings.js`、`src/planner.js`、`src/templates.js`、`src/tool.js`、`src/workspace-manager.js`、`src/adapters/index.js`。
- 新模块：`src/preflight.js`、`src/presets.js`、`src/history.js`、`src/delivery.js`、`src/extensions.js`、`src/dsh-projection.js`、`src/audit.js`。
- UI：`client.js`（零构建 React IIFE），新增模板参数表单、预设/复制、预检、节点重跑预览、审批收件箱/通知、模型能力、交付/历史/清理入口。
- 分发：`package.json`、`index.json`、`README.md`、`CHANGELOG.md`、`docs/{DESIGN,VALIDATION,PUBLISHING}.md`、GitHub workflow。

## 4. 验收

1. 原有 118 项测试全部继续通过；新增功能都有实际行为测试（临时文件、真实 engine/mock adapter/HTTP RPM/fake command runner），不只静态字符串。
2. 以临时隔离 profile 启动 DSH 0.4，验证无 incompatible-version、工具可注册、同源 RPC 可访问；真实 GUI 可见入口并完成 mock 两节点与审批至少通过/退回一条。
3. 实跑 `node scripts/check-syntax.mjs`、完整 `node --test`、包内容检查、market index 的 40 位 commit 与版本一致。
4. 更新版本/兼容矩阵/变更记录，提交并推送 GitHub，创建 tag 与 GitHub Release。npm 发布只在存在有效认证时执行；明确记录认证阻塞，绝不伪造成功。
