# DSH 兼容矩阵与插件适配边界

> 适用版本：`dsh-loopautogo` **0.4.0**（产品名 `loopautogo`，数据目录 `$DSH_HOME/loopautogo`）。
> 声明来源：`package.json` 的 `version: "0.4.0"`、`engines.node: ">=22"`、
> `engines.dsh: "^0.3.0-rc.5 || ^0.4.0-rc.2"`。本文区分**声明兼容**、**本轮实测**与**历史证据**，区间外
> 或未重测的宿主不作保证。升级/回滚步骤见 [UPGRADING.md](UPGRADING.md)，验证细节见
> [VALIDATION.md](VALIDATION.md)。

## 1. 宿主兼容矩阵

| DSH 宿主 | 是否在 `engines.dsh` 声明内 | 0.4.0 插件本轮实测 | 现有证据与结论 |
| --- | --- | --- | --- |
| `0.4.0-rc.2` | 是（显式 `^0.4.0-rc.2`） | **是**：Windows + DSH Desktop 0.4.0-rc.2，隔离 profile（`DSH_HOME` 在 `.tmp` 下），linked plugin `dsh-loopautogo 0.4.0` | 插件加载、侧栏/面板渲染、RPC `state.providers` 安全 capabilities、页面 mock 6 节点标准流程 6/6、审批收件箱、预设草稿、重跑预览均实际观察；见 [VALIDATION.md](VALIDATION.md) §4。**仅 mock**，真实模型/GitHub/gh/浏览器通知未验证。 |
| 0.3.x（`^0.3.0-rc.5` 范围，含 0.3.1） | 是（范围覆盖） | **否**：本轮没有在 0.3.1 宿主上重新加载/验收 0.4.0 插件 | 兼容性来自 `engines.dsh` 声明与历史基线，不视为 0.4.0 在旧宿主的实测结论。历史 0.3.1 插件在 `0.3.0-rc.5` Desktop 的 118 项测试、UI 4/4 mock 验收与真实本机 Codex（脚本自动审批、非真人）见 VALIDATION 历史第 6–8 节；它们证明的是 0.3.1 插件，不是 0.4.0 插件。 |
| `0.3.0-rc.5` | 是（范围起点） | 否 | 仅 0.3.1 历史验收宿主记录；0.4.0 新增的页面/插件接口未在该宿主上验证。 |
| 0.4.0 稳定版或更晚 0.4.x / 0.5+ | 否（不在声明范围） | 否 | 需先更新 `engines.dsh` 并在目标宿主实际验收后再声明兼容，不能因 `0.4.0-rc.2` 通过而外推。 |
| 0.2.x 或更早 | 否 | 否 | 不支持；`engines.dsh` 会在安装前拒绝不匹配宿主。 |

**0.3.1 的含义**：`0.4.0` 包仍声明 0.3 系列范围（`^0.3.0-rc.5`），以 0.3.1 的既有行为与数据为兼容基线；
本轮没有在名为 0.3.1 的 DSH 宿主上对 0.4.0 做真实回归。若生产依赖 0.3.1 宿主，请先在隔离 profile 用目标
DSH 版本加载 0.4.0 并执行 mock smoke（创建、启动、审批、查看产物）后再推广；若需要强保证，可继续固定 0.3.1
插件 commit 直到完成该验证。

## 2. 插件适配接口（DSH 0.4.0-rc.2 实测点）

本项目没有独立于 DSH 版本号之外的“适配器协议版本”；兼容性由 manifest、插件入口与 Web 桥共同决定，
并以 `engines.dsh` 作为安装门槛。0.4.0 在本轮宿主上实际使用的接口：

| 适配面 | 0.4.0 实现/约定 | 验证状态 |
| --- | --- | --- |
| bundle manifest | `package.json`：`name: "dsh-loopautogo"`、`dsh.bundle.patch: "./cordis.patch.yml"`、`dsh.client`、`engines.dsh: "^0.3.0-rc.5 || ^0.4.0-rc.2"`；`cordis.patch.yml` row `loopautogo` | 0.4.0-rc.2 实际加载成功；`index.json` 为 format-1 Git 索引（发布重建见 [PUBLISHING.md](PUBLISHING.md)） |
| 插件认证/加载入口 | `index.js` 使用 `ctx.inject('connection:authentication')` 取得 DSH admission，并作为 RPC 审批/写入身份依据 | 0.4.0-rc.2 加载成功；RPC 审批测试确认 host actor/source 保留、请求体伪造被忽略、旧通道 `unverified-local` |
| Web 页面挂载 | `dsh.client` 加载 `client.js`（模块 id `dsh-loopautogo`）；slots `main:loopautogo`、`sidebar.panellist:loopautogo`、对话按钮与待审提醒；颜色沿用 `--dsw-alias-*` tokens | 0.4.0-rc.2 页面渲染、创建/启动/审批/预设/重跑预览实际观察；未做像素级/全浏览器矩阵测试 |
| 管理 RPC | 同源 `POST /api/loopautogo/rpc`：DSH admission + 回环 + Host/Origin 同源 + 非 cross-site + `x-loopautogo:1` + 512 KiB 上限；新增 0.4 动作（预设、重跑、预检、收件箱、历史/清理、交付、节点日志）仍不进入模型工具 | 0.4.0-rc.2 页面调用实际成功；动作面与 actor 由 `test/backend-integration.test.js` 7/7 与 `client.js` 语法检查覆盖 |
| Provider 能力声明 | `state.providers[].capabilities` 只声明已确认、已接线的模型/Effort 能力；`claude-code` 声明 Effort `low\|medium\|high\|xhigh\|max`，`codex`/`opencode` 仅 freeform 模型，`mock` freeform 回显，`dsh` 走 profile 路由、拒绝显式模型/Effort | capabilities 单测 7 项与 0.4.0-rc.2 RPC state 实际观察；真实模型调用本轮未做 |
| DSH provider（作为被编排 CLI） | 通过 profile 路由，不使用显式模型/Effort；历史设置中的 DSH `model` 仍可加载并如实记录降级 | 单测与计划执行优先级测试；真实 DSH CLI 作为节点的调用未在本轮 0.4 验收中重做 |
| 数据目录与持久化 | 仍为 `$DSH_HOME/loopautogo`；新增 `presets.json`、`audit/`、run 的 `preflight/failureSummary/delivery` 等均向后兼容旧文件 | 旧文件加载路径由实现与测试覆盖；未在真实用户旧数据上做全量迁移测试（设计上不自动迁移，见 UPGRADING） |

