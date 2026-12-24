# DSH 原生 Bundle 插件契约（LoopForge 勘查）

> 勘查日期：2026-12-24。范围：交付可加载的 Host + Web Client 原生 bundle，重点确认管理页、RPC、持久化与重载。
> 本次为只读勘查：未安装、启用、重载插件，未修改 profile；只新增本文件。文中脚本仅用于读取已安装源码/README。

## 0. 证据口径

- **LIVE**：本轮实际调用 `cordis_inspect` 所得。
- **DOC/SRC**：本机安装版本自带文档、声明或已编译源码；未在运行中注册探针验证。
- 记号 `SKILL` = `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\dsh-agent-preset\skills\dsh-doc`。
- 记号 `PKG` = `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai`，即 `$env:DSH_INSTALL_DIR\..`。
- 当前环境：`DSH_PROFILE=desktop`，`DSH_PROFILE_DIR=C:\Users\Administrator\.dsh\profiles\desktop`。
- 参考第三方包实测在 `$env:DSH_PROFILE_DIR\node_modules\dsh-better-sidebar`；它只是 API 先例，不是产品的依赖或应抄的 UI。

## 1. 版本与最小 bundle 结构

**LIVE**：Host `Runtime.getVersion` 返回 `0.3.0-rc.5`。预发布 suffix 必须原样写入下界；`engines.dsh` 存在时它单独决定兼容性，不再看 DSH peerDependencies（`SKILL/references/dsh-version.md`）。建议本插件声明 `"engines": { "dsh": "^0.3.0-rc.5" }`；无该字段则不做版本拒绝，但不建议让我们未验证的 API 静默跨版本加载。

依据：官方模板 `SKILL/templates/decoration/{package.json,index.js,client.js,cordis.patch.yml}`；安装包 `$env:DSH_PROFILE_DIR\node_modules\dsh-better-sidebar\package.json`。

```json
{
  "name": "loopforge-dsh-plugin",
  "version": "0.1.0",
  "private": true,
  "type": "module",
  "exports": {
    ".": "./index.js",
    "./client": "./client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": ["index.js", "client.js", "cordis.patch.yml", "locale/*.json", "docs", "icon.svg"],
  "engines": { "dsh": "^0.3.0-rc.5" },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "client": {
      "platform": "web",
      "immediately": true,
      "inject": [
        "@deepseek-ai/dsh-client-ui-layout",
        "@deepseek-ai/dsh-client-ui-sidebar"
      ]
    }
  }
}
```

- 包名与 `window.__ModuleLoader__.load({ id })` 必须一致。`exports["./client"]` 是 Host 为浏览器组合 bundle 的入口，不是 Host ESM 的 `import('./client.js')`。
- `dsh.bundle.patch` 指向 bundle 自带 patch；本包的 `cordis.patch.yml` 应与实际安装的 `id`、包名一致：

```yaml
- insert:
    - id: loopforge-dsh-plugin
      name: loopforge-dsh-plugin
```

- Host 入口是 **ESM**，只选一种导出形式：`export const inject = [...]` + `export function apply(ctx, config) {}`，或默认导出 Service 类；不要同时使用（`SKILL/references/host-plugin.md`）。无 `dsh.client` 时只需 Host。
- `dsh.client.platform` 为 `web`；`inject` 列出的包只保证 Client 激活顺序，不会把那些包变成可 `require` 的运行时依赖。非基线运行时 import 要声明在 `dsh.client.external`（`SKILL/references/ui-plugin.md`）。
- 发布元数据：`locale/zh.json`、`locale/en.json` 的 `meta.title/meta.description`；可选 `meta.detail`；`./icon` 为 SVG/PNG/JPEG/WebP，≤256 KiB（`references/host-plugin.md`）。这些不是加载逻辑的硬前提。
- 安装由有权限的主 Agent 通过 `plugin_manager install_bundle` 完成；不要把本地目录直接抄进 profile。本文没有执行安装。

## 2. Host：注册 Agent tools 与会话上下文

