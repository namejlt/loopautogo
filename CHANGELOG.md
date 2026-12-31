# Changelog

## 0.4.0 — 2027-01-01

### Added

- **模板参数与每计划执行配置**：创建弹窗按模板声明的 `variables` 渲染参数表单，仅提交该模板声明的变量；
  RPC `generatePlan.variables` / 工具 `plan_from_conversation.variables` 沿用 0.3.0 校验。创建时可选填每计划的
  `model`、`effort`，冻结在 `workflow.execution`；`state.providers` 现在携带各 provider 的安全
  `capabilities`（freeform 模型、Effort 取值、explicit 支持）。显式请求未声明的模型/Effort 会在执行或
  重跑前以 `MODEL_UNSUPPORTED` / `EFFORT_UNSUPPORTED` 拒绝；`mock` 以 requested/applied 回显，
  `dsh` provider 明确拒绝显式模型/Effort，不使用 `--model` 猜测透传。新增
  `test/adapters-capabilities.test.js` 等覆盖。
- **启动预设与草稿复制**：设置页可把计划/运行保存为启动预设（`savePreset`，存 `presets.json`，冻结
  workflow，不保存输出、节点状态、凭据或源对象引用）；`launchPreset` 仅生成新草稿计划（`draft:true`），
  **不自动启动**；`duplicatePlan`/`duplicateRun` 同样只产生未启动草稿。RPC `listPresets`/`deletePreset`，
  模型工具没有这些动作。
- **节点重跑**：`previewNodeRerun` → `rerunNode`，仅 agent 节点；预览返回 `previewId`、`resetNodeIds`
  （目标及全部下游闭包）、`affectedNodes`、`retainedNodes`、`invalidatedApprovals`、
  `writeSideEffects:{requiresConfirmation,reasons}`、`expiresAt`。预览凭证仅内存、5 分钟、单次使用；
  写节点/脚本/共享工作区需 `confirmed:true`。确认后是一次新 attempt：旧产物只读保留
  （`active:false`、`inactiveReason:"node-rerun"`），待决审批作废不自动通过，模型/Effort 变化清除旧会话绑定，
  预算不重置，旧分支归档保留，不回滚源分支/用户提交/外部副作用。界面提供重跑弹窗与副作用确认。
- **只读预检**：`preflightPlan({planId})` 仅对已有草稿计划可用，不调用模型、不写工作区；检查工作目录、
  Git 仓库/分支/HEAD/未提交改动/锁文件/未完成操作、执行器安装与启用、显式模型/Effort 能力、Token 预算与
  超时；`dirty`、锁文件等为警告而非新增阻断。`startRun` 会把预检结果保存到 `run.preflight`。
- **结构化失败摘要**：节点失败写 `schemaVersion:1` 的 `failureSummary`（`kind/code/category/title/reason`、
  `retry`、`evidence`、`suggestions` 及可选 `rawError`），运行级保留首个失败摘要，原始错误和产物不被替换；
  页面展示原因、影响、建议并可从摘要进入重跑预览。
- **审批收件箱与页面存活期浏览器通知**：`approvalInbox({status:'pending'|'all'})` 从权威 run 派生待审关口
  （`waitingMs`、`risk`、`checklist`、产物等），归档不隐藏、无批量批准。设置 `notifications.browser`
  默认 false，用户点击启用并授权后仅在页面存活、轮询发现新 pending 关口时发浏览器 `Notification`；
  无 Service Worker、后台推送或离页送达承诺。
- **交付（默认 local，GitHub 为显式 opt-in）**：设置 `delivery:{mode,remote,createDraftPr,createIssue,
  watchChecks}` 默认 `local/origin/true/false/false`。只有显式配置 `github` 并对 `succeeded` 运行调用
  `deliverRun` 才会以普通 `git push` 推送集成分支到 `loopautogo/<runId>` 并按运行标记复用/创建草稿 PR；
  不自动快进原分支、不 ready、不合并、不 force；命令参数白名单拒绝 `--force*`/`--delete`/`--mirror`/
  `--admin`/`--auto` 等。`refreshDelivery` 只读查询 PR/审阅/CI；`createDeliveryIssue` 仅在显式调用时创建/
  复用 Issue，`deliverRun` 从不顺带创建。交付状态独立记于 `run.delivery`，失败只写原因码，不改变 run 成功
  或删除本地提交与证据；模型工具没有交付/推送动作。
