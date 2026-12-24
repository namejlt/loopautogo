# LoopForge 管理界面独立 UX / 静态评审

- 评审对象：`client.js`（3166 行，SHA-256 `4E751FF7FADD8AF26D5E3093B1543B2E5C54D2E65F04658FC1609A72C9AE8A64`，2026-12-24 14:29:38 版本）；`node --check client.js` 通过（14:30:53）。
- 对照：用户需求、`docs/DESIGN.md` §8/§9、`src/bridge.js`、`src/engine.js`、`src/settings.js`、`src/planner.js`、`src/adapters/index.js`、DSH `dsh-doc` 的 `ui-plugin.md` / `practices.md` / `verification.md`。
- 方法：只读源码 + 静态检查。**未启动浏览器、未做 CUA、未伪造 DOM/React 渲染**，因此本报告只给静态可证结论，不含像素级判断。
- 约束：只写了本文件；未改任何生产代码、未装插件、未派生子代理。

## 结论

**需修复后交付（有条件通过）。** 未发现 P0（无崩溃、无错误 action、无 XSS、无后端必拒的 payload）。核心链路（创建 → 启动 → 轮询 → 审批 → 产物）的 RPC 契约、错误恢复与人工审核逻辑经逐项核对是自洽的；主要缺口是 **1 个功能死路（P1）** 与若干 P2（状态泄漏、无障碍/DSH 约定、性能）。修复 P1 + P2-1 后，在真实页面完成一次点击验收即可交付。

## P0

无。

## P1（重要，交付前应修）

### P1-1 「只保存、不启动」的计划在 UI 中不可见、不可启动（死路）
- 位置：`client.js:1627`（`if (!runs.length) return h(EmptyDesk, …)`）、`client.js:1801`（`startNow` 初值取 `settings.autoStartPlans !== false`）、`client.js:1865-1872`（提交后无条件 `props.onClose()`）、`client.js:2404-2412`（`handleCreate(payload, false)` 只 `notify(planSaved)` 后返回 `{planId, started:false}`）。
- 触发：用户在创建弹窗取消勾选「生成后立即运行」，或设置里 `autoStartPlans=false`，提交后提示「计划已保存（未启动）」并关闭弹窗。
- 影响：`state` 实际返回 `plans`（`src/engine.js:317`，`listPlans` 见 221-231），但全文件对 `data.plans` **零引用**（grep 确认）；编排台只在有 `runs` 时渲染队列/详情，运行记录页也只列 runs。结果是计划已落盘却无任何列表、无启动按钮、无删除入口，用户只能靠 Agent 工具拿 planId 启动，与「生成后立即运行」的可取消语义矛盾。
- 最小修复（二选一）：
  1. 在 `OrchestrationPage` 顶部（空态时也渲染）增加「已保存计划」区块：`(data.plans || []).map(plan => 启动按钮 → handleStartExisting(plan.id) / 删除 → rpc('deletePlan',{planId:plan.id}))`；`handleStartExisting`（`client.js:2429-2439`）已存在，直接复用。
  2. 或当 `startNow=false` 时不要 `onClose()`：把返回的 `planId` 存入 `createdPlanId`，弹窗切到「计划已保存」状态并提供「立即启动 / 关闭」两个按钮（复用 `onStartExisting`）。

## P2（应修 / 建议，不阻塞主流程）

### P2-1 `RunDetail` 本地状态不随 run 切换重置 → 删除确认、错误、预览跨运行泄漏
- 位置：`client.js:1659-1663`（`h(RunDetail, { run: selectedRun, … })` 无 `key`）；本地状态 `client.js:1469-1472`（`busyOp / actionError / confirmDelete / previewArtifact`）；确认面板 `client.js:1544-1551`；预览 `client.js:1581-1583`。
- 触发：运行 A 为终态，点「删除运行」出现确认条（`confirmDelete=true`）；此时点左侧队列切到运行 B（`selectRun` 不阻止）。组件实例未换，确认条继续显示，文案里的 id 已变成 B。
- 影响：用户以为在确认 A，实际一键删除 B；A 的 `actionError` 也会显示在 B 上；若预览打开时切换（弹窗遮挡下较难触发），会用 B 的 runId + 旧 artifactId 请求 `readArtifact` 得到 404 并在弹窗报错。
- 最小修复：`h(RunDetail, { key: selectedRun.id, … })`，或加 `useEffect(() => { setConfirmDelete(false); setActionError(''); setPreviewArtifact(null); }, [run.id])`。

