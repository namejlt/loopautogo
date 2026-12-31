# dsh-loopautogo 验证记录（0.4.0）

> 环境：Windows，DeepSeek Harness `0.4.0-rc.2` Desktop（0.4.0 验收宿主），Node.js 22+、git；
> 0.3.1 历史记录使用 DeepSeek Harness `0.3.0-rc.5` Desktop。npm/bundle 包名 `dsh-loopautogo`，
> 产品、工具与入口名保持 `loopautogo`。以下只记录实际执行、读取或观察到的结果；0.4.0 的第 1–5 节与
> 0.3.1 的第 6–9 节历史证据分开，历史结果不能当作 0.4.0 在旧宿主上的重新验证。

## 1. 自动化命令与证据口径

```powershell
npm run check                                                    # node scripts/check-syntax.mjs
node --test --test-reporter=dot --test-concurrency=2 test/*.test.js
npm test                                                         # 同上，reporter=spec
# 本轮按文件定向运行：
node --test test/delivery.test.js         # 33 / 33，fake runner
node --test test/backend-integration.test.js   # 7 / 7
node --test test/v04-hardening.test.js    # 26 / 26
node --test test/preflight.test.js test/audit.test.js test/extensions.test.js test/dsh-projection.test.js test/adapters-capabilities.test.js
```

- `npm run check` 语法检查全绿，包含 `client.js`。
- lead 最终实跑 `npm test`（package script 已设 `--test-concurrency=2`，`reporter=spec`）：总 **188**、
  **188 pass / 0 fail / 0 skip**（约 98.6 s）。代码冻结前的 185 项通过（dot、concurrency=2，仅索引版本项待
  重建）是同一期间的早期记录；之后 lead 补充了 RPC model/effort/能力投影与 `getNodeLog` 的测试/实现，
  代码提交为 `af6433a596d3dfd43fa72b9f1fc258a861442b7a`，再执行 `npm run market:index` 生成索引并复测，
  最终为 188 项全部通过。
- 旧回归按文件通过（包括 `test/v04-hardening.test.js` 26/26）；`test/delivery.test.js` 为 33/33，
  `test/backend-integration.test.js` 为 7/7。交付测试全部用 fake runner/假 git/假 gh 输出，不代表真实
  GitHub 或真实 `gh` 写操作。文档更新阶段（docs-writer）没有重新跑全量长测，上述最终数字来自 lead 实跑。
