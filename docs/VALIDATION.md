# dsh-loopautogo 验证记录（0.3.1）

> 环境：Windows，DeepSeek Harness `0.3.0-rc.5` Desktop，Node.js、git。当前 npm/bundle 包名
> `dsh-loopautogo`，产品、工具与入口名保持 `loopautogo`。以下只记录实际执行、读取或观察到的结果。
> 0.3.0 的历史 UI/真实 Codex 证据见本文件的 Git 历史；0.3.1 的新增验证如下。

## 1. 自动化测试

```powershell
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
```

- **118 / 118 通过**（0 fail / 0 skip / 0 cancel，65,551.77 ms，2026-12-27 最终实测）。运行器计数包含
  `adapters` 的动态子测试；`test/v04-hardening.test.js` 含 **26 个顶层**生产加固用例。
- 生产加固覆盖：真实标记的 Codex 假入口参数只拼一次、OpenCode 多步 usage 累加、失败 CLI 的 usage
  计费与预算门槛、跨 run 的 `maxParallel` 硬上限、进程内 FIFO 轮转及新到达防插队、条件分支重试清理、同一文件的人工/自动返工下游
  reset、人工退回与自动返工的取消竞态、独立写者保留、同名文件并行写冲突保留、共享非 Git 快照的
  干净读取/写入失败关闭、只读 Git 独立 clone 与原仓库 ref 边界、删除成功未合并运行、删除失败可重试、
  报告表头列数、原子写重试耗尽保护、provider session 绑定。
- 复核驱动的新增回归（均在本轮实际通过）：
  - `round-robin scheduling gives a waiting run the next released global slot`（cap=1，A(a1,a2,a3) 先启动、B(b1) 后启动，实际启动顺序 `a1,b1,a2,a3`）；
  - `newly arriving runs queue behind an older waiter and cannot starve it`（cap=1；A/D 已在旧 waiter 队列，B 释放名额时 A 获 `a1`；随后 `d1/e1/f1` 每次完成都追加新 run，实际顺序 `a1,d1,e1,f1,a2`，新 run 均在尾部、不能反复插队）；
  - `manual rewind resets a downstream writer that edited the same file and reruns it cleanly`；
  - `automatic revise rewinds a same-file dependency chain without replaying the stale downstream commit`；
  - `cancel queued during a manual gate rewind leaves the run cancelled and starts no new node`；
  - `cancel requested during automatic rework cannot revive the run or launch the reset node`；
  - `read-only Git clone cannot move the source main ref and reports a metadata-only mutation`；
  - `read-only Git clone rejects same-tree detached or head-ref forged metadata`；
  - 共享快照写入失败关闭与干净快照成功读取两条相互对照。
- 发布索引：`npm run market:index` 生成 `index.json`，版本 0.3.1；发布索引固定到包含本版本改动的提交，
  代码提交后再次生成并提交才可作为市场发布凭据。

## 2. 0.3.1 真实 DSH Desktop UI 入口

- 插件与本地包更新为 0.3.1，重新加载真实 DSH Desktop 页面；侧栏 `loopautogo` 可打开，“本机运行”。
  从 UI 点击“复制诊断信息”得到 JSON 字段：`product=loopautogo`、`version=0.3.1`。这验证运行中的
  插件，而非只验证源码中的版本常量。
- 使用保存的计划 `plan_my3y2xqr_1472b1`（只读复核 0.3.1 运行入口，4 个只读评审节点，mock 执行器，
  `workspaceMode:auto`），在 UI 启动后得到 `run_my3zq62u_fb7451`：
  - UIA/页面实时状态从运行中到 **成功 4/4**，运行总数 6（成功 5、失败 1、取消 0；历史失败不计入本次）。
  - 持久 run：`status=succeeded`，`workspaceInfo.mode=worktree`，`finalized.merged=true`，trace
    `lf-40d351675f6a`，21 个事件；节点 `code_review`、`test_review`、`security_review`、
    `lead_reviewer` 全部 succeeded。
  - 运行前在隔离临时目录初始化干净 Git fixture；运行后临时仓库 `git status` 干净、`main` 保持基线
    `48d2dd3`。这同时验证了 0.3.1 Git 只读独立 clone 在真实 DSH UI 工作流中的成功路径。
- 取证方式为 UI Automation Accessibility 树、真实 UI 控件触发与磁盘 run JSON 对账。当前会话
  `getScreenshot` 返回 `MODEL_DOES_NOT_SUPPORT_IMAGES`，因此未声称做过像素级截图目检。
- 首次启动 UI 曾因旧探针临时工作目录已被清理而返回 `HTTP 400 · 工作目录不存在`；重建临时 fixture 后
  重试成功。该错误是探针夹具问题，不是运行引擎失败；真实运行从创建到成功有事件与落盘证据。

## 3. 真实模型验收（本机 Codex）

