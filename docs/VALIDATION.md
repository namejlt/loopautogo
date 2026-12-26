# dsh-loopautogo 验证记录（0.3.0）

> 环境：Windows，DeepSeek Harness `0.3.0-rc.5` Desktop，Node.js、git、Chrome、Codex CLI `0.179.0`。
> 当前 npm/bundle 包名 `dsh-loopautogo`；产品/工具/入口名 `loopautogo`。以下只记实际执行或实际观察到的内容。

## 1. 自动化测试

```powershell
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
```

- 语法/manifest：`client.js`、`index.js`、`src/**`、`scripts/**`、`src/adapters/**`、locale/package/index 全部 OK。
- **92 / 92 通过**（0 fail / 0 skip / 0 cancel），用时约 24–28 s。旧 81 项回归全部通过；发布前测试 `published repository index pins current version` 需按两步发布在代码提交后刷新 `index.json`，刷新后为 92/92。
- 新增 `test/v03-continuity.test.js` 7 项：0.3 设置默认/校验；结构化结果解析；**真实标记 Codex 假入口**自动 `revise` 返工一次、恢复同一 session（断言 resume 参数）、findings 进入上游 prompt、人工 gate 检查清单后端/前端证据；条件路由 + default + skipped + `none_failed_min_one_success` 汇合；Token 预算自动暂停与 resume override + metrics/diagnostics；mock 流式 liveLog/lastActivity/verdict/usage；自定义模板参数单次替换、必填校验、version 递增、冻结快照。
- 新增 `test/v03-workspace.test.js` 3 项：真实临时 Git 仓库 + 两个并行写脚本节点，各自 worktree 分支、自有文件归属 checkpoint（changedFiles/insertions/deletions）、串行合并、审核前原目录不动、批准后 ff 原分支、删除清理 worktree/branch；同一 tracked 文件并行改写产生 `MERGE_CONFLICT`、失败分支/冲突 checkpoint/诊断保留、原文件不变；非 Git 回退 shared 并记录理由。
- 新增 `test/v03-rpc.test.js` 1 项：真实 HTTP RPC 的 `state.metrics`、新设置、模板 params/version、缺失变量 `TEMPLATE_VARIABLE_REQUIRED`、实例化 variables、`approveGate checkedItems` 缺失返回 `CHECKLIST_INCOMPLETE`、正确勾选后持久化 gateHistory、`getMetrics`、`diagnostics({runId})`/全局诊断不含 prompt、工具 diagnostics/templates/save_template params 且没有审批 action。
- 原回归：planner、engine 并发/重试/暂停取消/恢复/Git 脱敏、adapters 解析/原生入口/argv、bridge 来源防护/工具权限、market 元数据。测试使用独立临时目录并 dispose；无残留测试进程。

## 2. 真实 DSH Desktop UI（0.3.0 本地包重装后）

- `plugin_manager install_bundle` 本地目录结果：`bundle: "dsh-loopautogo"`, `version: "0.3.0"`, `application: "applied"`；profile 依赖 `dsh-loopautogo 0.3.0`；页面模块 id `dsh-loopautogo`、slot 入口仍 `loopautogo`。
- CUA Accessibility + UI Automation 实际打开页面：
  - 左侧栏 button `loopautogo` 可用；主页面 Tabs 编排台/运行记录/设置正常渲染。
  - 运行指标区真实渲染：运行总数、成功/失败/取消、成功率、平均耗时、Token 总量（含输入/输出）、自动返工、自动重试、人工退回、预算暂停。真实 pending mock run `run_my3vik7v_a0865a` 后显示 `Token 总量894 输入714 输出180`、成功率基于 3 成功 1 失败，页面无异常。
  - 设置页显示新控件：工作区隔离模式（自动 Git worktree/共享）、空闲超时（300s）、自动返工上限（1）、单次运行 Token 上限（0/≥1000）、原执行器/并发/超时/权限等；README 说明默认 1800，旧 profile 中用户已保存的 900 被保留而非静默覆盖。
  - **研发流程模板库** 真实渲染；点击新建自定义模板后出现模板 ID、名称、描述、**版本 v1 · 模板参数（JSON 数组）**、工作流 JSON、保存/取消；说明 0.3 UI version/params 编辑入口可交互。
  - 通过模型工具真实创建 mock 自定义工作流到已初始化 Git 的 `D:\code\github\loopautogo-v03-demo`：run `run_my3vik7v_a0865a` 自动以 worktree 模式运行，builder 成功，verdict=`pass`，checkpoint commit=baseline（mock 不写文件），tokens=894，停在 `waiting_approval`。
  - 真实管理页运行详情显示 **Git worktree 隔离**、集成分支、工作区路径、`1 个检查点`、Token 合计 894、人工验收卡与 **人工审核检查清单** 的 requireChecklist 复选组。
  - **真实 UI 完成点击级审批**：先点“通过并继续”，页面提示“请逐项确认检查清单。”并保持待审；逐个勾选 3 个 checkbox 后显示“已确认 3 / 3 项”；再次点击通过，run `run_my3vik7v_a0865a` 从 waiting_approval → **succeeded**（2/2），页面出现 toast、FINAL_REPORT.md 与预览/下载按钮，`workspaceInfo.finalized.merged=true`。磁盘 gateHistory 含 decision=approved 与 checkedItems 三项，最终报告 2,912 bytes 含“工作区隔离：Git worktree”、Token 894 与已确认清单三项。人工关口未被自动跳过。
  - `cordis_inspect` Slots 确认 `conversation.session.header.utilities` occupant `loopautogo-pending-review order 25 active:true`；有 pending gate 时渲染 **待审核** 提醒，点击 `ctx.layout.selectPanel('loopautogo')`。`conversation.input.left` 的 `loopautogo-chat-launch` 继续可用。