### P2-2 `role="switch"` 的开关缺 `aria-checked`
- 位置：`client.js:815-826`，`Toggle` 输出 `<input type="checkbox" role="switch" aria-labelledby=… checked=…>`，全文件无 `aria-checked`（grep 确认）。
- 依据：`practices.md:36` 明确要求保留 `role="switch"` with `aria-checked`。原生 checkbox 的 checked 状态通常仍会被映射，但显式补齐才与宿主 primitive 行为一致。
- 最小修复：在 `input` props 加 `'aria-checked': Boolean(props.checked)`。

### P2-3 标签页 `aria-controls` 指向不存在的元素；键盘缺 Home/End
- 位置：`client.js:2547` 每个 tab 都写 `'aria-controls': 'lf-tabpanel-' + item.id`，但 DOM 里只渲染当前面板 `client.js:2578-2580`（`id: 'lf-tabpanel-' + tab`）；`onTabKey` `client.js:2533-2541` 只处理 ArrowLeft/Right。
- 影响：读屏器查询非激活 tab 的受控面板失败；ARIA Tabs 模式建议 Home/End。属轻微规范偏差。
- 最小修复：为每个 tab 渲染常驻面板容器（非激活 `hidden`），或去掉 `aria-controls`；在 `onTabKey` 增加 `Home`/`End` 分支。

### P2-4 双语不跟随宿主语言（未走 Client locale 服务）
- 位置：`client.js:15-23`（`detectLang()` 只读 `navigator.language / languages`）、`client.js:27-29`（`copy()` 按浏览器语言选表）、`client.js:3161`（侧栏 label 同样用 `detectLang()`）。
- 依据：`ui-plugin.md:13`「Route visible UI text through the Client locale service」；`practices.md:12,34` 要求插件 UI 使用宿主 locale。
- 影响：宿主语言设为中文而浏览器为英文（或反之）时插件语言与宿主不一致；宿主内切换语言不会反映到插件（无订阅；即便重渲染仍读 navigator）。
- 最小修复：在 `apply(ctx)` 里从宿主 locale 服务解析当前语言（用 `cordis_inspect` 确认 Client 侧服务名/事件），经 React context 或模块级 getter 传给 `copy()`，用 `ctx.effect` 订阅切换并触发根组件重渲染；`navigator.language` 仅作服务不可用时的回退。属约定偏差，不是崩溃风险。

### P2-5 `sidebar.panellist` 未经 `ctx.slots.inject` 包裹
- 位置：`client.js:3158-3162`：`main` 用了 `ctx.slots.inject('main', () => ctx.slots.register(…))`，而 `sidebar.panellist` 是裸 `ctx.slots.register({…}, PanelIcon)`。
- 依据：`practices.md:37`「Contribute through slots: `ctx.slots.inject(ownerKey, () => ctx.slots.register(...))`. The callback's registrations are disposed when the owning declaration collapses and reinstalled when it returns.」lead 的 staging 证据显示该入口当前 active，因此**不是已证实的运行时故障**，而是健壮性/约定偏差：侧栏声明若折叠再恢复，裸注册不会被重装。
- 最小修复：改为 `ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({ name: 'sidebar.panellist', id: 'loopforge', order: 35, label: () => (detectLang() === 'zh' ? PANEL_NAME : PANEL_NAME_EN) }, PanelIcon));`。

