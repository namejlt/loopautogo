# 真实 Codex CLI 验收记录（2026-12-24）

环境：Windows，loopautogo `0.2.0`（远端固定提交安装），Codex CLI `0.179.0`，
`provider="codex"`，`template="quick"`，真实模型/命令执行（非 mock）。

## 1. 世界地图任务（首次真实验收）

用户原始需求：制作一个单页世界地图，直接拉取网络最新数据，高质量美观，鼠标可放大缩小、体验丝滑。

- run：`run_my1b3pqa_c335d7`，workspace：`D:\code\github\loopautogo-worldmap-demo`。
- 真实 Codex builder attempt 1 运行 900,000ms 后被节点超时中止（累计 921,453ms）；期间已经生成完整项目
  `index.html`、`styles.css`、`src/app.js`、`src/map-core.js`、`server.mjs`、单元/浏览器测试及 smoke 截图。
- 自动重试 attempt 2 复用同一 workspace 历史文件，**454,973ms 后成功，exitCode=0**。自动重试、历史、
  失败诊断与继续调度在真实负载下工作。随后 reporter attempt 1 运行 **165,190ms 成功**；run 停在
  `waiting_approval`，UI 显示人工验收卡。操作者在真实 DSH UI 点击通过；`gateHistory` 记录
  `approved`，run `succeeded`，生成 8,869 bytes 的 `FINAL_REPORT.md`。
- 运行结束：真实 `artifacts=5`（builder/reporter stdout/stderr + final；本轮旧适配器未收集到契约文件，
  见问题 2）。`run.finalReport=FINAL_REPORT.md`，事件 13 条。

### 真实产物检查

我在 Codex 触发链之外启动 `node server.mjs`，用独立真实 Chrome 打开 `http://127.0.0.1:4173`：

- 页面标题/品牌：**经纬 LIVE · 实时世界图谱**，视觉布局/地图 Canvas/控件实际渲染。
- 页面状态显示已同步 `17:04:21`，实时源 **3/3 接入**：
  - Natural Earth 50m：**242 个国家和地区**，请求自 raw.githubusercontent.com；
  - USGS：近 24 小时 **246 次**地震记录，最大 **M 5.4**；
  - Open-Meteo：点击中国后实际显示天气（当地 17:00，2°C，大部晴朗，体感 -3°C、湿度 56%、风速 10.7 km/h、
    更新 17:04:32）。DOM 中出现 Natural Earth 边界统计、国家详情等真实数据而非占位。
- 点击真实“放大”按钮，缩放读数从 **1.6× → 2.7×**。项目自带浏览器测试（canned network fixture）覆盖
  鼠标滚轮锚点缩放、拖拽惯性、双击、图层、移动端 390×844、触屏双指防误触，均通过；真实 Chrome
  页面无加载错误。
- 代码/文档质量：零运行时依赖单页，Canvas 2D + Web Mercator、高 DPI、跨日期变更线、平滑动画、
  响应式、键盘/ARIA、失败显式报错/重试；`npm test` 9/9。UI 实际截图由浏览器自动化生成，
  位图截图在本轮 CUA provider 下 `WINDOW_CHANGED`，但 Accessibility DOM 的实时数据、状态和缩放结果
  已独立复核，不仅依赖模型自述。
- 说明：项目 `.smoke/*.png` 是 Codex 自带离线夹具截图（矩形示意轮廓），不能当作真实地图外观截图；
  公网实时 DOM 证据才用于本报告。生成的应用保留在 `D:\code\github\loopautogo-worldmap-demo`。

## 2. 真实执行暴露并修复的插件问题

### BUG-CODEX-01（重要）非交互 Codex 未禁用审批询问

真实 stderr：
`WARNING: This thread is configured to ask a human for approval... codex exec runs non-interactively and immediately rejects approval requests...`
后续工具操作出现 `approval request failed / Rejected("approval request failed")`，使测试/构建/额外目录写入失败。

