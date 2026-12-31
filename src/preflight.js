import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { PROVIDER_IDS, PROVIDER_LABELS } from './settings.js';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 5000;
const MAX_DETAIL_LINES = 20;
const GIT_LOCK_FILES = ['index.lock', 'HEAD.lock', 'config.lock', 'packed-refs.lock', 'shallow.lock'];
const GIT_IN_PROGRESS_MARKERS = ['MERGE_HEAD', 'REBASE_HEAD', 'CHERRY_PICK_HEAD', 'BISECT_LOG'];

function isoNow(now) {
  const value = typeof now === 'function' ? now() : now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.now();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date().toISOString() : date.toISOString();
}

function check(id, status, code, message, details) {
  return { id, status, code, message, ...(details !== undefined ? { details } : {}) };
}

async function git(workspace, args) {
  try {
    const out = await execFileAsync('git', ['-C', workspace, ...args], {
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 1024 * 1024,
    });
    return { ok: true, stdout: String(out.stdout ?? ''), stderr: String(out.stderr ?? '') };
  } catch (error) {
    return {
      ok: false,
      spawnError: error?.code === 'ENOENT' || error?.code === 'EACCES',
      exitCode: typeof error?.code === 'number' ? error.code : null,
      stdout: String(error?.stdout ?? ''),
      stderr: String(error?.stderr ?? ''),
      message: error?.message ?? String(error),
    };
  }
}

async function readLockFiles(gitDir) {
  const found = [];
  for (const name of GIT_LOCK_FILES) {
    try {
      await fs.stat(path.join(gitDir, name));
      found.push(name);
    } catch {
      // Absent lock file is the normal case.
    }
  }
  try {
    const entries = await fs.readdir(path.join(gitDir, 'refs'), { recursive: true });
    for (const entry of entries) {
      const normalized = String(entry).replace(/\\/g, '/');
      if (normalized.endsWith('.lock')) found.push(`refs/${normalized}`);
    }
  } catch {
    // No refs directory (or unreadable) means no discoverable ref locks.
  }
  return [...new Set(found)];
}

/**
 * Read-only preflight. It inspects the workspace, git state, target providers
 * and budget/timeout configuration. It never deletes lock files, never cleans
 * or writes the workspace, and never starts a model. Provider detection may
 * only run the same `--version` probe AdapterRegistry already uses.
 */