### P2-6 每 1.5s 全量 `state`（含整份 run）→ 整树重渲染
- 位置：`client.js:2475-2478`（`setInterval` → `requestState(selectedRef.current, {silent:true})`，不区分 tab 与运行是否终态）；`client.js:2305`（`rpc('state', {runId})`）；服务端 `src/engine.js:304-324` 每次 `structuredClone(found)` 整份 run（nodes 输出/stderr/history/events）。
- 影响：单机单用户可接受，但长输出/多事件运行下每 1.5s 重复序列化+传输+`setData` 全量替换，且无 `React.memo`，设置页/运行记录页停留时也会整树重渲染。功能正确（已做 `inFlight` 防重入、`visibilityState==='hidden'` 跳过、Abort 旧请求），属性能风险。
- 建议：`tab !== 'desk'` 或选中 run 为终态时暂停/降频轮询；对 `DagBoard / ArtifactPanel / EventTimeline` 加 `memo`；或服务端按 `updatedAt` 返回 304/增量。

### P2-7 清理项（无功能影响）
- `client.js:3116`：`@media (max-width:639px)` 里 `.lf-provider-grid2` 是不存在的类名（实际类为 `.lf-provider-grid`，已在 3119 单独处理），死选择器。
- `client.js:1336-1407` 的 `ArtifactPanel` 下载没有 `AbortSignal`/卸载判断（预览弹窗 `client.js:1244-1334` 已正确使用 AbortController）；组件卸载后才 resolve 时会在已卸载组件上 setState（React 18 无警告，但可加 `mountedRef`）。

## 已核实正确 / 做得好的点

