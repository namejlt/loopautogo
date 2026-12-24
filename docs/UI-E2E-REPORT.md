# 真实 DSH 界面端到端验收记录

> **历史快照说明**：本验收发生于统一更名之前，界面当时显示旧品牌、插件包为 `dsh-loopforge`。
> 交互与磁盘证据保持原样；当前身份为 `loopautogo`，更名后的安装与工具验证见 [PUBLISHING.md](PUBLISHING.md)。

> 日期：2026-12-24 14:51–14:59（Asia/Shanghai）。环境：已经安装的 desktop profile，
> LoopForge 编排台原生页面（不是 mock HTML/独立浏览器）。本轮用户明确要求“请安装插件验证”，
> CUA 桌面访问获批，通过 Windows UI Automation 实际点击、填写、保存、下载，并观察 DSH
> 窗口返回的可访问性树。除测试用 native Save Dialog 与下载文件外，全部操作在真实 DSH 窗口内完成。

## 结果摘要

**通过。** 真实安装的插件在 DSH 窗口中完成：

`侧栏入口 → 空态 → 打开弹窗 → 填需求/工作目录 → 选择快速模板和 mock → 只保存不启动 → 已保存计划列表 → 启动 → 自动运行到人工审核 → 空评论被拦截 → 带回退意见退回 → 重新执行到第 2 次审核 → 通过 → 运行成功 3/3 100% → 生成 FINAL_REPORT.md → 预览 → 原生另存为 → 设置修改落盘并恢复 → 运行记录 → 回到已完成运行`。

真实页面发起的同源 `fetch('api/loopforge/rpc', {x-loopforge:1})` 成功读写，从而补齐了此前
“Desktop 页面带凭证 fetch 未实测”的缺口。

## 逐步证据

| 时间 | UI 操作 | 实际观察（UI Automation） |
| --- | --- | --- |
| 14:51:03 | `invoke` 侧栏 `LoopForge 编排台` | 页面正文出现标题、副标题“从对话到交付 · 多 Agent 并行 · 人工把关”、三 Tab `编排台/运行记录/设置`、空态五步流程（对话→计划→并行 Agent→人工审核→产物）、主 CTA“从对话生成编排”、user-only 提示 |
| 14:51:44 | `invoke` 顶栏 CTA | 出现 modal“从对话生成编排”：对话 textarea、可选标题、工作目录、流程模板 radios、执行器 select、包含人工验收/生成后立即运行 switches、取消/生成按钮；初始焦点在对话 textarea |
| 14:52:03 | `setValue` textarea 与工作目录 | textarea 值变为 104 字符需求文本；字符计数显示 `104 / 30,000`；工作目录 = `D:\code\github\loopautogo\.tmp\ui-e2e-workspace`；自动出现“将发送的简短目标：…”提示 |
| 14:52:17–14:52:43 | `invoke` 快速执行；展开执行器并选 `mock · 仅验收/演示` | radio selected 切换到快速执行；select value 变为 mock；展开项列出 mock/Claude Code/Codex CLI/OpenCode/DeepSeek Harness 均带可用状态 |
| 14:52:57 | `Toggle.Toggle` 取消“生成后立即运行” | 提交按钮从“生成并运行”变为“生成编排” |
| 14:53:20 | `invoke` 生成编排 | toast“计划已保存（未启动）”；空态上方出现 **已保存但未启动的计划 · 1 个** 卡片：标题、`快速执行 · 3 个节点 · 保存于 12/24 14:53`、workspace、按钮“启动/删除”。P1-1 死路修复经真实交互验证 |
| 14:53:36 | `invoke` 启动 | 计划从 saved 面板消失并自动打开运行详情；约 2 秒后进度 `2/3`，节点：实现与验证（成功，244ms，尝试1）、交付汇总（成功，225ms，尝试1）、人工验收（待审核）；显示审核卡与 CUA 文本，4 个当前活动产物、事件 10 条 |
| 14:54:03–14:54:19 | 点击退回返工 → 空评论确认 | 显示退回目标 select（默认“实现与验证 · 默认”）、取消退回/确认退回返工；空评论确认后出现可见校验文案“退回返工必须填写具体的修改意见。”焦点回到评论框，未误改状态 |
| 14:54:39 | 填评论“请补充边界条件说明，并在实现报告中逐项回应。”→确认退回 | toast“已退回返工，将重新执行所选上游节点。”；约 2.8s 后再次 `waiting_approval`：审核显示“第 2 次审核”，实现与验证/交付汇总/人工验收 Attempt 2；节点详情显示“返工反馈 · 第1轮 · 人工验收”原文；输出含“已收到人工返工要求…第2次尝试”；事件 19 条含 `退回返工 → 开始第2次尝试 → … → 等待审核` |
| 14:55:01 | 填通过评论“已检查实现、交付说明与产物，验收通过。”→通过并继续 | 约 2.4s 后节点/运行均成功，进度 `3/3 · 100%`；DAG 三个节点全部成功（attempt 2）；产物 5 项，`FINAL_REPORT.md` 置顶（3.22 KiB）；事件 22 条含“审核通过 · 人工验收”“生成报告”“运行成功” |
| 14:55:22 | 预览 FINAL_REPORT.md | 预览 modal 显示真实报告全文：目标/工作目录/运行信息；节点表 attempts 2/2/2；人工审核记录含“14:54:34 退回 builder …”“14:54:57 通过 …”；最终交付摘要、产物清单、节点摘要；并显示本地绝对路径 |
| 14:55:58–14:57:21 | 预览内点下载 → 原生 Save Dialog → 保存 | DSH 打开 Windows Save Dialog（标题 blob URL，建议名 `FINAL_REPORT.md`，类型 `MD 文件 (*.md)`，目录 Downloads）；保存后 `C:\Users\Administrator\Downloads\FINAL_REPORT.md` 为 **3301 bytes** 与磁盘报告一致，下载临时文件消失；dialog 关闭 |
| 14:57:49 | 打开设置 | 真实渲染运行策略字段（默认执行器 auto、并发 2、超时 900、重试 2、自动开始、脚本关闭、恢复关闭、模拟延迟 120）、数据目录提示、执行器健康：Claude Code `2.1.355 (Claude Code)`、Codex `codex-cli 0.179.0`、OpenCode `1.19.6`、DSH `0.3.0-rc.5` 均为已安装/可用并带解析路径 |
| 14:58:02–14:58:14 | 修改全局并发 2→3，观察 dirty → 保存 | 页面显示“有未保存的更改”，Save 按钮启用；保存后出现 toast“设置已保存。”、“所有更改已保存”，Save/Discard disabled；落盘 `$DSH_HOME/loopforge/settings.json` 的 `maxParallel=3` |
| 14:58:33 | 恢复并发 3→2 → 保存 | 页面再次确认“所有更改已保存”；settings.json 回到 `maxParallel=2, defaultProvider=auto, mockDelayMs=120, allowScriptNodes=false`，未遗留测试设置 |
| 14:59:23 | 打开运行记录 tab → 回编排台 | 历史表显示 1 个运行：标题、成功、运行进度 3/3、mock、更新 14:54、耗时 1m 26s、产物 5、打开/删除；随后返回编排台，仍显示已完成运行和 FINAL_REPORT |

