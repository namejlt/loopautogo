# 评审发现处理记录

> 历史评审报告保留当时品牌名（`dsh-loopforge` / LoopForge 编排台）；当前发布身份为 **loopautogo**。

两份独立评审报告（[代码审查](code-review.md)、[UX 审查](ux-review.md)）保留原始发现，便于审计；
本文件记录 lead 在交付前实际处理的结果。生产代码变更后已重跑语法检查、回归测试、独立探针，
并重新组合最终安装的插件。

## 代码审查

| ID | 级别 | 处理 | 证据 |
| --- | --- | --- | --- |
| I-1 prompt 丢目标/对话 | 阻塞 | **已修**。`startRun` 冻结完整 `workflow`（title/goal/template/source/conversationContext/policy/nodes/edges），`buildNodePrompt` 从快照读取目标与上下文 | 独立探针：经 `startRun` 后 reporter 与 builder 的 `prompt` 均含 `PROBE_GOAL_XYZ` 与 `CTX_ABC`；已请测试工程师追加持久回归 |
| I-2 paused 最后一节点完成后自动 succeeded | 阻塞 | **已修**。`_refreshStatus` 在终态结算前先尊重 `paused`；resume 才 finalize。`_tick` catch 在 paused 时只记 `log` 事件、不改 failed | 独立探针：最后节点 reporter 运行中 pause，完成后 `status=paused`、`finalReport=false`、reporter=succeeded；resume 后 succeeded + finalReport。追加回归 |
| I-3 cancel/retry/delete 与旧进程重叠 | 重要 | **已修**。controller 按 `(runId,nodeId,attempt)` 保存并带 `done` Promise；cancel 发起 abort 后等待所有自建进程 settle（上限 7s），仍存活则在 map 保留并推事件；retry/delete 有 active controller 时返回 `RUN_STOPPING`。dispose 同样等待上限 5s。rejectGate 对 reset 集合仍有 running 节点返回 `NODES_RUNNING`（不改状态）；不再只 abort 后直接重排 | 独立探针：挂起脚本 cancel 291ms 返回、`controllers.size=0`、立即 deleteRun 成功、目录清理成功、无残留进程。追加回归 |
| I-4 DSH `read-only` 非权限 preset | 重要 | **已修**。DSH 选项只保留 `workspace-write` / `danger-full-access`；client FALLBACK_PERMISSIONS 同步移除；`validateSettings` 拒绝 `read-only` | 待追加测试；DSH rc.5 默认 preset 源码依据保留在原审查 |
| I-5 git 产物未脱敏、模式不足 | 重要 | **已修**。`git-status.txt`/`git-diff.patch` 写入前过 `redactSecrets`；补齐 PEM 私钥块、JWT、`github_pat_`、`xox*`、`AIza…`、`Authorization: Basic`、带引号/冒号键值；`redactSecrets` 导出可测 | 模块探针逐模式核对替换结果；追加回归。**契约产物**由模型/CLI 直接写文件，不修改用户交付内容，已在 README 明示此边界 |
| M-1 未捕获 persist rejection | Minor | **部分加固**。`_startNode` 对 `_executeNode` 追加 `.catch(_handleUncaughtNodeError)`，记录 `log` 事件并把非终态/非暂停运行标记 failed；未引入磁盘写入重试队列 | 代码审查 |
| M-2 `plan_from_workflow` 未传 ctx | Minor | **已修**。`planFromWorkflow` 接收 ctx，`resolveWorkspace` 优先 `workingDirectory.get(session)` | 代码审查 |
| M-3 远程 UI 403 | 取舍 | **保持本地回环限制**，在 README/验证记录明确；依赖 DSH admission + Host/Origin 同源 | 设计边界 |
| M-4 对话只取用户/委派轮次 | 取舍 | 保持：避免自动带入助手推理/工具噪声；显式 `conversation` 参数可传双方摘要。README 已知限制补充 | 产品取舍 |
| M-5 多 gate 可并行待审 | 说明 | 行为自洽（各 gate 独立等待/通过/退回），首版不限制一个待审；README 限制补充 | 设计边界 |

审查提到 U-1（真实 CLI 生成未实测）、U-2（真实会话事件形状）等在交付记录中保持“未验证/已部分验证”的口径：
U-2 本轮进一步用真实子 Agent 验证了 `source.kind='agent-message'` 与 `session.readEvents()`，并实际生成计划；
U-1 仍仅做版本/入口/help 探测与假进程/协议 reducer 测试，未做真实付费生成。

## UX 审查（针对 14:29:38 快照；lead 在 14:33 最终版基础上继续修复）

| ID | 级别 | 处理 |
| --- | --- | --- |
| P1-1 未启动计划不可见/不可启动 | 重要 | **已修**。新增 `SavedPlans` 面板：编排台顶部与空态均列出未启动计划（标题、模板、节点数、保存时间、工作目录），支持启动、内联确认删除、错误显示；已启动（runs 中存在 planId）自动从列表移除。`handleDeletePlan` 调用 `deletePlan`；Page 传入 `onStartExisting`。新增中英双语文案与 token-only 样式、响应式换行 |
| P2-1 RunDetail 状态跨 run 泄漏 | 已修 | 传入 `key: selectedRun.id`，切换运行重建实例，删除确认/错误/预览状态重置 |
| P2-2 switch 缺 aria-checked | 已修 | Toggle input 增加 `aria-checked` 布尔值 |
| P2-3 tabs aria-controls/Home End | 已修 | 移除指向不存在节点的 `aria-controls`；键盘支持 ArrowLeft/Right/Home/End |
| P2-4 不跟随宿主语言 | 已修 | 可选 `ctx.inject(['locale'])` + `ctx.effect` 订阅；`getSnapshot().active` 优先，`navigator.language` 回退；`setHostLocale` 通知 Page 重渲染。仅 zh/en 两套词典，其余宿主语言回退英文 |
| P2-5 sidebar 未用 slots.inject | 已修 | 改为 `ctx.slots.inject('sidebar.panellist', () => ctx.slots.register(...))`，最终 recompose 后 live occupant 仍 active/order 35 |
| P2-6 全量轮询 | 部分优化 | 设置 tab 不轮询；无活动运行时运行记录/终态详情不再轮询；有活动运行仍 1.5s 刷新。未引入 React.memo/增量协议，长输出性能仍待真实测量 |
| P2-7 清理项 | 部分 | 删除死选择器 `.lf-provider-grid2`；临时下载锚点清理已存在；下载失败卸载后的 setState 风险保留（React 18 无警告，功能不受影响） |

**后续实机确认（14:51–14:59）**：用户在评审后明确授权桌面访问，已通过 Windows UI Automation 在已安装
DSH 窗口真实操作并验证 P1-1 SavedPlans（生成未启动→可见→启动）、输入/选择/保存、预览/原生下载、
审批退回/二轮通过与最终报告，以及设置保存/恢复、运行记录；Desktop 带凭证 fetch 也随真实数据读写确认通过。
证据见 [真实界面端到端验收](../UI-E2E-REPORT.md)。仍仅有 CUA `win.getScreenshot()` 的 `WINDOW_CHANGED`
限制，未保存位图，未人工目检像素级间距/对比度/浅深主题外观与窄视口；功能验收不受此影响。

实机验收还发现并修复了默认工作目录会预填 DSH profile 进程 cwd 的隐患；新增
`test/workspace-safety.test.js`，最终自动化计数为 **62/62 通过**。