- **RPC 封装**（`client.js:446-489`）：POST、`x-loopforge`/`content-type` 头齐全；`{ok:true,value}` 解包、`{ok:false,error}` 取 `code/status/message`、403/503/网络/非法 JSON 各有文案；AbortError 透传。用到的 action 全部存在于 `src/bridge.js:49-96`（state / generatePlan / startRun / control / approveGate / rejectGate / readArtifact / saveSettings / detectProviders / deleteRun）。
- **控制按钮与引擎状态机一致**：`client.js:1515-1526` 只在 running|waiting_approval 显示暂停、paused 显示继续、非终态显示取消、failed|cancelled 显示重试、终态显示删除，与 `src/engine.js:326-335, 338, 349, 361, 388` 的前置校验逐项对应，无「按钮调错 op」。
- **创建 payload 合法**（`client.js:1867-1870`）：`goal`=首行≤240 字符（`client.js:1817`），`conversation`=全文（textarea `maxLength 30000`），`title/workspace/template/provider/includeApproval/source{kind:'conversation'}` 均不超 `bridge.js` 限制；`provider` 的 `auto|mock|claude-code|codex|opencode|dsh` 都在 `planner.js:7` 的 `PROVIDERS` 内；planner 用 `goal || titleFromGoal(conversation)` 且把全文写入 `conversationContext`/`source.excerpt`（`planner.js:100-123`）。`startRun` 返回整份 run（含 `id`，`engine.js:258-289`），`generatePlan` 返回 `{id,…}`（`engine.js:203-211`）。
- **启动失败不重复建计划**：`handleCreate` 在 `startRun` 失败时把 `planId` 挂到 error 上（`client.js:2423-2426`），弹窗据此进入 `createdPlanId` 状态并提示「重试启动 / 返回修改」（`client.js:1842-1852, 1875-1877`），重试只调 `startRun`，逻辑正确。
- **Settings 校验与引擎一致**：`client.js:2013-2031` 对 `maxParallel 1–8 / nodeTimeoutSec 10–7200 / maxAttempts 1–5 / mockDelayMs 0–10000` 做 `Number.isInteger` 与范围校验，和 `src/settings.js:60-71, 138-144` 完全同值；`defaultProvider` 指向 disabled provider 的检查与 `settings.js:120-125` 一致；`providers` 字段名 `enabled/executable/model/permission` 与 `settings.js:88-117` 一致。整份 draft 提交给 `saveSettings`（`client.js:2448`）虽然夹带 `suggestedWorkspace/providerLabels/providerPermissionOptions`，但 `validateSettings` 只读白名单字段并忽略其余（`settings.js:51-127`），**不会导致后端拒绝**；返回 `publicSettings(next)` 后客户端 `data.settings` 与 draft 同步、dirty 清零（`client.js:2447-2460`）。`detectProviders` 返回 `[mock, …4]`（`adapters/index.js:30-44`），客户端按 `id/label/installed/enabled/available/version/path/reason` 读取（`client.js:1809-1813, 1892-1901, 2205-2224`）字段名全部匹配。
- **人工审核卡**（`client.js:920-1033`）：渲染条件 `pendingGateNodes` 要求节点 `waiting_approval` 且 `gate.status==='pending'`（`client.js:617-624`），与运行是否 paused 无关；暂停时额外显示暂停提示条（`client.js:996`）。引擎在 paused 下仍允许 approve/reject（`engine.js:681-714, 716-770`），且 reject 保留 paused（`engine.js:762`）、approve 不改变 run.status，因此「暂停 → 审核 → 点继续」路径自洽。
- **退回候选与目标**：`computeGateCandidates`（`client.js:625-652`）沿 `dependsOn` 做 BFS、排除 `human_gate`、按距离排序；planner 规范化时把 `edges` 回填进 `dependsOn`（`planner.js:367`）且 `ancestorsOf` 同样基于 `dependsOn`（`planner.js:412`），与引擎校验（`engine.js:731-737`）同源。默认目标取 `gate.rejectTo` 或最近祖先（`client.js:926-930`），无效时回退第一候选；`rejectTo` 合法性在 planner 已校验（`planner.js:372-380`）。退回必须填写评论并自动聚焦（`client.js:968-971`）；无候选时禁用确认并给出说明（`client.js:1022-1028, 1031`）；`busy` 期间 textarea/select/按钮全部 disabled（`client.js:1012, 1022, 1030-1031`）；引擎侧错误（如 409 GATE_NOT_PENDING）显示在 `role="alert"` 横幅（`client.js:1016-1017`）。
- **user-only 明确**：审核卡顶部有盾牌 + 「仅你本人可批准，Agent 不能审批」提示（`client.js:994`，文案见 COPY `approval.note`），引擎记录 `decidedBy: 'user'`（`engine.js:696`）。
- **无 XSS / 路径注入**：全文件无 `innerHTML`/`dangerouslySetInnerHTML`（grep 确认），所有动态文本经 React 文本节点输出；产物文本在 `<pre>` 中展示，图片以 `data:<mediaType>;base64,…` 放入 `<img>` 并带 `onError` 回退（`client.js:1289` 起），SVG/HTML 只作为文本或 img 资源；下载文件名做了非法字符清洗与去前导点（`client.js:690-708`），本地路径只来自服务端 `readArtifact.path`（`engine.js:992-997`），客户端不拼接路径；唯一 `document.body.appendChild(a)` 用于临时下载 anchor，点击后移除并在 1.5s 后 `revokeObjectURL`。
- **加载/卸载/竞态**：`requestState` 有 `seqRef`、`AbortController`、`mountedRef`、`inFlightRef` 四重保护，过期响应丢弃（`client.js:2291-2348`）；404 自动回退到列表（2333-2340）；卸载时 `clearInterval` + `abort` + 递增 seq（`client.js:2479-2486`）；toast 定时器有 cleanup（2488-2492）；手动刷新有 `manualRefresh` 防重入；轮询在页面隐藏时跳过（2476）。
- **弹窗与键盘**：`Modal`（约 `client.js:842-899`）有 `role="dialog"`/`aria-modal`/`aria-labelledby`（896）、打开时记录并聚焦初始元素、Tab 焦点环、Esc 关闭（busy 时忽略，`busyRef`）、关闭后焦点归还触发元素、busy 时遮罩不关闭；创建弹窗 busy/已建计划时锁全部输入（`locked`）。
- **表单语义**：创建、设置、审核的输入均有 `htmlFor` 对应 `id`（grep 列出的 2096/2112/2122/2132/2162/2173/2231/2239/2246、1917/1932/1940/1956/1962/1965、1008/1020）；校验错误用 `aria-invalid` + `aria-describedby` 关联到 `role="alert"` 的字段错误；加载用 `role="status"`；进度条有 `role="progressbar"` + `aria-valuemin/max/now` + `aria-label`；所有原生按钮都有 `type="button"`（提交按钮 `type="submit"`）。
- **主题与响应式**：`client.js:2593-2603` 把全部颜色映射到 `--dsw-alias-*`（bg-base/layer-1/layer-2/overlay、border-l1/l2、brand-primary、label-primary/secondary、state-success/warn/error/idle-primary），其余只用 `color-mix`；无 hex/rgb 字面量（任务方 grep 已确认）。`focus-visible` 统一描边（2608-2610）；断点 1179 / 979 / 639（3091-3140），窄屏堆叠队列、表单、弹窗；`prefers-reduced-motion` 关闭 spinner/skeleton/toast/脉冲动画与过渡（3141-3145）。
- **空态与信息架构**：空态主 CTA + 四步流程说明（`EmptyDesk`，约 902-918）；顶部三标签带待审数量徽标（2528-2554）；运行记录页空态也有主 CTA；队列项显示状态/进度/待审徽标；删除均有二次确认（RunDetail 1544-1551、RunsTable 确认行）。
- **快照说明**：14:29:38 之前的版本存在两处已修复缺陷——默认执行器下拉选项被 `+ ''` 转成 `"[object Object]"`、以及 `chevronRight` 图标缺失回退为 info。当前版本 `client.js:2105-2108` 与 `client.js:763` 已正确，**无需再修**。