- **历史查询、归档、置顶与清理**：`queryRuns({q,status,archived,limit,cursor})` 返回摘要与 keyset
  `nextCursor/hasMore/total`；`archiveRun`/`restoreRun`/`pinRun` 仅改元数据。清理为
  `previewCleanup({olderThanDays,keepPinned})`（默认 30 天、保留置顶、只读）→
  `cleanupRuns({candidateIds,confirmToken})`（token 5 分钟、单次使用）两步，逐项复核并返回
  `deleted`/`skipped[{id,reason}]`；不自动清理，删除运行不删除审计。
- **节点日志**：`getNodeLog` 按需返回当前输出/stderr（运行中回退有界 `liveLog`），脱敏、去 ANSI、
  上限 120 KiB 并报告截断与原始字节数。
- **追加式审计**：`src/audit.js` 写 `$DSH_HOME/loopautogo/audit/YYYY-MM-DD.jsonl`，覆盖
  `gate.approved`/`gate.rejected`/`node.rerun`/`run.cleanup`/`delivery.*`，每条带
  `previousHash/hash` 哈希链；敏感键替为 `[REDACTED]`，prompt/输出等大字段不落审计，`details` 超长截断。
- **可编程扩展与 DSH 投影边界**：`src/extensions.js` 提供受信任进程内 `ExtensionRegistry`
  （`provider`/`notifier`/`artifactCollector` 注册校验与错误隔离）；`src/dsh-projection.js` 的
  `projectRunForDsh(run)` 输出深冻结只读 DTO（`schemaVersion:1`、`readOnly:true`），丢弃 prompt、输出、
  事件、绝对路径与凭据。两者当前为代码级模块与测试覆盖，**未接入 RPC、模型工具、页面或 `ctx.jobs`**。

### Changed

- 版本与兼容声明升级为 `0.4.0`；`engines.dsh` 为 `^0.3.0-rc.5 || ^0.4.0-rc.2`；插件入口改用
  `ctx.inject('connection:authentication')`，在真实 DSH `0.4.0-rc.2` 隔离 profile 中加载、侧栏/面板渲染、
  RPC 与页面流程均验收通过（仅 mock 执行器，见 Validation）。旧设置/模板/计划/运行继续加载，新字段取
  默认值，不自动改写用户已保存的旧设置，不自动迁移或删除运行。
- 页面新增模板参数、模型/Effort 输入、预设与草稿复制、重跑弹窗、预检入口、失败摘要、审批收件箱与通知
  开关、交付面板、历史筛选/归档/置顶/清理预览、节点日志按需加载；审批仍只走原 `approveGate` 路径。
- 0.3.1 文档中“0.4 不兼容”的表述过时：兼容范围与本轮证据改由
  [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md)、[docs/VALIDATION.md](docs/VALIDATION.md) 说明。

### Fixed

- 适配 DSH `0.4.0-rc.2` 的插件认证/加载接口与依赖声明，修正旧文档将其描述为完全不兼容的过时结论。
- 严格拒绝未声明的 provider 模型/Effort，避免把不支持的参数当作已生效传递；provider 不可探测时保留
  provider 并附 `capabilityWarning`，不编造能力。
- 审批/重跑/交付/清理的写入身份以 DSH admission 为准，忽略请求体中的 `actor`/`decidedBy` 标签；旧本地
  通道标为 `unverified-local`，不冒充可验证 peer。

### Security