export async function runPreflight({ workspace, workflow, settings, registry, now } = {}) {
  const safeSettings = settings && typeof settings === 'object' ? settings : {};
  const safeWorkflow = workflow && typeof workflow === 'object' ? workflow : {};
  const checks = [];
  const add = (item) => { checks.push(item); return item; };

  // --- workspace (stat only, no writes) ------------------------------------
  let workspaceUsable = false;
  const workspacePath = typeof workspace === 'string' ? workspace.trim() : '';
  if (!workspacePath) {
    add(check('workspace', 'fail', 'WORKSPACE_MISSING', '未提供工作区路径'));
  } else {
    try {
      const stat = await fs.stat(workspacePath);
      if (!stat.isDirectory()) {
        add(check('workspace', 'fail', 'WORKSPACE_NOT_DIRECTORY', '工作区路径存在但不是目录', { workspace: workspacePath }));
      } else {
        workspaceUsable = true;
        add(check('workspace', 'pass', 'WORKSPACE_OK', '工作区存在且为目录', { workspace: workspacePath }));
      }
    } catch (error) {
      if (error?.code === 'ENOENT') {
        add(check('workspace', 'fail', 'WORKSPACE_MISSING', '工作区路径不存在', { workspace: workspacePath }));
      } else {
        add(check('workspace', 'fail', 'WORKSPACE_UNREADABLE', `无法读取工作区：${error?.code ?? error?.message ?? 'unknown'}`, { workspace: workspacePath }));
      }
    }
  }

  // --- git state (read-only queries) ---------------------------------------
  if (!workspaceUsable) {
    add(check('git.repository', 'unknown', 'GIT_SKIPPED', '工作区不可用，跳过 Git 检查'));
  } else {
    const probe = await git(workspacePath, ['rev-parse', '--is-inside-work-tree']);
    if (!probe.ok) {
      if (probe.spawnError) {
        add(check('git.repository', 'unknown', 'GIT_UNAVAILABLE', '无法启动 git，跳过 Git 检查'));
      } else if (/not a git repository/i.test(probe.stderr)) {
        add(check('git.repository', 'warn', 'GIT_NOT_REPO', '工作区不是 Git 仓库；将以共享工作区执行，不提供 worktree 隔离与基线对比'));
      } else {
        add(check('git.repository', 'unknown', 'GIT_STATUS_UNKNOWN', '无法确认 Git 仓库状态', {
          stderr: probe.stderr.trim().slice(-400),
        }));
      }
    } else if (probe.stdout.trim() !== 'true') {
      add(check('git.repository', 'warn', 'GIT_NOT_REPO', '工作区不是 Git 仓库；将以共享工作区执行，不提供 worktree 隔离与基线对比'));
    } else {
      const gitDirProbe = await git(workspacePath, ['rev-parse', '--absolute-git-dir']);
      const gitDir = gitDirProbe.ok ? gitDirProbe.stdout.trim() : '';
      add(check('git.repository', 'pass', 'GIT_REPO', '工作区是 Git 仓库', gitDir ? { gitDir } : undefined));

      const branchProbe = await git(workspacePath, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
      if (branchProbe.ok && branchProbe.stdout.trim()) {
        add(check('git.branch', 'pass', 'GIT_BRANCH', '已识别当前分支', { branch: branchProbe.stdout.trim() }));
      } else {
        add(check('git.branch', 'warn', 'GIT_DETACHED', '当前处于分离 HEAD 或无法解析分支名'));
      }

      const headProbe = await git(workspacePath, ['rev-parse', '--verify', 'HEAD']);
      if (headProbe.ok && headProbe.stdout.trim()) {
        add(check('git.head', 'pass', 'GIT_HEAD', '已识别 HEAD 提交', { head: headProbe.stdout.trim() }));
      } else {
        add(check('git.head', 'warn', 'GIT_NO_HEAD', '仓库尚无提交（HEAD 不存在）'));
      }

      const statusProbe = await git(workspacePath, ['status', '--porcelain=v1', '--untracked-files=all']);
      if (!statusProbe.ok) {
        add(check('git.status', 'unknown', 'GIT_STATUS_UNKNOWN', '无法读取 Git 工作区状态', {
          stderr: statusProbe.stderr.trim().slice(-400),
        }));
      } else {
        const lines = statusProbe.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0);
        if (lines.length === 0) {
          add(check('git.status', 'pass', 'GIT_CLEAN', 'Git 工作区干净'));
        } else {
          add(check('git.status', 'warn', 'GIT_DIRTY', `Git 工作区有 ${lines.length} 项未提交更改），预检不会清理或暂存它们`, {
            count: lines.length,
            files: lines.slice(0, MAX_DETAIL_LINES).map((line) => line.slice(3)),
          }));
        }
      }

      if (gitDir) {
        const locks = await readLockFiles(gitDir);
        if (locks.length) {
          add(check('git.locks', 'warn', 'GIT_LOCK_PRESENT', `检测到 ${locks.length} 个 Git 锁文件；预检不会删除，请确认没有其他 git 进程正在运行`, { files: locks }));
        } else {
          add(check('git.locks', 'pass', 'GIT_NO_LOCKS', '未发现 Git 锁文件'));
        }
        const markers = [];
        for (const marker of GIT_IN_PROGRESS_MARKERS) {
          try {
            await fs.stat(path.join(gitDir, marker));
            markers.push(marker);
          } catch {
            // Marker absent.
          }
        }
        if (markers.length) {
          add(check('git.operation', 'warn', 'GIT_OPERATION_IN_PROGRESS', 'Git 存在未完成的合并/变基等操作', { markers }));
        } else {
          add(check('git.operation', 'pass', 'GIT_IDLE', '未发现进行中的 Git 合并或变基'));
        }
      } else {
        add(check('git.locks', 'unknown', 'GIT_STATUS_UNKNOWN', '无法定位 Git 元数据目录，跳过锁文件检查'));
      }
    }
  }

  // --- target providers (installed / enabled / auth unknown) ----------------
  const nodes = Array.isArray(safeWorkflow.nodes) ? safeWorkflow.nodes : [];
  const targets = new Set();
  let autoUsed = false;
  let hasAgentNodes = false;
  for (const node of nodes) {
    if (!node || node.type !== 'agent') continue;
    hasAgentNodes = true;
    const requested = typeof node.provider === 'string' && node.provider ? node.provider : 'auto';
    if (requested === 'auto') autoUsed = true;
    else targets.add(requested);
  }
  const executionProvider = typeof safeWorkflow.execution?.provider === 'string' ? safeWorkflow.execution.provider : '';
  if (executionProvider) {
    if (executionProvider === 'auto') autoUsed = true;
    else targets.add(executionProvider);
  }
  const defaultProvider = typeof safeSettings.defaultProvider === 'string' ? safeSettings.defaultProvider : 'auto';
  if (autoUsed && defaultProvider !== 'auto') targets.add(defaultProvider);
  // No concrete target and no explicit auto node: fall back to the configured
  // default (or auto detection when that default is itself 'auto').
  if (targets.size === 0 && !autoUsed) {
    if (defaultProvider && defaultProvider !== 'auto') targets.add(defaultProvider);
    else autoUsed = true;
  }

  let detection; // undefined = not attempted, null = failed
  const detect = async () => {
    if (detection !== undefined) return detection;
    // Preferred path: the registry's non-spawning locator. Preflight must stay
    // read-only, so it never invokes `detectAll` (which spawns `<cli> --version`
    // and would add observable subprocesses to a run that never asked for one).
    if (registry && typeof registry.locateAll === 'function') {
      try {
        const entries = registry.locateAll(safeSettings);
        detection = Array.isArray(entries) ? entries : null;
      } catch {
        detection = null;
      }
      return detection;
    }
    if (!registry || typeof registry.detectAll !== 'function') {
      detection = null;
      return detection;
    }
    try {
      const entries = await registry.detectAll(safeSettings);
      detection = Array.isArray(entries) ? entries : null;
    } catch {
      detection = null;
    }
    return detection;
  };

  for (const id of targets) {
    const label = PROVIDER_LABELS[id] ?? id;
    if (id === 'mock') {
      add(check(`provider.${id}`, 'pass', 'PROVIDER_OK', 'mock 执行器内置可用', { provider: id, source: 'built-in' }));
      continue;
    }
    const custom = typeof registry?.getProvider === 'function' ? registry.getProvider(id) : null;
    const config = safeSettings.providers?.[id] ?? {};
    if (config.enabled === false) {
      add(check(`provider.${id}`, 'fail', 'PROVIDER_DISABLED', `执行器 ${label} 已在设置中禁用`, { provider: id }));
      continue;
    }
    if (custom) {
      add(check(`provider.${id}`, 'pass', 'PROVIDER_OK', `扩展执行器 ${label} 已注册`, { provider: id, source: 'extension' }));
      continue;
    }
    if (!PROVIDER_IDS.includes(id)) {
      add(check(`provider.${id}`, 'fail', 'UNKNOWN_PROVIDER', `未知执行器：${id}`, { provider: id }));
      continue;
    }
    const detected = await detect();
    if (!detected) {
      add(check(`provider.${id}`, 'unknown', 'PROVIDER_STATUS_UNKNOWN', `无法确认执行器 ${label} 的安装/启用状态`, { provider: id }));
      continue;
    }
    const entry = detected.find((item) => item && item.id === id);
    if (!entry) {
      add(check(`provider.${id}`, 'unknown', 'PROVIDER_STATUS_UNKNOWN', `执行器检测结果中缺少 ${label}`, { provider: id }));
      continue;
    }
    if (entry.enabled === false) {
      add(check(`provider.${id}`, 'fail', 'PROVIDER_DISABLED', `执行器 ${label} 已在设置中禁用`, { provider: id }));
      continue;
    }
    if (!entry.installed || entry.available === false) {
      add(check(`provider.${id}`, 'fail', 'PROVIDER_NOT_INSTALLED', `未找到可用的执行器 ${label}${entry.reason ? `：${entry.reason}` : ''}`, {
        provider: id,
        installed: entry.installed === true,
        reason: entry.reason ?? '',
      }));
      continue;
    }
    add(check(`provider.${id}`, 'pass', 'PROVIDER_OK', `执行器 ${label} 已安装并启用`, {
      provider: id,
      version: entry.version ?? '',
      path: entry.path ?? '',
    }));
    add(check(`provider.${id}.auth`, 'unknown', 'AUTH_UNKNOWN', `无法只读确认 ${label} 的登录/鉴权状态；执行时若未登录将由 CLI 报告`, { provider: id }));
  }

  if (autoUsed && targets.size === 0) {
    const detected = await detect();
    if (!detected) {
      add(check('provider.auto', 'unknown', 'PROVIDER_STATUS_UNKNOWN', '无法确认自动选择执行器的可用性'));
    } else {
      const available = detected.filter((item) => item && item.id !== 'mock' && item.available === true && item.installed !== false && item.enabled !== false
        && safeSettings.providers?.[item.id]?.enabled !== false);
      if (available.length === 0) {
        add(check('provider.auto', 'fail', 'NO_PROVIDER', '没有可用的 Agent CLI；请安装并启用 Claude Code、Codex、OpenCode 或 DSH，或指定可执行文件'));
      } else {
        add(check('provider.auto', 'pass', 'PROVIDER_AUTO', `自动选择执行器时将使用 ${available[0].label ?? available[0].id}`, {
          available: available.map((item) => item.id),
          chosen: available[0].id,
        }));
      }
    }
  }

  // --- budget / timeout -----------------------------------------------------
  const policy = safeWorkflow.policy && typeof safeWorkflow.policy === 'object' ? safeWorkflow.policy : {};
  const budget = policy.maxTokensPerRun ?? safeSettings.maxTokensPerRun ?? 0;
  if (typeof budget !== 'number' || !Number.isFinite(budget) || budget < 0) {
    add(check('budget.tokens', 'fail', 'BUDGET_INVALID', '单次运行 Token 预算配置无效（必须为非负数字）', { maxTokensPerRun: budget ?? null }));
  } else if (budget === 0) {
    add(check('budget.tokens', 'warn', 'BUDGET_UNLIMITED', '未设置单次运行 Token 预算上限（maxTokensPerRun=0）', { maxTokensPerRun: 0 }));
  } else {
    add(check('budget.tokens', 'pass', 'BUDGET_SET', '已设置单次运行 Token 预算上限', { maxTokensPerRun: budget }));
  }

  const nodeTimeoutSec = policy.nodeTimeoutSec ?? safeSettings.nodeTimeoutSec ?? 1800;
  const idleTimeoutSec = policy.idleTimeoutSec ?? safeSettings.idleTimeoutSec ?? 300;
  const timeoutInvalid = typeof nodeTimeoutSec !== 'number' || !Number.isFinite(nodeTimeoutSec) || nodeTimeoutSec <= 0
    || typeof idleTimeoutSec !== 'number' || !Number.isFinite(idleTimeoutSec) || idleTimeoutSec <= 0;
  if (timeoutInvalid) {
    add(check('timeout', 'fail', 'TIMEOUT_INVALID', '节点/空闲超时配置无效（必须为正数秒）', { nodeTimeoutSec: nodeTimeoutSec ?? null, idleTimeoutSec: idleTimeoutSec ?? null }));
  } else {
    add(check('timeout', 'pass', 'TIMEOUT_SET', '已配置节点与空闲超时', { nodeTimeoutSec, idleTimeoutSec }));
  }

  const warnings = checks.filter((item) => item.status === 'warn').map((item) => item.code);
  const blocking = checks.filter((item) => item.status === 'fail').map((item) => item.code);
  return {
    at: isoNow(now),
    checks,
    ok: blocking.length === 0,
    warnings,
    blocking,
  };
}

