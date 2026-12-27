# loopautogo

[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%5E0.3.0--rc.5-2563eb)](https://github.com/namejlt/loopautogo#dsh-安装与发现)
[![License: MIT](https://img.shields.io/badge/license-MIT-0d9488.svg)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.3.1-7c3aed)](CHANGELOG.md)

> 把 DeepSeek 对话变成可隔离并行、可人工审核、可自动返工、可恢复的持续研发交付流程。

`loopautogo` 是 DeepSeek Harness（DSH）原生本地 bundle，当前版本 **0.3.1**。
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

环境：DeepSeek Harness `0.3.0-rc.5`（`^0.3.0-rc.5`）、Node.js 22+。无第三方运行时依赖、无构建步骤。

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

数据目录保持 `$DSH_HOME/loopautogo`（产品名）；已存在的 0.2.x 设置与运行自动兼容，新字段采用默认值。
用户已保存的旧设置不会被静默改写；新安装默认节点超时为 1,800 秒。

## 快速使用

1. 在 DSH 对话中讨论需求，点击 **生成编排** 或让 Agent 调用 `loopautogo` 工具。
2. 在创建弹窗选模板、执行器、项目目录；复杂任务建议真实 CLI + 已有 Git 仓库。
3. 在编排台观察实时日志/心跳、并行 DAG、worktree/共享标记、Token、指标。
4. 停在人工 gate 时检查证据，逐项勾选 requireChecklist 清单，写审批依据并通过或退回。
5. 成功后查看/下载 `FINAL_REPORT.md`、节点契约产物；需要排障时复制脱敏诊断。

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

执行器可单独启用、覆盖 native 可执行文件、模型、权限模式；设置保存到 `$DSH_HOME/loopautogo/settings.json`。

## 数据布局

```text
$DSH_HOME/loopautogo/
├─ settings.json
├─ templates.json                 # 自定义模板含 version 与 params schema
├─ plans/<planId>.json
├─ runs/<runId>.json              # 完整 workflow、节点、事件、metrics、diagnostics、checkpoints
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
- **RPC**：同源 `POST /api/loopautogo/rpc`，DSH admission + 回环 + Host/Origin 同源 + 非 cross-site +
  `x-loopautogo:1` + 512 KiB 上限；非回环远程访问拒绝。
- **取消**：自建进程树终止并确认收尾，仍有 controller 时拒绝 retry/delete，防止旧进程写新产物目录。
- **恢复/删除**：重载保留待审核和暂停状态；显式删除会清理该 run 自有 worktree/分支与产物（包括成功但
  未合入的私有结果），不删除原项目；清理失败则保留记录并返回错误供重试。
- **预算 pause 不隐藏人工关口**：预算耗尽仍打开 ready gate；只有继续调度自动节点前才暂停。

## 开发与验证

```powershell
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
node scripts/build-market-index.mjs     # 代码提交后刷新索引
```

2026-12-27 0.3.1 自动化：**118 / 118 通过**（测试运行器实测；其中 `v04-hardening.test.js` 26 项），
详见 [VALIDATION.md](docs/VALIDATION.md)、[PRODUCTION_AUDIT.md](docs/PRODUCTION_AUDIT.md) 与
[DESIGN.md](docs/DESIGN.md)。
发布规则见 [PUBLISHING.md](docs/PUBLISHING.md)，变更见 [CHANGELOG.md](CHANGELOG.md)。

## 已知限制

- 隔离依赖 Git + clean HEAD；非 Git、到冲突或无法快进时明确回退或保留现场，不实现自动冲突解决/强制推送。
- 只读副本、写者 worktree 和本地脚本进程都不是操作系统安全沙箱；同用户恶意脚本仍可能直接改写源仓库、
  网络或凭据。需要抗恶意执行时应在独立 OS 账户/容器/受管 runner 中运行并限制挂载与网络。
- `maxParallel` 的 FIFO 公平只覆盖当前本机进程内被 scheduler 观察到的连续就绪 run：不抢占已在执行的
  节点，不保证墙钟等待时间上界或优先级，重启后队列不保留，也不是跨主机租约。节点若长期不释放名额，
  等待仍会持续；需要严格延迟 SLA 或多租户配额时应使用外部队列/租约系统。
- 并行写节点各自隔离，但合并顺序为完成顺序；存在语义冲突（不同文件但相互依赖）仍由评审/人工发现。
- 自动返工仅基于结构化 `feedbackTo` 与有限上限；不会代替人工验收，也不会无限循环优化。
- 定位仍是单机本地编排器：尚未实现跨主机 worker 租约/fencing、外部副作用幂等账本、绑定提交 SHA 的
  独立合并审批以及多租户强隔离；无人值守运行前应先在目标仓库以小规模、可回滚任务验收。
- **生产使用边界**：无人值守的全自动合并只适合有评审关口、可回滚提交且外部副作用可控的任务；
  需要独立网络/凭据隔离、审计不可抵赖或高可用队列时，不要把本插件直接当作受管执行平面。
- 未实现多用户/远程执行器/团队配额/知识库/MCP 策略中心/图形化模板画布；当前专注本地持续交付底座。
- 0.3.1 的真实 DSH UI（4 个只读 mock 节点）和本机真实 Codex 写入/只读验收/引擎关口自动审批均已实测；
  真实 Codex 的关口审批不是真人操作证据。历史 0.2.1 证据仍保留在验证记录。真实模型只验证了单机小任务，
  生产灰度仍应按仓库控制权限、预算和验收。

## License

[MIT](LICENSE)
