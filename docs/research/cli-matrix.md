# 多 Agent CLI 适配面探测（Windows / Node.js ESM）

> 探测日期：2026-12-24。范围仅为版本、帮助、可执行入口和有界启动测试；**没有登录、没有读取凭据、没有发起任何模型生成请求、没有安装包**。下文的“已验证”指本机帮助或 --version；“LoopForge 参考”指上游源码声明，不代表本机已经端到端跑通。真实任务输出 schema、认证可用性、取消和超时仍须用显式开启的 live smoke 验证。

## 1. 已验证的本机快照

| CLI | helper 报告版本 | 非交互入口 | 结构化 stdout | 本机帮助是否列 timeout |
|---|---|---|---|---|
| claude | Claude Code `2.1.355` | `-p/--print` | `--output-format stream-json`（或 `json`、`text`） | 否 |
| codex | `codex-cli 0.179.0` | `codex exec` | `--json` JSONL；另有 `-o` 文件 | 否 |
| opencode | `1.19.6` | `opencode run [message..]` | `--format json` | 否 |
| dsh | `0.3.0-rc.5` | `dsh --profile headless ...` | `--json` newline-delimited run events | 否 |

运行过的有界命令（PowerShell；均得到退出码 0；只读）：`claude --version`、`codex --version`、`opencode --version`、`dsh --version`；
`claude --help`、`claude auth --help`、`codex --help`、`codex login --help`、`codex exec --help`、`opencode --help`、`opencode run --help`、`opencode providers --help`、`dsh --help`、`dsh headless --help`。
其中 `dsh headless --help` 约 5.3 秒返回，其输出显示实际用法为 `dsh --profile headless [options] [task...]`。`opencode --help` 在退出码 0 的同时向 stderr 打 ASCII banner；不能把“stderr 非空”单独当作失败。

当前 PATH 中没有 `gemini`、`qwen`、`aider`、`cursor-agent`。LoopForge 还列有 CodeBuddy、Cursor、Antigravity、Kimi、Pi、ZCode；它们是参考支持面，不是这台机器的已安装能力，不能显示为可选且可用。

## 2. Windows 二进制解析与启动

`Get-Command claude,codex,opencode,dsh -All` 显示前三个经 nvm 暴露为 `.ps1`、`.cmd` 和无扩展名 shim，`dsh` 为 `.cmd`。PowerShell 能执行它们；直接给 Node 的 `spawn/spawnSync` 传 `.cmd` 不成立：本机 Node 对四个 `.cmd` 的实测是 `status=null`、`error=EINVAL`。
也不要依赖 PowerShell 执行策略或调用可能受策略限制的 `.ps1`。

当前 nvm 根为 `C:\Users\Administrator\AppData\Local\Author Software\nvm\.nodejs`，安装根为 `C:\Users\Administrator\AppData\Local\Programs\DeepSeek Harness`。稳定解析顺序应为：**显式配置的可执行文件 → PATH 上真正的 `.exe` → 已知包的原生入口 → 受控的 `.cmd` 包装**。
不要把用户 PATH 搜索、`where` 文本或 `cmd /c` 拼接作为唯一解析器。

- claude：原生入口为 nvm 根下 `node_modules\@anthropic-ai\claude-code\bin\claude.exe`，可直接 `spawn(path,args,{shell:false})`；`.cmd` 最终也调用它。原生入口 `--version` 实测成功。
- opencode：原生入口为 nvm 根下 `node_modules\opencode-ai\bin\opencode.exe`，可直接 `spawn(...,{shell:false})`；原生入口 `--version` 实测成功。
- codex：当前包入口是 nvm 根下 `node_modules\@openai\codex\bin\codex.js`。已实测 nvm 自带的 `node.exe`（v20.20.0）加 `codex.js --version` 返回 0；PATH 上的系统 Node 是 v26.15.1，不能未测就认定它同样兼容该包。优先选包自带的 v20.20.0；若未来包提供原生 `.exe`，再把它加入候选。
  当前包应把它当作 Node 脚本启动；不要直接执行 `codex.js`，也不要把无扩展名 shim 当原生入口。
