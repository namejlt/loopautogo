# dsh-loopautogo 生产可用性与市场对标审计（0.3.1）

日期：2026-12-26（初验），2026-12-27（公平调度与本机真实 Codex 复验）。范围：当前仓库工作树、DSH Desktop 0.3.0-rc.5、公开同类编排能力与本地真实入口。
结论先行：**适合作为单用户、本地、可控仓库的生产试点；不建议直接宣称企业多租户或安全沙箱。**
本版本把可从本仓库闭环的 P0/P1 缺口补到“有实现、有失败路径、有回归、有真实 UI 证据”，并把无法兑现
的强隔离表述收回。118/118 自动化通过，真实 DSH UI run `run_my3zq62u_fb7451` 的 4 个只读节点成功，
诊断返回 `version:0.3.1`；本机真实 Codex CLI 的写入、独立只读 clone 验收与引擎关口 API 自动审批也
完成端到端闭环（脚本调用 `approveGate`，不是真人批准）。
当前剩余风险是定位边界而非隐藏的成功宣称。

## 1. 起点与对标方式

- 起点：HEAD `2968c80` 的 0.3.0 市场索引与历史 0.3.0 验证。其后的工作树新增了本轮编排加固实现与
  `test/v04-hardening.test.js`，本次审计不把“测试变绿”当作唯一结论，而是独立检查安全边界、状态机、
  真实入口、发布索引与文档数字。
- 对标视角：公开的 DSH 原生编排/工作流插件与通用多 Agent 编排器通常在主路径比拼 DAG、持久状态、
  人审、重试/恢复、并发控制、预算/用量、产物与可观测。我们保留自己最强的 DSH 原生对话→计划→
  执行→人审→交付闭环；不复制需要托管平台、远程多租户或强隔离才能兑现的能力。
- 版本现实：上游迁移指南宣告旧 workflow/Ralph 退役，而公开旧文档仍在线、当前运行时会话又能看到相关
  schema，这是上游版本/文档割裂；loopautogo 不应依赖旧编排跨版本可用性，应自持执行器、能力探测和
  显式降级。该观察来自调研扫描，不当作任何单一运行时版本的永久结论。

## 2. 已闭环的关键能力

| 生产风险 | 0.3.1 处置 | 验证证据 |
| --- | --- | --- |
| 只读节点污染源仓库/集成树 | Git 只读改为独立本地 clone（独立 git-dir/refs/对象库，移除源 remote），不再共享 git-dir 的 detached worktree；校验工作树（含 ignored）、HEAD/提交和 refs；共享快照清单校验并失败关闭；检查提前至 `revise` 分支之前 | 现有 Git 隔离测试；新 metadata-only ref 回归通过；真实 DSH worktree 模式 4 个只读节点成功 |
| 人工/自动返工忽略同文件下游 | `resetIds` Set 被正确识别，目标及全部下游 reset；旧下游贡献从集成树移除并重新执行；无关已合并写者保留；重放失败恢复原 HEAD 且不落 gate/任务状态 | 新人工/自动 same-file 注入回归通过；独立写者与失败恢复既有测试通过 |
| cancel/retry/delete/决定竞态 | 所有生命周期状态变更共用 per-run 临界区；待生效取消阻止 tick 启动；取消先提交 cancelled 再终止进程；自动返工 await 后重验 live；最终结算在锁内重验 cancellation/terminal | 人工退回与自动返工两个并发取消回归通过；既有审批串行化、删除清理回归通过 |
| 全局并行失控与旧 waiter 被连续新到达插队 | 保留跨 run `maxParallel` 硬上限；中央同步 `_drainGlobalSlots` 用 `_schedulerWaiters` 进程内 FIFO：旧且仍合格者保序、新到达排尾、获授权后仍合格者排尾；名额满时也记录到达；单候选可用满本地 headroom | 全局 cap 回归通过；cap=1 启动顺序 `a1,b1,a2,a3` 通过；新动态到达回归在 `d1/e1/f1` 后持续追加新 run，实际 `a1,d1,e1,f1,a2`、未插队；全量 118/118 |
| CLI 失败仍烧 token 未计费 | 失败/超时 attempt 的 provider usage 计入预算；OpenCode 多步累加；预算暂停可继续覆盖 | 三个 usage/预算回归通过 |
| 条件分支重试遗留 skipped 状态 | 手动重试重开仅因上游失败而跳过的分支，清理旧 skipped 历史/产物 | 重试回归通过 |
| 删除成功但未合并私有工作区和报告错误 | `deleteRun` 强制清理并聚合失败供重试；最终报告表头与列数一致 | 删除/报告回归通过 |
| 原子写不安全回退、会话跨厂商复用 | 只重试可恢复 rename 锁冲突，耗尽则保留旧文件显式失败；session 只在同 provider 恢复，切换清理 | 原子锁与 session 回归通过 |
| 发布版本/索引不一致 | package 与 market index 升到 0.3.1；先提交代码，再带 Git-pinned commit 重建并提交 `index.json`；market 测试按实际版本/当前 HEAD 校验 | `node scripts/build-market-index.mjs`、market 测试（最终见 VALIDATION） |

