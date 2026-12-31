# LoopAutoGo 产品现状与研发提效机会分析

- 分析日期：2026-12-31
- 对象：本地仓库 `dsh-loopautogo` 0.3.1（HEAD `5a2bd46`）
- 运行环境：DSH Desktop 0.4.0-rc.2，Node.js 26.15.1
- 范围：仓库静态审计、现有测试、当前 profile 的插件状态、公开的 DSH 插件与通用 Agent 编排产品文档。本轮只做分析，未修改代码、profile 或插件配置。

## 1. 结论先行

1. **产品方向成立，核心价值不是“又一个 DAG”，而是研发交付的责任链。** 从 DSH 对话生成计划，到写节点 worktree 隔离、只读评审 clone、结构化 `feedbackTo` 返工、人工证据 gate、合并与报告，这套组合在本次抽样中没有看到完整的 DSH 插件同款。它解决的是“多个 CLI Agent 的结果能否被隔离、复核、退回、追溯并安全接收”，比单纯并发调度更接近研发团队的痛点。
2. **当前最严重的问题是“进不去”，不是功能少。** 已安装的 0.3.1 因 `engines.dsh: ^0.3.0-rc.5` 不覆盖 0.4.0-rc.2 而被 DSH 拒绝加载（`incompatible-version`）。现有 118 个测试是 Node 测试，不是 0.4 的加载、UI、RPC 与真实 CLI 端到端测试。
3. **一个已宣传但实际走不通的核心功能需要立即修正。** README 称自定义模板参数可由 UI `variables` 传入，但创建弹窗只提交 goal/title/workspace/template/provider 等字段，没有按模板 `params` 生成输入框；模板库里的参数 JSON 只是“定义”，不是运行时的“填参”。带必需参数的自定义模板从管理 UI 无法启动。
4. **市场对“编排”的定义已经超出画 DAG。** 通用编排器普遍重视持久状态/恢复、事件触发、多人审批、可观测性；编码 Agent 类产品普遍把入口放在 Issue、Slack、PR、定时任务，并把结果直接交付为分支/PR/CI 反馈。LoopAutoGo 不缺“图执行”，缺的是**减少重复设置、失败后局部修复、审批不遗漏、成功结果进入日常研发流**。
5. **路线应是“先恢复可用，再把闭环做短，再选择性接入行业能力”。** P0 是 0.4 真实兼容与模板参数表单；P1 是启动预设/复跑、节点级重试、审批收件箱与通知、可选 PR 交付、模型与推理强度控制；P2 再做历史规模化、可插拔执行接口和原生多 Agent 复用。不应在本地插件里硬做多租户、云端 worker、操作系统安全沙箱、知识库或拖拽画布。

## 2. 项目现状

### 2.1 已验证的事实

