# 升级与回滚（0.3.x / 0.4.0-rc.2 宿主 → loopautogo 0.4.0）

> 适用：把 `dsh-loopautogo` 从 0.3.x（或更早的 0.3 基线）升级到 **0.4.0**，宿主 DSH 升级/切换到
> `0.4.0-rc.2`，以及需要回滚时。兼容范围见 [COMPATIBILITY.md](COMPATIBILITY.md)；发布步骤见
> [PUBLISHING.md](PUBLISHING.md)；实际验证边界见 [VALIDATION.md](VALIDATION.md)。
> 原则：**升级可回滚、数据先备份、旧配置可加载、新能力默认关闭或显式 opt-in、不做破坏性自动迁移。**

## 1. 升级前检查清单

1. **记录当前状态**：DSH 版本、`dsh-loopautogo` 插件版本、`index.json` 指向的 `source.commit` 或已安装的
   git commit/tag；当前 profile 路径与 `DSH_HOME`。可用 DSH 插件详情或页面“复制诊断信息”读取
   `product/version`；发布凭据以索引的 40 位 commit 为准。
2. **停在安全点**：等待运行到终态，或至少暂停并记录待审关口；不要在 `running` 节点执行中升级/回滚。
   本轮没有验证跨版本“中途运行”的恢复，保守做法是先结束或取消未完成 run（取消会保留记录和产物）。
3. **备份数据目录**（Windows PowerShell 示例；先确认 `$env:DSH_HOME` 指向目标 profile，再执行）：

   ```powershell
   $data = Join-Path $env:DSH_HOME "loopautogo"
   $backup = Join-Path $env:DSH_HOME ("loopautogo-backup-" + (Get-Date -Format "yyyyMMdd-HHmmss"))
   Copy-Item -LiteralPath $data -Destination $backup -Recurse
   Get-ChildItem -LiteralPath $backup
   ```

   至少保留 `settings.json`、`templates.json`、`plans/`、`runs/`、`artifacts/`，若已使用 0.4 也保留
   `presets.json` 与 `audit/`。`worktrees/` 是 Git 工作树，备份时记录其路径与 `workspaceInfo`，必要时用
   `git worktree list` 核对；不要把带有凭据的临时环境或日志提交进仓库。
4. **确认宿主与运行时**：目标为 DSH `0.4.0-rc.2`（已实测）或仍在声明的 0.3 范围（0.3.1 未在本轮以 0.4.0
   插件重测，见兼容矩阵）；Node.js ≥ 22；`engines.dsh` 为 `^0.3.0-rc.5 || ^0.4.0-rc.2`。
5. **确认安装目标**：优先在 DSH 中按 0.4.0 `index.json` 安装
   `git+https://github.com/namejlt/loopautogo.git#af6433a596d3dfd43fa72b9f1fc258a861442b7a`；本地开发/验收
   可用 linked plugin 指向版本 `0.4.0` 的目录。`index.json` 已由 `npm run market:index` 生成（version
   `0.4.0`、精确 commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines `^0.3.0-rc.5 || ^0.4.0-rc.2`），
   并随第二笔提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 推送至 `origin/main`（`5a2bd46..f7cd9d1`）；
   annotated tag `v0.4.0` 指向 `f7cd9d1` 并已推送，GitHub Release 已创建（id `505586113`，
   <https://github.com/namejlt/loopautogo/releases/tag/v0.4.0>）。索引的 `source.commit` 是代码提交
   `af6433a`，tag 指向包含索引与发布验收文档的发布提交 `f7cd9d1`；`npm publish` 仍未执行（`npm whoami`
   为 `ENEEDAUTH`），不能用 npm 渠道安装 0.4.0。
6. **先备份、后升级**：保留 0.3.x 的插件 commit/tag 与数据备份，直到 0.4.0 在隔离 profile 验收完成。

## 2. 升级步骤（隔离 profile 建议先做）

1. 用备份过的数据目录副本或隔离 `DSH_HOME` 作为第一步；在 DSH `0.4.0-rc.2` 安装/链接 `0.4.0` 插件。
2. 重启后打开 loopautogo 面板，检查“复制诊断信息”/state 中 `version=0.4.0`、既有计划/运行仍在、设置未丢失。
3. 检查 `state.providers` 每项带安全 `capabilities`；确认当前 provider 的启用/可执行文件/model 设置仍如你
   所配。`dsh` provider 不接受显式模型/Effort；旧设置中的 DSH `model` 仍会加载并如实记录降级，不会自动移除。
4. 先用 mock 走一遍：创建模板参数 →（可选模型/Effort → 只读预检）→ 启动 → 人工 gate 通过 → 查看
   `FINAL_REPORT.md`/产物 → 历史/预设/重跑预览。**mock 成功不替代真实 model/GitHub 验收**（见 VALIDATION）。
5. 确认无误后再在正式 profile 重复安装和冒烟；如需使用新能力，按默认关闭边界逐项显式启用：
   - 交付默认 `delivery.mode='local'`，不会 push/gh；GitHub 草稿 PR 需显式改 `github` 并点击交付，不自动
     合并/ready，`createIssue=false` 只有显式按钮/RPC 才创建；
   - `notifications.browser=false`，只在页面启用并授权、页面存活时通知；`notifications.sound` 与
     `delivery.watchChecks` 当前仅保存为设置，不会产生声音/自动轮询；
   - 清理不自动执行，必须先预览再由维护者确认 token；删 run 不删审计；
   - 模型工具仍不能 approve/reject、重跑、推送或清理。