- 交付命令经白名单与禁止参数校验，`execFile` 无 shell、禁用交互提示、有界超时/输出，错误信息脱敏；
  交付设置白名单不包含 Token/密码/私钥，不自称完成 GitHub 登录。默认 local，不 force、不自动合并、
  不自动创建 Issue/PR（草稿 PR 仅在显式启用并触发交付后）。
- 重跑预览凭证短时、单次、绑定同一 run/node/changes；写节点/脚本/共享工作区需额外确认；旧审批作废，
  下游人工 gate 必须重新批准，不把旧审批继承给新 attempt。
- 审计脱敏并哈希链，但属于本地可重写文件，不是不可抵赖外部存证；不替代仓库/主机访问控制。
- 扩展不接受字符串/URL/模块路径加载代码，无 RPC/工具入口；收件箱只读、无批量批准；清理不自动执行。

### Validation

- `npm run check` 语法检查全绿（含 `client.js`）；定向运行 `test/delivery.test.js` 33/33、
  `test/backend-integration.test.js` 7/7、`test/v04-hardening.test.js` 26/26（fake runner，不代表真实
  GitHub/gh 写操作）。
- `npm test`（`--test-concurrency=2`，spec）最终实跑总 **188**、**188 pass / 0 fail / 0 skip**（约 98.6 s）；
  `npm run check` 全绿（含 `client.js`）。代码冻结前为 185 项通过，其后补充了 RPC model/effort 能力投影与
  `getNodeLog` 的测试/实现，最终完成上述 188 项全通过（记录见 [docs/VALIDATION.md](docs/VALIDATION.md) §1–2）。