| 维度 | 当前状态 | 证据 |
| --- | --- | --- |
| 自动化回归 | 2026-12-31 在 Node 26.15.1 实跑 118 个测试点，退出码 0；与仓库文档的 118/118 一致 | 本轮 `node --test --test-reporter=dot test/*.test.js`；[README.md](<D:/code/github/loopautogo/README.md#L265-L276>) |
| DSH 当前可用性 | 当前 profile 中 dsh-loopautogo 0.3.1 为 `incompatible-version`；要求 `^0.3.0-rc.5`，运行时 0.4.0-rc.2 | [package.json](<D:/code/github/loopautogo/package.json#L58-L61>)，本轮 `plugin_manager` 查询 |
| 已有能力 | 10 个内置模板、参数化自定义模板、DAG/条件/汇合、并行只读写评审、worktree 写者隔离、冲突保留、gate 清单与评论、自动返工、token 预算、实时日志、预览、续跑、诊断 | [README.md](<D:/code/github/loopautogo/README.md#L60-L149>) |
| 真实模型证据 | 0.3.1 的真实 DSH UI 证据是 4 个只读 mock 节点；真实 Codex 小任务由脚本在 `waiting_approval` 后自动审批，不是真人操作 | [README.md](<D:/code/github/loopautogo/README.md#L50-L55>)、[README.md](<D:/code/github/loopautogo/README.md#L293-L295>) |
| 分发 | GitHub 仓库公开且仅通过 Git 索引分发；本轮查询公共 npm 同名包返回 404，GitHub 无 Release/tag；仓库 2026-12-24 创建，热度基数很低 | [PUBLISHING.md](<D:/code/github/loopautogo/docs/PUBLISHING.md#L31-L57>)；本轮 npm/GitHub API 查询 |
| 定位边界 | 官方文档已诚实写明单用户、本地、可控仓库试点；无 OS 强隔离、无跨主机租约、无外部副作用账本、无 PR 平台集成、无多用户/团队配额 | [README.md](<D:/code/github/loopautogo/README.md#L278-L295>)、[DESIGN.md](<D:/code/github/loopautogo/docs/DESIGN.md#L7-L10>) |

**判断：** 工程可靠性投入是有价值的，尤其只读节点独立 clone、返工时重置目标与下游、失败/取消仍计费、取消/重试/审批竞态、原工作区脏时不强合并。这些不是演示型项目常见的表面功能；它们构成了后续做体验和生态的基础。测试通过说明本地逻辑没有回归，但不能替代对 DSH 0.4 宿主协议的验证。

### 2.2 当前最影响体验的代码事实

1. **0.4 兼容是可用性门槛。** Host 入口注册依赖 `ctx.inject`、`tools.register`、`connection.admit` 与 exact RPC 路径。具体是版本门先拦截，还是内部某个协议也会破坏，需要实测；不能只改一行 `engines` 就发布。
2. **自定义模板参数缺运行时输入。** [README.md](<D:/code/github/loopautogo/README.md#L118-L131>) 宣称 UI 可传 `variables`；[bridge.js](<D:/code/github/loopautogo/src/bridge.js#L75-L93>) 接受它，[planner.js](<D:/code/github/loopautogo/src/planner.js#L284-L305>) 会强制校验必需参数；但 [client.js](<D:/code/github/loopautogo/client.js#L2493-L2504>) 的创建状态只有文本、标题、目录、模板、provider、审批与立即启动，[提交载荷](<D:/code/github/loopautogo/client.js#L2574-L2578>) 不含 `variables`。整个 client 只在模板编辑器中读写参数“定义”，没有运行时参数表单。带默认值且非必需的自定义模板尚可绕过；必需参数只能在模型工具/RPC 中满足。
3. **失败恢复仍是运行级，不是节点级。** [engine.js](<D:/code/github/loopautogo/src/engine.js#L645-L672>) 的 `_retryRun` 保留成功节点，但一次把全部 `failed/cancelled/skipped` 重置为待执行；不支持只重跑一个失败/已完成节点，也不能在重跑前改该节点的指令、provider 或模型。多个独立失败分支会一起重跑，已成功但需因外部变化重做的节点只能人工退回 gate 或重建计划。
4. **重复启动的成本仍由用户承担。** 创建弹窗有合理的默认值和 provider 健康提示，但没有最近模板/最近目录/常用启动预设，也没有把历史运行“复制为新计划”的入口。已启动计划退出可操作列表后，更常见的复用路径是重新进入创建弹窗逐项填写。对经常跑 `bugfix`、`review-only` 的人是高频摩擦。
5. **审批有专用界面，但缺少离页触达。** 页面内已有 gate 卡片、清单、评论、会话头部待审核提醒，且后端强制校验，这是优点；但本轮代码中未发现桌面通知、IM/webhook 或跨运行审批收件箱。用户离开页面后只能靠再次进入发现待审核任务。审批记录固定写 `decidedBy:'user'`，不是调用者身份证明，团队/合规场景仍需真实来源审计。
6. **成功的本地合并没有接上团队交付入口。** 当前通过审批后可快进合并到原分支并生成报告，这是完整闭环；但没有 push 独立分支、创建草稿 PR、同步 CI 状态或把 PR 评审意见导回下一轮。对于使用 PR 流程的团队，最后一步仍需人工搬运 diff 与证据。
7. **成本/质量路由偏粗。** 可设置默认 provider 与每 provider 的全局模型文本，但没有 per-run/per-node 的模型×推理强度选择。[adapters/index.js](<D:/code/github/loopautogo/src/adapters/index.js#L272-L320>) 中 DSH headless 调用并不消费配置的 model，而走自身 profile 路由。简单汇总、困难实现、只读评审无法方便地做质量与成本分层。
8. **长期运行的可观测与维护未产品化。** 状态接口每次返回全部运行摘要并重算全量指标；运行表缺少搜索、状态筛选、分页。日志有明确上限（liveLog 6,000 字符、事件 1,500、节点输出 32,000），完整尝试产物仍在磁盘可下载，但排查要离开页面；也没有保留期/归档/容量提示。规模影响应实测，不应仅凭结构断言性能数字。

## 3. 市场分析

### 3.1 DSH 相关编排与研发提效插件

调研口径：截至 2026-12-31 的公开仓库/npm 元数据与 README，共找到 8 个明确与 DSH 相关的真实插件。**它们没有在本机 0.4 安装实测；以下兼容性只代表公开声明。** 其中只有 `dsh_workflow`、`dsh-agent-team-gui` 属于直接的重叠竞争；多数是任务治理、模式层、调度或审批增强，可组合而非替代。

| 插件 | 核心能力 | 与 LoopAutoGo 的关系/差异 | 公开兼容信息 |
| --- | --- | --- | --- |
| [dsh_workflow](https://github.com/omdsh-dev/dsh_workflow) | 可复用、可恢复的原生 Workflow：命名流程、校验、成本预留、并发上限、只读与工具白名单、证据、独立评审、不可变快照、后台任务 | **直接竞争**。它更原生，复用 DSH 服务、subagent、审批与会话；未见同等完整的每写者 worktree、独立只读 clone、退回重排与快进合并 | main 0.1.6，repo 约 159★；DSH peers 未覆盖 0.4 |
| [dsh-agent-team-gui](https://github.com/toolclub/dsh-agent-team-gui) | 动态 Planner 生成有界 DAG、跨项目模型团队、每成员模型/工具策略、持久历史、超时重试一次、软 Token 预算、独立 reviewer 只重跑 repair owner | **直接竞争**。团队/模型路由与失败返工已有；未见 LoopAutoGo 式 Git 工作区隔离、证据式人工 gate、合并与冲突保留 | main 1.3.0，repo 约 266★；peers `<0.1.6-0`，与 0.4 不兼容 |
| [DSH-taskboard](https://github.com/shengsheng90/DSH-taskboard) | SQLite 任务权威、依赖、评论、附件、工作流、自动化；Agent 只能提交到 `in_review`，真人 UI/CLI 才能验收为 `done` | 相邻。可借鉴“人类独占终验”状态接口；本身不做 DAG 执行、worktree 与自动返工 | npm 0.1.12，约 302★；peers 宽泛，README 实测版本较旧 |
| [dsh-crew](https://github.com/ZSeven-W/dsh-crew) | 从 Claude Code、Codex、Antigravity、Grok 给真实 DSH 会话派活；原生 subagent 状态、Jobs 看板、headless CI 回退 | 互补的 DSH worker 桥。外部编排器保留自己的计划/审批/返工；可研究作为 LoopAutoGo 的外部 CLI 执行后端 | npm 0.1.0-rc.17，约 234★；0.4 未核实 |
| [dsh-lowtide](https://github.com/KelaoHu/dsh-lowtide) | 错峰/价格窗口排队、无人值守交付报告/diff/花费、同会话迭代、隔离候选、自动评审；默认保守放行，L3 全自动需双重开启 | 最值得借鉴的“预检 + 成本节奏 + 安全分级”。审批是批次释放，不是节点证据 gate；未见退回下游重排 | npm 0.3.3，约 175★；npm 兼容范围明确排除 0.4 |
| [odai](https://github.com/orziz/odai) | 跨宿主、证据驱动的任务治理/角色路由；可选计划、责任预设、有界并行与独立评审 | 相邻的角色/治理层，不是自持 Git 隔离执行器；它已声明支持 0.4，说明新版本生态已有响应 | npm 0.5.5，约 131★；声明 `dsh >=0.4.0-rc.1` |
| [dsh-evolve-modes](https://github.com/GraySilver/dsh-evolve-modes) | 可组合研发模式、只读评审预设、经人工确认的持久经验规则；复用官方 Plan 能力 | 模式与评审层，不是编排器；示范了“复用原生 Plan，不重造 planner” | npm 0.5.0，约 194★；peers 仅覆盖 0.2.1 旧预发布 |
| [dsh-auto-review](https://github.com/PerryLink/dsh-auto-review) | 在 DSH `approval/request` 用第二模型作只读审批建议，结构化结论/理由/风险，失败默认关闭，不越过真人 | 可作为宿主审批前的 AI 预审；不能替代 LoopAutoGo 内部人工 gate，也未接入其外部 CLI 关口 | npm 0.17.4，约 265★；npm 范围覆盖 0.4 |

**DSH 生态的结论：**

- **原生能力已经覆盖很多通用编排积木。** 当前 DSH 已启用 timeline、subagent/agent-team、Jobs 类任务板、worktree/PR forge、schedule、session search 等；LoopAutoGo 若继续全都自持，长期维护成本会高。但外部 CLI 的跨厂商可移植性、文件级合并与证据 gate 是自持内核的合理理由。最佳策略是：**保住 Git/gate 内核，外围逐步接原生**，而不是二选一。
- **上游迁移使所有插件都被迫适配。** 8 项中公开声明明确覆盖 0.4.0-rc.2 的很少，多个头部插件仍停留在旧 peers；LoopAutoGo 并非唯一落后，但“先稳定兼容并给出版本化安装”是重新获得可选性的机会。
- **竞争不是“功能更多”，而是“谁的交付责任链更可信”。** 直接竞品在原生集成、动态团队、模型路由、成本与失败返工上更强；LoopAutoGo 的组合优势在写者隔离、只读 clone、冲突保留、清单式人工 gate、结构化评审退回与最终报告。应把这条链的真实模型、真实 UI、跨版本回归证据做扎实，而不是继续加通用图特性。
- **可组合点明确但都未联调。** `dsh-crew`/`dsh-lowtide` 可作为执行桥/成本入口；`auto-review` 可研究为主机侧预审；`taskboard` 的人类终验状态可对齐。没有公开互操作承诺前，不应在宣传中声称已经集成。

### 3.2 通用 Agent 编排与编码 Agent 产品

以当前官方文档核实 8 个代表产品。它们不是 DSH 插件，不直接抢安装位，但定义了用户对“编排器”的基线预期。

| 产品/框架 | 入口与触发 | 流程与恢复 | 审批与预算 | 研发交付/隔离 |
| --- | --- | --- | --- | --- |
| [LangGraph（Agent Server）](https://docs.langchain.com/langsmith/agent-server) | API/Studio、cron | 条件/循环/并行图、节点 RetryPolicy、[interrupt + checkpointer](https://docs.langchain.com/oss/python/langgraph/interrupts) | 原生 interrupt；硬 token 上限未核实 | 托管/自托管；强隔离需自建 |
| [CrewAI](https://docs.crewai.com/en/concepts/flows) | Kickoff、API、渠道 | Flows 事件驱动、分支/循环/并行、checkpoint 恢复 | [`@human_feedback`](https://docs.crewai.com/en/learn/human-feedback-in-flows)；硬预算未核实 | 项目用 YAML/Python；隔离需外部 |
| [Dify](https://docs.dify.ai/en/cloud/use-dify/nodes/trigger/overview) | Chatflow、Web 应用、Schedule/Webhook/GitHub 触发 | 可视化分支/循环、错误分支；无检查点恢复未核实 | [Human Input](https://docs.dify.ai/en/cloud/use-dify/nodes/human-input) 表单；token 硬预算未核实 | 多人协作、评论、沙箱节点；强隔离需外部 |
| [n8n](https://docs.n8n.io/build/build-and-manage-agents/guardrails-and-approvals) | Webhook、定时、应用事件、Chat | 分支、错误工作流、[保存进度续跑](https://docs.n8n.io/build/manage-workflows/configure-workflow-settings) | Wait/工具审批；成本护栏仍为 Preview | 400+ 集成/GitHub 节点；队列 worker；强隔离自建 |
| [Temporal](https://docs.temporal.io/durable-execution) | SDK、[Schedule](https://docs.temporal.io/schedule)、Signal | 代码级 durable execution、Activity 自动重试、Event History 重放 | [审批用 Signal 自建](https://docs.temporal.io/design-patterns/approval)；无原生 Agent UI/预算 | 持久执行最强；集成/沙箱需自建 |
| [GitHub Copilot agents](https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github) | Issue、PR、Chat、[定时/API 自动化](https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/about-automations) | 并行 session、分支/worktree、Plan、review 迭代 | Plan/PR 人工审阅、AI credits 上限（部分 Preview） | 原生的 Issue→PR→CI、云沙箱/Actions |
| [OpenAI Codex Cloud](https://learn.chatgpt.com/docs/cloud) | Web/移动/桌面云任务、[定时](https://learn.chatgpt.com/docs/automations)、[GitHub Action](https://learn.chatgpt.com/docs/github-action) | 独立工作区、续聊/环境复用、并行任务 | 审批/PR 审阅、账户额度/积分 | diff/PR、云环境与网络/秘密控制 |
| [Devin](https://docs.devin.ai/product-guides/automations) | Slack、Teams、GitHub、Linear、定时、Webhook | [Dynamic Workflows](https://docs.devin.ai/work-with-devin/dynamic-workflows) Python fan-out、断点恢复、并行 VM | 条件审批、[ACU 预算/限额](https://docs.devin.ai/admin/billing/budgets) | 原生代码托管集成、独立 VM、安全策略 |

**从通用竞品得到的基线：** 事件入口与 PR/CI 是编码 Agent 的日常入口；检查点/恢复和可观测是编排器的基础；人工节点正在从弹窗变成可触达的审批队列；预算从“有数字”走向运行前预估、预警和硬停。LoopAutoGo 已有 token 预算、gate 清单与本地日志，但在“触发—发现—修复—交付”的链路长度上落后。

## 4. 差距判断与优先级

### P0：恢复可用，修掉已宣传但不可达的入口

| 建议 | 用户问题 | 为什么优先 | 风险与边界 |
| --- | --- | --- | --- |
| **完成 DSH 0.4 兼容并以真实宿主验收** | 0.3.1 完全不加载，其他改进都没有用户价值 | 当前安装被版本门拒绝；即使放宽 peers，`ctx.inject`、工具注册、RPC admission、client slot、持久化加载都可能变化。发布前至少覆盖：加载成功、模型工具、RPC 鉴权、侧栏渲染、创建计划、mock 2 节点、gate 通过/退回、重启恢复、真实 CLI 只读/一次写入 | 先按 0.4 迁移指南逐项核对再扩范围；保留 0.3 兼容或明确迁移路线；不要用“测试仍绿”充当宿主实测 |
| **补齐自定义模板运行时参数表单** | 宣称可参数化，但从 UI 选带必需参数的自定义模板会启动失败 | 这是已有能力的可达性缺陷，不是新功能。应由模板 `params` 自动生成输入、默认值、必填校验，并把 `variables` 并入创建 payload；同时对齐 README 与 RPC 行为 | 只支持已定义的 12 参数与单次替换；不要演变成低代码表单平台；补齐回归测试覆盖 UI 提交/RPC 拒绝 |
| **建立可验证的安装/升级路径** | Git 索引安装门槛高、没有版本标签或公共 npm 包，用户无法方便地确定“哪个版本支持哪个 DSH” | DSH 支持 Git source，因此 npm 不是功能性硬阻塞；但头部生态多用 npm/Release，普通用户升级和回滚成本高。至少做 GitHub Release/tag、兼容矩阵、变更说明；是否发 npm 取决于目标市场 | 不要把发布流程做成人工刷新 index；让 CI 在真实 DSH 冒烟后再发布并自动验证版本声明 |

### P1：直接提高日常使用效率

| 建议 | 用户问题 | 方案要点 | 取舍 |
| --- | --- | --- | --- |
| **启动预设与计划复用** | 熟悉的任务每次重选目录、模板、provider，重新填目标与参数 | 记住最近模板/目录/provider 组合；允许“保存预设”；运行或计划可“复制为新草稿”；保留首次确认，不默认无审启动 | 不引入拖拽画布；模板参数与预设 schema 校验；避免把默认值悄悄覆盖用户的明确选择 |
| **节点级恢复与可控重跑** | 一个分支失败或外部环境改变，全部失败/取消/跳过节点一起重跑；改 prompt/provider 只能重建 | 针对单节点/下游闭包重跑；保留成功节点与其他 attempt 证据；重跑前可改该节点指令、模型、provider；清楚展示将重置哪些下游与已完成写者 | 副作用重复风险：提示影响范围、保留旧工作区/证据、对合并/外部调用需二次确认；不能把已完成节点的重跑伪装成安全无副作用 |
| **审批队列与离页触达** | 离开插件页就不知道有 gate；跨多个运行找不到待办；审批页缺跨运行摘要 | 全局“待我审核”列表，展示运行、风险级别、gate 原因、关键 diff/产物入口、等待时长、预算；从通知/会话直达；可选 DSH 通知或已有连接器。高风险 gate 禁止盲批 | 人工 gate 仍是同源 UI 人工动作，AI 预审只能给建议；不要自动批准、不要把审批队列变成无上下文批量通过；真实身份审计另属团队阶段 |
| **可选 PR/Issue/CI 交付出口** | 已在本地合并，团队仍要手工 push、开 PR、贴证据、追 CI | 默认保持本地；显式开启“推送独立分支/创建草稿 PR/附最终报告与门禁证据/同步 CI 到 run”；优先借助 DSH forge/GitHub 插件或 `gh`，不重造托管平台 | 不自动合并；权限与凭据不落日志；token 最小权限；PR 噪声与幂等更新要设计；离线/无 GitHub 环境不退化 |
| **模型×推理强度与执行策略** | 同一 provider 全局模型，简单评审和困难实现无法区分；DSH headless 忽略配置模型 | per-run/per-node 选择能真实映射的模型/effort；DSH 走原生接口/预设，不伪造 CLI 不支持的参数；提供模板默认与成本提示 | 各 CLI 能力不同，能力探测后显式降级；不让用户在无提示下以为模型已切换 |
| **失败预检与摘要** | 启动后才发现 provider 不可用、HEAD 不干净、授权/预算问题；失败要看长日志 | 启动前检查可用性、认证提示、Git 干净状态、锁定文件指纹、预算/超时/取消语义；失败时显示“原因—影响—建议动作—重试范围”，而不是只给原始错误 | 不绕过 DSH 权限；预检不能保证模型服务不 503；保留原始 stderr 与诊断 |

### P2：规模化、生态与团队能力

| 建议 | 目标 | 前置条件/边界 |
| --- | --- | --- |
| **历史、筛选与保留策略** | 运行表服务端分页/状态/关键词筛选，增量状态或降低轮询载荷；自动归档/保留期/容量提示；长日志按节点按需加载 | 先做规模 benchmark，验证全量回传是否真慢；提供清理前预览；不能因为优化丢失既有 attempt 证据 |
| **可插拔执行/通知/产物接口** | provider、artifact 输出、审批身份/通知成为注册接口；降低新增执行方式对核心的改动 | 先定义稳定能力接口和失败语义；不要为了“插件化”引入无边界扩展面 |
| **原生 DSH 执行器/任务投影的混合原型** | 评估 DSH in-session subagent/agent-team、Jobs、timeline 与现有 CLI 适配器；把 run 进度投影到用户已有的任务视图 | 原生执行器在权限继承、上下文、usage、取消、只读隔离上是否等价必须原型验证；固定 DAG 语义仍以 LoopAutoGo 为权威，不能双写状态 |
| **真实审批身份与团队审计** | 记录真实调用者与来源、可选签名/二次确认、不可抵赖记录 | 只有产品明确走向团队/合规时才值得；当前单机用户以降低误操作风险为先 |

### 不应在现阶段硬做

- **拖拽流程设计器/知识库/RAG/多语言大而全**：开发者用户当前用 JSON 模板即可，Dify/Coze 已占低代码场景；知识库不是代码编排瓶颈。
- **多租户、SSO、云端远程 worker、计费、跨主机高可用队列**：与单用户本地插件定位冲突；有需求时使用 DSH 或外部受管平台。
- **把 worktree 说成安全沙箱**：同用户恶意脚本仍可访问源路径/凭据/网络；需要时用独立 OS 账户/容器/受管 runner。
- **开放公网 webhook/24×7 无人值守免费承诺**：DSH 在线才执行是本地插件的诚实边界；可做本机定时与显式补跑，不假装托管 SLA。
- **无人值守自动合并**：人工 gate 与证据清单是核心差异；能做的是减少审批摩擦、扩大可见性，而不是取消责任链。

## 5. 建议的演进节奏与验收指标

### 阶段 0：兼容发行版

目标：在 DSH 0.4.0-rc.2 上稳定加载并走通一条真实的小任务。

验收：真实 UI 可见；工具/RPC 鉴权正确；创建并运行 mock 两节点；gate 通过/退回均可；重启后 pause/waiting 状态与证据保留；至少一条真实 Codex 或等效 CLI 的写入→只读验收→人工（测试者本人）审批；现有 118 回归继续过；在真实宿主展示版本号与升级说明。

### 阶段 1：效率发行版

目标：让经常使用的人从“配置一次任务”变成“复用并修一处”。

验收：带必需参数的自定义模板从 UI 可启动；保存预设后新任务只需改目标；一个分支失败时只重跑该分支与下游，成功节点与其他尝试不丢；失败摘要包含建议动作与重置范围；离页通知能在用户可选渠道到达，高风险 gate 仍必须到同源 UI 人工确认。

建议观测指标：从会话到首节点的中位时长、创建任务点击数、复用任务占比、失败后重跑范围/重复消耗 token、gate 从等待到处理时长、成功率与人工退回率。指标必须来自真实使用，不用 mock 验收代替。

### 阶段 2：研发闭环发行版

目标：本地交付结果可低成本进入团队 PR 流程。

验收：成功或待审时可选推送独立分支、创建/更新草稿 PR、附最终报告和门禁证据；CI 状态/评审意见可关联回 run；不自动合并；无凭据缺失时明确降级为本地导出。

### 阶段 3：DSH 生态融合

目标：减少和 DSH 原生重复建设，成为可组合的交付层。

验收：至少一个原生能力原型（任务投影或 subagent 执行器）在权限、隔离、取消、usage、恢复语义上与现有实现对比有结论；再决定采用、桥接或继续自持。对外只宣传已联调的组合，不把生态热度写成集成完成。

## 6. 证据边界与待验证问题

- 本轮**没有**在 DSH 0.4.0-rc.2 实际安装并运行 0.3.1（被版本门拒绝），所以“0.4 具体破坏点”只能定位到版本声明和协议敏感点，不能断言是哪一个内部 API 先坏。
- 118/118 是当前 Node 测试；仓库测试不包含真实浏览器/DSH UI 自动化。唯一真实 UI 证据是历史 0.3.1 页面的 4 个只读 mock 节点；真实 Codex 验收由脚本自动批准，不是真人来源证明。
- DSH 八个插件的比较来自公开仓库/npm 与 README，未安装、未做功能实机对决；星数与下载量不是活跃用户数；兼容性声明不等于 0.4 实际通过。个别项目 README 停滞于旧版本，说明元数据也可能过时。
- 通用竞品只使用当前官方文档能核实的能力；“未核实”不等于“没有”，尤其各产品的硬 token 预算、强隔离、可观测与团队协作口径差异大，采购时需自行验证。
- 历史增长对工作台性能的影响、节点级重跑的真实需求频率、原生 subagent 能否等价替代外部 CLI，都需要实测/访谈后再定优先级。

## 7. 主要来源

### 本地

- [README.md](<D:/code/github/loopautogo/README.md>)
- [DESIGN.md](<D:/code/github/loopautogo/docs/DESIGN.md>)
- [PUBLISHING.md](<D:/code/github/loopautogo/docs/PUBLISHING.md>)
- [PRODUCTION_AUDIT.md](<D:/code/github/loopautogo/docs/PRODUCTION_AUDIT.md>)
- [package.json](<D:/code/github/loopautogo/package.json>)
- [index.js](<D:/code/github/loopautogo/index.js>)、[src/engine.js](<D:/code/github/loopautogo/src/engine.js>)、[src/planner.js](<D:/code/github/loopautogo/src/planner.js>)、[client.js](<D:/code/github/loopautogo/client.js>)

### 外部：DSH 插件

- https://github.com/omdsh-dev/dsh_workflow
- https://github.com/toolclub/dsh-agent-team-gui
- https://github.com/shengsheng90/DSH-taskboard
- https://github.com/ZSeven-W/dsh-crew
- https://github.com/KelaoHu/dsh-lowtide
- https://github.com/orziz/odai
- https://github.com/GraySilver/dsh-evolve-modes
- https://github.com/PerryLink/dsh-auto-review

### 外部：通用产品官方文档

- LangGraph：https://docs.langchain.com/langsmith/agent-server ；https://docs.langchain.com/oss/python/langgraph/interrupts
- CrewAI：https://docs.crewai.com/en/concepts/flows ；https://docs.crewai.com/en/learn/human-feedback-in-flows
- Dify：https://docs.dify.ai/en/cloud/use-dify/nodes/human-input ；https://docs.dify.ai/en/cloud/use-dify/nodes/trigger/overview
- n8n：https://docs.n8n.io/build/build-and-manage-agents/guardrails-and-approvals ；https://docs.n8n.io/build/manage-workflows/configure-workflow-settings
- Temporal：https://docs.temporal.io/durable-execution ；https://docs.temporal.io/design-patterns/approval
- GitHub Copilot：https://docs.github.com/en/copilot/concepts/copilot-surfaces/copilot-on-github ；https://docs.github.com/en/copilot/concepts/agent-capabilities/agent-powered-workflows-and-operations/about-automations
- OpenAI Codex Cloud：https://learn.chatgpt.com/docs/cloud ；https://learn.chatgpt.com/docs/automations
- Devin：https://docs.devin.ai/product-guides/automations ；https://docs.devin.ai/work-with-devin/dynamic-workflows ；https://docs.devin.ai/admin/billing/budgets