## 3. 明确未兑现或仅有限兑现

- **公平仅是进程内 FIFO 协作式调度**：旧 waiter 入队且持续合格时，新到达只能排尾，不能靠连续到达反复
  插队；但调度不抢占正在执行的节点。它以名额持续释放且运行最终收尾为前提，不提供优先级、墙钟等待
  时延上界或配额；队列是内存态、重启后不保留，不跨主机。需要强 SLA 或多租户配额时仍应使用外部队列/
  租约系统。
- **无 OS 级强隔离**：本地 clone/快照/Git worktree 防普通工具误写与可复现状态污染，不防恶意同用户脚本
  直接写源路径、读取凭据或利用网络。高对抗场景需独立 OS 账户/容器/受管 runner。
- **无托管平台能力**：未实现跨主机 worker fencing、多租户强隔离、企业 SSO、外部副作用幂等账本、独立
  合并审批或高可用队列；本地 JSON 与进程内锁的崩溃边界不等于分布式事务。
- **真实模型只做了本机小任务验收**：UI 4/4 仍是确定性 mock；本机 `codex-cli 0.179.0` 另通过显式脚本
  完成一次真实写入、一次独立只读 clone 验收，并由脚本在 `waiting_approval` 后自动调用
  `engine.approveGate`（不是真人批准）；两次模型调用均一次成功并上报 usage，归一化 235,856 tokens。
  该证据不覆盖其它模型/长上下文/高并发/成本上限，也不证明真人来源，生产灰度仍需按仓库和任务验证。
- **指标/可观测是本地可查**：有 run/event/metrics/diagnostics 与 UI 展示，但不等价于集中日志、不可
  抵赖审计或团队配额中心。

## 4. 交付与使用建议

1. 在目标 Git 仓库先以小任务、可回滚提交与真实评审关口灰度；保持人工验收开启，不要无人值守全自动。
2. 把 `maxParallel`/超时/预算作为本地资源护栏；进程内 FIFO 不等于多租户配额或延迟 SLA。
   真实 Codex 验收里的 `approveGate` 是自动化 API smoke；生产人工关口必须有实际操作者独立审核。
3. 生产事故保留 run 文件、trace、事件、诊断 JSON 与私有工作区分支；清理失败先修复再重试，不手删证据。
4. 发布后从市场 Git pin 安装并复核页面版本；若未来上游 DSH 变更 workflow/Ralph 兼容，只影响可选
  外部能力，不影响 loopautogo 自带 DAG/审批/持久化主路径。

## 5. 最终验收状态

- 自动化：118 项全部通过（见 VALIDATION；`v04-hardening.test.js` 26 个顶层用例）。
- 真实入口：DSH Desktop 0.3.1 页面诊断、run `run_my3zq62u_fb7451` 成功 4/4、worktree 模式、
  临时 fixture 无污染。
- 真实模型：本机 Codex 0.179.0 的当前 `scripts/real-codex-acceptance.mjs` 退出 0：run
  `run_my586g8l_331412` 的写入、只读验收与 `approval` 节点均为 attempt 1，235,856 tokens，契约产物与
  快进合并均有持久证据；`gate.comment`/`gateHistory` 实读为脚本自动调用 `approveGate`（非真人），
  `gateTitle` 为“引擎关口（脚本自动审批）”，`decidedBy:'user'` 仍只是固定引擎值、不是来源证明
  （详见 VALIDATION）。
- 发布：package/index/version 对齐；索引 Git pin 在最终提交后刷新并由 market 测试校验。
- 结论：本版本可进入“本地可控生产试点”，不满足企业多租户/安全沙箱采购口径；此边界已在 README、
  DESIGN、VALIDATION 与本审计中一致声明。