### 位图限制

- 本会话 CUA `getScreenshot` 报模型/图片捕获限制（`MODEL_DOES_NOT_SUPPORT_IMAGES` / 先前 `WINDOW_CHANGED`），**未获得/提交真实 UI 位图截图**。README 的图片是原创**功能示意图 SVG**（明确标注非界面截图），不是伪造截图：`docs/assets/usage-flow.svg` 与 `docs/assets/worktree-flow.svg`，均通过 XML 解析并随包交付。
- 实际 UI 证据为 Accessibility 树、RPC/工具真实调用及磁盘 run JSON 对账，未人工目检像素级色彩/窄屏。

## 3. 真实 Codex CLI 结果与当前外部阻塞

- **0.2.1 历史真实成功证据仍有效**：真实 Codex `0.179.0` 经 `loopautogo` 完成“实时世界地图”项目；builder attempt 1 因旧 900s 超时，attempt 2 454,973ms 成功，reporter 165,190ms；真实页面由 Chrome 打开 http://127.0.0.1:4173，观察到 Natural Earth 242 国家/地区、USGS 近24h 246 次最大 M5.4、Open-Meteo 实况与 1.6×→2.7× 缩放；真实 DSH UI 人工通过；修复后第二轮真实 Codex `run_my1cdybc_d91de3` builder/reporter 均 attempt 1 成功，`implementation.md`/`delivery.md` 契约产物落盘且 approval 类 stderr 0。这证明 Codex 适配、workspace-write/never/--add-dir 修复。
- **0.3 新任务真实 Codex 尝试**：run `run_my3uuc47_458a1f` 用 `plan_from_workflow` 启动，workspaceInfo 实际创建 `mode:"worktree"`，分支与 base commit 正确；但 Codex CLI 首次调用即退出码 1，模型 API 返回
  `503 Service Unavailable: CC Switch local proxy failed ... no usable account for realm 'cn'`。
  这是本机第三方 CC Switch 上游账号全部停用/冷却/额度耗尽，查询与 0.3 新代码无关；run 如实 failed 并保留 stderr/diagnostics，无假成功。未请求绕过认证或外部配额。
- 因而 **0.3 新新增的 CLI `exec resume` 仅在可控假入口与协议测试中验证**；0.2.1 的真实 Codex 调用未带 0.3 resume。OpenCode/Claude/DSH 的 0.3 新 resume 参数按本机 help 核对但未真实续会话补验。

## 4. 局限与后续

- 不声称已实现全量市面平台能力：本轮落地 P0 与 P1 的核心可测子集（worktree、检查点、流/心跳/空闲超时、resume、结构化评审返工、条件路由、参数化版本模板、强制证据清单、预算/指标/诊断、DSH 头部提醒）；未实现 DSH 内部原生 subagent executor、模型选择器集成、@搜索、知识库、远程 runner/多用户/团队 quota、可视化模板画布/回滚历史。详见 DESIGN 的未执行列表。
- 真实 CLI 持久化/昂贵模型任务建议在配额可用后补验。
- 源码包/市场索引已对齐并固定到 `dsh-loopautogo@0.3.0` 发布提交；远端固定提交重装 `application: applied`。