- 2026-12-27 本机 `codex-cli 0.179.0` 已可用，执行显式按需的 `node scripts/real-codex-acceptance.mjs`
  （不纳入 `npm test`，不自动启用其它 provider）。脚本新建全新临时 Git 仓库与隔离数据目录，用真实
  `codex` provider 跑写入节点、只读验收节点，并经过引擎 `human_gate` 类型的审批 API 路径；该类型是引擎结构，
  不等于真人参与。无 mock 模型节点、无真实用户仓库。
  审批由脚本轮询到 `waiting_approval` 后自动调用 `engine.approveGate`；脚本没有等待真人输入的路径，
  本次**没有真人输入**。
- 用当前脚本版本取得的最终干净运行结束码 0：`run_my586g8l_331412` / `plan_my586g8j_5666df`，脚本墙钟
  209,718 ms（持久 run 的 endedAt−startedAt 为 209,694 ms）。`builder` 为真实 Codex 在私有 worktree 中
  创建并提交 `CODEX_ACCEPTANCE.md`：`pass`、attempt 1、123,663 ms、usage 71,337 input / 3,153 output
  （其中 57,472 cached、1,011 reasoning）；`reviewer` 为另一真实 Codex 调用，在独立只读 clone 中读取上游
  产物并写 `review.md`：`pass`、attempt 1、85,131 ms、usage 154,301 input / 7,065 output（其中 135,616
  cached、2,781 reasoning）。两次调用合计上报 225,638 input / 10,218 output，归一化 run metrics 总计
  235,856 tokens、estimated=0、reported=2，均进 run，既非估算也未重复计费。
- 脚本自动调用 `engine.approveGate` 通过关口后，`status=succeeded`、`workspaceMode=worktree`、`finalized.merged=true`、集成提交
  `e1952b98b5e080be4ddb90e637b0d10ac3c94501`；`builder`、`reviewer`、`approval` 均 attempt 1，诊断 0 条，
  53 个事件。临时仓库 `git status --porcelain` 为空，HEAD 即上述集成提交；回读
  `HEAD:CODEX_ACCEPTANCE.md` 内容为 `verified by real local Codex`（文件为 Windows CRLF，比较前规范行尾）。
  当前有效契约产物含
  `builder/attempt-1/implementation.md`、`reviewer/attempt-1/review.md`，并生成 `final/FINAL_REPORT.md`。
- 取证：真实 Codex 进程输出、临时数据区持久 run JSON、`git` 回读与脚本结构化摘要一致。该 run 的
  `nodes.approval.gate.comment` 与 `gateHistory[0].comment` 均实读为“真实 Codex 实现及只读验收均已通过；
  脚本自动调用 approveGate（非真人）”，`gateTitle` 为“引擎关口（脚本自动审批）”。
- **审批来源边界**：本次是真实模型 + 脚本自动审批的 API smoke，不是“真人批准/真人闭环”。引擎在
  `approveGate` 路径固定写 `gate.decidedBy:'user'`（以及 gate/history 记录），没有、也不验证真人主体；
  该字符串不能作为真人参与证据；本次 comment 已明确标为非真人，也不应被引用成人工批准记录。流程验证
  证明 `waiting_approval` 能阻止后续节点、审批 API 能推进并快进合并，不证明独立人工验收。带真人来源的
  审批应由实际操作者或后续外部身份系统提供。
- **范围**：以上只证明本机、单用户、单任务、单次 attempt 的 Codex 真实调用与闭环；不证明其它模型、
  长上下文、并行高负载、成本上界或通用输出质量。真实 DSH UI 的 4/4 证据仍是确定性 mock，二者不可混称。

## 4. 生产边界

- `maxParallel` 是全局硬上限，中央同步 drain 维护进程内 `_schedulerWaiters` FIFO：旧且持续合格的 waiter
  保持顺序、新到达和获授权后仍合格者排尾。回归证明 cap=1 时 A 的旧 waiter 可在连续新到达下仍获得
  `a2`、不被插队；以名额持续释放且运行最终收尾为前提，不证明抢占、优先级、墙钟等待上界或跨主机公平，
  队列不跨重启持久化。
- Git 只读节点使用独立一次性本地 clone（独立 refs/对象库/无源 remote），可以检测 clone 内工作树、
  HEAD/提交与 refs 的普通写入；它不是操作系统安全沙箱，恶意脚本仍可能直接访问并改写同用户可写的
  源仓库或凭据。非 Git 快照的清单校验基于路径/类型/大小/mtime，不是内容密码学证明。
- 自动返工仅依据结构化 `feedbackTo` 与有限上限，不代替人工验收；人工退回/自动返工在共享工作区或
  活跃并行节点存在时失败关闭。
- 单机、单用户、本地 JSON 持久化与本地 Git 是当前定位；未实现多租户、跨主机租约/fencing、强安全
  沙箱、外部副作用幂等账本或独立合并审批。不要把本插件当作受管企业执行平面。