- dsh：`dsh.cmd` 位于安装根的 `resources\runtime\cli\bin`；`.cmd` 临时设置 `ELECTRON_RUN_AS_NODE=1`，再用安装根 `DeepSeek Harness.exe --expose-internals <app.asar 内 cli.js> %*`。
  适配器可沿用已实测的启动形状：**仅在该子进程 env 中**设置 `ELECTRON_RUN_AS_NODE=1`，`spawn(harnessExe,['--expose-internals',cliJs,...args],{shell:false})`。这只验证过 `--version`，属于对安装布局的依赖；需做启动探测，失败时报告“dsh 包装布局不兼容”，不要回退到不受控的 shell 字符串。
- 若没有原生入口而只能用 `.cmd`：只传固定、已校验的参数，并用 `process.env.ComSpec||'cmd.exe'` 的 `/d /s /c` 外层引号形式，`windowsVerbatimArguments:true`。本机版本探测实测 `cmd.exe /d /s /c ""<shim>" --version"` 和 `shell:true` 的单条已引用命令都能退出 0；
  后者传数组会触发 DEP0190，且未引用含空格路径实测失败。**绝不要把 prompt 或日志拼进这条命令串**，因为 `& | < > ^ %` 会被 cmd.exe 二次解释；可用 stdin 的任务优先原生入口 + stdin。

## 3. 四个 CLI 的本机帮助事实

### Claude Code

- `-p`（`--print`）是打印模式；`--output-format` 仅打印模式支持 `text`（默认）、`json`、`stream-json`。`--input-format` 支持 `text`、`stream-json`，也仅打印模式；帮助另列 `--include-partial-messages`、`--verbose`、`--json-schema`、`--max-budget-usd`。
  本机帮助没有列 `--max-turns`，不要凭旧版经验强制依赖它。
- 权限：`--permission-mode` 可选 `acceptEdits`、`auto`、`bypassPermissions`、`manual`、`dontAsk`、`plan`；另有 `--permission-prompts host|none`、`--dangerously-skip-permissions`、`--allow-dangerously-skip-permissions`。
  `-p` 帮助称其跳过 workspace trust 交互。会话/隔离相关帮助项包括 `--resume`、`--continue`、`--session-id`、`--no-session-persistence`、`--setting-sources`、`--settings`、`--strict-mcp-config`、`--mcp-config`、`--add-dir`、`--tools`、`--allowedTools`、`--disallowedTools`、`--bare`、`--restricted`、`--safe-mode`。
  帮助没有独立 `--cwd`；以子进程 `cwd` 作为工作目录，`--add-dir` 只用于额外目录。
- 认证：只查看了 `claude auth --help`，它列 `login/logout/status`；未运行登录、未运行真实任务，不判断当前是否已登录或额度可用。

### Codex

- 顶层是 `codex [OPTIONS] [PROMPT]` 和子命令；`exec` 是明确的非交互入口。`codex exec --help` 列 `--json`（JSONL 事件到 stdout）、`-o/--output-last-message FILE`、`--output-schema FILE`、`-s/--sandbox read-only|workspace-write|danger-full-access`、`--dangerously-bypass-approvals-and-sandbox`、`-C/--cd DIR`、`--add-dir`、`--skip-git-repo-check`、`--ephemeral`、`--ignore-user-config`、`--color`、`-m/--model`、`-c key=value`，以及 `resume`、`fork`。
- `exec` 帮助明确：没有 positional prompt 或 prompt 为 `-` 时读 stdin；若同时传 prompt 并 pipe stdin，会把 stdin 作为 `<stdin>` 块附给 prompt。因而推荐始终不传 prompt、通过 stdin 传正文，而不是依赖命令行长度。顶层 `-a/--ask-for-approval` 只在顶层帮助中确认；不要把顶层 flag 的可用性直接冒充 `exec` 位置已实测。
- `codex login --help` 列登录及其状态管理；未运行登录、未请求模型，认证状态未验证。

### OpenCode