**LIVE**：Host Service `tools.register(tool: ToolDefinition): () => void`；`workingDirectory.get(session: Session): string`、`workingDirectory.host(session): {id,cwd}|undefined`。**DOC/SRC**：`defineTool`  DSL 来自 `@deepseek-ai/dsh-tools` README；真实官方工具 `dsh-experimental-tool-worktree/lib/index.js` 使用 `ctx.tools.register(defineTool({...}))`。

```js
import { defineTool } from '@deepseek-ai/dsh-tools'

export const name = 'loopforge-dsh-plugin'
export const inject = ['tools', 'webServer', 'workingDirectory']

export function apply(ctx, config = {}) {
  ctx.effect(() => ctx.tools.register(defineTool({
    name: 'loopforge_status',
    description: 'Read a LoopForge run summary. This is an example of the registration shape.',
    parameters: {
      runId: { type: 'string', required: true, description: 'LoopForge run id' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args, exec) {
      const agent = exec.agent
      if (agent === undefined) throw new Error('loopforge_status requires an Agent context')
      const cwd = ctx.workingDirectory.get(agent.session)
      const host = ctx.workingDirectory.host(agent.session)
      // 用 runId 查业务服务；原始 cwd 只作为创建/归属证据，不让 runId 决定任意文件路径。
      return JSON.stringify({ runId: args.runId, cwd, host })
    },
  })), 'loopforge.tool')
}
```

- `parameters` 是 DSH 的 DSL（`string/number/integer/boolean/null/array/object/oneOf` 等）；`required: true` 放字段上，不要误写成只写 `required` 数组。`defineTool` 只保证入参 schema，不保证 run 状态、权限、工作目录安全。
- `execute(args, exec)` 返回规范化结果值，**不是**模型可见的整段文本；`output.render` 单独生成内容 blocks（官方 README 原始例子中 schema 为 string、render 返回 `[{type:'text',text:value}]`）。工具若要给结构化结果，应同步定义结构化 output schema，不要一边声明 object 一边让 execute 返回 string。
- `exec.agent` 可为 `undefined`（程序化/非 Agent 调用）；不要直接解引用。真实官方例子抛 `ToolContextUnavailableError`。会话对象是 `exec.agent.session`；这个入口是从发起工具调用的 Session 取得 cwd 的合适位置。工具注册不是 UI 调用的 RPC；两者应调用同一个业务服务，但 UI 不应伪装成 Agent 调工具。
- 创建 run 时把 `origin.sessionId` 与经 `workingDirectory.get` 得到的工作目录固定为不可变归属，后续用服务端记录而不是可变的当前目录。具体 Session id 字段/序列化本轮未做工具实测；不要猜其它服务形状。
- Host 资源都在 `apply` 内注册，`ctx.effect` 的 disposer 会随插件卸载撤销。重名工具/路由会失败；用 `loopforge_*` 前缀与 `/loopforge/api` 前缀。

## 3. Host ↔ 管理页：推荐自有 HTTP 路由，不依赖动态 `host.call`

### 3.1 已排除的误用

**LIVE** `cordis_inspect` Client `Builtin.listBuiltins` 列了 `host.call(method,args)`、`styles.insert(css)` 等，但源码/README `PKG/dsh-cordis-client-runner/README.md` 明确：这是**进程内 dynamic Cordis package** 的 browser half 能力，定义刷新不保留；`PKG/dsh-cordis-host-runner/README.md` 说明 persistent bundles 走 Plugin Manager/已安装 Client modules。因此：

- 原生 bundle 的 `client.js` 不能据此假定有 `host.call` 或全局 `styles.insert`。若现有实现用它们，应改为 `ctx.webServer` + 原生 `require('react')`/React 组件渲染。
- 同样不要把 `cordis_inspect` 的 `Builtin` 列表当成 bundle 全局 API 表；它是 dynamic runner 的符号面。

另有官方 session command 通路：`ctx.commands.register({name,description,input?,handler})`，handler 得 `{agent, rawInput}` 并返回 `{kind:'success'|'error',text}`；Client 经 `ctx.remote.commands.execute(agent,line,attachments,signal)` 调用（`PKG/dsh-commands/README.md`，Host `commands.*` 的 `@Remote` 方法已 LIVE）。它适合斜杠命令和确实依附活动 Session 的操作，**不适合**全局 runs 列表/设置页作为唯一 RPC，更不能在无 Session 时伪造 `agent`。带 `@Remote` 的宿主服务方法可生成 typed `ctx.remote.<namespace>`，但任意第三方 bundle 自行新增/注册该 namespace 的构建与发现流程本轮未打通、未验证；不要把“装饰器写了就自动有 remote”当事实。

