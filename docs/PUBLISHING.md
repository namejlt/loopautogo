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
| `package.json` `engines.dsh: "^0.3.0-rc.5 || ^0.4.0-rc.2"` | DSH 兼容范围；0.4.0 已在真实 `0.4.0-rc.2` 隔离 profile 验收，0.3.1 为历史兼容基线（矩阵见 [COMPATIBILITY.md](COMPATIBILITY.md)）；不匹配时安装前拒绝 |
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
图标、分类/标签与 `^0.3.0-rc.5 || ^0.4.0-rc.2` 兼容性均来自上面的索引与包元数据。点击安装时，Plugin Manager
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

## 发布新版本（0.4.0 两步索引流程）

`index.json` 通过 Git 安装时要求 40 位 commit，而一个提交无法包含自身的 SHA。因此不能把索引与它指向的
源码塞进同一个提交：必须先提交代码，再用该 commit 生成索引并单独提交索引。`origin` 已配置为
`https://github.com/namejlt/loopautogo.git`（用 `git remote -v` 复核）。以下步骤由有发布权限的维护者执行；
文档作者不改 git 历史、不提交、不推送。

> **0.4.0 发布状态（2027-01-01，除 npm 外发布闭环已完成）**：代码提交为
> `af6433a596d3dfd43fa72b9f1fc258a861442b7a`；`npm run market:index` 已生成 `index.json`（version `0.4.0`、
> commit `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines `^0.3.0-rc.5 || ^0.4.0-rc.2`），
> `market-publish` 3/3；`npm test` 总 188、188 pass / 0 fail / 0 skip（约 98.6 s），`npm run check` 全绿；
> `npm pack --dry-run` 成功（`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed / 1.0 MB unpacked / 47 files）。
> 第二笔提交 `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3`（`index.json` 与发布验收记录刷新）已推送至
> `origin/main`（`5a2bd46..f7cd9d1`）；annotated tag `v0.4.0` 指向该提交并已推送；GitHub Release 已创建
> （id `505586113`，<https://github.com/namejlt/loopautogo/releases/tag/v0.4.0>），release notes 为中英文混合
> 摘要，写明 188/188、真实 DSH 0.4 mock 验收与未做真实模型/GitHub 写入/npm 发布的边界。
> **`npm publish` 仍未执行（`npm whoami` 为 `ENEEDAUTH`）**。本次 release closure 文档修订随后提交，不改
> tag 指向。

### 1. 发布前检查（只读）

```powershell
git status --short                 # 发布前复核工作树；除预期的发布文档修订外应干净
git remote -v                                   # 期望 origin 指向 namejlt/loopautogo
git log -1 --oneline                            # 0.4.0 发布时最新为 f7cd9d1（索引提交），父提交是 af6433a
node -p "require('./package.json').version"     # 期望 0.4.0
node -p "require('./package.json').engines.dsh" # ^0.3.0-rc.5 || ^0.4.0-rc.2
npm run check
node --test --test-reporter=dot --test-concurrency=2 test/*.test.js
git tag --list "v0.4.0"                         # 发布前期望为空；0.4.0 现已存在并指向 f7cd9d1
```

确认测试/验收记录见 [VALIDATION.md](VALIDATION.md)（最终 `npm test` 188 / 188 pass / 0 fail / 0 skip，约
98.6 s；`npm run check` 全绿），`package.json` 版本 0.4.0 与 `package-lock.json`（如有）一致。`index.json`
已由第 3 步生成为 0.4.0 并固定 `af6433a596d3dfd43fa72b9f1fc258a861442b7a`，随后与发布验收文档一起进入第二笔
提交 `f7cd9d1` 并推送，tag 与 Release 已完成；本次 release closure 文档修订在发布后另行提交，不改 tag 指向。
`CHANGELOG.md` 已记录 0.4.0 — 2027-01-01 与已验证/未验证边界。发布前不要假报未执行的 npm 发布或真实 GitHub
验收；后续版本仍按上述顺序检查。

### 2. 先提交代码（0.4.0 已完成：`af6433a596d3dfd43fa72b9f1fc258a861442b7a`）

   ```powershell
   git add -A
   git status --short                 # 复核只包含本次代码/测试/文档
   git commit -m "feat: loopautogo 0.4.0"
   git rev-parse HEAD                 # 记下这个 40 位 commit，它将成为索引的 source.commit
   ```