- `opencode run --help`：message 是 positional array；`--format default|json`，默认 `default`，`json` 输出 raw JSON events；
  另有 `-m provider/model`、`--agent`、`--auto`、`--dir`、`-c/--continue`、`-s/--session`、`--fork`、`--pure`、`-f/--file`、`--variant`、`--thinking`、`--title`、`--attach`、`--port`、`--interactive`。
- 帮助中的 `--auto` 表示自动同意原本需要询问、且未被明确禁止的操作；它是权限放宽，不是沙箱。没有看到独立 sandbox 参数、`--prompt-file` 或 run 的 stdin 契约。不要将顶层远程服务参数 `-p/--password` 当 prompt；它是另一功能。
- `opencode providers --help` 仅显示 `list/login/logout` 等管理帮助；未运行这些子命令，不导出 provider 配置或凭据。

### DSH

- 顶层 `dsh --help` 是 profile 启动器，示例 `dsh headless "run the tests"`；headless 的实际 Usage 为 `dsh --profile headless [options] [task...]`。任务给一次就退出，答案走 stdout、诊断走 stderr。多个 task 词自动以空格拼接；task 为 `-` 时从 stdin 读取。
  适配器使用**无位置 prompt 参数且 stdin 提供正文**的通道时，应实际验证当前版本是否接受空任务参数；LoopForge 参考路径明确以这种形式发送长 prompt。
- `--json` 输出逐行 run events 到 stdout，而非单独 final message；`--session-id ID` 指定会话；`--permission-mode PRESET` 设置权限；`--approval-policy ask|never`；`--add-dir PATH` 在 workspace-write 下添加额外物理绝对目录，可重复。帮助没有枚举权限 preset，不能据 help 擅自宣称全部预设；
  LoopForge 使用 `read-only` 与 `danger-full-access`，应作为兼容性 smoke 项。未探测 DSH 认证状态。

## 4. LoopForge 源码参考（只读）

`D:\code\github\Tencent\LoopForge\internal\runner\detect.go:36-60` 的 provider 如下。detect 负责发现与版本探测；不等于所有 provider 都能由早期 `runner.providerArgv` 构造调用。

| provider kind | 默认二进制 | 典型 headless 参数（上游实现，非本机验证） | 解析适配器 |
|---|---|---|---|
| `claude-code` | `claude` | `-p --output-format stream-json --verbose`；隔离模式强制 `--permission-mode bypassPermissions`、`--strict-mcp-config` | anthropic-stream-v1 |
| `codex` | `codex` | `exec --json -s workspace-write --skip-git-repo-check`；外层已沙箱时可设内部 `danger-full-access` | codex-jsonl-v1 |
| `codebuddy` | `codebuddy` | `-p --input-format stream-json --output-format stream-json --include-partial-messages -y --setting-sources none` 等 | anthropic-stream-v1 |
| `opencode` | `opencode` | `run --format json --thinking`，可选 `-m`、`-s`、`--variant`、`--file`，有图时补 `--` | agent-cli-stream-v1（openCodeStream） |
| `cursor` | `cursor-agent` | `-p --output-format stream-json --stream-partial-output --trust --force --approve-mcps`，可选 `--model`、`--resume` | 同上（cursorStream） |
| `agy` | `agy` | `--output-format stream-json --dangerously-skip-permissions --disable-slash-commands`，可选 `--model`、`--effort`、`--conversation` | 同上（antigravityStream） |
| `kimi` | `kimi` | `--output-format stream-json`，可选 `-S`、`--agent-file`；短任务用 `-p <prompt>` | 同上（kimiStream） |
| `pi` | `pi` | `--mode json --session-id ...`，可选 `--model`、`--thinking`、`--tools` | 同上（piStream） |
| `dsh` | `dsh` | `--profile headless --json --permission-mode read-only` 或 `danger-full-access`，`--approval-policy never`，可选 `--session-id` | 同上（dshStream） |
| `zcode` | `zcode` | `--output-format stream-json --mode yolo --no-color --disallowed-tools ...`，可选 `--prompt`、`--attach`、`--resume` | 同上（zcodeStream） |
| `mock` | 无（内建进程内） | 不启动外部 CLI；用于端到端流程验收 | LoopForge 内建路径 |
| `terminal` | 无（内建） | 远程终端的 shell 命令能力，不是通用 headless Agent CLI | 不走 Agent CLI 流解析 |