### 3.2 推荐机制与证据

**LIVE**：Host `webServer.register(route): () => void`；默认鉴权策略 `required`，已有 `anonymous`、`deny` 以及函数策略。**DOC** `PKG/dsh-host-webserver/README.md`：`exact` 优先于最长 `prefix`，handler 为 `(req,res,peer?)`；resource 仅 GET/HEAD；重复 pathname 抛错；`required` 默认要求 live Peer，匿名仍有同源检查；未获准入返回 503/403 等，不应绕过。真实第三方 `dsh-better-sidebar/lib/index.js` 用 `ctx.webServer.register({ kind:'prefix', path:'/sidebar/api', handler, ... })`，其 `/sidebar/bundle` 显式用了 `auth:'anonymous'`；这是它的选择，不是推荐默认值。

```js
// apply(ctx) 内，省略 auth 即 required；不要把业务 API 设为 anonymous。
ctx.effect(() => ctx.webServer.register({
  kind: 'prefix',
  path: '/loopforge/api',
  handler: async (req, res, peer) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
      res.end(JSON.stringify(body))
    }
    if (req.method !== 'POST') return send(405, { ok: false, error: { code: 'method_not_allowed' } })
    if (!req.headers['content-type']?.toLowerCase().startsWith('application/json')) {
      return send(415, { ok: false, error: { code: 'json_required' } })
    }
    // 自行有界读取 req 流并 JSON.parse；拒绝超限/非法 JSON。URL 用相对占位 origin 只取 pathname/query。
    const { action, payload, requestId } = await readJsonBody(req)
    // dispatch 必须是同一业务服务层：校验状态机、revision/idempotency、run 归属；用户 gate 决策不接受 Agent 代办。
    const result = await service.dispatch({ action, payload, requestId, peer })
    return result.ok ? send(200, result) : send(result.status ?? 400, result)
  },
}), 'loopforge.http')
```

- route 的实际注册字段以上面 `kind/path/handler/auth` 为准；`peer` 的结构本轮未逐字段确认，不要臆造 `peer.userId` 之类字段。`required` 证明请求来自已准入的浏览器/连接，**不自动等于**拥有某个 run 的管理权；多用户/远程暴露时仍需业务权限。
- 管理动作建议统一 `{action, payload, requestId}`：`runs.list/create/start/pause/resume/cancel/retry`、`gates.approve/reject`、`events.list`、`artifacts.read`、`settings.get/set`。统一返回 `{ok:true,data}` 或 `{ok:false,error:{code,message}}`；写操作带版本/幂等键，冲突返回 409 而不是静默覆盖。
- 事件先用 `events.list({runId, afterSeq})` 增量轮询，可靠且跨 Desktop/Web；若后续用 SSE/websocket，升级路由和压缩/代理缓冲、断线重连需另验，本轮未验证。artifact 内容要按 runId 映射自身存储、限制大小/类型，不能让 UI 传任意宿主路径读取。
- 自己注册前缀，不改 DSH 内建 `/api`，也不调用 better-sidebar 私有 `/sidebar/api`。设置和 run 状态全走该服务，Host 工具调用同一服务方法；不要维护两套状态机。

### 3.3 Client 如何发请求

普通 Web 页面同源 fetch 即可；README 明确 Electron Desktop 用 IPC bridge 承载 fetch、加载 dist。因此不要从页面假造带主机端口的绝对 URL，也不要启第二个 HTTP server。用文档相对 URL（无前导 `/`，保留反代子路径）：

```js
const path = typeof document !== 'undefined' && document.baseURI ? document.baseURI : 'http://localhost/'
const endpoint = new URL('loopforge/api', path)
export async function rpc(action, payload, signal) {
  const res = await fetch(endpoint, {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', signal,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ action, payload, requestId: crypto.randomUUID() }),
  })
  const body = await res.json()
  if (!res.ok || !body.ok) throw new Error(body.error?.message || `LoopForge HTTP ${res.status}`)
  return body.data
}
```

