# loopautogo

[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%5E0.3.0--rc.5-2563eb)](https://github.com/namejlt/loopautogo#dsh-安装与发现)
[![License: MIT](https://img.shields.io/badge/license-MIT-0d9488.svg)](LICENSE)

> 在 DeepSeek Harness（DSH）里，把一段对话变成可自动运行、可人工审核、可恢复、可交付的多 Agent CLI 开发流程。

**loopautogo** 是一个本地 DSH 插件（bundle）。它从开源项目 [Tencent/LoopForge](https://github.com/Tencent/LoopForge) 的 LOOP 内核中提炼出
“需求 → 设计 → 实现 → 并行测试/评审 → 交付汇总 → 人工验收”的编排模型，并接入
Claude Code、Codex CLI、OpenCode 与 DeepSeek Harness headless CLI。插件自己带一个
原生管理页面，用来创建任务、看 DAG/日志、暂停恢复、在人工关口审批或退回返工、预览
和下载产物以及管理执行器设置。

> 本项目原名 `dsh-loopforge`，现统一更名为 **loopautogo**，包名与工具名均为 `loopautogo`。
> 它是独立实现，与 Tencent/LoopForge 没有隶属或背书关系。

> 界面由原生 React slot 在 DSH 页面内渲染，不注入 iframe 或外部页面。已做与未做的验证见
> [验证记录](docs/VALIDATION.md)。

## 它解决什么

- **对话直接变编排**：在对话里对 Agent 说“把刚才的需求做成 loopautogo 编排并开始”，
  模型调用 `loopautogo` 工具，从当前会话的真实用户消息生成标准 DAG 并自动启动。
- **多 Agent CLI，真并行**：独立分支（测试验证与独立评审）并发运行，受全局/计划两级
  并发上限约束；每个节点记录执行器、模型、尝试次数、耗时和输出。
- **人工在环，不是装饰**：人工关口会让运行真正停下。只有页面用户能“通过并继续”或
  “退回返工”；模型工具没有审批动作。退回会把上游目标及所有下游重置后重新执行，并带着
  审核意见进入下一次提示词。
- **最终拿到产物**：节点按契约把文件写到独立产物目录；每次尝试的 stdout/stderr 被留存；
  在 Git 仓库中额外捕获 `git status` 与 `git diff --binary`；成功后生成 `FINAL_REPORT.md`，
  可预览和下载。
- **中断可恢复**：计划、运行快照、事件、节点历史、设置都原子写入磁盘。插件重载/Host
  重启后，人工待审核状态保留，运行中节点安全回到队列并等待继续。
- **可管控**：执行器启用、原生可执行文件覆盖、模型、权限模式、默认执行器、并发、超时、
  重试、自动开始、脚本节点开关、恢复策略都在设置页；脚本节点默认禁用。

## 安装

环境：DeepSeek Harness `0.3.0-rc.5`（`engines.dsh` 兼容范围以 `package.json`/manifest 为准）、
Node.js 22+。插件没有 npm 运行时依赖，也不需要构建步骤。

### DSH 安装与发现

插件按 DSH 原生 bundle + Plugin Market format 1 发布：

- **插件清单**：`package.json` 的 `dsh.bundle.patch`、`dsh.client`、`engines.dsh` 与关键词；
- **市场索引**：仓库根目录的 [`index.json`](index.json)（Git index source 自动读取）；
- **固定提交安装**：索引的 Git 版本固定到发布提交，DSH 找到后可直接安装该提交，不依赖 npm 发布。

在 DSH 的 **插件/Plugins → 发现/Discover → 添加索引源** 中添加：

```text
git+https://github.com/namejlt/loopautogo.git
```

DSH 会读取默认分支根目录的 `index.json`，搜 `loopautogo` 即可找到，显示名称、双语描述、原创图标、
分类/标签与 `^0.3.0-rc.5` 兼容性，并通过 `plugin_manager` 从对应 Git 提交安装。
也可直接把以下 install target 交给 `plugin_manager install_bundle`：

```text
git+https://github.com/namejlt/loopautogo.git#<index.json 中固定的 commit>
```

> 发布/升级步骤见 [PUBLISHING.md](docs/PUBLISHING.md)。`index.json` 是生成文件，不要把 commit
> 手工改成新提交自身的 SHA（Git 无法在提交内容中写入自身哈希）；升级时先提交代码，再用新提交
> 重新生成索引并提交索引更新。

### 在 DSH 中安装本地目录

1. 打开 **Plugins / 插件** → **Add plugin / 添加插件**，选择本目录
   （或让 DSH 调用 `plugin_manager install_bundle`，`target` 为本目录绝对路径）。
2. 安装后应出现 bundle **loopautogo**（包名 `loopautogo`）与插件行 `loopautogo`。
   若是通过命令行安装，确认 `application: applied`，必要时重新组合 profile。
3. 新开一个 DSH 会话（让 `loopautogo` 工具进入该会话的工具列表），刷新页面。
4. 左侧栏会出现 Loop 图标入口 **loopautogo**；点击打开管理页。也可从插件管理页
   进入。

数据默认保存在 `$DSH_HOME/loopautogo/`（`settings.json`、`plans/`、`runs/`、`artifacts/`）。
卸载/禁用插件不会删除这些数据，便于审计和恢复。

> 从旧开发版 `dsh-loopforge` 升级：先移除旧 bundle，再安装 `loopautogo`。本机开发数据目录已由
> `$DSH_HOME/loopforge` 迁移到 `$DSH_HOME/loopautogo`，历史运行仍可在新管理页查看。

## 使用

### 在 DeepSeek 对话窗口直接发起

输入框工具栏左侧会多出一个 **生成编排 / Orchestrate** 胶囊按钮（带当前对话轮次数）：

1. 在正常对话里向 DSH 提出需求、讨论方案。
2. 点击该按钮：客户端仅从当前 Chat 视图读取**用户消息和助手的正文文本**（排除 reasoning、工具参数、
   tool-result、runtime-context 等内部节点），序列化为带角色前缀的对话摘要。
3. 自动切换到 **loopautogo 编排台** 并打开新建弹窗：对话正文、简短目标、标题和 `source.sessionId`
   已预填；选择模板、执行器和项目目录后即可生成或立即运行。
4. 也可以继续用模型工具 `loopautogo action="plan_from_conversation"` 从当前会话自动生成并启动。

### 研发流程模板与人工门禁

**10 个内置模板**（创建弹窗下拉可选）：

| 模板 id | 用途 | 阶段/门禁 |
| --- | --- | --- |
| `standard` | 标准交付 | 设计 → 实现 → 并行测试/评审 → 汇总 → **人工验收** |
| `quick` | 低风险小改 | 实现与验证 → 汇总 → **人工验收** |
| `bugfix` | 缺陷修复 | 复现定位 → **修复方案审批（必填依据）** → 最小修复 → 并行回归/风险评审 → 验收 |
| `feature-spec` | 规格驱动特性 | 规格 → 架构方案 → **方案审批（必填）** → 测试先行实现 → 并行验收测试/规格评审 → 验收 |
| `review-only` | 只读多视角评审 | 并行[正确性、测试充分性、安全与依赖] → 汇总分级 → **处置审批（必填）** |
| `test-hardening` | 测试加固 | 缺口审计 → **补测范围审批（必填）** → 作者补测试 → 并行有效性/评审 → 验收 |
| `refactor` | 安全重构 | 行为基线与方案 → **方案审批（必填）** → 分步重构 → 并行回归/可维护性评审 → 验收 |
| `release-ready` | 发布就绪检查 | 并行[变更审计、验证、安全配置] → 发布说明 → **发布审批（必填）**；全程只读 |
| `security-audit` | 安全风险审计 | 并行[威胁面、代码、依赖/配置] → 风险分级 → **处置审批（必填）**；不利用漏洞 |
| `docs-maintenance` | 文档维护 | 一致性审计 → 更新文档 → 并行准确性/可读性评审 → 汇总 → 验收 |

多门禁模板中，前置方案/高风险处置门禁通常要求**通过时也填写审批依据**；退回返工始终必填评论。
审批卡会显示 3–5 条检查清单；`requireComment` 同时由后端 `approveGate` 强制，绕过前端也返回
`APPROVAL_COMMENT_REQUIRED`。退回仍只允许选择关口的非人工祖先，并重置目标及全部下游。

**自定义模板**：

- 管理页 **设置 → 研发流程模板库**：新建/编辑/删除 JSON 模板；内置模板只读。
- 模型工具：`loopautogo action="templates"` 查看；`save_template` 保存/更新；`delete_template` 删除；
  在 `plan_from_conversation` / `plan_from_workflow` 中传入 `template` 即实例化（直接内置 id 或自定义 id）。
- 保存前校验完整 DAG/门禁/产物契约；模板骨架不包含工作目录、实际 goal 或 provider 绑定，只允许
  `{{goal}}`、`{{title}}`、`{{conversation}}` 占位符；实例化时渲染、再走统一 `validateWorkflow`。
- 自定义模板保存在 `$DSH_HOME/loopautogo/templates.json`，最多 50 个，单模板上限 64 KiB；plan/run
  快照冻结模板实例，之后修改/删除模板不影响已创建计划或正在等待审核的运行。
- 自定义模板不允许 `script` 节点；占位符只替换白名单位置，用户输入中的 `{{goal}}` 等不会被二次展开。

### 方式一：在对话中让 Agent 生成并自动运行

直接对 DSH 说：

> 把刚才讨论的需求做成 loopautogo 编排并开始运行，用标准交付模板，完成后停在人工验收。

模型会调用 `loopautogo` 工具（`action: "plan_from_conversation"`）：

1. 从当前 DSH 会话事件中提取 `source.kind === "user"` 的人类消息和
   `source.kind === "agent-message"` 的委派任务（子 Agent 调用时），忽略
   `<system-reminder>`、runtime-context、审批策略提示、skill-catalog、时间上下文与工具结果。
2. 以当前会话工作目录为项目目录，生成标准 LOOP 并启动（`settings.autoStartPlans` 默认开）。
3. 运行到人工关口时停止，模型**不能**审批，只能提示你到 loopautogo 面板处理。

可用模型工具动作：

| action | 作用 |
| --- | --- |
| `plan_from_conversation` | 从当前对话或传入的 `conversation`/`goal` 生成计划；`start` 默认按设置自动开始 |
| `plan_from_workflow` | 提交自定义 DAG（经过同一校验）；适合模型根据对话定制节点 |
| `start` | 启动一个已生成但未自动运行的 `planId` |
| `status` / `list` | 查看运行节点状态、待审核关口、最近事件、产物摘要 |
| `control` | `pause` / `resume` / `cancel` / `retry`；不能审批 |
| `artifacts` / `read_artifact` | 列出/读取最终产物；文本有上限并提示完整本地路径 |

### 方式二：管理页面创建

1. 点击左侧栏 **loopautogo**，在“编排台”点 **从对话生成编排**。
2. 粘贴需求/对话摘要，确认项目工作目录（必须是存在的绝对路径），选择模板：
   - **标准交付**：方案设计 → 开发实现 → 并行[测试验证, 独立评审] → 交付汇总 → 人工验收。
   - **快速执行**：实现与验证 → 交付汇总 → 人工验收。
   选择执行器（`auto` 会选第一个启用且可用的真实 CLI；`mock` 仅用于演示/验收），决定是否
   立即运行。点击生成后，草稿计划和运行实例都会进入编排台。
3. 右侧实时查看状态、进度、执行图和节点输出。待审核时，顶部出现醒目的审核卡：
   - **通过并继续**：可填写评论，关口成功，自动调度下游；最终自动生成报告并标记成功。
   - **退回返工**：必须填写具体意见并选择上游目标（默认 `builder`）。目标与所有下游节点被
     重置为待执行，旧产物标记为历史，新尝试提示词带返工意见；再次到达关口后仍需你审核。
   - 运行中可暂停调度（在途节点收尾，不启动新节点）、继续、取消；失败/取消后可重试。
4. **产物**面板列出活动产物；`FINAL_REPORT.md` 置顶。文本在页内预览，任意文件可下载到
   浏览器下载目录；卡片上亦给出实际本地路径。提示词、输出、stderr、事件和每次尝试均有记录。

### 执行器准备

插件不读取、不导出、不记录任何凭据，也不自动触发登录。它复用你本机已登录 CLI 的环境；
真实运行前请先在终端自行完成对应 CLI 的登录。

| provider id | 名称 | 非交互调用（设计） | 默认权限模式 |
| --- | --- | --- | --- |
| `claude-code` | Claude Code | `-p --input-format stream-json --output-format stream-json --verbose`，stdin 帧 | `acceptEdits` |
| `codex` | Codex CLI | `exec --json -C <workspace> -`，stdin 正文 | `workspace-write` |
| `opencode` | OpenCode | `run --format json --thinking --dir <workspace> -- <prompt>` | `safe`（不传 `--auto`） |
| `dsh` | DeepSeek Harness | `--profile headless --json --approval-policy never -`，stdin 正文 | `workspace-write` |
| `mock` | 本地模拟 | 进程内确定性输出；不调用模型 | — |

Codex headless 调用显式设置 `--config approval_policy="never"`（仍保留用户选的 `-s workspace-write`
等沙箱），避免非交互子进程尝试请求人工审批而拒绝自身命令；Codex/Claude Code/DSH 同时通过
`--add-dir <本次尝试产物目录>` 仅开放该外部报告目录供契约产物落盘。复杂任务默认节点超时 1800 秒。
真实 Codex 端到端证据见 [VALIDATION-CODEX.md](docs/VALIDATION-CODEX.md)。

Windows 上 Node 不能直接 `spawn` `.cmd`，本插件会从 npm/nvm shim 推导原生入口：
Claude Code/OpenCode 的原生 `.exe`、Codex 的包内 `node.exe + codex.js`、DSH 的 Electron
可执行文件 + `app.asar/.../dsh-desktop-host/lib/cli.js`。用户在设置中填写的可执行文件优先。
`.cmd` 包装器只在参数可证明安全且提示词不进入命令行时使用；不安全时给出可解释错误，要求
指定原生可执行文件。具体本机版本/帮助事实见 [CLI 矩阵](docs/research/cli-matrix.md)。

> DSH headless 没有 `--model` 参数，使用所加载 headless profile 的模型路由；设置页中
> DSH 的“模型”字段会被忽略并如实显示 `profile-default`，不会注入无效参数。

## 设置

| 设置 | 默认 | 说明 |
| --- | --- | --- |
| 默认执行器 | `auto` | `auto`、`mock` 或 Claude Code/Codex/OpenCode/DSH；改完对之后新开节点生效 |
| 全局并发 | 2 | 1–8；实际并发 = min(全局, 运行快照的 `maxParallel`) |
| 节点超时 | 1800 秒 | 10–7200；超时由宿主中止该节点的子进程树。复杂编码任务默认给 30 分钟，仍可按任务调整 |
| 节点最大尝试 | 2 | 1–5；仅自动重试执行失败/超时节点，不重试人工退回 |
| 生成后自动开始 | 开 | 模型工具未显式传 `start` 时的默认 |
| 允许脚本节点 | **关** | 开启后自定义 DAG 的 `script` 节点可执行任意本机命令；仅在信任计划时启用 |
| 中断后自动恢复 | **关** | 开：Host 重启后自动继续 `running` 运行；关：恢复为暂停，用户确认后继续 |
| 默认工作目录 | 空 | 若填写必须为存在的绝对路径；留空时管理页的新建编排要求显式输入项目路径（不会隐式使用 DSH profile/进程 cwd），模型工具优先用来源会话工作目录 |
| 每执行器启用/路径/模型/权限 | 见上表 | 路径为空时自动探测；权限模式越宽松风险越大，页面会明确提示 |

设置保存在插件自有 `$DSH_HOME/loopautogo/settings.json`，不重写 DSH profile 的
`cordis.patch.yml`，因此不会破坏用户其他插件配置或注释。修改设置在保存时做范围、枚举和
路径校验；路径修改后自动重新探测 CLI。

> 权限边界：`bypassPermissions`、`danger-full-access`、OpenCode `auto` 都会显著放宽本地
> 执行权限。默认不使用它们。插件自身不会自动提升权限。脚本节点默认禁用，这是第二层保护。
> DSH headless 的默认权限 preset 在 rc.5 中为 `workspace-write` / `danger-full-access`，因此
> 页面对 DSH 只提供这两个值；不提供看似只读但会被 headless 拒绝的 `read-only`。

## 数据与产物布局

```text
$DSH_HOME/loopautogo/
├─ settings.json
├─ plans/plan_xxx.json                     # 草稿计划（模板/自定义 DAG）
├─ runs/run_xxx.json                       # 冻结快照 + 节点状态/历史/事件/产物索引
└─ artifacts/run_xxx/
   ├─ <nodeId>/attempt-<n>/<contract path> # CLI 契约产物
   ├─ <nodeId>/attempt-<n>/stdout.md       # 每次尝试的完整/限长输出
   ├─ <nodeId>/attempt-<n>/stderr.log      # 若有诊断
   ├─ <nodeId>/attempt-<n>/git-status.txt  # Git 仓库且存在变更时
   ├─ <nodeId>/attempt-<n>/git-diff.patch  # tracked diff（--binary）
   └─ final/FINAL_REPORT.md                # 成功后引擎生成
```

节点契约路径必须为相对路径，不允许绝对路径、`.`/`..` 或控制字符；收集和读取时都用
`realpath` 再做目录前缀验证，拒绝符号链接逃逸。单产物页内读取上限 4 MiB（更大文件会给出
本地路径）；stdout 保存上限 32 KiB、stderr 8 KiB、事件最多 1500 条，避免长任务拖垮 UI。
节点输出、stderr、脚本输出、`git-status.txt` 与 `git-diff.patch` 在落盘前按已知密钥模式做脱敏
（PEM 私钥块、JWT、常见 API token、`Authorization`、键值形式的 password/secret 等）；日志截断
优先保护上下文与磁盘。**契约产物**是 CLI/模型直接写出的交付文件，引擎不修改其内容也不保证会
自动脱敏；**不要**把密钥写进提示词、任务文本或要求模型输出凭据。git diff 的二进制差异是
base64，正则只能覆盖可识别明文模式。

## 安全与可靠性

- **审批仅用户可为**：`approveGate` / `rejectGate` 只存在于管理页 HTTP bridge，不在
`loopautogo` 工具 action 枚举或执行路径中。人工关口不会自动通过，即使其它并行分支失败或
  运行暂停也需要用户明确决策。
- **RPC 边界**：仅接受 DSH 已准入连接 + 回环地址 + 同源 Host/Origin + 非 `cross-site` +
`Content-Type: application/json` + 自定义 `x-loopautogo: 1` 头 + 512 KiB 请求上限。
- **不吞错**：CLI 非零退出、JSON 协议缺少成功终态、必需产物缺失都会让节点失败并保留尾部
  诊断；不会“退出码为 0 但空输出”就报成功。
- **失败可解释**：失败节点保留 `history`/`error`/`stderr`；自动重试耗尽后运行 `failed`，
  修复执行器或权限后可在页面重试，已有成功节点不会重跑。
- **取消/超时**：AbortSignal 触发后终止自建子进程树（Windows `taskkill /PID <pid> /T /F`，
  POSIX 进程组）；若系统拒绝终止会保留状态供诊断，不会谎报清理成功。
- **崩溃恢复**：运行中节点在重启后回到 `pending` 并记录 `run/recovered`，不会留下虚假的
  `running`；`waiting_approval`/`paused` 原样保留。

## LoopForge 核心映射与简化

本项目分析了 `D:\code\github\Tencent\LoopForge` 的 `internal/engine`、`internal/runner` 与
`web/orchestrate.js` 等，提炼结果在 [LoopForge 内核分析](docs/research/loopforge-core.md)
和 [设计说明](docs/DESIGN.md)。核心对应关系：

- **LOOP 即节点图**：Agent / 脚本 / 人工关口节点和依赖边；前向图必须无环。
- **冻结快照**：启动时深拷贝计划到 `run.workflow`，之后模板/计划变化不影响本次运行。
- **按就绪节点并发**：单调度循环 + 独立节点执行；下游等待全部依赖成功；并发受上限约束。
- **人工关口**：`gate/waiting` 停住；通过或退回；退回重置目标及后代、保留历史并写返工反馈。
- **产物契约**：节点声明相对路径/媒体类型，独立 attempt 目录，活动旧产物失效但保留审计。
- **多 CLI**：沿用 LoopForge provider 抽象思路，内置 4 个真实 CLI + mock；用结构化 reducer
  正确识别终态，而不是取最后一行文本。
- **运行观察面**：状态、DAG、节点输出、事件时间线、审核卡、产物列表与最终报告。

**没有照搬**：Go Web 服务/MySQL/对象存储、Docker 沙箱、远程 runner/登录管理、仓库克隆与
git worktree、团队/权限/审批人多级策略、条件路由（`route`/JSON Pointer）、子 LOOP、预览
构建、定时任务、IM 通知、知识库/RSI 等。首版的并行节点共享同一工作目录且不回滚文件；
因此内置标准模板让**测试与评审作为只读并行分支**，写操作只放在串行的实现节点。自定义
DAG 若并行写同一目录，需要用户自行保证写入范围不相交。

## 开发与验证

开发/维护入口：

- [设计说明](docs/DESIGN.md)：状态机、数据模型、RPC 契约、UI 结构与验收标准。
- [LoopForge 内核分析](docs/research/loopforge-core.md)：上游源码证据与取舍。
- [CLI 适配矩阵](docs/research/cli-matrix.md)：本机版本、参数来源、Windows 解析、输出协议。
- [验证记录](docs/VALIDATION.md)：实际执行的单测、真实安装、真实窗口 UI 流程与未验证项。
- [真实界面端到端验收](docs/UI-E2E-REPORT.md)：14:51–14:59 在已安装 DSH 窗口中完成
  只保存→启动→审核退回→二轮通过→报告预览→原生保存下载→设置落盘与恢复→运行记录的逐时记录
  （位图截图因 CUA `WINDOW_CHANGED` 未获取，功能交互均经 UI Automation 与磁盘对账）。

```powershell
# 语法检查（客户端 + Host 模块）
node scripts/check-syntax.mjs
# 单元/集成测试（Node 内置测试运行器，无第三方依赖）
node --test --test-reporter=spec test/*.test.js
```

验收使用显式 `mock` 执行器跑通完整链路，避免在测试中消耗真实模型额度；真实 CLI 层只做
只读的版本/帮助探测和原生入口解析测试。**未完成真实登录下的付费生成 smoke**，因此
Claude Code/Codex/OpenCode/DSH 的实名模型调用、复杂权限交互及极端输出兼容性仍属未验证项；
首次使用请先在设置里选真实执行器并在测试项目上小范围运行，查看节点 stdout/stderr 与
权限模式，再用于重要仓库。

## 已知限制

- 仅本地执行与本地工作目录，不支持远程机器、容器隔离、多用户审批或移动端专用布局（管理
  页在小窗口下响应式堆叠，但 DSH Desktop 是主要目标）。RPC 故意只接受已准入的回环同源请求，
通过局域网地址/远程受信 Host 访问 DSH Web UI 时 loopautogo 管理 RPC 会返回 403。
- 不自动提交 Git，也不回滚并行写共享目录的文件；`git diff` 采集的是节点完成时仓库相对
  `HEAD` 的当前差异（不含未跟踪文件内容，只列出其状态）。
- 自定义 DAG 目前通过工具 JSON 提交，可视化页面用于运行监控与审核，不是拖拽式流程设计器。
- 触发“从当前会话生成”的入口是模型工具；管理页的手动表单使用你粘贴的需求/对话摘要，
  不自行读取 DSH 会话存储。自动提取只包含人类用户轮次与子 Agent 委派任务轮次，不自动带入
  助手回答/推理/工具输出；如需让助手结论参与规划，请在 `conversation` 中显式提供摘要。
- 自定义 DAG 可有多个并行待审的人工关口，各自独立等待、通过或退回；首版不限制“同一运行只能
  有一个待审关口”。退回目标及其下游仍有运行中节点时会返回 `NODES_RUNNING`，需等待在途尝试
  收尾（或先暂停）后再退回。
- OpenCode 提示词通过 argv 传递，超长上下文（>16000 字符）会给出错误；可用更短摘要或换
  Codex/Claude/DSH 的 stdin 通道。
- 真实 CLI 认证状态不探测（不读取凭据）；`installed/version` 可用不等于已登录或额度可用。

## 许可证

[MIT](LICENSE)。本项目是独立实现，不包含 LoopForge 的源代码或品牌资产。