参考位置：`internal\runtime\provider_agentcli.go:172-380`、`agent_cli.go:26-37`、`protocol.go:160-174`、`agent_cli_stream.go:194-380,1032-1136`、`provider.go:105-142`。
`detect.go` 的额外搜索位置包含 `~/.local/bin`、`~/bin`、Homebrew、`/usr/local/bin` 和 nvm 各版本 `bin`；版本探测 5 秒超时，仅取首行并截到 128 字符。这些是类 Unix 服务 PATH 的补强，Windows 仍需上文原生入口策略。

关键的参考事实：

- `protocol.go:273-303`：只对 `process.stdout` 的 `stream-json/jsonl` 逐行按协议解析，原生 Claude/Codex 直通，其余 agent-cli 先由 `NewAgentCLITranslator(kind)` 转成 Claude 风格事件；非 JSON 或其它通道保留为普通事件。
  `protocol.go:320-409` 接受 Claude 的 `system.init`、`stream_event`、`assistant`（text/tool_use）、`user`（tool_result）、`error`、`result`；`result` 的 `result/is_error/usage/total_cost_usd/duration_ms/num_turns` 是终态与费用依据。
- `protocol.go:465-539` 接受 Codex 的 `thread.started`、`turn.started`、`turn.completed`（usage）、`turn.failed`、`item.started|updated|completed`；
  `agent_message.text` 才收作答案，`reasoning.text` 只作推理，`command_execution`/`tool_call`/`mcp_tool_call` 还可带命令、退出码、聚合输出。不能把任意 item 的 text 都当最终答案。
- OpenCode 的完成型事件位于 `{type,part:{text,...}}` 这类帧内；`part` 上有 text、reasoning、tool_use、step_finish（tokens、reason）等，错误另看 `type:error`。loopforge 会把非 `tool-calls` 的非空结束原因视为终止，并单独识别原生 observer 扩展；普通第三方执行器不应假定这些 loopforge 私有事件存在。
- `agent_cli_stream.go:1032-1136` 的 DSH 翻译见 `type:session`（sessionId）、`type:thinking_delta`/`thinking`、`type:text`（含 `truncated` 的延后输出）、`tool_call`/`tool_result`、`status`（phase=step_end，usage 的 inputTokens/outputTokens/cacheReadTokens/cacheWriteTokens/reasoningTokens）、`error`、`final`。
  `final` 的文本和 `reason.kind` 是成功判定，只有 `completed` 才成功；仅收到 session/text 不等于完成。
- 上游曾为 Claude 的 stream-json 在 `-p` 无条件补 `--verbose`（`provider_claude.go:58-93`），本机只看帮助不能确认强制程度；兼容策略是保留 `--verbose`。另外 `protocol.go:47-95,176-199` 优先使用终态 result，否则最近 assistant 文本；无终帧时 `Finalize` 的兜底不是“成功证明”。
  `internal\engine\observability.go:217` 明确提示退出 0 但没有 result/`agent.completed` 可能是协议中断，应先报协议错误。
- LoopForge 的长 prompt 阈值是 96 KiB（`provider.go:105-142`，面向 Linux 单参数上限）；OpenCode/Pi/DSH 长文本由 stdin Reader 给入，Antigravity 改用 stream-json stdin，ZCode 以附件暂存。这是上游做法，不是这些版本已在本机生成层通过的证据。
  Windows 的 CreateProcess 命令行上限约 32767 UTF-16 码元，程序名和参数都计入（环境块另有长度约束；经 cmd.exe 时还有更小的命令串限制）。Node 用 `shell:false` 时参数仍受该上限约束，不能用“spawn 不用 shell”误解为没有长度限制。大文本应走 stdin 或工作区文件，不能照搬 LoopForge 的 96 KiB 阈值。
