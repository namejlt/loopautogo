# loopautogo

[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%5E0.3.0--rc.5-2563eb)](https://github.com/namejlt/loopautogo#dsh-安装与发现)
[![License: MIT](https://img.shields.io/badge/license-MIT-0d9488.svg)](LICENSE)

> 在 DeepSeek Harness（DSH）中，把一段需求或当前对话变成可自动运行、可人工审核、可恢复、可交付的多 Agent CLI 研发流程。

`loopautogo` 是一个本地 DSH 原生插件（bundle），提供管理页面、对话内发起入口、编排引擎和多 CLI 适配。当前版本 **0.2.1**。

## 核心能力

- **从对话窗口直接发起**：输入框工具栏有「生成编排 / Orchestrate」按钮，读取当前对话正文并打开已预填的创建弹窗。
- **研发流程模板库**：10 个内置模板，覆盖日常交付、缺陷修复、规格驱动开发、只读评审、测试加固、重构、发布和安全审计；支持可复用自定义模板。
- **多 Agent CLI 真并行**：Claude Code、Codex CLI、OpenCode、DeepSeek Harness headless，以及仅用于验收的本地 `mock`。独立分支并发，受全局/计划两级并发上限约束。
- **人工审批门禁**：运行在关口真正停止；只有页面用户能通过或退回。支持检查清单、必填审批意见、退回上游重跑与二级重审。
- **持久化与可恢复**：计划、运行快照、事件、历史尝试和产物索引原子落盘；插件重载后待审核状态保留，运行中节点安全回到队列等待继续。
- **最终产物**：节点输出、stderr、契约文件、Git diff/status 与最终报告；页面可预览、下载并显示本地路径。

## 安装与发现

环境：DeepSeek Harness `0.3.0-rc.5`（兼容范围 `^0.3.0-rc.5`）、Node.js 22+。插件无第三方运行时依赖，无构建步骤。

### 通过 DSH Discover 安装

插件同时提供 DSH 原生 bundle 声明与 Plugin Market format-1 索引：

- 清单：[package.json](package.json) 的 `dsh.bundle.patch`、`dsh.client`、`engines.dsh`、关键词与仓库元数据；
- 市场索引：[index.json](index.json)，由 [build-market-index.mjs](scripts/build-market-index.mjs) 生成；
- 当前索引版本 `0.2.1`，固定提交以 [index.json](index.json) 的 `versions[0].source.commit` 为准。

在 **插件 / Plugins → 发现 / Discover → 管理索引源** 添加：

```text
git+https://github.com/namejlt/loopautogo.git
```

DSH 读取默认分支根目录的 `index.json`，搜索 `loopautogo` 即可发现并安装。也可把
`plugin_manager install_bundle` 的 `target` 直接设为索引中的固定 Git 安装目标。

### 从本地目录安装

在插件管理中选择本目录，或让 DSH 调用 `plugin_manager install_bundle`，`target` 为这个目录的绝对路径。安装后应出现 bundle `loopautogo`、插件行 `include:loopautogo`，并返回 `application: applied`。新开会话后，工具 `loopautogo` 和左侧栏 **loopautogo** 入口可用。

## 使用

### 对话窗口按钮

当会话有输入栏时，其工具栏左侧显示 **生成编排 / Orchestrate**。点击后：

1. 从当前已加载的 Chat 快照读取用户与助手的正文文本；
2. 排除 reasoning、工具调用参数、工具结果和运行时内部节点；
3. 保留最近文本并限制在 30,000 字符内；
4. 切换到 loopautogo 管理页并打开创建弹窗，预填对话正文、简短目标、标题与 `source.sessionId`；
5. 你选择模板、执行器和项目工作目录后生成或立即运行。

也可直接对 Agent 说：

> 把刚才讨论的需求做成 loopautogo 编排并开始运行，完成后停在人工验收。

模型调用 `loopautogo` 工具。`plan_from_conversation` 用 `session.readEvents()` 提取人类 `user/message` 与子 Agent 的 `agent-message` 任务轮次，忽略 runtime-context、审批提示、技能目录、时间上下文等；不会自动带入助手回答。

### 模型工具动作

| action | 作用 |
| --- | --- |
| `plan_from_conversation` | 从当前会话或显式 `conversation`/`goal` 生成计划；支持 `template`、`provider`、`workspace`、`includeApproval`、`start` |
| `plan_from_workflow` | 提交自定义 DAG；支持 `workflow`、`workspace`、`start` |
| `templates` | 查看内置与自定义模板摘要 |
| `save_template` / `delete_template` | 保存/更新或删除自定义模板（内置不可改） |
| `start` | 启动已保存但未运行的 `planId` |
| `status` / `list` | 查看运行节点、门禁、最近事件、产物摘要或列表 |
| `control` | `pause` / `resume` / `cancel` / `retry` |
| `artifacts` / `read_artifact` | 列出活动产物或读取文本，返回本地路径 |

工具没有 `approve`/`reject` 动作，模型不能代替用户审批。

### 管理页面

左侧栏 **loopautogo** 打开原生管理页，含 **编排台 / 运行记录 / 设置**：

- **编排台**：任务队列、运行控制、进度、DAG 分层（同层并行）、节点提示词/输出/stderr、事件时间线、产物预览/下载。
- **人工审批卡**：通过并继续、填写意见退回指定祖先、检查清单与必填审批依据。
- **已保存但未启动的计划**：可稍后启动或删除。
- **设置**：执行器、权限模式、并发、超时、重试、自动开始、脚本节点、恢复策略；执行器健康探测；研发流程模板库。

## 研发流程模板

| id | 名称 | 阶段 / 门禁 | 节点 | 门禁 |
| --- | --- | --- | ---: | ---: |
| `standard` | 标准交付 | 设计 → 实现 → 并行测试/独立评审 → 汇总 → 人工验收 | 6 | 1 |
| `quick` | 快速执行 | 实现与验证 → 汇总 → 人工验收 | 3 | 1 |
| `bugfix` | 缺陷修复 | 复现定位 → **修复方案审批** → 修复 → 并行回归/风险评审 → 验收 | 7 | 2 |
| `feature-spec` | 规格驱动特性 | 规格 → 架构方案 → **方案审批** → 测试先行实现 → 并行验收测试/规格评审 → 验收 | 8 | 2 |
| `review-only` | 只读多视角评审 | 并行[正确性、测试充分性、安全与依赖] → 汇总分级 → **处置审批** | 5 | 1 |
| `test-hardening` | 测试加固 | 缺口分析 → **补测范围审批** → 新增回归 → 并行有效性验证/测试评审 → 验收 | 7 | 2 |
| `refactor` | 安全重构 | 行为基线与方案 → **方案审批** → 分步重构 → 并行回归/可维护性评审 → 验收 | 7 | 2 |
| `release-ready` | 发布就绪检查 | 并行[变更审计、构建测试、安全配置] → 发布说明 → **发布审批**（只读） | 5 | 1 |
| `security-audit` | 安全审计 | 并行[威胁面、代码、依赖/配置] → 风险分级与路线 → **处置审批**（只读） | 5 | 1 |
| `docs-maintenance` | 文档维护 | 一致性审计 → 更新文档 → 并行准确性/可读性评审 → 汇总 → 文档验收 | 6 | 1 |

- 加粗的高风险/前置方案门禁要求通过时也填写审批依据（`requireComment:true`）；普通最终验收可只选择通过/退回。退回始终必须写意见。
- 每个 gate 可带最多 12 条 checklist（每条 1–300 字符；拒绝重复、空白或超长项）；它仅提示审核，不会自动判通过。
- `includeApproval:false` 会移除非必要 gate，并把下游重连到 gate 的上游。
- 只读模板/分支不得修改源代码、测试、配置或安装依赖；报告写入独立产物目录。

### 自定义模板

- 设置页 **研发流程模板库** 可新建、编辑、删除 JSON 模板。
- 模型工具 `templates` / `save_template` / `delete_template` 提供同样能力；`plan_from_conversation` 传 `template` 使用保存的模板。
- 模板骨架可含 `{{goal}}`、`{{title}}`、`{{conversation}}`；实例化时只替换白名单位置，用户输入不会被二次展开。
- 保存前按统一 `validateWorkflow` 校验 DAG、引用、role、门禁和产物契约；自定义模板不允许 `script` 节点。
- 持久化在 `$DSH_HOME/loopautogo/templates.json`；最多 50 个，单模板 ≤64 KiB；内置模板只读。
- 实例化后的计划/运行使用独立快照，修改或删除模板不影响已有计划或等待审核的运行。

## 执行器

| provider id | 名称 | 非交互调用要点 | 默认权限模式 |
| --- | --- | --- | --- |
| `claude-code` | Claude Code | `-p --input-format stream-json --output-format stream-json --verbose`，stdin JSON 帧；`--add-dir <artifactDir>` | `acceptEdits` |
| `codex` | Codex CLI | `exec --json -s <mode> --config approval_policy="never" --add-dir <artifactDir> -C <workspace> -`，stdin 提示词 | `workspace-write` |
| `opencode` | OpenCode | `run --format json --thinking --dir <workspace> -- <prompt>`；`safe` 不传 `--auto` | `safe` |
| `dsh` | DeepSeek Harness | `--profile headless --json --approval-policy never --add-dir <artifactDir> -`，stdin；无 `--model` 参数 | `workspace-write` |
| `mock` | 本地模拟 | 进程内确定性替身，不调用模型；仅验收/演示 | — |

- Windows 上 Node 不能直接 spawn `.cmd`：内置解析器从 npm/nvm shim 定位原生入口（`claude.exe`、`opencode.exe`、`node.exe + codex.js`、DSH Electron + CLI JS）。显式配置的可执行文件优先。
- Codex 以 `--config approval_policy="never"` 避免非交互进程尝试请求人工审批而拒绝命令，同时保留所选 `-s` 沙箱；Codex/Claude/DSH 的 `--add-dir` 只开放本次尝试的产物目录，保证契约文件可写可收集。
- OpenCode 提示词通过 argv；超过 16,000 字符返回 `PROMPT_TOO_LONG`。其它 CLI 可处理更长 stdin。
- 凭据不读取、不导出、不写入配置或报告；插件复用已登录 CLI 的环境。`installed/version` 可用不代表已认证或额度充足。目前真实模型端到端证据见 [VALIDATION.md](docs/VALIDATION.md)（Codex）；Claude Code/OpenCode/DSH 实际生成仍需按项目小范围确认。

## 配置默认值与设置

| 设置 | 默认 | 范围/说明 |
| --- | --- | --- |
| `defaultProvider` | `auto` | `auto` 选第一个启用且可用的真实 CLI；或指定 `mock`/内置 id |
| `maxParallel` | 2 | 1–8；实际并发 = min(全局, 运行策略) |
| `nodeTimeoutSec` | 1800 | 10–7200；由宿主 AbortSignal 中止自建进程树 |
| `maxAttempts` | 2 | 1–5；失败/超时自动重试，人工退回不占此预算 |
| `autoStartPlans` | true | 模型工具未显式给 `start` 时的默认 |
| `allowScriptNodes` | **false** | 开启后自定义 DAG 的 `script` 节点可执行命令；脚本节点默认禁止 |
| `autoResumeInterrupted` | false | false：Host 重启后恢复为暂停；true：自动继续 |
| `defaultWorkspace` | 空 | 必须为存在的绝对路径；留空时 UI 新建编排要求显式填项目路径，不隐式用 DSH profile cwd |
| `providers.*` | 各 CLI 启用 | 每项可配 `enabled`、`executable`、`model`、`permission`；保存时校验枚举 |
| `mockDelayMs` | 120 | 0–10000；仅 mock 延迟 |

权限模式枚举：Claude Code `acceptEdits|auto|bypassPermissions|manual|dontAsk|plan`；Codex `read-only|workspace-write|danger-full-access`；OpenCode `safe|auto`；DSH `workspace-write|danger-full-access`。`bypassPermissions`、`danger-full-access`、OpenCode `auto` 会放宽本机权限，页面有明示提醒；默认不使用。

设置存入 `$DSH_HOME/loopautogo/settings.json`，不重写 profile YAML。

## 数据与产物

```text
$DSH_HOME/loopautogo/
├─ settings.json
├─ templates.json
├─ plans/<planId>.json
├─ runs/<runId>.json
└─ artifacts/<runId>/
   ├─ <nodeId>/attempt-<n>/<contract path>
   ├─ <nodeId>/attempt-<n>/stdout.md       # 限 32 KiB，密钥模式脱敏
   ├─ <nodeId>/attempt-<n>/stderr.log       # 限 8 KiB
   ├─ <nodeId>/attempt-<n>/git-status.txt   # Git 仓库有变更时
   ├─ <nodeId>/attempt-<n>/git-diff.patch   # tracked diff（--binary），脱敏
   └─ final/FINAL_REPORT.md                 # 成功后生成
```

- 契约路径仅允许相对路径，拒绝绝对路径、`.`/`..` 和控制字符；收集/读取使用 realpath 前缀校验拒绝符号链接逃逸。单产物页内读取上限 4 MiB。
- 节点输出/ stderr / Git 产物会按常见 token、PEM、JWT、Authorization、键值密码模式脱敏；**契约产物内容由 CLI 写入，不改写**，不要在提示词或任务中要求输出密钥。
- Git diff 仅 tracked 相对 HEAD，未跟踪文件只出现在 status；二进制 diff 为 base64，正则不能识别其中编码后的秘密。
- 每次重试/退回保留旧尝试记录；旧产物 `active:false`，UI 仅显示当前活动版本。

## 安全与可靠性

- **审批仅用户**：`approveGate` / `rejectGate` 只在管理页 HTTP bridge；工具/control 均无审批能力。`requireComment` 在引擎层强制并返回 `APPROVAL_COMMENT_REQUIRED`。退回目标须为非人工祖先；重置范围有 running 节点时返回 `NODES_RUNNING`。
- **RPC 边界**：同源 JSON `POST /api/loopautogo/rpc`；校验 DSH admission、回环地址、Host/Origin、非 cross-site、`application/json`、`x-loopautogo:1` 与 512 KiB 请求体上限。只接受本地回环；远程 UI 访问返回 403。
- **调度**：前向图用 Kahn 判环；ready 节点按并发上限启动；确定性节点/脚本与 Agent 共用上限。取消会等待自建进程树关闭（上限 10 秒）；未确认退出时阻止同 run 重试/删除，避免旧进程与产物目录竞争。
- **超时/取消**：Windows 用 `taskkill.exe /PID <pid> /T /F` 终止整棵自建进程树，失败才兜底；不提前杀根进程以免孤儿。POSIX 用独立进程组 TERM/KILL。
- **崩溃恢复**：重启时 running 节点回 pending 并追加 `run/recovered`；run 默认转 paused，保留 `waiting_approval` 与 `paused`。`_finalizeRun` 前若全节点成功但缺报告会在恢复时补生成。
- **CLI 协议**：不把退出码 0 单独当成功；Claude/Codex/OpenCode/DSH reducer 需看到成功终态且非错误，空输出/缺终态/非零退出均失败并保留尾部 stderr。
- **脚本节点**：必须同时 `allowScriptNodes=true` 且运行策略 `allowScripts=true`；仅用户显式允许的自定义 DAG 脚本可执行；生成模板不含 script。

## 项目结构

```text
index.js                 DSH Host entry：engine、工具、RPC、生命周期
client.js               原生 Web Client：React slots、管理页、对话入口、主题/国际化
src/engine.js            持久化编排引擎与 scheduler
src/templates.js        10 个内置模板 + gate/角色定义
src/planner.js          对话提取、DAG 校验、自定义模板实例化、提示词
src/settings.js         配置默认值、校验、权限枚举
src/adapters/index.js   CLI 检测、原生入口解析、调用与输出 reducer
src/adapters/process.js 子进程树、输出限长、取消
src/tool.js             模型工具（无审批权限）
src/bridge.js           同源管理 RPC 与认证边界
src/store.js            原子 JSON 存储
index.json               DSH Plugin Market format-1 索引（生成物）
scripts/build-market-index.mjs  索引生成器
docs/DESIGN.md          当前架构、模块、数据流、接口详细设计
docs/VALIDATION.md      当前版本自动化/真实 UI/真实 Codex 验证
docs/PUBLISHING.md      DSH 发现、发布与版本索引流程
```

## 开发与验证

```powershell
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
node scripts/build-market-index.mjs   # 提交代码后刷新索引
```

当前验证：**81/81** 自动化测试通过；真实 Codex CLI 端到端、真实 DSH 人工审核、实时世界地图数据源与契约产物收集均已实际执行，细节和未验证范围见 [VALIDATION.md](docs/VALIDATION.md)。发布流程见 [PUBLISHING.md](docs/PUBLISHING.md)。

## 已知限制

- 仅本地执行；不提供容器隔离、远程执行器、多用户审批或拖拽式流程设计器。管理页小窗口响应式，但 DSH Desktop 为主要目标。
- 共享项目目录不回滚；并行写同一目录由用户保证写入范围不相交。内置模板的并行分支为只读评审/验证。
- 对话按钮统计当前已加载 Chat 窗口内的文本；模型工具自动提取人类/委派任务轮次，不含助手正文。需要助手结论参与时显式传 `conversation`。
- 同一运行可有多个并行待审 gate；各自独立等待/决策。退回时如重置范围仍有运行中节点需等待其收尾或先暂停。
- 真实 CLI 认证状态不探测；实际生成只在 Codex 上完整验收，其余真实 CLI 的模型/网络行为需自行在小任务确认。
- 不使用外部地图、字体或 UI 依赖；管理界面仅使用 DSH 主题 token；位图截图受本机 CUA `WINDOW_CHANGED` 限制时以实际 DOM、磁盘和测试结果验收。

## 许可证

[MIT](LICENSE)
