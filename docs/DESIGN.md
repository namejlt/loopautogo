# loopautogo — 设计说明

> 状态：实现基线。目标是在 DeepSeek Harness（DSH）内，把 LoopForge 的
> “对话 → LOOP/DAG → 多 Agent 执行 → 人工审核 → 产物交付”核心机制做成本地、
> 可恢复、可管理的原生插件。不是把 Go 服务搬进插件，也不复制 LoopForge 的
> 前端或品牌资产。

## 1. 要解决的问题

开发者已经在 DSH 对话里描述了需求，但长任务还需要手工拆解、逐个启动编码
CLI、等待、检查、打回和收集产物。插件提供一层**持久化的编排控制面**：

1. 从当前对话或用户粘贴的需求生成一份标准 LOOP 工作流（冻结为运行快照）。
2. 自动按依赖调度多个 Agent CLI，独立分支真正并发，全局并发有上限。
3. 到人工关口必须停下，只有**用户**能通过、评论或打回；Agent 工具不能审批。
4. 每个节点保留状态、尝试次数、日志、错误和产物；完成后生成汇总报告。
5. 运行可以暂停、恢复、取消、重试；Host 重启后保留状态并从断点恢复。

非目标：团队账号、MySQL、Docker 沙箱、即时通讯、Git 平台 bot、完整可视化
拖拽流程设计器、LoopForge 的 RSI/进化/知识库体系。首版仅支持本地执行。

## 2. 从 LoopForge 移植什么

| LoopForge 核心机制 | 源码位置 | 本插件对应实现 |
| --- | --- | --- |
| LOOP 是 Agent / 脚本 / 人工关口的有向图；边表示依赖 | `internal/engine/workflow_graph.go`、`workflow_routing.go` | `WorkflowDefinition.nodes/edges`，Kahn 判环 |
| 运行持有冻结的 `WorkflowSnapshot`，后续编辑不影响本次运行 | `workflowForRun` | `Run.workflow` 深拷贝快照 |
| 节点终态 / 重试 / 失败策略 | `run_state.go`、`node_outcome.go`、`node_execute.go` | `NodeRun.status/attempt/error/history`，节点级重试 |
| 人工关口：通过、带意见打回上游重做 | `gate_submit.go`、`gate_mr.go` | `human_gate` 节点；用户专属 `approve/reject` |
| 独立分支并行，只锁必要资源 | `parallel_exec.go`、`runner_dispatch.go` | 异步 scheduler + 全局并发上限；只读校验分支并行 |
| 节点声明产物契约并收集 | `artifacts.go`、`node_outputs.go`、`workspace_artifacts.go` | 节点 `artifacts[]` + 固定产物根目录 + 安全解析 |
| Agent 提示词包含目标、依赖输出、返工意见和交付要求 | `prompt.go`、`node_execute.go` | `buildNodePrompt()`，依赖摘要限长，注入返工意见 |
| 多 CLI 探测和非交互调用 | `internal/runner/detect.go`、`exec.go` | `src/adapters/*`：Claude Code / Codex / OpenCode / 自定义 / mock |
| 事件时间线、运行详情、待我确认 | `web/orchestrate.js`、`internal/engine/run_events.go` | 管理页概览、DAG、事件流、人工审核卡、产物面板 |
| 恢复与幂等 | `run_recovery.go`、`workflow_graph.go` | 运行落盘；重启时运行中的节点回到待执行并记录中断 |

明确简化：LoopForge 的 Docker/远程 runner、仓库克隆与 worktree、多租户和 SQLite
持久化不照搬。插件在宿主本机、用户当前项目目录执行。并行写同一目录由用户负责；
默认 LOOP 只在实现完成后并行运行只读的测试和评审角色。

## 3. 数据模型

所有数据在插件自有目录（默认 `$DSH_HOME/loopautogo`），不修改 DSH profile 配置。

```text
settings.json
plans/<planId>.json
runs/<runId>.json
artifacts/<runId>/<nodeId>/attempt-<n>/...
```