## 3. 已验证 / 未验证一览

**已验证（0.4.0）**

- `npm run check` 语法全绿（含 `client.js`）；`npm test` 最终实跑总 **188**、**188 pass / 0 fail / 0 skip**
  （约 98.6 s）；0.4 新模块定向测试与 `backend-integration` 7/7、`delivery` 33/33（fake runner）、
  `v04-hardening` 26/26 通过。代码提交 `af6433a596d3dfd43fa72b9f1fc258a861442b7a` 后，`npm run market:index`
  生成 `index.json`（version `0.4.0`、commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines
  `^0.3.0-rc.5 || ^0.4.0-rc.2`），`market-publish` 3/3；`npm pack --dry-run` 成功
  （`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed / 1.0 MB unpacked / 47 files）。索引与发布验收记录作为第二笔
  提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 已推送至 `origin/main`（`5a2bd46..f7cd9d1`）；annotated
  tag `v0.4.0` 指向该提交并已推送；[GitHub Release v0.4.0](https://github.com/namejlt/loopautogo/releases/tag/v0.4.0)
  已创建（id `505586113`），其 release notes 写明 188/188、真实 DSH 0.4 mock 验收与未做真实模型/GitHub
  写入/npm 发布的边界。`npm publish` 仍未执行（`npm whoami` 为 `ENEEDAUTH`）。
- DSH `0.4.0-rc.2` 隔离 profile：加载与面板、创建 mock 6 节点计划（模型 `mock-ui-model`、Effort `high`）、
  执行冻结、6/6 成功、`FINAL_REPORT.md`、11 active 产物、收件箱、预设仅草稿、节点重跑预览；重启 host 后
  `runs=1/plans=2/preset=1` 且 run `succeeded` 持久化，真实 UI“加载节点日志”显示 architect 940 字节脱敏
  输出（`getNodeLog`）。

**未验证 / 不能外推**

- 任何真实模型在 0.4.0 插件中的调用与质量；`mock-ui-model`/`high` 仅证明配置冻结与 mock 回显，真实 CLI 的
  模型/Effort 生效仅由单测与能力声明支持。
- 真实 GitHub 远端 push、PR、Issue 与 `gh` 写操作；本机 `gh` 未安装，交付仅 fake runner 33 项测试。真实
  GitHub 认证、分支保护、组织策略、网络失败模式不在验证范围。
- 浏览器通知授权、声音与离页送达；通知只在页面存活轮询发现新待审关口时可能存在，无 Service Worker/后台推送。
- 0.4.0 插件在 0.3.1 宿主的真实加载/回归；`engines.dsh` 声明不等于已验证。
- 真实确认后的节点重跑在页面上的端到端行为（本轮只预览）；清理确认删除在真实用户数据上的执行。
- 扩展注册（`src/extensions.js`）与 DSH 投影（`src/dsh-projection.js`）：仅模块与测试级，**未接入**
  RPC/工具/页面/`ctx.jobs`，不能声称为已上线第三方扩展或原生 DSH Job 功能。
- `notifications.sound`、`delivery.watchChecks` 仅保存为设置；未发现页面播放声音或自动轮询 CI 的消费路径。
- 长稳、并发高负载、跨平台桌面、成本上界与真实多用户审批；历史 0.3.1 的真实 Codex 验收是脚本自动
  `approveGate`，不是真人参与证据。

## 4. 升级时的兼容判定清单

1. 记录当前 DSH 版本、插件版本/tag 或 `index.json` 的 `source.commit`，并备份 `$DSH_HOME/loopautogo`。
2. 确认目标宿主在 `engines.dsh` 内（0.4.0-rc.2 已验证；0.3.x 仅声明/历史基线）且 Node.js ≥ 22。
3. 从 0.4.0 索引安装精确 commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`。`index.json` 已随第二笔提交
   `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 推送至 `origin/main`，annotated tag `v0.4.0`
   指向该提交并已推送，GitHub Release 已创建（id `505586113`）。`source.commit` 仍是代码提交 `af6433a`，
   `f7cd9d1` 是索引与发布验收文档提交；本地后续源码改动不会自动进入已发布版本。若 Discover 缓存尚未刷新，
   以远端默认分支索引与 `v0.4.0` tag 为准，不要把未发布改动当作已发布。
4. 首启检查 `version=0.4.0`、状态/设置保留、providers 列出 capabilities；先用 mock 跑通再启用真实 provider。
5. 不期望自动迁移或自动清理；新增默认关闭项（交付 `local`、通知关闭、清理不自动、Issue 不自动）需显式
   启用并确认边界。回滚方案见 [UPGRADING.md](UPGRADING.md)。