- **修复**：`src/adapters/index.js` 的 Codex argv 加 `--config approval_policy="never"`。仍保留用户设置的
  `-s workspace-write/read-only/...`，没有绕过沙箱。

### BUG-CODEX-02（重要）Codex 无法写外部 attempt 产物目录

builder/reporter 报告无法写入
`$DSH_HOME\loopautogo\artifacts\<run>\<node>\attempt-N\implementation.md|delivery.md`；旧代码仅在提示词
告知外部路径，但 Codex `workspace-write` 只允许项目 workspace，契约产物缺失并静默只用 stdout。

- **修复**：Codex argv 加 `--add-dir <artifactDir>`，仅授权本次尝试的产物目录为额外可写根。
  Claude Code 与 DSH 同样通过 help 已确认的 `--add-dir` 授权同一目录；OpenCode 无该参数，保持原行为。

### BUG-CODEX-03（体验/成本）默认 900s 节点超时不足以覆盖真实复杂编码

真实高质量世界地图首次 comprehensive pass >15min，恰好在已完成主体代码和截图后被超时中止；重试又消耗
约 7.5min。生产修改：默认 `nodeTimeoutSec` 900→**1800s**（30min），仍在设置/计划/节点支持 10–7200s
覆盖；Bugfix 文档同步。

### 回归测试

- 新增 `test/adapters.test.js` 用例：假原生 Codex 入口写出真实 argv，断言 `exec`、`workspace-write`、
  `--config approval_policy="never"`、`--add-dir artifactDir`、`--skip-git-repo-check`、`-C workspace`、stdin `-`。
- 全套 lead 独立复跑：**81 / 81 通过**，约 15.6s，退出码 0。

## 3. 修复后的真实 Codex 小任务复验（`0.2.1` 本地 link）

- run：`run_my1cdybc_d91de3`，workspace `D:\code\github\loopautogo-codex-contract-check`，provider `codex`。
- 任务：真实创建 `HELLO.md` 并写契约报告。
- builder **第一次尝试即成功**（未触发超时重试），`HELLO.md` 为精确的 `hello from real codex`。
- **真实收集到必需契约产物** `builder/attempt-1/implementation.md`（1,199 bytes）以及
  `reporter/attempt-1/delivery.md`（1,359 bytes）；stdout `collection` 事件记录 `已收集产物：实现报告`。
- builder stderr 已无“ask a human for approval / approval request failed”警告；仅余 Codex 自身 WebSocket
  回退、未认证可选 MCP 服务启动噪声（与插件无关）。
- reporter 也在 **attempt 1 成功**，写了 `delivery.md`。run 随后在真实 DSH UI 停在人工验收，
  lead 填写验收意见并通过；`gateHistory` 记录该意见，run `succeeded`，自动生成 4,056 bytes
  `FINAL_REPORT.md`。最终有效 artifacts：`implementation.md`、`delivery.md`、builder/reporter
  stdout/stderr 共 6 个，加 final report 共 7 个文件；两节点 stderr 中 approval 类错误计数均为 **0**。
  这证明真实 Codex 调用/结构化终态解析/契约收集/人工审核修复生效，而非仅 argv 单元测试。

## 4. 最终状态

- 版本升级至 `0.2.1`：修复提交 `af0cfc7`，市场索引提交 `3cf3432`；远端 `main`=`3cf3432`，
  DSH 已从 GitHub 固定提交 `af0cfc751429a038424089e9c530aa77a6572230` 重装 `loopautogo@0.2.1`，
  `application: applied`。完整测试 81/81（约13.4s），发布流程同 [PUBLISHING.md](PUBLISHING.md)。
- 真实世界地图 run 已成功并生成最终报告；产物项目保留供本地 `node server.mjs` 打开。
- 调试服务器和验证期间的临时进程由 lead 停止；模型生成的 worldmap-demo 与 contract-check 在插件
  仓库之外，不会随插件 commit 混入。