// ---------------------------------------------------------------------------
// Failure summary (design 2.4). The mapping is fixed and data-only: it never
// produces executable commands, only stable labels the UI may render.
// ---------------------------------------------------------------------------

const SUGGESTIONS = {
  CHECK_PROVIDER_SETTINGS: { code: 'CHECK_PROVIDER_SETTINGS', label: '检查执行器设置中的模型与推理强度配置' },
  SWITCH_PROVIDER: { code: 'SWITCH_PROVIDER', label: '改用支持该能力的执行器，或移除显式的模型/推理强度请求' },
  INSTALL_OR_CONFIGURE_PROVIDER: { code: 'INSTALL_OR_CONFIGURE_PROVIDER', label: '安装对应 CLI，或在设置中修正可执行文件路径' },
  ENABLE_PROVIDER: { code: 'ENABLE_PROVIDER', label: '在设置中启用该执行器' },
  RETRY_NODE: { code: 'RETRY_NODE', label: '检查错误详情后重试该节点' },
  VIEW_ARTIFACTS: { code: 'VIEW_ARTIFACTS', label: '查看节点产物与 stderr 日志以定位原因' },
  CHECK_WORKSPACE: { code: 'CHECK_WORKSPACE', label: '检查工作区路径与 Git 状态' },
  ADJUST_BUDGET: { code: 'ADJUST_BUDGET', label: '提高单次运行 Token 预算上限，或缩小任务范围后重试' },
  SHORTEN_CONTEXT: { code: 'SHORTEN_CONTEXT', label: '缩短对话上下文或改用支持 stdin 的输入方式' },
  ADJUST_TIMEOUT: { code: 'ADJUST_TIMEOUT', label: '提高节点超时设置或缩小节点任务范围' },
};