`document.baseURI` 在 Web `http://127.0.0.1:53436/` 下解析为同源 `/loopforge/api`。Desktop 的 bridge 是否能转发**所有**自定义同源路径、默认 `required` 准入在 dsh-app/自定义协议下是否拿到 Peer，本轮只读到 webserver/第三方用法，**没有实际从页面请求验证**；实现后必须真实点一次读与一次写，不能仅由“已注册路由”推断。如果 Desktop 不受支持，先保留普通 Web 验证并报告限制，不要偷偷把业务路由改 anonymous。

### 3.4 通路选择结论

| 通路 | 谁可调用 | 对本产品的判断 |
|---|---|---|
| Client → 本包 `webServer` prefix JSON | 同源管理页；默认需准入 Peer | **首选**：与 Session 无关，可做 runs、gate、设置全量 RPC；退出/刷新不丢 |
| `host.call` | 仅 dynamic package 自己的 Host/Client half | **不用**：持久 bundle 没有该保证，安装/重启语义也不同 |
| `ctx.commands` + `ctx.remote.commands.execute` | 需要活动 Agent 的命令适配器 | 仅可选斜杠命令；不作为管理页唯一通路，也不让工具代用户批 gate |
| 第三方 `/sidebar/api` 或自定义 `@Remote` | 取决于该插件/生成注册 | **不耦合**：私有、可能因未启用/升级消失；仅作形状参考 |

推荐实现边界：Host 业务服务是唯一状态机；`loopforge_*` 工具、`/loopforge/api` 动作、将来的斜杠命令都薄适配到它。用户批准/拒绝 gate 只有获准入 UI 的用户动作可直接改，Agent 工具只能申请或查询 gate，不能自行批准；即使管理页与工具共用 dispatch 入口，也在入口按调用者类型强制这一约束。事件和 artifact 的读取校验 run 归属，不提供任意路径代理。

## 4. Client 模块、slots 与导航

### 4.1 工厂 exact shape

官方模板 `SKILL/templates/decoration/client.js` 与 `SKILL/references/ui-plugin.md`：

```js
window.__ModuleLoader__.load({
  id: 'loopforge-dsh-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    // 组件只用 h(...) 或编译好的 createElement，不需要也禁止另装/另载一份 React。
    function Page(props) { /* ... */ }
    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        const NS = 'loopforge'
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, { zh: { panel: 'LoopForge' }, en: { panel: 'LoopForge' } }), 'loopforge.locale')
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main', key: 'loopforge', locale: NS,
        }, Page))
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist', id: 'loopforge', order: 80, label: () => t('panel'), locale: NS,
        }, function LoopForgeIcon({ size }) {
          return h('svg', { width: size, height: size, viewBox: '0 0 24 24', 'aria-hidden': true },
            h('path', { d: 'M5 5h14v14H5z', fill: 'none', stroke: 'currentColor', strokeWidth: 1.75 }))
        }))
      },
    }
  },
})
```

- 这是标准 **lazy factory**：外层只注册工厂，返回 `{inject,apply}` 给 Client loader；不是在浏览器直接 `export`，也不是 Host 默认导出。无需构建工具即可手写，但若用 JSX 必须编译到 React.createElement 同形的工厂；本轮未验证任何第三方 bundler preset，最稳妥是手写 `h()` 或沿用仓库已有 client 构建链。
- **LIVE** Client Services：`slots.register`、`slots.registerFactory`、`slots.inject(key, callback)`；`layout.selectPanel(panelId|null)`；`locale.register(ns, dicts)`、`locale.bind(ns)`。`inject` 数组是硬依赖，只有页面需要且实际存在的服务才列；slots 回调内的注册随声明方失效/重新声明自动撤销/恢复。
- 不为原生 bundle 假定有 `ctx.slots` 之外的 dynamic Builtin，不把 `require('@deepseek-ai/dsh-client-ui-primitives')` 或其它 Harness Client 包当模块。官方 `practices.md` 明确禁止后者；需要按钮、表格、Modal、Tooltip 时自己写受控 React 与可访问交互，按主题 token 做视觉即可，**不要**从 reference 插件抄 DOM/CSS/组件。