- `internal\runner\exec.go` 的上游策略可借鉴：事件约 500ms 合批；stdout/stderr 各自逐行读取，单行上限 1 MiB；活动结果保留尾部 32 KiB；正常退出码取进程码，启动错误用 -1 表示；取消宽限 10s。POSIX 可先向独立进程组发 SIGTERM、宽限后 SIGKILL；
  Windows 该路径直接 `Process.Kill()`，**不会自动清理整个后代进程树**，也没有 Unix 那样可移植的进程组。若不自己建立 Windows Job Object，取消可能留下子进程，实现必须在文档和结果状态里明示。

## 5. 适配器建议与公共契约

建议 provider id 直接使用 `claude-code`、`codex`、`opencode`、`dsh`，另保留 `mock`。二进制的发现与 argv 构建分开：provider 只产 `{file,args,cwd,envPatch,stdinText}`，由 Windows 解析器处理扩展和引用；`shell` 默认 false。依赖注入 `spawn`、时钟与 resolver 便于单测。
能力表是 `discover()` 的运行时结果，包含 `installed/version/helpVerified/headlessReady/authConfigured` 等互相独立状态；`--version` 存在不代表已登录或具备特定 flag，不能混成一个布尔值。

| provider | 已由 help 确认的 argv 骨架 | 工作目录 / 权限策略 | prompt 传递 |
|---|---|---|---|
| claude-code | `-p --output-format stream-json --verbose`，可选 `--include-partial-messages`、`--model`、`--session-id` 等 | `cwd`；调用方显式选 `--permission-mode`，默认采用不自动批准写操作的模式，绕过仅作为显式危险选项 | 短任务可 `-p` 加受控 positional；大文本优先 stream-json stdin（帧见下）并关闭 stdin |
| codex | `exec --json -s <sandbox> --skip-git-repo-check [--ephemeral] -C <workspace>`，不传 prompt | `cwd` + `-C`；默认 `read-only` 或调用方显式 `workspace-write`；bypass flag 不自动启用 | 始终 `exec ... -` 或无 positional，经 stdin 写纯 UTF-8 任务，随后 end；不传 `-` 也已被帮助明确支持 |
| opencode | `run --format json --thinking`，可选 `-m`、`--agent`、`--dir <workspace>`、`-s`、`--pure`、`--variant` | `cwd`；`--dir` 是帮助确认参数；`--auto` 仅显式 opt-in，本机未确认 OS 沙箱，不能代替沙箱 | 短任务在 flags 后 `--` 再给 prompt；长文本优先试 LoopForge 所用的 stdin 通道。若固定版本不接受无 prompt 的 stdin，退到工作区任务文件 + 固定短指示，不拼接 shell 命令 |
| dsh | `--profile headless --json --permission-mode <preset> --approval-policy never`，可选 `--session-id`、`--add-dir` | `cwd`；仅给调用方允许的权限 preset，`--approval-policy never` 时尤其不能偷偷放宽权限；`--add-dir` 仅补额外目录 | 通过 stdin 传正文是上游做法；若空位置参数不被当前版本接受，短版本可用单个 `-`（帮助确认）或显式受控任务，不拼 cmd 串。本机只验证了帮助，须做一次真实 headless smoke |

Claude stdin 的 LoopForge 参考帧是**一行 JSON**：`{"type":"user","message":{"role":"user","content":[{"type":"text","text":"任务正文"}]}}`，配合 `--input-format stream-json`；带图时 content 可再加入合法的 image block。
上游测试 `runner_login_manager_test.go:520` 与 print 模式约定支持这一形状，但本机没有发真实模型验证它。若希望完全只用本机帮助直接证明的通道，短文本可走 `-p` positional，长文本保留 stream-json 方案并标注为待 live smoke，不可谎称已端到端验证。Codex stdin 是帮助明确文档化的；OpenCode、DSH 的 stdin 行为来自上游实现与帮助的组合，分别设置集成门槛。

**输出解析约定**

