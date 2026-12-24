# loopautogo UI notes

> 标识现已统一为 `loopautogo`（client module id、main key、sidebar id、RPC 路径与请求头均改用
> `loopautogo`）；以下历史验证值中的旧标识保留为当时快照。最新发布形态见
> [PUBLISHING.md](PUBLISHING.md)。

- `client.js` 是单文件浏览器 bundle（无 JSX / import / 外部依赖），入口为 `window.__ModuleLoader__.load({id:'loopautogo',factory})`；`factory` 内只 `require('react')` 一次，用 `React.createElement` 和 hooks。
- 注册点：`apply(ctx)` 只做两件事：`ctx.slots.inject('main', () => ctx.slots.register({name:'main',key:'loopautogo'}, Page))`；直接注册 `sidebar.panellist` 的 `{name:'sidebar.panellist',id:'loopautogo',order:35,label}` 和原创三节点 `loop` 图标。未改其他插件、未用 iframe 或 `document.head`。
- RPC：同源 `POST api/loopautogo/rpc`（`new URL(...,document.baseURI)`），固定 `content-type: application/json` 与 `x-loopautogo: 1`；实现 `state`（无参或 `{runId}`）、`control`、`deleteRun`、`approveGate`、`rejectGate`、`readArtifact`、`generatePlan`、`startRun`、`saveSettings`、`detectProviders`。非 2xx / `ok:false` / 断网均转成带 code/status 的 Error，由组件以 `role="alert"` 就地显示并可重试。
- Page 每 1500ms 静默轮询并复用单个 AbortController + 递增序号 + in-flight guard；卸载清 timer、abort 请求。轮询只更新数据，不重置设置草稿或选中的 run/node；首次进入优先选中带 pending gate 的 run。
- 组件：`Page`、`OrchestrationPage`、`RunDetail`、`ApprovalCard`、`DagBoard`、`NodePanel`、`EventTimeline`、`ArtifactPanel`、`ArtifactPreviewModal`、`RunsTable`、`SettingsPanel`、`CreateRunDialog`；基础件 `Icon`、`StatusPill`、`Button`、`Toggle`、`Modal`、`Toast`、`Spinner`。
- 审核：仅当 `node.status==='waiting_approval' && node.gate.status==='pending'` 才出卡（即使 run 已 paused）；目标节点由 `dependsOn` 递归候选，默认 `gate.rejectTo || def.rejectTo || 最近祖先`。前端校验退回评论非空和目标存在，失败保留评论与选择；批准/退回之后才手动刷新 state。
- 产物：活动项按 kind 分组，`run.finalReport` 对应项置顶高亮；文本只读 `<pre>`，图片仅接受 `image/*` data URL，其他类型显示本地路径。下载用 base64→Uint8Array→Blob→临时 `<a download>`，随后 remove 并延迟 revoke；预览/下载错误可见。
- 新建：自动把对话首个非空行（截 240 字符）作 `goal`、全文作 `conversation`，工作目录校验绝对路径样式；成功生成但启动失败时保留 planId，弹窗可“仅重试启动”或返回修改；不勾选立即运行时保存计划、回到编排台并提示。
- 主题：颜色只通过 `.lf-root` 上的 `--dsw-alias-*` 变量及 `color-mix(... transparent)` 派生，无 hex/rgb/hsl 或命名色、无 Tailwind。`<style>` 是 Page 返回树内的元素，随组件卸载清理。
- 可访问性/响应式：原生 button 均有 `type="button"` 或提交语义、文字或 `aria-label`；输入有 label/`htmlFor`（radio/checkbox 用包裹 label），错误 `role="alert"`，toast `role="status"`，Modal `role="dialog" aria-modal`、初始聚焦、Esc/遮罩关闭（busy 禁止）、Tab 焦点圈与关闭后恢复焦点。<980px 单栏，<640px 紧凑，`prefers-reduced-motion` 关闭动效。
- 已本地验证：`node --check client.js` 通过（最终 3166 行 / 216193 bytes，修改于 2026-12-24 14:33:31）；grep hex/rgb/hsl、`dangerouslySetInnerHTML`、`document.head`、`react-dom` 均为 0，仅一处 `require('react')`；vm 桩加载捕获 `id:'loopautogo'` 并模拟 `apply`，得到 `inject:main` 与 `sidebar.panellist:loopautogo` 中文 label。
- 未由本 UI 实现者验证：最后一次修改后的 bundle 重新安装/刷新后的真实 DSH 页面交互、真实 HOST 下各 provider 往返、真实浏览器中的响应式视觉与长期轮询稳定性；需 lead 同步最新 `client.js` 后在已安装页面实测。

## Lead 收尾修订（在独立 UX 评审之后）

- `sidebar.panellist` 与 `main` 都改用 `ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`；最终 recompose 后 live occupant 仍为 active（order 35）。
- 增加可选 `ctx.inject(['locale'])` + `ctx.effect`：读取宿主 `locale.getSnapshot().active` 并订阅变化，`navigator.language` 仅回退；`setHostLocale` 通知 Page 重渲染。词典仍只有 zh/en，其它宿主语言回退英文。
- 未启动计划有可见出口：`SavedPlans` 在编排台顶部/空态列出 `state.plans` 中尚未被任何 run 使用的计划，支持启动与内联确认删除；有活动 run 后会从列表隐藏。新增 `handleDeletePlan` 与双语 copy/CSS。
- `RunDetail` 加 `key: selectedRun.id` 防止确认/错误/预览跨运行泄漏；Toggle 补 `aria-checked`；tabs 去掉悬空 `aria-controls` 并支持 Home/End；删除死选择器 `.lf-provider-grid2`。
- 轮询：设置页不轮询；无活动运行时历史页/终态详情不轮询；有活动运行时仍每 1.5s 全量 state。未做 React.memo/增量协议，长输出性能留待实测。
- `FALLBACK_PERMISSIONS.dsh` 移除无效 `read-only`（DSH rc.5 默认 preset 为 workspace-write / danger-full-access）。