### Workflow

```js
{
  id, title, goal, createdAt, updatedAt,
  source: { kind: 'conversation' | 'brief' | 'manual', sessionId?, excerpt? },
  workspace, template: 'standard' | 'quick' | 'custom',
  policy: { maxParallel, nodeTimeoutSec, maxAttempts, allowScripts },
  nodes: [{
    id, title, type: 'agent' | 'human_gate' | 'script',
    role: 'architect'|'builder'|'tester'|'reviewer'|'reporter'|'custom',
    instructions, provider: 'auto'|'mock'|'claude'|'codex'|'opencode'|custom id,
    dependsOn: ['node-id'],            // 入边由 planner 规范化为 edges；节点上保留便于阅读
    maxAttempts?, timeoutSec?,
    artifacts: [{ id, name, path, mediaType, required }], // path 相对产物目录，禁止逃逸
    rejectTo: 'builder'                // 仅 human_gate，可回退的祖先节点
  }],
  edges: [{ from, to }]                // 普通前向依赖；rejectTo 是显式回边，不参与判环
}
```

### Run / NodeRun

```js
Run {
  id, planId, title, goal, workflow, // 完整快照
  status: 'running'|'paused'|'waiting_approval'|'succeeded'|'failed'|'cancelled',
  createdAt, updatedAt, startedAt?, endedAt?,
  nodes: { [nodeId]: NodeRun },
  events: [{ seq, at, type, nodeId?, message, data? }],
  artifacts: [ArtifactRecord], finalReport?: ArtifactRecord
}
NodeRun {
  status: 'pending'|'running'|'waiting_approval'|'succeeded'|'failed'|'cancelled',
  attempt, startedAt?, endedAt?, durationMs?, provider?, model?,
  output?, stderr?, error?, exitCode?, pid?,
  artifacts: [artifact ids], history: [{ attempt, status, provider, startedAt, endedAt, error? }],
  gate?: { status:'pending'|'approved'|'rejected', comment?, target?, decidedAt?, history?: [...] }
}
ArtifactRecord {
  id, runId, nodeId, attempt, name, path (相对路径), absolutePath? (仅 Host 返回，UI 不信任),
  size, mediaType, createdAt, kind: 'contract'|'stdout'|'diff'|'report', previewable
}
```

`runs/<id>.json` 是唯一事实来源；内存缓存是派生状态。每次迁移先更新内存，再将
快照排队原子写盘（临时文件 + rename），写操作串行，避免 Windows 文件竞争。

## 4. 调度与状态机

1. `createPlan()` 生成**草稿计划**；`startPlan()` 冻结快照并建立所有 `pending` 节点。
2. scheduler tick：找 `pending` 且全部前向上游为 `succeeded` 的节点。最多同时运行
   `min(run.workflow.policy.maxParallel, settings.maxParallel)` 个 Agent/脚本节点。
3. `agent` 节点：构建提示词 → 解析 CLI → `spawn` → 收集 stdout/stderr。成功后
   收集声明产物、stdout 记录和（若是 git 仓库）工作区 diff。失败且尚有本地重试
   次数时自动重投（`attempt+1`），否则节点 `failed`，运行最终 `failed`。
4. `script` 节点：仅在设置 `allowScriptNodes=true` 且计划快照允许时执行；用
   `node:child_process`，限制超时，不经过 shell 拼接模型输出。
5. `human_gate` 节点：置 `waiting_approval` 并生成待审核记录；不自动通过。
   所有节点都处理完且无运行中任务时，运行状态为 `waiting_approval`。
6. 用户审批（仅 HTTP UI bridge）：
   - 通过：记录 `approved` + 可选评论 → 节点 `succeeded` → 下游可调度。
   - 退回：必须写评论，目标必须是当前关口的祖先（默认 `rejectTo`）。把目标及其
     所有下游节点重置为 `pending`，目标 `attempt+1`，保留旧尝试历史，重新执行。