### 4.2 全屏管理页与导航入口

**LIVE** `Slots.listSubTree`：`root → main` 为 `keyed`、`scope:'root'`，用途为 “Central panel selected by sidebar entry id”，keyDomain 开放、`conversation` 已被占用。**DOC/SRC** `PKG/dsh-client-ui-schedule/src/client/index.ts` 与 `PKG/dsh-client-ui-plugin-manager/src/client/index.ts` 都注册了 `main` key 和同 id 的 `sidebar.panellist`；schedule 的 main registration 带 `key:PANEL_ID`，侧栏 registration 带 `id:PANEL_ID, order, label`。

- 选主内容 slot `main`（keyed）做完整管理页面；**不要**替换 `conversation`，不要占 `single` root，不要向 `document.body` 另挂应用或 iframe。`key` 与侧栏条目的 `id` 必须相同（本包用 `'loopforge'`）。
- `sidebar.panellist` 是 root 的 list；owner 给图标 `{size, active}`，侧栏拥有整行 button、标题、选中状态与 `ctx.layout.selectPanel(id)` 点击；我们只需注册匹配 id 的图标组件及 `label`。`ctx.layout.selectPanel('loopforge')` 可程序化进入页面，`null` 回 Conversation（LIVE 方法签名；未在页面替用户点击）。不要手工给该列表加手写导航按钮，也不要读别的插件 DOM 定位。
- `main` 页面级组件在无 Session 时也应可渲染；要处理初始 loading、服务不可用、请求取消、空列表与错误态。切换全局页/侧栏 collapsed 或 locale 切换可能重挂载/重渲染，状态存 Host，不把运行事实只放组件内存。
- 设置可选 `settings.section` + `settings.section.icon`（同一 id），并会出现在 DSH Settings/Plugins 的配置入口；`PKG/dsh-client-ui-settings/README.md` 与 `dsh-client-ui-plugin-manager/README.md` 有说明；本轮未 live 枚举其注册细节。若产品设置整合在主页面即可，不必为凑入口同时做两套设置页。

## 5. 主题、图标、locale 与样式

**LIVE** Client `Theme.listTokens`（当前 14 个）：`--dsw-alias-bg-base`、`--dsw-alias-bg-layer-1`、`--dsw-alias-bg-layer-2`、`--dsw-alias-bg-overlay`、`--dsw-alias-border-l1`、`--dsw-alias-border-l2`、`--dsw-alias-brand-primary`、`--dsw-alias-label-primary`、`--dsw-alias-label-secondary`、`--dsw-alias-state-error-primary`、`--dsw-alias-state-idle-primary`、`--dsw-alias-state-success-primary`、`--dsw-alias-state-warn-primary`、`--dsw-specific-sidebar-fill`。它们都要求同时支持 light/dark，应写 `var(--dsw-alias-...)`，不是 `--dsh-*`。管理页底色用 `bg-base/layer-1`，嵌套卡片 `bg-layer-2`，正文 `label-primary/secondary`，边框 `border-l1/l2`，主操作 `brand-primary`，状态用 `state-*`；不要写死白/黑/蓝，也不要把公开 token 改名后私设平行主题。

- 样式可用 React 在组件内渲染 `<style>`（组件作用域、卸载即移除）、inline `style` 或用自己构建链生成带 `loopforge-` 前缀的 CSS，并仅在原生 class 名下保留 token 引用。**不要**直接 import host 的 CSS Module/TSX；它不是稳定插件契约。前者若要全局 CSS，确保不会覆盖宿主元素，不用无范围的 `button{}` 等选择器。`styles.insert` 只见于 dynamic Builtin，勿依赖。
- 图标仅在侧栏组件与自有按钮内手写 SVG：`viewBox` + `currentColor` + `aria-hidden` 或可访问名称；图标大小跟 owner `size`，无需图片库。`./icon` 是包展示元数据图标，和侧栏 inline 图标不是同一机制。
- **LIVE** locale 服务签名含 `register(ns, locale, dict)` 与 `register(ns, dicts)`、`bind(ns)`、`getLocale()` 等；**DOC** `PKG/dsh-client-locale/README.md` 推荐 `ctx.locale.register(ns, { zh, en, ... })`，至少 `zh`、`en`，通过 `bind` 或 slot 注入的 `t` 翻译。所有可见 UI 文案、按钮 title、空态、状态/错误用户文本都从字典来；Host API 的稳定错误码单独返回，Client 再 l10n，不把含动态数据的中文拼成协议。
- 管理页是宿主 UI 的一部分：面板宽度响应、窄侧栏/移动宽度有合理换行或滚动；确认 focus-visible、按钮 label、危险操作二次确认/Escape、开关 `role="switch"` + `aria-checked` 等。官方 `practices.md` 要求长操作有进度条，真实失败可见，不假报成功。禁止 iframe 注入 Host HTML（主题、locale、a11y 都丢）。

