# dsh-loopautogo 验证记录（0.3.1）

> 环境：Windows，DeepSeek Harness `0.3.0-rc.5` Desktop，Node.js、git。当前 npm/bundle 包名
> `dsh-loopautogo`，产品、工具与入口名保持 `loopautogo`。以下只记录实际执行、读取或观察到的结果。
> 0.3.0 的历史 UI/真实 Codex 证据见本文件的 Git 历史；0.3.1 的新增验证如下。

## 1. 自动化测试

```powershell
node scripts/check-syntax.mjs
node --test --test-reporter=spec test/*.test.js
```

- **116 / 116 通过**（0 fail / 0 skip / 0 cancel，约 106 秒，105920.65 ms，2026-12-26 实测）。运行器计数包含
  `adapters` 的动态子测试；`test/v04-hardening.test.js` 含 **24 个顶层**生产加固用例。
- 生产加固覆盖：真实标记的 Codex 假入口参数只拼一次、OpenCode 多步 usage 累加、失败 CLI 的 usage
  计费与预算门槛、跨 run 的 `maxParallel` 硬上限、条件分支重试清理、同一文件的人工/自动返工下游
  reset、人工退回与自动返工的取消竞态、独立写者保留、同名文件并行写冲突保留、共享非 Git 快照的
  干净读取/写入失败关闭、只读 Git 独立 clone 与原仓库 ref 边界、删除成功未合并运行、删除失败可重试、
  报告表头列数、原子写重试耗尽保护、provider session 绑定。
- 复核驱动的新增回归（均在本轮实际通过）：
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

## 3. 真实模型与外部限制

- 0.3.1 的真实 DSH UI 证据使用确定性 mock 执行器，验证的是 UI/插件入口、运行状态、只读副本与交付
  状态链路，不代表真实模型输出质量。
- 本机 Codex CLI 的新任务仍受第三方 CC Switch 上游无可用账号（`503 Service Unavailable`）阻塞；
  0.2.1 留下的真实 Codex 成功记录不证明 0.3.1 新 resume 参数已由真实模型调用。真实 CLI 的昂贵/持久
  任务应在配额可用后补验；0.3.1 的 Codex/OpenCode 参数与 usage 行为由受控假入口和协议测试覆盖。

## 4. 生产边界

- `maxParallel` 是全局硬上限，不提供跨 run 的 round-robin 公平或饥饿上界；长 run 的 ready 节点可以
  先占满刚释放的名额。自动化测试只证明硬上限与并发结果，不证明公平性。
- Git 只读节点使用独立一次性本地 clone（独立 refs/对象库/无源 remote），可以检测 clone 内工作树、
  HEAD/提交与 refs 的普通写入；它不是操作系统安全沙箱，恶意脚本仍可能直接访问并改写同用户可写的
  源仓库或凭据。非 Git 快照的清单校验基于路径/类型/大小/mtime，不是内容密码学证明。
- 自动返工仅依据结构化 `feedbackTo` 与有限上限，不代替人工验收；人工退回/自动返工在共享工作区或
  活跃并行节点存在时失败关闭。
- 单机、单用户、本地 JSON 持久化与本地 Git 是当前定位；未实现多租户、跨主机租约/fencing、强安全
  沙箱、外部副作用幂等账本或独立合并审批。不要把本插件当作受管企业执行平面。