> 0.4.0 的代码提交已完成并推送，commit 为 `af6433a596d3dfd43fa72b9f1fc258a861442b7a`，是索引提交
> `f7cd9d1` 的父提交；以上为可复用的完整步骤。

**注意（适用于后续发布）**：执行第 2 步后、第 4/5 步前尚未推送、尚未打 tag。`git add -A` 前确认没有
`.tmp/`、`DSH_HOME` 隔离 profile、日志或密钥进入提交（这些应被忽略或排除）。

### 3. 生成并检查索引（0.4.0 已执行：version `0.4.0`）

   ```powershell
   npm run market:index
   # 等价于：node scripts/build-market-index.mjs
   git diff --stat
   git diff -- index.json
   git rev-parse HEAD                 # 必须仍等于第 2 步记下的 commit
   ```

脚本读取 `git rev-parse HEAD` 与提交时间，输出根目录 `index.json`：`version` 应为 `0.4.0`，
`source.commit` 应为第 2 步的 40 位完整 commit，`engines.dsh` 为 `^0.3.0-rc.5 || ^0.4.0-rc.2`，
图标为 data URL。它不修改版本号、不提交。**若 `index.json` 仍显示 0.3.1 或旧 commit，说明脚本未在代码提交
后运行或 HEAD 不对，必须修正后重跑，不能继续打 tag。**

> 0.4.0 已执行本步骤：当前 `index.json` 为 version `0.4.0`、commit
> `af6433a596d3dfd43fa72b9f1fc258a861442b7a`、engines `^0.3.0-rc.5 || ^0.4.0-rc.2`，`market-publish`
> 3/3；该文件随后随 `f7cd9d1` 提交并推送。

### 4. 单独提交索引、合并到默认分支并推送（0.4.0 已完成：`f7cd9d1`）

> 0.4.0 已完成本节：`index.json` 与发布验收记录作为第二笔提交
> `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3` 提交并推送至 `origin/main`（`5a2bd46..f7cd9d1`）。本次
> release closure 的文档修订在发布完成后提交，不改 tag 指向；下面命令为后续版本的复用步骤。提交前先看
> `git status --short`，只加入经过复核的文件，不要用未经检查的 `git add -A` 带入 `.tmp/` 或隔离 profile。

   ```powershell
   git add index.json
   git commit -m "chore: refresh loopautogo 0.4.0 market index"
   git status --short                 # 期望干净
   git log --oneline -2               # 最新是 index 提交，其父是 0.4.0 代码提交
   git push origin main
   ```

新索引固定的是代码提交（不是索引提交本身）；该 commit 已包含同一版本的完整运行文件。之后的源码改动
不会悄悄改变已固定版本，必须重新发布索引才会让 Discover 看到新版本安装目标。

### 5. 打 tag、推送 tag、创建 GitHub Release（0.4.0 已完成：`v0.4.0` → `f7cd9d1`）

> 0.4.0 已完成本节：annotated tag `v0.4.0` 已创建并推送（tag object
> `a567ddaa7e5c016d81a3cdf58d0be3dbc7c0b232`，peeled commit
> `f7cd9d11013cb8c8493b4d54ecb6bd0afa9833e3`）；GitHub Release 已创建，id `505586113`，URL
> <https://github.com/namejlt/loopautogo/releases/tag/v0.4.0>。本机 `gh` CLI 未安装，因此该 Release 不是通过
> 本机 `gh release create` 完成，而是由维护者通过可用渠道创建；Release notes 为中英文混合摘要，写明
> 188/188、真实 DSH 0.4 mock 验收与未做真实模型/GitHub 写入/npm 发布的边界。下面命令为后续版本的复用步骤。

```powershell
git tag -a v0.4.0 -m "loopautogo 0.4.0"
git push origin v0.4.0
gh --version                          # 本机未安装 gh 时此处失败，Release 步骤属外部阻塞
gh auth status                        # 需要已有 GitHub 认证；不要在这里输入一次性令牌
gh release create v0.4.0 --title "loopautogo 0.4.0" --notes "DSH 0.4.0-rc.2 兼容；模板参数、模型/Effort、预设、节点重跑、预检、审批收件箱、交付默认 local、历史与审计。验证与未验证边界见 docs/VALIDATION.md。"
```