- 索引闭环：代码提交 `af6433a596d3dfd43fa72b9f1fc258a861442b7a` 后，`npm run market:index` 已生成
  `index.json`（version `0.4.0`、commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines
  `^0.3.0-rc.5 || ^0.4.0-rc.2`），`market-publish` 3/3；`index.json` 与发布验收记录作为第二笔提交
  `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 已推送至 `origin/main`（`5a2bd46..f7cd9d1`）。annotated tag
  `v0.4.0` 指向该提交并已推送；[GitHub Release v0.4.0](https://github.com/namejlt/loopautogo/releases/tag/v0.4.0)
  已创建（id `505586113`），其 release notes 为中英文混合摘要，写明 188/188、真实 DSH 0.4 mock 验收与未做
  真实模型/GitHub 写入/npm 发布的边界。`npm publish` 仍未执行（`npm whoami` 为 `ENEEDAUTH`）。本机 `gh`
  CLI 未安装，Release 由维护者通过可用渠道创建，不是通过本机 `gh release create` 执行。

## 2. 发布验收记录（lead 实跑，最终闭环）

- 自动化最终结果：`npm run check` 全绿（含 `client.js`）；`npm test`（spec、`--test-concurrency=2`）总
  **188**、**188 pass / 0 fail / 0 skip**（约 98.6 s）。代码提交后 `npm run market:index` 生成索引，
  `test/market-publish.test.js` 3/3 通过。
- 发布闭环：代码提交为 `af6433a596d3dfd43fa72b9f1fc258a861442b7a`；`npm run market:index` 生成的
  `index.json` 为 version `0.4.0`、commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines
  `^0.3.0-rc.5 || ^0.4.0-rc.2`。`npm pack --dry-run` 成功：`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed /
  1.0 MB unpacked / 47 files。第二笔提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3`（索引与发布验收文档
  刷新）已 push 到 `origin/main`（`5a2bd46..f7cd9d1`）；annotated tag `v0.4.0` 已创建并 push，tag commit 为
  `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3`；GitHub Release 已创建（id `505586113`，
  <https://github.com/namejlt/loopautogo/releases/tag/v0.4.0>）。Release notes 写明 188/188、真实 DSH 0.4
  mock 验收及未做真实模型/GitHub 写入/npm 发布的边界。`npm whoami` 仍为 `ENEEDAUTH`，`npm publish` 未执行。
- 新模块与旧回归定向结果见第 3 节：`backend-integration` 7/7、`delivery` 33/33（fake runner）、
  `v04-hardening` 26/26，其余新模块测试与旧测试文件均按文件通过。
- 真实 DSH 追加证据：重启隔离 host 后 `state` 仍为 `runs=1`、`plans=2`、`preset=1`，且 run 为 `succeeded`，
  说明状态跨重启持久化；在真实 UI 点击“加载节点日志”显示 `architect` 的 **940 字节**脱敏输出（新增
  bridge/engine `getNodeLog`，由 `backend-integration` 7/7 覆盖；见第 4 节第 6 步）。

## 3. 分层覆盖（新增模块 + 旧回归）

| 范围 | 测试文件与实际用例（本轮核对 test 源） | 证据口径 |
| --- | --- | --- |
| 只读预检 `src/preflight.js` | `test/preflight.test.js` 8 项：干净 Git 仓库只读通过并报告分支/HEAD/provider/预算；脏工作树、Git 锁文件与合并标记为不阻断警告且不删除锁；工作目录缺失/非目录阻断并跳过 Git 检查；非 Git 目录仅警告；provider 禁用/缺失/未知阻断，无法探测时报告 unknown；预算/超时校验；`buildFailureSummary` 固定分类、保留 rawError 与 artifact id、不生成命令；预检不 spawn provider CLI（用 `locateAll` 而非 `--version` 探测）。 | 定向运行通过（按文件） |
| 重跑/预设/历史集成 `src/engine.js` + `src/presets.js` + `src/history.js` | `test/backend-integration.test.js` 7/7：节点重跑保留其他节点与旧证据、重置下游 gate、要求副作用确认；预设冻结、默认草稿、复制不带状态、删除源不影响预设；历史 keyset 分页、归档保留状态与收件箱、清理只删候选并记录审计身份；显式不支持模型能力时拒绝、DSH 全局模型兼容加载、执行优先级冻结；RPC 审批保留 host actor/source、忽略 body 伪造、旧通道 `unverified-local`；RPC 透传每计划模型/Effort 并给界面安全能力投影；节点日志 RPC 只读本次已脱敏输出，缺失节点明确报错。 | 7/7 通过 |
| 模型/Effort 能力 `src/adapters/index.js` | `test/adapters-capabilities.test.js` 7 项：内置 provider 只声明已确认且接线的能力；`--effort` 只给 claude-code、绝不给未声明适配器；`planExecution` 拒绝显式未声明能力但对设置默认如实降级；`runAgentProvider` 返回 requested/applied/degradation 且 CLI 自报 model 可覆盖 applied.model；mock 回显 freeform model/effort、dsh 无二进制即拒绝显式 model；注册受信任进程内 provider 并拒绝保留/重复/非法声明；能力函数返回非法形状时拒绝。 | 定向运行通过（按文件） |
| 审计 `src/audit.js` | `test/audit.test.js` 5 项：按日追加 `audit/YYYY-MM-DD.jsonl` 并建目录；审计独立于 run 数据（删除 run 不影响、篡改可检测）；跨日文件延续哈希链并能发现缺失日；凭据脱敏、大正文省略、details 有界；条目校验、并发追加串行化与写入后自检。 | 定向运行通过（按文件） |
| 扩展 `src/extensions.js` | `test/extensions.test.js` 5 项：注册 `provider/notifier/artifactCollector` 且列表不泄露实现；unregister/get 与重复注册语义；拒绝保留/重复/非法 ID 与一切代码加载形式；`notifyAll` 隔离同步异常与异步 rejection；`collectAll` 隔离失败并保留各 collector 结果。 | 定向运行通过（按文件） |
| DSH 投影 `src/dsh-projection.js` | `test/dsh-projection.test.js` 5 项：返回冻结只读 DTO（id、status、进度、节点摘要、相对产物链接）；不泄露 prompt、对话上下文、goal、事件、工作区路径或原始节点错误；不修改输入（含深度冻结 run）；丢弃不安全/畸形产物并限制产物列表；退化 run、未知节点状态、可选 failureSummary 均处理。 | 定向运行通过（按文件） |
| 交付 `src/delivery.js` | `test/delivery.test.js` 33/33（fake runner）：默认 local 不调用命令且不改 run；GitHub remote 解析/拒绝；运行 ID 敌意输入下分支名与标记稳定安全；错误脱敏；检查状态分类；只 push 集成分支并创建带标记的草稿 PR；敌意标题只作单个 argv 且不触发 merge/shell；重复交付核对记录、不重复推送/建 PR/改标记；复用无标记旧 PR 走 `gh pr edit`；崩溃无记录时同 SHA 远端分支复用；已知集成提交/较旧记录可无 force 快进；同名外来分支与 hijack 分支拒绝覆盖；push 失败结构化脱敏、不改成功 run、不调 gh；缺 remote/git/gh、未认证、超时、输出超限的结构化失败或降级；refresh 读 PR/检查/字段降级/硬失败仅降级交付记录；createIssue 按标记复用/创建/失败降级；非法 run 状态不调命令；无分支引用时从集成路径解析 HEAD；缺集成分支/路径不调 gh/push；`createDraftPr:false` 只 push 不调 gh；默认 execFile 无 shell 并暴露纯函数。 | 33/33 通过 |
| 旧回归 | `test/v04-hardening.test.js` 26/26 及 0.3.1 其它测试文件按文件通过；覆盖内容见历史第 6 节与 `docs/PRODUCTION_AUDIT.md`。 | 按文件通过；最终合计见第 2 节 |
| 页面 `client.js` | `npm run check` 语法含 `client.js`；真实 DSH 0.4.0-rc.2 页面验收见第 4 节。 | 语法 + 真实页面观察 |

## 4. 真实 DSH 0.4.0-rc.2 验收（隔离 profile）

环境：Windows、DeepSeek Harness Desktop `0.4.0-rc.2`、Node.js、git；`DSH_HOME` 位于仓库 `.tmp` 下的隔离
profile，以 linked plugin 方式安装 `dsh-loopautogo 0.4.0`；`gh` 本机未安装。页面/RPC 操作由验收者自动化
驱动，**不是真人参与证据**；全程只用 mock 执行器。按实际顺序：

1. **加载**：启动隔离 profile 的 DSH 桌面端并打开 loopautogo 页面。观察到插件加载成功，侧栏入口与管理
   面板渲染正常。
2. **能力与创建**：RPC `state` 返回的 providers 含安全 `capabilities`。在页面用 mock 创建标准 6 节点计划
   （模型输入 `mock-ui-model`、Effort 输入 `high`）并立即启动。观察到 `getPlan`/`getRun` 冻结
   `execution {model:'mock-ui-model', effort:'high'}`；`architect` 节点 requested/applied 一致，无降级，
   状态 `succeeded`。
3. **人工关口与通过**：标准流程到 5/6 节点时停在人工验收；页面逐项展示检查清单与证据。通过“通过并继续”
   后观察到 run `succeeded` 6/6、生成 `FINAL_REPORT.md`、11 个 active 产物；在待审时 RPC `approvalInbox`
   返回 `total 1`，条目含 `waitingMs`、`risk`、`checklist`。
4. **预设**：在页面保存预设，`listPresets` 返回的执行配置含 `model/effort`；点击“使用预设”后仅生成新草稿
   计划（state 中 plans 为 2、runs 仍为 1），**没有自动启动**。
5. **节点重跑预览**：打开“重跑此节点”，成功调用 `previewNodeRerun`；页面显示下游闭包
   `[architect, builder, tester, reviewer, reporter, approval]` 与副作用确认，**未点击最终确认**，因此本轮
   没有实际重跑执行。
6. **重启持久化与节点日志**：重启隔离 host 后 `state` 为 `runs=1`、`plans=2`、`preset=1`，run 仍
   `succeeded`（预设/草稿没有变成运行）；在真实 UI 点击“加载节点日志”，显示 `architect` 的 940 字节脱敏
   输出，验证 `getNodeLog` 的页面入口与脱敏读取。

**本轮未验证/不能外推**：

- 只用了 mock，未调用任何真实模型；`mock-ui-model`/`high` 的 requested/applied 一致只证明配置冻结与
  mock 回显，不证明真实 CLI 的模型/Effort 生效或输出质量。真实 provider 的 `capabilities` 仅由单元测试与
  代码路径验证。
- 未做浏览器通知授权、声音或离页送达；页面存活期通知逻辑仅有代码/页面结构证据，没有后台推送能力。
- 未对真实 GitHub 远端执行 push、PR、Issue 或 `gh` 写操作（本机无 `gh`）；`GitHubDelivery` 仅 fake runner
  的 33 项测试，不能外推为真实 GitHub 认证、分支保护、权限或网络行为已验证。
- 节点重跑只验证了预览与展示，未验证真实确认后的重置/保留行为在 DSH 0.4 页面上的端到端结果（该行为由
  后端集成测试覆盖）；清理的确认删除未在本轮真实 DSH profile 的用户数据上执行。
- 0.4.0 插件在 0.3.1 宿主上的真实加载未在本轮重测；`engines.dsh` 的声明与历史 0.3.1 证据不能替代
  在旧宿主上的新版本重新验收（见 [COMPATIBILITY.md](COMPATIBILITY.md)）。
- 扩展注册与 DSH 投影仅模块测试，当前未接入 RPC、工具、页面或 `ctx.jobs`；`notifications.sound` 与
  `delivery.watchChecks` 仅保存为设置，页面/后端未消费为声音或自动轮询。
- 验收为单机、单 profile、单次流程；不代表长稳、并发高负载、成本上界、跨平台 UI 或无网络环境表现。

## 5. 结论口径

0.4.0 可声明的证据是：`npm run check` 全绿；`npm test` 188 项全部通过（188 pass / 0 fail / 0 skip，约
98.6 s）；`market-publish` 3/3；`npm run market:index` 生成 version 0.4.0、固定代码提交
`af6433a596d3dfd43fa72b9f1fc258a861442b7a` 的 `index.json`；`npm pack --dry-run` 成功（47 files）；以及
上述模块级/集成级自动化、真实 DSH 0.4.0-rc.2 隔离 profile 中 mock 页面流程、重启持久化与节点日志显示的
成功。发布闭环也已确认：第二笔提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 已 push 到 `origin/main`，
annotated tag `v0.4.0` 指向该提交并已 push，GitHub Release 已创建（id `505586113`，
<https://github.com/namejlt/loopautogo/releases/tag/v0.4.0>）。不能声明：真实模型验证、真实 GitHub 写验收、
浏览器通知授权/离页送达、0.3.1 宿主上的 0.4.0 回归、npm 已发布（`npm whoami` 为 `ENEEDAUTH`，`npm publish`
未执行）；Release 与 tag 只证明发布产物已创建，不替代真实模型/GitHub 写入验收，npm 发布仍需认证后另行完成。

## 6. 历史：0.3.1 自动化测试（2026-12-27，宿主 DSH 0.3.0-rc.5）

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

## 7. 历史：0.3.1 真实 DSH Desktop UI 入口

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

## 8. 历史：真实模型验收（本机 Codex，2026-12-27）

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

## 9. 生产边界（含 0.4.0 增量）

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
- 0.4.0 的交付幂等只覆盖按运行标记复用的草稿 PR/Issue、`knownCommits` 与同名外来分支拒绝覆盖；不是跨主机
  锁、通用外部副作用账本，也不保证 GitHub 服务端在 push 与建 PR 间无并发变化，不替代仓库保护/组织策略。
- 重跑不撤销外部副作用、不回滚源分支或用户提交；旧审批不会继承给新 attempt。审计是本地可重写哈希链，
  不是不可抵赖外部存证。扩展与 DSH 投影未接入运行时，不能宣称为已上线的第三方扩展系统或原生 DSH Job。
- 浏览器通知仅页面存活且已授权、轮询发现新待审关口时生效；无 Service Worker/后台推送/离页送达承诺。