## 最终磁盘/运行事实

- 运行：`run_my17go5t_95e7ba`，`status=succeeded`，3 nodes，22 events，`artifacts.length=9`（含 4 个已失效的尝试1归档，UI 仅显示 5 个当前有效产物），`gateHistory.length=2`（rejected + approved）。
- 最终报告：`$DSH_HOME\loopforge\artifacts\run_my17go5t_95e7ba\final\FINAL_REPORT.md`，3301 bytes（预览 UI 四舍五入显示 3.22 KiB）。内容含两轮审核历史与 attempt 2 产物清单。
- 下载副本：`C:\Users\Administrator\Downloads\FINAL_REPORT.md`，主动保留供用户直接打开。
- 全局设置已恢复默认值；演示/验收运行保留在面板中供用户查看，可在运行详情点“删除运行”清理。
- 临时工作区 `D:\code\github\loopautogo\.tmp\ui-e2e-workspace` 为空（mock 只写产物目录，不改项目文件）。

## 未能获取的视觉证据

`win.getScreenshot()` 在本轮多次返回 `WINDOW_CHANGED`（窗口 bounds 始终 1920×1040，但截图 provider
报告捕获时尺寸变化），所以**没有保存位图截图，也未对像素级间距、颜色对比度、窄屏布局做人工目视检查**。
功能性交互、渲染文字/控件、状态反馈、真实读写、下载与设置落盘均有实际 UI Automation 观察与磁盘证据。
这不是 mock 页面或独立浏览器测试。

## 实机验收额外发现并修复的问题

首次打开创建弹窗时，“工作目录”被预填为 `C:\Users\Administrator\.dsh\profiles\desktop`（Desktop
主进程 cwd 是 DSH profile 目录）。这会让用户无意中把真实 Agent 指向 DSH profile，风险不合适。
已在 `src/settings.js` 移除进程 cwd 的隐式回退：空默认工作目录现在返回空串，创建弹窗要求用户显式输入
项目绝对路径；模型工具仍从来源 Session 的 `workingDirectory` 或明确保存的默认目录取得 cwd。
对应中英文提示同步更新，并新增 `test/workspace-safety.test.js` 回归。修复后重跑全套 **62/62 通过**（13.7s），并重新加载插件：15:03 打开新弹窗时
工作目录为空；重新加载后此前已完成的运行仍从磁盘恢复并正常显示 3/3 成功与 FINAL_REPORT。