6. 记录升级后的验证结果与剩余风险；若验收失败，按第 4 节回滚，不要在生产 profile 上继续尝试修补。

## 3. 数据兼容：旧设置、模板、计划与运行

| 数据 | 0.4.0 行为 | 注意事项 |
| --- | --- | --- |
| `settings.json` | 旧文件按新 schema 加载，缺失的新字段取默认值：`notifications:{browser:false,sound:false}`、`delivery:{mode:'local',remote:'origin',createDraftPr:true,createIssue:false,watchChecks:false}` | 不自动改写旧文件；不覆盖用户已保存的 0.3 设置；不会把交付切到 GitHub 或自动开启通知。设置校验失败仍会报错，先备份并阅读错误，不要手改未知凭据字段（delivery 不含 Token/密码/私钥） |
| `templates.json` | 原模板/参数 schema 兼容加载；无新必填字段 | 不自动迁移/重写模板；模板版本保持原值；自定义模板的后续实例化仍冻结在计划中 |
| `plans/<id>.json` | 旧计划加载；无 `execution` 表示未指定每计划模型/Effort，沿用设置默认与适配器能力 | 旧计划没有破坏性迁移；启动/重跑前按当前 capabilities 重新校验 |
| `runs/<id>.json` | 旧运行加载；缺 `preflight`/`failureSummary`/`delivery` 只是缺省，不补造 | 旧 run 的产物、审批记录与状态不改写；重跑/清理仍需满足 0.4 状态前置条件 |
| `artifacts/`、`worktrees/` | 原样保留，路径与清理规则沿用 0.3.1 | 升级不删除产物/分支；`deleteRun`/清理仍需显式触发并复核 |
| 新增 `presets.json` | 仅保存预设时创建；冻结 workflow，无输出/状态/凭据 | 回滚 0.3.1 后旧版本可能忽略该文件；不要删除用户数据来“清理升级痕迹” |
| 新增 `audit/YYYY-MM-DD.jsonl` | 仅审计事件发生时创建/追加，哈希链 | 回滚后旧版本不读取；删除 run 不清审计；本地文件可被有权限者重写，不是外部存证 |
| 新增 run 字段 `delivery` | 默认 local 时为禁用/未交付语义；交付失败只改该字段，不改 run 成功 | 不要把它误认为合并完成；回滚不自动迁移/删除该字段，旧版本可忽略 |

**不做的迁移**：不自动改写或删除旧设置/计划/运行/模板/审批，不自动把交付切到 GitHub，不自动创建 Issue，
不自动启动预设或清理历史，不自动回滚已有产物；`presets` 草稿、重跑新 attempt、清理都是显式动作。升级过程
不存在需要手动执行的破坏性数据迁移；若未来版本引入需迁移的格式，应作为独立变更单写说明，不能默认本
文档涵盖。

## 4. 回滚

### 4.1 回滚插件版本

1. 停止 DSH 或关闭 loopautogo 面板，确认没有 running 节点。
2. 在 DSH 中重新安装/链接旧版本：若之前用索引安装，目标为旧版 `index.json` 的 40 位 commit：
   `git+https://github.com/namejlt/loopautogo.git#<旧 commit>`；若用本地开发目录，切回旧 checkout/tag。
3. 若升级后设置/运行被 0.4 写入新字段，旧版本可能忽略这些字段；**不要假设会自动反向迁移**。严格回滚可在
   确认 0.4 期间数据不再需要后，用升级前备份恢复 `$DSH_HOME/loopautogo`（先保留当前目录副本，避免误删）；
   仅想回滚插件而不丢记录时，保留数据并观察旧版本是否能加载设置；若旧版本校验失败，再恢复 `settings.json`
   备份而不动整个 artifacts。
4. 重启后核对 `version` 回到旧值、旧运行与其产物可读、`state` 正常。0.4 新增的 `presets.json`/`audit/`/run
   `delivery` 不会被旧版本主动删除，可暂留；如回滚后不再使用，应作为显式人工清理处理，不自动删除。
5. 若已执行过 0.4 的 GitHub 交付，回滚插件不会撤回远端已推送分支/草稿 PR/Issue；这些是由 `gh`/远端保存的
   外部副作用，须按仓库流程人工处理，插件不自动撤销，也不撤销源分支或用户提交。

### 4.2 回滚发布（tag / 索引 / npm）

- 见 [PUBLISHING.md](PUBLISHING.md) 的“回滚与撤回”：索引已推送后优先用新补丁版重新固定，不改写公共 tag
  与历史；npm 未认证/未发布时无 npm 回滚动作，不要假报。
- 本地未推送的升级提交可用 `git revert`/`git reset --keep`；不要对含未保存改动的仓库硬重置。

### 4.3 回滚后的验证

- 重新打开面板/诊断，确认插件版本、计划/运行列表与关键产物仍在；用 mock 在一个新临时仓库做最小启动，
  确认不是只“加载成功”而是可运行。
- 检查 settings 的 `delivery.mode` 仍为 `local`（或你原先的期望值）、通知没有自行启用、没有遗留 running
  节点；若发现旧版本无法读取 0.4 新字段，回到备份并按需保留证据后再继续排查。