function s(...codes) {
  return codes.map((code) => SUGGESTIONS[code]);
}

// code -> { kind, category, title, retryable }
const FAILURE_MAP = {
  // provider / capability configuration
  UNKNOWN_PROVIDER: { kind: 'provider', category: 'configuration', title: '未知执行器', retryable: false, suggestions: s('CHECK_PROVIDER_SETTINGS') },
  NO_PROVIDER: { kind: 'provider', category: 'configuration', title: '没有可用的执行器', retryable: false, suggestions: s('INSTALL_OR_CONFIGURE_PROVIDER') },
  PROVIDER_DISABLED: { kind: 'provider', category: 'configuration', title: '执行器已禁用', retryable: false, suggestions: s('ENABLE_PROVIDER') },
  PROVIDER_NOT_FOUND: { kind: 'provider', category: 'configuration', title: '找不到执行器可执行文件', retryable: false, suggestions: s('INSTALL_OR_CONFIGURE_PROVIDER') },
  UNSAFE_WRAPPER: { kind: 'provider', category: 'configuration', title: '执行器启动包装器不安全', retryable: false, suggestions: s('INSTALL_OR_CONFIGURE_PROVIDER') },
  MODEL_UNSUPPORTED: { kind: 'provider', category: 'configuration', title: '执行器不支持请求的模型', retryable: false, suggestions: s('SWITCH_PROVIDER', 'CHECK_PROVIDER_SETTINGS') },
  EFFORT_UNSUPPORTED: { kind: 'provider', category: 'configuration', title: '执行器不支持请求的推理强度', retryable: false, suggestions: s('SWITCH_PROVIDER', 'CHECK_PROVIDER_SETTINGS') },
  PROMPT_TOO_LONG: { kind: 'provider', category: 'configuration', title: '提示词超出执行器限制', retryable: false, suggestions: s('SHORTEN_CONTEXT') },
  // execution environment
  CLI_FAILED: { kind: 'execution', category: 'environment', title: '执行器 CLI 执行失败', retryable: true, suggestions: s('RETRY_NODE', 'VIEW_ARTIFACTS') },
  PROTOCOL_ERROR: { kind: 'execution', category: 'environment', title: '执行器输出协议异常', retryable: true, suggestions: s('RETRY_NODE', 'VIEW_ARTIFACTS') },
  OUTPUT_LIMIT: { kind: 'execution', category: 'environment', title: '执行器输出超过上限', retryable: true, suggestions: s('VIEW_ARTIFACTS') },
  ABORTED: { kind: 'execution', category: 'transient', title: '执行被中止', retryable: true, suggestions: s('RETRY_NODE') },
  TIMEOUT: { kind: 'timeout', category: 'transient', title: '节点执行超时', retryable: true, suggestions: s('ADJUST_TIMEOUT', 'RETRY_NODE') },
  AGENT_REPORTED_FAILURE: { kind: 'execution', category: 'agent', title: 'Agent 报告执行失败', retryable: true, suggestions: s('RETRY_NODE', 'VIEW_ARTIFACTS') },
  AGENT_REQUESTED_HUMAN: { kind: 'execution', category: 'agent', title: 'Agent 请求人工介入', retryable: false, suggestions: s('VIEW_ARTIFACTS') },
  REVIEW_FINDING: { kind: 'execution', category: 'agent', title: '评审发现未通过项', retryable: true, suggestions: s('RETRY_NODE', 'VIEW_ARTIFACTS') },
  REWORK_REWIND_FAILED: { kind: 'execution', category: 'environment', title: '返工回退失败', retryable: true, suggestions: s('VIEW_ARTIFACTS') },
  // script
  SCRIPT_FAILED: { kind: 'script', category: 'execution', title: '脚本节点执行失败', retryable: true, suggestions: s('VIEW_ARTIFACTS', 'RETRY_NODE') },
  SCRIPT_DISABLED: { kind: 'script', category: 'configuration', title: '脚本节点未启用', retryable: false, suggestions: s('CHECK_PROVIDER_SETTINGS') },
  // artifacts
  ARTIFACT_MISSING: { kind: 'artifact', category: 'execution', title: '缺少必需产物', retryable: true, suggestions: s('VIEW_ARTIFACTS', 'RETRY_NODE') },
  MISSING_ARTIFACT: { kind: 'artifact', category: 'execution', title: '缺少必需产物', retryable: true, suggestions: s('VIEW_ARTIFACTS', 'RETRY_NODE') },
  ARTIFACT_INVALID: { kind: 'artifact', category: 'execution', title: '产物无效', retryable: true, suggestions: s('VIEW_ARTIFACTS') },
  ARTIFACT_NOT_FOUND: { kind: 'artifact', category: 'execution', title: '找不到产物', retryable: true, suggestions: s('VIEW_ARTIFACTS') },
  ARTIFACT_TOO_LARGE: { kind: 'artifact', category: 'execution', title: '产物超过大小上限', retryable: true, suggestions: s('VIEW_ARTIFACTS') },
  ARTIFACT_ESCAPE: { kind: 'artifact', category: 'policy', title: '产物路径越出允许目录', retryable: false, suggestions: s('VIEW_ARTIFACTS') },
  // budget
  BUDGET_EXCEEDED: { kind: 'budget', category: 'budget', title: 'Token 预算已耗尽', retryable: false, suggestions: s('ADJUST_BUDGET') },
  // workspace
  WORKSPACE_REQUIRED: { kind: 'workspace', category: 'configuration', title: '缺少工作区', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  WORKSPACE_NOT_FOUND: { kind: 'workspace', category: 'configuration', title: '工作区不存在', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  WORKSPACE_NOT_DIRECTORY: { kind: 'workspace', category: 'configuration', title: '工作区不是目录', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  INVALID_WORKSPACE: { kind: 'workspace', category: 'configuration', title: '工作区配置无效', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  WORKSPACE_SETUP_FAILED: { kind: 'workspace', category: 'environment', title: '工作区准备失败', retryable: true, suggestions: s('CHECK_WORKSPACE') },
  PATH_ESCAPE: { kind: 'workspace', category: 'policy', title: '路径越出允许目录', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  READ_ONLY_VIOLATION: { kind: 'workspace', category: 'policy', title: '只读节点试图修改工作区', retryable: false, suggestions: s('VIEW_ARTIFACTS') },
  MERGE_CONFLICT: { kind: 'workspace', category: 'environment', title: '工作区合并发生冲突', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  // errno style
  ENOENT: { kind: 'environment', category: 'environment', title: '所需的文件或命令不存在', retryable: false, suggestions: s('INSTALL_OR_CONFIGURE_PROVIDER') },
  EACCES: { kind: 'environment', category: 'environment', title: '没有执行或读取权限', retryable: false, suggestions: s('INSTALL_OR_CONFIGURE_PROVIDER') },
  EPERM: { kind: 'environment', category: 'environment', title: '操作被系统拒绝', retryable: false, suggestions: s('CHECK_WORKSPACE') },
  ETIMEDOUT: { kind: 'timeout', category: 'transient', title: '操作超时', retryable: true, suggestions: s('ADJUST_TIMEOUT', 'RETRY_NODE') },
};

const DEFAULT_FAILURE = {
  kind: 'runtime',
  category: 'unknown',
  title: '执行失败',
  retryable: false,
  suggestions: s('VIEW_ARTIFACTS'),
};

/**
 * Build the stable failureSummary DTO. Raw error text and artifact ids are
 * always preserved in `evidence`; only data-shaped labels are produced, never
 * runnable commands.
 */
export function buildFailureSummary({ error, node, run } = {}) {
  const rawMessage = typeof error === 'string'
    ? error
    : (typeof error?.message === 'string' && error.message)
      || (typeof node?.error === 'string' && node.error)
      || (error == null ? '未知错误' : String(error));
  const rawCode = typeof error === 'object' && error && typeof error.code === 'string' && error.code
    ? error.code
    : typeof node?.errorCode === 'string' && node.errorCode
      ? node.errorCode
      : '';
  const code = rawCode || 'UNKNOWN_ERROR';
  const mapped = FAILURE_MAP[code] ?? DEFAULT_FAILURE;
  const nodeId = node?.id ?? null;
  const attempt = Number.isInteger(node?.attempt) ? node.attempt : null;

  const artifactIds = [];
  const pushId = (id) => {
    if (typeof id === 'string' && id && !artifactIds.includes(id)) artifactIds.push(id);
  };
  for (const id of Array.isArray(node?.artifacts) ? node.artifacts : []) {
    if (typeof id === 'string') pushId(id);
    else if (id && typeof id.id === 'string') pushId(id.id);
  }
  if (nodeId) {
    for (const record of Array.isArray(run?.artifacts) ? run.artifacts : []) {
      if (!record || record.nodeId !== nodeId) continue;
      if (attempt !== null && Number.isInteger(record.attempt) && record.attempt !== attempt) continue;
      pushId(record.id);
    }
  }

  const rawError = {
    name: typeof error?.name === 'string' ? error.name : 'Error',
    code: rawCode || null,
    message: rawMessage.slice(0, 12000),
    ...(typeof error?.status === 'number' ? { status: error.status } : {}),
    ...(typeof error?.exitCode === 'number' ? { exitCode: error.exitCode } : {}),
    ...(typeof error?.stderr === 'string' && error.stderr ? { stderr: error.stderr.slice(-4000) } : {}),
  };

  return {
    schemaVersion: 1,
    kind: mapped.kind,
    code,
    category: mapped.category,
    title: mapped.title,
    reason: rawMessage.slice(0, 1200),
    retry: {
      scope: node ? 'node' : run ? 'run' : 'none',
      retryable: mapped.retryable === true,
    },
    evidence: {
      nodeId,
      attempt,
      artifactIds,
      rawError,
    },
    suggestions: mapped.suggestions.map((item) => ({ code: item.code, label: item.label })),
  };
}