## 6. 持久化与设置保存

- **不要把 `ctx.baseDir` / `ctx.dataDir` 当作已验证的业务数据 API**：本轮 live Service/文档没有确认这类字段；Cordis/加载器的基目录也不是产品存储接口。`DSH_PROFILE_DIR` 是用户 profile，`DSH_INSTALL_DIR` 是安装树，二者都不可写（安装/升级会覆盖），更不能由插件手改 profile 的 `cordis.patch.yml`。
- 官方路径库 `PKG/dsh-home-paths/README.md`：优先级 explicit > `$DSH_HOME` > `~/.dsh`；`dshPath(category, ...segments)` 返回绝对路径但不创建目录。要保存的 runs、门禁决定、artifacts、UI 设置用 `data`；可丢弃索引/日志/重建缓存可放 `state`/`cache`。建议：

```js
import { dshPath } from '@deepseek-ai/dsh-home-paths'
const root = dshPath('data', 'loopforge-dsh-plugin')
// mkdir(root,{recursive:true})；run 元数据、事件日志、artifacts 分目录/分文件。
// 先同目录写临时文件并 fsync/close，再 rename 原子替换；限制单文件/artifact 大小与总容量。
```

- Host 是唯一持久化所有者；Client 不写 localStorage 作为真源（locale/临时展开态可本地存），不直接文件访问。每次写前校验状态转换、`expectedRevision`/幂等 `requestId`，拒绝非法改状态；启动时从磁盘恢复并标出中断的 running，不靠内存猜。
- 真正的 **plugin Config**（`config` 行字段、需要 DSH 显示/校验）才走 Config/ConfigEditor。LIVE `configEditor.edit(entry, change)`、`entries()`、`editRow` 等；`SKILL/references/configuration.md` 给出：

```js
const entry = ctx.fiber.entry
const editor = ctx.get('configEditor')
if (entry === undefined || editor === undefined) throw new Error('Configuration cannot be saved in this profile')
await editor.edit(entry, current => ({ ...current, field: value }))
```

  普通字段变更会重启插件以重建 `apply` 状态，只有声明 `.volatile()` 的字段才是原位更新（读 `config.field.get()`）；不要每次 UI 输入都自动 edit。编辑必须传完整 config，编辑器保留用户层/处理并发，拒绝被更高层覆盖；错误要显示，不能说已保存。动态设置如果只是插件自有服务状态，可用自有 `data` JSON 原子写 + revision，这不冒充 DSH profile Config；若要求用户在 DSH 配置页修改，再用 Config schema/editor。密钥应走 credentials 服务，不写普通 JSON/日志（本轮未深入 credentials API）。

## 7. 生命周期、重载与验证

- Host 用 `ctx.effect(() => registration, 'label')` 注册 tools/http/后台任务，`ctx.on` 监听事件；取消定时器、AbortController、文件句柄。Client 在 `apply` 中注册 locale/slot；slot 工具本身负责撤销，显式资源返回 disposer。清理失败不应留下旧路由/旧 Tool；重载后由新 `apply` 重建服务。
- **DOC** `PKG/dsh-hmr/README.md`、`dsh-client-hmr/README.md`、`SKILL/references/host-plugin.md`：已装包在磁盘变化后，下次 profile recomposition 会替换加载；已启用行调用 `plugin_manager set_plugin(enabled:true)` 可强制 recompose（即使原本已启用），这是安装后/改代码后的重载动作。Client bundle 更新由 Client HMR 推到已打开页面；失败的替换不会恢复旧激活，会报 `failed` 并需看页面同步错误/诊断。仅写文件不会自动等于已经重载，若没有 HMR/watch 组合则仍需重启 Host；本轮未启用任何插件，且安装/重载要由主 Agent 做，**不报告“已热更验证”**。
- 验收顺序：`cordis_inspect` Host 确认版本/工具/配置（如需），Client `Slots.listSubTree` 确认 `main` key 与 `sidebar.panellist` occupant 出现；浏览器刷新后实际点击侧栏图标看到整页，切 light/dark、zh/en，再至少做一次从 UI 创建 run→读回列表/事件；确认 unauthorized/错误 payload 被拒绝且状态未变；卸载/禁用后路由与入口消失、运行状态文件仍可恢复。LIVE 本轮只做了 API 读取，**没有做任何端到端写入/渲染验证**。