- 发布闭环：代码提交 `af6433a596d3dfd43fa72b9f1fc258a861442b7a` 后，`npm run market:index` 生成
  `index.json`（version `0.4.0`、commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines
  `^0.3.0-rc.5 || ^0.4.0-rc.2`），`market-publish` 3/3；`npm pack --dry-run` 成功
  （`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed / 1.0 MB unpacked / 47 files）。索引与发布验收记录随后提交为
  `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 并已推送至 `origin/main`（`5a2bd46..f7cd9d1`）；annotated tag
  `v0.4.0` 指向该提交并已推送；[GitHub Release v0.4.0](https://github.com/namejlt/loopautogo/releases/tag/v0.4.0)
  已创建（id `505586113`），其 release notes 为中英文混合摘要，写明 188/188、真实 DSH 0.4 mock 验收及未做真实
  模型/GitHub 写入/npm 发布的边界。`npm publish` 仍未执行（`npm whoami` 为 `ENEEDAUTH`）；未验证边界见
  README 与 VALIDATION。
- 真实 DSH `0.4.0-rc.2` 隔离 profile（`DSH_HOME` 位于 `.tmp`，linked plugin `dsh-loopautogo 0.4.0`）：
  加载与面板渲染；页面用 mock 创建标准 6 节点计划并立即启动，模型 `mock-ui-model`、Effort `high`，RPC
  `getPlan/getRun` 冻结 `execution` 且 architect requested/applied 一致；标准流程 5/6 到人工验收，
  通过后 `succeeded` 6/6、生成 `FINAL_REPORT.md` 与 11 个 active 产物；`approvalInbox` total 1 且含
  `waitingMs/risk/checklist`；保存预设后“使用预设”仅新增草稿（plans 2、runs 1）；节点重跑打开并成功
  `previewNodeRerun`（下游闭包与副作用确认），未实际确认重跑；重启隔离 host 后 `state` 仍为 `runs=1`、
  `plans=2`、`preset=1` 且 run `succeeded`，真实 UI“加载节点日志”显示 architect 940 字节脱敏输出
  （`getNodeLog`，`backend-integration` 7/7 覆盖）。未做真实模型、浏览器通知授权/离页送达、真实 GitHub
  远端或 `gh` 写操作。

## 0.3.1 — 2026-12-27

- **Read-only isolation**: Git read nodes run in a disposable independent local clone (single-branch,
  `--no-hardlinks`, no remote back to the source), never a detached worktree sharing the source git-dir.
  Shared/non-Git read nodes use a disposable snapshot with a path/type/size/mtime manifest. At completion the
  clone checks working tree (including ignored files), HEAD/commits and refs; both modes discard the view and
  fail changed attempts with `READ_ONLY_VIOLATION` before any `revise` shortcut. This detects ordinary local
  tool writes; it is not an OS security sandbox against a hostile script that targets the source path directly.
- **Safe rework and manual rejection**: manual and automatic rewind reset the target **and all downstream
  nodes** (the `resetIds` Set is now honored), remove stale downstream contributions from integration, and
  rerun them from the rewound state. Unrelated merged writers are replayed so parallel deliverables survive.
  Replay is fail-safe: on error the integration tree returns to its prior HEAD, no gate decision is written
  and task state is not reset. Merge records are retained for audit and reconstruction.
- **Fair global scheduling, cancellation and gate serialization**: `maxParallel` remains a hard global cap across
  independent runs. A central synchronous drain keeps a process-local FIFO of runs with eligible ready work;
  a grantee rejoins the tail if still eligible, and newly arriving runs queue behind older waiters. Once an
  older waiter is queued and remains eligible it cannot be repeatedly bypassed by new arrivals while slots are
  released. A lone eligible run may use all remaining local headroom. This is cooperative scheduling, not
  preemption, a persisted lease, a latency SLA or cross-host fairness. Cancel, retry, delete, approve/reject and
  finalization share a per-run critical section. A pending cancel blocks new starts; process termination is
  awaited after committing the cancelled state. Reject and automatic rework can no longer revive a cancelled
  run or launch its reset nodes.
- **Failure accounting and retry routing**: failed or timed-out CLI attempts retain provider-reported usage and
  count toward budgets; OpenCode multi-step usage accumulates. Manual retry reopens conditional branches that
  were skipped only because their source failed and retires stale skipped artifacts.
- **Real local Codex acceptance**: the explicit opt-in script `scripts/real-codex-acceptance.mjs` (not part of
  `npm test`) exercises a fresh temporary Git repository through a real Codex write node, a read-only Codex
  reviewer in the disposable clone, and the engine's human-gate path. The script automatically calls
  `approveGate` when it observes `waiting_approval`; this is an approval-API smoke check with no person in the
  loop, not evidence of human participation. Local `codex-cli 0.179.0` completed both model calls in one
  attempt with reported usage accounted, collected contract artifacts, and fast-forwarded the clean fixture to
  the integration commit.
- **Cleanup, reporting, storage and resume**: explicit `deleteRun` force-cleans succeeded-but-unmerged private
  worktrees/branches and surfaces cleanup failure for retry; final-report tables have matching headers; atomic
  writes no longer fall back to unsafe direct overwrite and fail visibly when rename retries exhaust; session
  IDs resume only on the same provider and stale bindings are cleared when the provider changes.
- **Tests**: `test/v04-hardening.test.js` now has 26 top-level production-hardening tests (including FIFO
  grant order, queueing of dynamic arrivals, same-file downstream rewind, concurrent-cancel and read-clone
  ref/HEAD-boundary cases); the full suite reports **118 / 118 passing** on Windows after the index refresh.
  Details and remaining production boundaries are recorded in `docs/VALIDATION.md` and `docs/PRODUCTION_AUDIT.md`.

## 0.3.0 — 2026-12-26

- **Package/distribution naming**: npm/bundle package is now `dsh-loopautogo` (DSH ecosystem `dsh-` convention),
  while product/display name, model tool, slot keys, RPC route and data directory stay `loopautogo`.
- **P0 isolation and continuity**: Git worktree per run and per write node/script with a serialized merge
  lock, own-change checkpoint attribution, fast-forward on successful approval, dirty/no-fast-forward branch
  retention, explicit shared fallback, conflict checkpoints preserving private branches/worktrees, cleanup
  only on delete. Automatic checkpoints and manual `createCheckpoint`.
- **P0 live/resume**: streaming stdout/stderr into bounded `liveLog`, `node/live` activity and 3s heartbeat,
  separate idle timeout (default 300s) + total timeout (1800s), CLI session-id capture and resume flags for
  Claude/Codex/OpenCode/DSH; runner streams mock output too.
- **P0 structured review**: `loopautogo-result` protocol (`pass|revise|fail|human`, findings/checks/route),
  fail/human errors, bounded automatic rework back to `feedbackTo` with findings injected into prompts,
  session resume and audit history; manual gate still user-only.
- **P1 routing**: conditional edges (`when.route`) and default edge, skipped statuses, `joinRule`
  `all_success` / `none_failed_min_one_success`, route labels in prompts.
- **P1 templates**: reusable parameters schema/defaults/required, single-pass substitution, incrementing
  template version, UI JSON parameter editor, RPC/tool variables.
- **P1 gates and metrics**: mandatory checklist acknowledgements persisted as evidence, token usage /
  estimate, per-run token budget pause and explicit resume override, run metrics, redacted copyable
  diagnostics with trace id, worktree/checkpoint/verdict UI and header pending reminder.
- **Tests**: 11 new continuity/worktree/RPC tests; total 92. Real DSH UI v0.3 settings/templates verified.
  New real Codex run could not generate because third-party CC Switch upstream returned 503/no usable accounts;
  existing 0.2.1 real Codex world-map and contract evidence remains applicable to adapter basics.

## 0.2.1 — 2026-12-24

- **Real Codex CLI fixes**: `codex exec` now receives `--config approval_policy="never"` so non-interactive
  workers do not try to ask a human and reject their own commands; it also gets `--add-dir <attempt artifact dir>`
  as an extra writable root so contract deliverables can be collected instead of silently falling back to stdout.
- **Realistic coding-task timeout**: default node timeout raised from 900s to 1800s after a real Codex world-map
  build needed slightly over 15 minutes for its first comprehensive pass. Still configurable 10–7200s per
  plan/node. Claude Code and DSH additionally receive the per-attempt artifact directory via `--add-dir`.
- Added Codex argv regression test; verified with a second real Codex run: builder finished first attempt,
  wrote required `implementation.md`, and reporter wrote `delivery.md`; no approval-request rejection warnings.
- Recorded real-CLI validation in `docs/VALIDATION.md` with the generated live world-map evidence.
- Documentation consolidated to current project design, release and validation only; historical research/review snapshots removed.

## 0.2.0 — 2026-12-24

- **Chat launch**: added a native `conversation.input.left` control that opens loopautogo with the current
  DeepSeek conversation and prefilled creation dialog. Only user/assistant text blocks are imported.
- **Ten R&D templates**: standard, quick, bugfix, feature-spec, review-only, test-hardening, refactor,
  release-ready, security-audit and docs-maintenance. Templates include parallel read-only reviewers,
  explicit upstream context wiring, rejection targets and gate checklists.
- **Stronger human gates**: each gate may declare checklist and `requireComment`; approving a gate that
  requires a rationale is enforced by the engine/bridge, not just disabled in the UI.
- **Reusable custom templates**: validated CRUD persisted in `templates.json`, placeholder instantiation
  (`{{goal}}`, `{{title}}`, `{{conversation}}`), frozen plan/run snapshots, max 50 templates/64 KiB,
  script nodes forbidden, built-ins read-only. Available through RPC, model tools and Settings UI.
- **Safety/robustness**: gate-only fields rejected even when empty on non-gates; duplicate checklist items
  rejected; cancellation ownership retained longer under load and no premature root-kill can orphan children.

## 0.1.0 — 2026-12-24

- Initial public `loopautogo` DSH plugin: conversation-to-DAG planning, Claude Code/Codex/OpenCode/DSH
  adapters, mock executor, durable parallel scheduler, human approval/rework gates, pause/resume/cancel/retry,
  artifacts/report, redaction, native management UI, DSH Plugin Market format-1 index.