7. 全部节点 `succeeded` → 生成最终报告与 `run.finalReport` → `succeeded`。
8. `pause` 停止调度新节点，允许在途节点收尾；`resume` 继续；`cancel` 中止所有
   在途子进程、节点/运行置 `cancelled`；`retry` 将失败/取消的运行复位为 `pending`
   的受影响节点后重跑。`deleteRun` 只允许已终止的运行，同时删除其产物目录。
9. 重启恢复：`running` 节点不可能仍有子进程，标记为失败？不——恢复为 `pending`
   并追加 `run/recovered` 事件；`running` 运行默认转 `paused`，若
   `autoResumeInterrupted=true` 则自动恢复。`waiting_approval` 与 `paused` 保留。

### 事件

`run/created`, `run/started`, `run/paused`, `run/resumed`, `run/cancelled`,
`run/recovered`, `run/succeeded`, `run/failed`, `node/queued`, `node/started`,
`node/retry`, `node/succeeded`, `node/failed`, `gate/waiting`, `gate/approved`,
`gate/rejected`, `artifact/collected`, `report/generated`, `log`。

日志与节点 stdout 在落盘前截断（默认 stdout 32 KiB，单运行事件 1000 条），防止
长任务撑爆 UI 或 JSON。

## 5. 对话 → 计划

`generatePlanFromBrief(input)` 是确定性、无需额外模型调用的规划器：

- 输入：`goal`、可选的 `conversation` 文本或当前 DSH 会话事件摘要、`workspace`、
  `template`、`provider`、`includeReview`、`maxParallel`。
- 标准化：去除运行时上下文/审批提示；只取 `source.kind === 'user'` 的人类消息与
  `source.kind === 'agent-message'` 的委派任务（兼容子 Agent 调用，并去掉
  “Agent … sent a message:” 前缀），提取最近需求文本，限制长度，从首行生成标题。
- 标准模板（LoopForge 经典交付）：设计 → 实现 → 并行[测试验证, 独立评审] →
  交付汇总 → 人工验收。人工关口 `rejectTo = builder`。
- 快速模板：实现 → 交付汇总 → 人工验收。
- 节点提示词声明角色、目标、原始对话约束、上游产物摘要位置、产物契约及返工意见。
- 允许 Agent 工具提交经过 schema 校验的 `workflow` 自定义 DAG（同样判环、校验
  引用、限制大小/节点数）；这是“模型根据对话生成编排”的进阶入口。

Agent 工具**只能**规划、启动、查询、暂停/恢复/取消/重试、读取产物；不能
`approve`/`reject`。审核是用户专属授权，只在 UI 的 HTTP bridge 中开放。

## 6. CLI 适配

`src/adapters/index.js` 负责探测与调用；每个内置 provider 是有版本的声明式规格。
统一流程：解析可执行文件（支持用户在设置里填绝对路径）→ 构造参数（提示词走
stdin 或安全的 argv）→ spawn（Windows `.cmd` 经 `cmd.exe /d /s /c`）→ 流式收集、
解析事件/去除 ANSI → 退出码判定 → 超时或取消时终止进程树。环境默认继承以复用
用户已登录的 CLI；绝不读取或记录凭据正文。

默认 provider = `auto`：依次选择第一个启用且已安装的 CLI；`mock` 为显式测试
执行器（确定性、不调用模型），用于验收与 UI 演示。具体参数以 `cli-matrix.md`
的实测帮助为准。

## 7. Host ↔ UI 契约

Host 在 `ctx.webServer` 注册一条同源 JSON RPC：`POST /api/loopautogo/rpc`。
入口遵循 DSH connection admission，并校验 Host、Origin、`sec-fetch-site`、方法
与 JSON 大小；拒绝跨站/未认证请求。UI 在已加载的 DSH 页面内，通过同源 `fetch`。

请求 `{ "action": "...", ...payload }`；成功 `{ "ok": true, "value": ... }`；
失败 `{ "ok": false, "error": { "code", "message" } }`（HTTP 状态仍便于诊断）。

