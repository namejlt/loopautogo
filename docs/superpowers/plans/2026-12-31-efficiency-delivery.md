# LoopAutoGo 0.4.0 实施计划

> 状态（2027-01-01）：本文件保留的是实施阶段的原始计划清单，复选框记录当时的计划口径；实际结果以
> [README](../../../README.md)、[CHANGELOG](../../../CHANGELOG.md)、[VALIDATION](../../VALIDATION.md) 与
> [PUBLISHING](../../PUBLISHING.md) 为准。0.4.0 已随提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 推送，
> tag `v0.4.0` 与 GitHub Release（id `505586113`）已创建；仅 `npm publish` 因 `ENEEDAUTH` 未执行。

依据 `docs/superpowers/specs/2026-12-31-implementation-design.md`。每个阶段先写失败测试，再实现，跑新增测试与原有 118 项回归。

- [ ] 阶段 A（基础设施与兼容）
  - [ ] `package.json` 双范围 DSH 兼容；host 注入键纠正；market 测试同步。
  - [ ] 能力声明、model/effort 优先级、显式拒绝与 DSH 诚实降级、session 绑定。
  - [ ] 新模块：preflight/failure summary、presets、history、audit、delivery、extensions、DSH 投影；各配纯函数/假外部命令测试。
- [ ] 阶段 B（核心引擎与 RPC）
  - [ ] settings 新字段与旧记录兼容；bridge 白名单与新动作。
  - [ ] 节点级重跑预览/确认/状态重置/分支保留/active artifact 管理。
  - [ ] 预设/复制、预检快照、审批收件箱、actor 审计、归档/查询/清理。
  - [ ] GitHub 交付与刷新；失败不改变 run 成功状态。
- [ ] 阶段 C（体验 UI）
  - [ ] 模板参数输入（默认值/必填/未知变量）、提交 `variables`。
  - [ ] 预设与复制草稿；预检卡片；模型能力选项；失败摘要。
  - [ ] 节点重跑预览与确认；审批收件箱、等待时间、浏览器通知。
  - [ ] 交付入口与状态；历史筛选/归档/清理预览。
- [ ] 阶段 D（文档与发行）
  - [ ] README/CHANGELOG/DESIGN/VALIDATION/PUBLISHING/兼容矩阵/升级指南。
  - [ ] `check`、全量测试、pack 内容、market index（两步提交）、tag、push、GitHub Release。
  - [ ] 隔离 profile 的真实 DSH 0.4 加载/RPC/GUI 冒烟；真实 CLI 能力可用性记录。

## 验证命令

```powershell
npm run check
node --test --test-reporter=spec test/*.test.js
npm pack --dry-run
npm run market:index
```