- stdout 按字节流累积，用 UTF-8 解码并在 `\r?\n` 处分行，处理跨 chunk 的半行、末尾无换行和多字节字符截断；同时加上限（例如单行 1–4 MiB、保留缓冲有限、超限终止或丢弃并标错）。stderr 与 stdout **分流独立消费**，不能只读一个管道以免子进程写满阻塞；stderr 只保留有界尾部和诊断，不直接作为答案。OpenCode banner、进度提示不算失败。
- 每个有效 JSON 行先过各自 reducer，保留 `lastEventType`、`terminalEvent`、`finalText`、工具摘要、sessionId、用量（若字段存在）。不得只取“最后一个非空行”或最后一条日志；结果可能嵌套在 result/final/item/part。不得将 reasoning/thinking、tool stdout、用户输入回显当最终答案。未知事件类型向前兼容为诊断（有界计数），不崩溃；
  坏 JSON 计数保留原文短尾并标记协议噪声。
- 完成条件必须同时看进程退出和协议终态：Claude `result`；Codex `turn.completed`（`turn.failed` 则失败）；OpenCode 正常结束且无 error，最好有非 tool-calls 的 step_finish；DSH `final.reason.kind === "completed"`。明确失败的终态即使退出码 0 也应失败；
  没有匹配当前模式的终态即使退出 0 也标 `protocol_error`/`missing_terminal_event`，不能返回空成功。DSH `truncated:true` 的 text 是中间片，不要重复拼成答案；以 final.text 对齐/覆盖，按 reducer 语义处理。
- 退出码：0 仅进程成功；非 0 一定失败，保留 code。`spawn` 的 error（ENOENT/EINVAL/EACCES）是 `unavailable` 或 `spawn_error`，不是模型失败。Windows 可能没有可靠 signal string；超时与主动取消由**我方计时器/Abort**统一记为 `timed_out`/`cancelled`，并补上最终子进程 exitCode/signal 作为证据，不能依赖 CLI 自报。
  终止宽限后仍未退出应记 `kill_failed` 或类似状态并泄漏告警，不能谎报已 cleanup。
- 取消/超时：四个 CLI 帮助均未见原生 timeout/cancel flag；由宿主管理 `AbortSignal`、总超时、无输出停滞计时。POSIX 用 detached 进程组并终止整组；Windows 用 Job Object（KILL_ON_JOB_CLOSE）等系统机制跟踪后代并幂等终止。取消后仍收尾 stdout/stderr、释放 fd/临时目录，状态收敛一次。
  不要用 shell `timeout`/`taskkill` 拼接未校验参数；实现 `taskkill /T` 前须确认目标 PID 是自己刚启动的子进程。
- 认证：只依赖 CLI 自身现有登录/配置，不读取、转储、记录 token、凭据文件内容或敏感 env；不自动触发 login，不把秘密作为 argv（进程列表可见）。错误诊断做长度限制及敏感模式脱敏，给出可解释的“未登录/权限拒绝/额度耗尽/未知模型”等类别；若只能拿到 stderr，则保留受限尾部和原始退出码，明确未识别。
  不同 provider 的私有 HOME/配置隔离是上游提高隔离性的做法，本轮未修改用户配置，适配器默认不能用危险 env 覆盖生产凭据。

**各 reducer 的最低要求与未验证项**

- Claude：优先完整 assistant text，result 成功终态用 `result` 字段覆盖，失败看 `is_error`；partial 只有增量，不能把每个 delta 重复当最终。`system.init` 提 sessionId，工具只在 tool_use/tool_result 成对汇总。`--output-format json` 的非流式对象是另一路径，不可与 JSONL 混解析。帮助未证实超时；真实错误文案/认证状态待测。
- Codex：终态是 `turn.completed`/`turn.failed`，不是 `thread.started` 或任意 item.completed；最终答案只取 agent_message 的完整 text，工具 item 的 output 不是答案。usage 看 turn.completed.usage，但实际单位/字段需保存样本验证。stdin 与 `-s` 只在本机帮助层确认，**未运行 exec**；
  Windows 下沙箱实际强制力度和后代取消需 live 测试。