| action | 调用方 | 说明 |
| --- | --- | --- |
| `state` | UI | 设置、provider 健康、计划摘要、运行摘要；可带 `runId` 取详情 |
| `getRun` / `getPlan` | UI | 单个运行 / 计划（计划含快照） |
| `generatePlan` | UI / Tool | 从对话或需求文本生成草稿计划 |
| `startRun` | UI / Tool | `{ planId }`，创建运行并自动调度 |
| `control` | UI / Tool | `{ runId, op: 'pause'|'resume'|'cancel'|'retry' }` |
| `approveGate` | **仅 UI** | `{ runId, nodeId, comment? }` |
| `rejectGate` | **仅 UI** | `{ runId, nodeId, targetNodeId?, comment }` |
| `readArtifact` | UI / Tool | `{ runId, artifactId }`，有上限的文本/base64 返回 |
| `saveSettings` | UI | 校验并持久化全局运行设置 |
| `detectProviders` | UI | 重新探测 CLI |
| `deletePlan` / `deleteRun` | UI | 删除未使用草稿 / 已终止运行（含其产物） |

工具与 UI 共享 `OrchestratorService` 的同一方法；工具路径明确不暴露审批。

## 8. UI

Client bundle 以 `window.__ModuleLoader__.load()` 注册，`ctx.slots.inject("main")`
添加 key `loopautogo` 页面，`sidebar.panellist` 添加同名入口；不使用 iframe、
不操作其他插件 DOM、不导入 DSH 内部 React 包，仅 `require('react')`。

页面结构：

- 顶栏：原创 Loop 标记、标题、本地执行状态、主操作“从对话生成编排”。
- 标签页：**编排台 / 运行记录 / 设置**。
- 编排台：左侧任务队列与空态引导；右侧运行详情，含目标/状态/进度/控制、
  **醒目的待审核卡**（通过、退回返工 + 目标选择 + 评论）、按层级排列的 DAG 节点
  卡、选中节点日志/错误/提示词、时间线、最终产物列表（预览、下载）。
- 运行记录：所有运行的状态、时间、耗时、节点进度、产物数量、打开/删除。
- 设置：默认执行器、并发度、超时、重试、自动开始、允许脚本节点、自动恢复；
  每个 CLI 的启用开关、可执行文件覆盖、模型、实时探测结果；保存/恢复默认。

所有文字走中英双语词典；组件样式随组件渲染，仅用 `--dsw-alias-*` 主题令牌
（`bg-base/layer-1/layer-2/overlay`、`border-l1/l2`、`brand-primary`、`label-*`、
`state-success/warn/error/idle-primary`），自动适配浅色/深色。交互具有键盘焦点、
`aria-label`、`role=status`/`alert`、禁用/加载态；错误就地展示并可重试。
轮询只在页面挂载时进行，卸载清理计时器与 AbortController。

## 9. 验收标准

1. **引擎单测**：DAG 校验/判环、并行上限与真实并发、失败重试、暂停/恢复/取消、
   人工通过、退回上游并二次批准、产物路径逃逸拒绝、重启恢复、截断。
2. **对话生成**：从当前 DSH 会话事件读取真实用户需求（排除 runtime-context /
   approval）生成标准 LOOP；工具和 UI 使用同一 planner。
3. **多 CLI**：对已安装的 Claude Code / Codex / OpenCode 帮助做版本化探测；
   用 mock 做端到端；自定义可执行文件与缺失 provider 给出可解释错误。
4. **权限边界**：工具列表/工具入参没有 approve/reject；直接伪造 RPC 的跨站或
   未认证请求被拒绝；人工关口不会被自动通过。
5. **真实安装**：通过 `plugin_manager install_bundle` 安装到 desktop profile，
   `cordis_inspect` 可发现工具与 Client 注册；实际 DSH 页面可打开管理页、生成
   编排、启动、审核、查看并下载最终产物；浅/深色与中英文可用。
6. **交付文档**：README（安装/用法/工具/安全/限制）、DETAIL、设计说明、LoopForge
   映射、CLI 矩阵、验证记录与原始截图。
