# loopautogo 发布与 DSH 发现

> 仓库：<https://github.com/namejlt/loopautogo>。包名 **`dsh-loopautogo`**（DSH 生态前缀约定）；
> 显示标题、工具名、侧栏/主页面 key、RPC 前缀与数据目录仍为 `loopautogo`。

## DSH 能发现什么

DSH Plugin Manager 读取 npm 风格 manifest 的 `dsh` 字段；Plugin Market 读取用户配置的
format-1 JSON 索引。本项目同时提供两者：

| 位置 | 作用 |
| --- | --- |
| `package.json` `name: "dsh-loopautogo"` | npm/Git 安装身份；profile dependency 与 bundle 名称（`dsh-` 前缀帮助在 DSH 生态检索中被识别，不是 DSH 强制规则） |
| `package.json` `dsh.bundle.patch: "./cordis.patch.yml"` | 声明这是 DSH bundle；patch 插入 row `loopautogo` |
| `package.json` `dsh.client` | DSH Web 加载 `./client`（`window.__ModuleLoader__.load({ id:'dsh-loopautogo' })`） |
| `package.json` `engines.dsh: "^0.3.0-rc.5"` | DSH 兼容范围；不匹配时安装前拒绝 |
| `package.json` `keywords` / `description` / `repository` | 市场检索词、展示与源码链接 |
| `cordis.patch.yml` | `id: loopautogo`, `name: dsh-loopautogo` |
| `locale/{zh,en}.json` `meta.title/description` | Plugin Manager 卡片与详情展示；显示 title 仍为 `loopautogo` 产品名 |
| `index.json`（仓库根） | DSH Plugin Market **format 1** 索引；Git index source 从默认分支根目录读取 |
| `icon.svg` | 包展示图标；`index.json` 用同一图标的 base64 data URL（Git 索引要求绝对 HTTPS 或 data URL） |

`index.json` 由 `scripts/build-market-index.mjs` 生成，字段遵循已安装的
`@deepseek-ai/dsh-plugin-market-index` 的 format 1：

- `format: 1`, `title`, `description`, `metadata.categories/labels`
- `plugins[0]`: `name:"dsh-loopautogo"`, `title` 仍为 `loopautogo`、`description`（en/zh）、`icon`、`author`、`homepage`、`repository`
- `metadata`: `category`, `keywords`, `labels`
- `versions[0]`: 精确 `version`、Unix 秒 `publishTimestamp`、`source: { type:'git', url, commit }`、`engines.dsh`

## 在 DSH 中添加索引并安装

### 通过 Discover 添加索引源

在 DSH 的 **插件 / Plugins → 发现 / Discover → 管理索引源 / 添加来源** 填入：

```text
git+https://github.com/namejlt/loopautogo.git
```

该 Git source 读取默认分支根 `index.json`。搜索 `loopautogo` 后，DSH 显示的标题、中英描述、
图标、分类/标签与 `^0.3.0-rc.5` 兼容性均来自上面的索引与包元数据。点击安装时，Plugin Manager
使用的目标为：

```text
git+https://github.com/namejlt/loopautogo.git#<index.json 指向的 40 位 commit>
```

也可以让 Agent/API 直接调用 `plugin_manager install_bundle`，`target` 传上述目标，或从本地
clone 目录安装。

### 手动添加索引源（配置位置）

DSH 的 `plugin-market` 行配置位于当前 profile 的 `cordis.patch.yml`，键为 `indexes`（字符串数组）。
优先通过 Discover 界面或插件配置编辑器修改，不要手写覆盖用户 profile 的整份 YAML。开发机上的
实际索引源会写成 `git+https://github.com/namejlt/loopautogo.git`。如果使用其它索引聚合器，可把
本项目根目录 `index.json` 作为直接 JSON URL 或 Git 仓库条目收录；本项目的包名是 `dsh-loopautogo`。

## 发布新版本

`index.json` 通过 Git 安装时要求 40 位 commit，而一个提交无法包含自身的 SHA。因此采用
“代码提交 → 生成并提交索引”的两步发布，稳定且可审计：

1. 修改代码，必要时更新 `package.json` 的 `version`（SemVer）与 `locale` 描述。
2. 运行检查与测试，提交所有代码：

   ```powershell
   node scripts/check-syntax.mjs
   node --test --test-reporter=spec test/*.test.js
   git add -A
   git commit -m "feat: ..."
   ```

3. 用刚提交的 HEAD 生成或刷新市场索引：

   ```powershell
   npm run market:index
   # 等价于：node scripts/build-market-index.mjs
   ```

   脚本读取 `git rev-parse HEAD` 与提交时间，输出根目录 `index.json`。它不修改版本号，不提交。

4. 检查 `index.json` 后单独提交并推送：

   ```powershell
   git add index.json
   git commit -m "chore: refresh loopautogo market index"
   git push origin main
   ```

5. 新索引固定到的就是上一步的功能提交；该提交已包含同一版本的完整运行文件。之后的源码改动
   不会悄悄改变已固定版本，必须重新发布索引才会让 Discover 看到新版本安装目标。

## GitHub 仓库设置

- Description 建议：`DSH plugin: turn conversations into multi-agent CLI workflows with parallel execution, human approval gates and collected artifacts.`
- Topics：`deepseek-harness`、`dsh-plugin`、`dsh-bundle`、`ai-agents`、`multi-agent`、`agent-orchestration`、`human-in-the-loop`、`claude-code`、`codex`、`opencode`。
- 默认分支 `main`；在本机或任意 CI 中运行 `node scripts/check-syntax.mjs` 与
  `node --test --test-reporter=spec test/*.test.js` 即可复核（说明见 [VALIDATION.md](VALIDATION.md)）。
- License MIT（见 [LICENSE](../LICENSE)）。

说明：添加到第三方公共索引目录需要向对应索引仓库贡献条目，不是本仓库能单方面完成的；本仓库自身
已可直接作为 DSH 的 Git index source 被发现和安装，不依赖任何第三方聚合器。
