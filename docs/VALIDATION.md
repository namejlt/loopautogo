# loopautogo 验证记录

> 版本基线 0.2.1；环境 Windows、DSH Desktop `0.3.0-rc.5`、Node `v26.15.1`、Codex CLI `0.179.0`。
> 下列结果来自实际命令、工具输出、真实 UI Automation、浏览器 DOM 读值与生成文件；未运行的验证单列。

## 1. 自动化

```powershell
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
```

- 语法/manifest 全部 OK；测试 **81 / 81 通过、0 fail、0 skip、0 cancelled**，约 13.4–15.6 s。
- 覆盖：planner/模板/DAG/门禁/自定义模板 CRUD 与持久化；引擎并行上限、自动重试、退回返工、暂停/恢复/取消/恢复、进程树、产物逃逸/脱敏/Git；四 CLI 输出 reducer 与原生入口；Codex argv 回归；HTTP RPC/认证/权限；模型工具无审批能力；市场元数据/索引；默认 workspace 安全。

## 2. 真实 DSH 管理界面

- 最终 bundle 通过 `plugin_manager` 安装并 `application: applied`；`cordis_inspect` 见 `sidebar.panellist` id `loopautogo` order35 active，`main` key `loopautogo`，`conversation.input.left` id `loopautogo-chat-launch` active。
- 真实窗口实测：左侧栏打开原生管理页；空态、“已保存但未启动的计划”出现并可启动；真实 HTTP 同源 RPC 读写成功；创建弹窗、DAG、节点详情、日志、产物面板正常。
- 人工 gate：真实 UI 退回必须填意见；空评论显示前端错误，正确退回后节点 Attempt 2 重跑、再次 waiting gate；通过后 `3/3` 成功并生成报告。设置页将并发 2→3→2 保存到 `settings.json` 再恢复；模板库与新建入口可见。
- 对话按钮：真实点击“生成编排”把当前对话正文预填到管理页弹窗（2026-12-24 的会话实测 6,237 字符、标题、goal、sessionId；工作目录保持显式填写）。模型 `loopautogo` 工具在真实子 Agent 中可直接调用并列出运行/计划/模板/provider。
- 位图限制：本机 `cua.getScreenshot()` 对 DSH/Chrome 多次返回 `WINDOW_CHANGED`，没有保存 UI 位图，未人工目检像素级对比度/窄屏视觉；功能、控件、状态与读写经 UI Automation 实际观察。

## 3. 真实 Codex CLI：世界地图示例

用户示例：“制作网页，单独一个页面，显示世界地图，直接拉取网络最新数据，要求高质量美观，鼠标可以放大缩小，体验丝滑”。

- 用已安装 loopautogo 的 `loopautogo action="plan_from_conversation"` 发起，`template=quick`、`provider=codex`、`includeApproval=true`、`start=true`；独立 workspace `D:\code\github\loopautogo-worldmap-demo`。
- run `run_my1b3pqa_c335d7`：
  - builder attempt 1：真实 Codex 运行 900,000ms 后被旧默认超时中止（累计 921,453ms）；此前已生成完整源码、测试、截图；
  - 自动重试 attempt 2：**454,973ms 成功，exitCode=0**；
  - reporter attempt 1：**165,190ms 成功**；
  - run 停在真实人工审核卡；真实 DSH UI 点击通过（gateHistory decision=approved）；run **succeeded**，生成 8,869 bytes `FINAL_REPORT.md`，事件 13。
- 真实产物实测（独立于 Codex 自述）：
  - 启动 `node server.mjs`，真实 Chrome 打开 `http://127.0.0.1:4173`；
  - 真实页面“经纬 LIVE · 实时世界图谱”已同步，3/3 实时数据源：Natural Earth 50m **242 个国家和地区**、USGS **246 次地震最大 M 5.4**、Open-Meteo 点击中国返回实况 **2°C 大部晴朗** 等；非静态兜底。
  - 点击放大按钮，比例读数 1.6×→2.7×。项目自身测试覆盖鼠标锚点缩放、拖拽惯性、双指缩放防误触、图层、390×844 响应式；生成项目的 `npm test` 9/9。
  - 生成项目的 `.smoke` 截图使用离线夹具矩形轮廓，仅作交互回归，不作为真实外观证据。
- 该首次运行暴露并推动修复了 3 个真实插件问题（见第 4 节）；旧适配器未把契约文件写进 artifacts，仅收 stdout/stderr 与 final=5 个记录。

## 4. 真实 Codex 暴露的插件修复（0.2.1）

1. **codex exec 非交互审批**：真实 stderr 警告该线程仍请求人工审批，后续 `approval request failed / Rejected` 拒绝命令。修复：Codex argv 加 `--config approval_policy="never"`，保留所选 `-s workspace-write` 等沙箱。
2. **artifactDir 不在可写沙箱**：builder/reporter 无法写外部 attempt 目录，契约产物缺失。修复：Codex `--add-dir <attemptDir>`；Claude Code/DSH 按各自 help 同步授权该额外目录；OpenCode 不变。
3. **默认超时过短**：复杂任务首次 >15min 被900s中断并重跑。默认 `nodeTimeoutSec` 提升到 **1800s**，仍可 10–7200 调整。

回归：`test/adapters.test.js` 新用例检查真实 argv 含 `approval_policy="never"`、artifactDir `--add-dir`、sandbox、workspace 与 stdin `-`；全套 81/81。

## 5. 修复后真实 Codex 复验

- run `run_my1cdybc_d91de3`，真实 `codex`，workspace `D:\code\github\loopautogo-codex-contract-check`，任务创建 `HELLO.md` 并写契约报告。
- builder **attempt 1 成功**，`HELLO.md` 精确为 `hello from real codex`。
- reporter **attempt 1 成功**；真实 DSH UI 填写验收意见并通过，run `succeeded`，生成 4,056 bytes `FINAL_REPORT.md`。
- 真实收集 `builder/attempt-1/implementation.md`（1,199 B）、`reporter/attempt-1/delivery.md`（1,359 B）及 stdout/stderr、final report 共 7 个文件。
- builder/reporter stderr 中 approval 类错误 **0**；仅余 Codex 自身可选 MCP/WebSocket 回退噪声。
- 当前 DSH 从 GitHub 固定提交安装 `loopautogo@0.2.1`，`application: applied`。

## 6. 未验证范围

- Claude Code、OpenCode、DSH headless 的真实模型生成未执行；它们做了版本/帮助探测、原生入口解析、协议 reducer、假入口/脚本测试；DSH 为插件宿主，Claude/OpenCode 的流式握手、权限交互与认证/额度状态需按项目自行验证。
- Codex 真实世界地图验收的首次 run 使用修复前0.2.0与旧默认900s，因此其尝试未收集契约文件；0.2.1 的契约收集由独立真实 Codex 小任务复验。
- 外部 CLI 自带的可选 MCP 配置可能产生 stderr 噪声；安全扫描对契约文件内容不做改写/脱敏。
- 位图截图限制见第2节；本文件以真实可观察结果为准，不把静态检查或 mock 当作真实模型验收。