`v0.4.0` tag 指向索引提交（或明确选择的发布提交，发布说明中写明）；`gh release create` 只在 `gh` 已安装且
已认证时执行。若本机没有 `gh`，可先在 GitHub 网页手动创建 Release，但仍须推送 tag，并在发布说明中引用
`CHANGELOG.md` 与 `VALIDATION.md`。0.4.0 即通过没有本机 `gh` 的渠道创建，状态以 Release id/URL 与远端
tag 引用核对为准。不要将“已推送代码”写成“GitHub Release 已创建”，除非实际观察到成功。本次 release
closure 文档修订随后提交，不改 tag 指向与 Release。

### 6. npm 发布：当前为外部阻塞，不得假报

本项目通过 Git 索引/包名 `dsh-loopautogo` 被发现；npm 发布不是 Git 索引安装的前置条件。0.4.0 已通过
`npm pack --dry-run`（`dsh-loopautogo-0.4.0.tgz`，292.8 kB packed / 1.0 MB unpacked / 47 files）。本轮在本机
实测：

```text
npm whoami
npm error code ENEEDAUTH
npm error need auth This command requires you to be logged in.
npm error To authorize this machine using `npm adduser`
```

因此 **0.4.0 没有执行 `npm publish`，不能声称已发布到 npm**。要完成 npm 渠道，由有 npm 账号权限的维护者在
已登录环境执行并可复现：

```powershell
npm whoami                 # 应输出你的 npm 用户名；ENEEDAUTH 表示仍未认证
npm login                  # 或 npm adduser；在交互终端中由本人输入凭据，不要把 token 写进仓库或文档
npm whoami                 # 再次确认认证成功
npm publish                # 发布 dsh-loopautogo 0.4.0；只在认证成功后执行
npm view dsh-loopautogo version   # 发布后核对 registry 版本（需网络）
```

认证需要账号/令牌与网络，是仓库文档无法替代的外部步骤；未认证时停在上述第一步即可，不阻塞 Git 索引发布，
也不影响 `index.json` 的 commit 固定。若 npm 发布后再更新索引，按第 2–4 步重新固定 npm 版本对应的代码提交。

### 回滚与撤回

- **仅本地/未推送**：保留工作区变更，按需 `git revert <commit>` 或 `git reset --keep <上一个好提交>`；
  不要对有未保存改动的用户仓库执行硬重置。删除本地 tag 用 `git tag -d v0.4.0`（仅在尚未推送时）。
- **索引已推送但新版本有问题**：不要改写已安装用户指向的历史。把 `package.json` 版本升到补丁版（如
  `0.4.1`），修复后提交代码 → `npm run market:index` → 提交索引 → 推送新 tag 与 Release；或把索引的
  `source.commit` 重新固定到已验收的回退提交并单独提交索引。Git 索引按 commit 不可变，旧插件版本仍可安装。
- **已发布的 tag/Release 不可静默移动**：不要 force-push 改写公共 tag 或历史；以新补丁版更正并在 Release
  说明中标注。确需删除远端错误 tag/Release 时由维护者显式操作并通知用户，绝不作为默认回滚。
- **npm 已发布版本**：npm registry 版本不可真正撤回覆盖（unpublish 受策略与时限限制，不可假设可用）；
  以 `npm deprecate dsh-loopautogo@0.4.0 "见 …"` 提示或发布补丁版。未认证时本步骤不适用，也不声称已执行。
- **插件回滚到 0.3.1**：在 DSH 中安装旧索引 commit 指向的 `git+https://github.com/namejlt/loopautogo.git#<旧40位commit>`；
  数据目录兼容，详见 [UPGRADING.md](UPGRADING.md)。回滚不自动删除 0.4.0 新增的 `presets.json`、审计或 run
  的 `delivery` 字段；旧版本可能忽略这些字段，保留备份即可。

## GitHub 仓库设置

- Description 建议：`DSH plugin: turn conversations into multi-agent CLI workflows with parallel execution, human approval gates and collected artifacts.`
- Topics：`deepseek-harness`、`dsh-plugin`、`dsh-bundle`、`ai-agents`、`multi-agent`、`agent-orchestration`、`human-in-the-loop`、`claude-code`、`codex`、`opencode`。
- 默认分支 `main`；在本机或任意 CI 中运行 `npm run check` 与
  `node --test --test-reporter=dot --test-concurrency=2 test/*.test.js` 即可复核（说明见 [VALIDATION.md](VALIDATION.md)）。
- License MIT（见 [LICENSE](../LICENSE)）。

说明：添加到第三方公共索引目录需要向对应索引仓库贡献条目，不是本仓库能单方面完成的；本仓库自身
已可直接作为 DSH 的 Git index source 被发现和安装，不依赖任何第三方聚合器。