## 无视觉 / 交互控制下不能验证的项目

- 真实页面渲染后的层级、间距、卡片圆角与 DSH Plugin Manager 的观感一致性；浅色/深色下 `color-mix` 叠加色的对比度与可读性（尤其 `lf-approval-note`、`lf-tag`、`lf-pill` 小字号 10.5–11.5px）。
- 实际视口下的响应式效果：窄屏 DAG 横向滚动、移动端弹窗高度与软键盘、sticky savebar 是否遮挡最后一项、长标题/长路径截断、toast 与按钮重叠。
- 真实点击路径：空态 CTA → 创建弹窗 → 生成/启动 → 轮询刷新 → 审核通过/退回 → 预览/下载 的端到端行为与 loading 是否卡死（静态看状态机自洽，但未执行）。
- 键盘与读屏实测：焦点环在彩色按钮上的可见性、Tab 焦点环、Esc 关闭、焦点归还、live region 播报时机；浏览器原生 select 的 `[object Object]` 修复后选项实际显示。
- 宿主语言切换（`ctx.locale`）的实际行为、侧栏入口在最终 client.js 上的 active 状态（lead 另行验证）。
- 性能实测：大输出 run 下 1.5s 轮询的 CPU/网络占用与重渲染耗时。

## 建议的修复顺序（给 lead）

1. P1-1：给「已保存未启动」计划一个可见入口（最小：编排台空态/顶部加 plans 列表 + 启动/删除按钮）。
2. P2-1：`RunDetail` 加 `key: selectedRun.id`（一行，消除误删风险）。
3. P2-2：`Toggle` 补 `aria-checked`（一行）。
4. P2-4 / P2-5：侧栏改用 `ctx.slots.inject` 包裹（一行）；语言改走宿主 locale 服务并订阅（小改，需先确认 Client 侧服务名）。
5. P2-3 / P2-6 / P2-7：可随后处理。