## 8. 可直接参照的已安装实现与冲突清单

1. `$env:DSH_PROFILE_DIR\node_modules\dsh-better-sidebar\lib\index.js`、`lib\client.js`：真实第三方 bundle，`window.__ModuleLoader__.load` 工厂、`main` + `sidebar.panellist`、自有 `webServer` prefix RPC、样式/生命周期。仅参考加载形状/生命周期/路由；不复制 UI、不改其私有 API。它用 anonymous 的具体路由是为了静态 bundle/选项，不应照搬成业务 API 默认。
2. `PKG/dsh-client-ui-schedule/src/client/index.ts`：官方真实管理页（Task Manager）示范 `ctx.slots.inject('main', → register({name:'main', key:PANEL_ID,...}, TaskManagerPage))`、`sidebar.panellist` 同 id 图标、通过注入回调调用服务，并在 `ctx.effect`/`ctx.on` 管资源。`PKG/dsh-client-ui-plugin-manager/src/client/index.ts` 也注册 `main` 与 `sidebar.panellist`，有 `ctx.layout.selectPanel(PANEL_ID)` 导航实例。
3. `PKG/dsh-experimental-tool-worktree/lib/index.js` + `PKG/dsh-tools/README.md`：官方真实 `defineTool`/`ctx.tools.register` 用法。

**当前实现需重点自查的冲突/风险（按影响排序）**：

- 用 `host.call`、`styles.insert` 或依赖 `Builtin` 当持久 bundle 运行时 → 很可能在真实 Client 不存在；改原生模块 factory + HTTP + React 组件。`React` 用 `require('react')`，不要把 Builtin 的全局 `React` 当 bundle 保证。
- 把私有的 `/sidebar/api`、`ctx.remote` 未验证 namespace 或某插件的私有 `ctx.reflect.provide` 当正式契约 → 会随插件升级/未启用而断；本包自己注册 `/loopforge/api`，统一业务 service。若既有实现已选一个简单 JSON HTTP 路径，维持此路线，不要再引 `@Remote` 生成器。
- 用 `anonymous` 省事、或把 `required` 当完整授权 → 前者暴露本地控制面，后者忽略 run 归属/gate 只能人类批准；来源检查和鉴权是两件事，写入要验证并拒绝非法状态。Desktop bridge 转发和 Peer 准入未实测是最大平台风险，Web 端能通不能代替 Desktop。
- 用 `--dsh-*`、硬编码颜色/暗色假设、直接 require/复制 host 内部组件、或 iframe → 违反对外主题/UI 契约；只用 LIVE 列出的 `--dsw-alias-*` 与自有控制。手写工厂无需额外构建；不要为 JSX 随意加第二份 React。
- 写 `$DSH_PROFILE_DIR`、安装目录、假设 `ctx.dataDir`、把 run/events 只放内存、设置高频走 ConfigEditor → 丢失/覆盖或频繁重启；优先 `dshPath('data',...)` 的 Host 原子存储，真实 Config 才用 ConfigEditor。
- 未验证项：实际 bundle 安装/重载与页面渲染；Desktop 自有路由的 fetch/准入；`peer` 细字段及多用户权限模型；自定义 SSE/流；第三方无构建 client.js 在当前 loader 的实际启动（形状来自官方模板+真实包但本工作区尚未打包）；`settings.section` 细节。上述在实现/最终报告里必须区分“源码已确认”与“实测通过”。