- OpenCode：读取 `type:error`，保留可解析的嵌套错误消息；文本/reasoning 来自 part；tool_use 的 state 有 status、input、output/error；step_finish 的 tokens/reason 用于用量和完成判定。不要假定有 `result` 字段，除非当前版本或显式启用的插件确实产生。真实事件样例、stdin 长 prompt、拒绝权限时的退出码和 `--auto` 行为未实测。
- DSH：兼容顶层 type 的 session、text、thinking_delta、tool_call/tool_result、status(step_end)、error、final；只有 final completed 才成功，缺失 final 即协议错误。LoopForge 还有 loopforge 私有扩展，普通适配器不依赖它们。
  未知 preset、错误 reason.kind、stdout 混入诊断、真实 stdin 行为需要一次固定版本的受控 smoke。

## 6. 无需真实模型的 local mock / test runner

这里设计的是可执行 fixture，而不是新增生产 provider；本轮只提出方案，未实现或运行。它可以走真实 `spawn → pipes → line decoder → reducer → 状态机` 路径，补足 LoopForge 内建 `mock` 作为进程内捷径无法覆盖的 Windows 启动/IO 问题。

1. **测试替身**：新增测试用 Node ESM 脚本（如 `test/fixtures/mock-agent.mjs`），以 `--protocol claude|codex|opencode|dsh`、`--scenario` 和固定示例参数启动；
   resolver 在测试模式被注入为返回 `{file: process.execPath,args:[fixture,...]}`，保留原 provider 的 argv-builder 输出可被断言，或由 fixture 采用“读取 fixture 配置的预期 argv”比对后模拟真实协议。生产 resolver 不接受通过 prompt 注入路径。不要将 mock 暴露成已安装真实 CLI 的能力。
2. **假协议帧**：对每个 CLI 内置与第 5 节字段一致的 canned 事件：Claude 依次 init、partial、assistant、result；Codex 依次 thread.started、turn.started、agent_message/reasoning/tool item、turn.completed；OpenCode 依次 text/reasoning/tool_use/step_finish 或 error；
   DSH 依次 session、thinking_delta、text、status、final。fixture 只打印 JSONL，不需要 API key、网络、模型、真实用户凭据，也不得读取宿主凭据配置。
3. **可复现场景**：`ok`（含中文、emoji、多行答案）；`large`（输入 >200 KiB，以 hash 校验 stdin 无截断）；`split`（故意把 JSON/UTF-8 多字节拆到不同 write chunk，可配短延时检验逐行解码）；`tool`（工具调用文本不得进入最终答案）；`stderr_noise`（stderr 有 banner/诊断但退出 0 且协议完整）；
   `semantic_fail`（退出 0 但 error/turn.failed/final failed）；`nonzero`（非零退出及可诊断 stderr）；`no_terminal`（退出 0 无终态）；`truncated_stream`（半行/坏 JSON）；`hang`（写 ready 后不退出，用于超时/主动取消）；`early_exit`（子进程提前关闭 stdin，检验 EPIPE 不变成未处理 rejection）；
   `unicode_fail_and_oversize`（大诊断行和缓冲上限）。
4. **确定性断言**：runner 返回结构化输出 `{status,provider,exitCode,signal,text,diagnostics,usageEvent?,terminalType,elapsedMs?}`，测试只断言确定性字段，不比对易变耗时文本。
   状态固定枚举 `succeeded/failed/timed_out/cancelled/spawn_error/unavailable/protocol_error`，每个样本确认 finalized 只一次、无 pending 请求、无监听器泄漏、无残留子进程、超长输出有界。原始真实 CLI 的 JSONL 样本后续只作为需求核对依据，不能把未知字段猜成成功。
5. **真实 smoke 隔离**：`mock` 全量跑 CI；真实 CLI 的 generation 只在显式 opt-in（如单独脚本/环境开关）且用户同意后执行单次小预算任务，验证 login、权限、stdin、事件和取消。没有 opt-in 或认证证据时，discover 应报 `installed/helpVerified` 而非 `authenticated`，不得假装已支持。本轮仅完成了第 1 节所列只读探测。

验收底线：对四家都有“版本+help→adapter 能力”的可解释结果；Windows `.cmd` EINVAL、含空格路径、超长 prompt、OOM/大量 stderr、无终帧退出 0、失败终帧退出 0、超时杀子进程树均有单测；真实 CLI 的未验证项明确留在能力矩阵中，提交实现者不得把它们写成已通过端到端测试。
