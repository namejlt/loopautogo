import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';

export const DEFAULT_DELIVERY_SETTINGS = Object.freeze({
  mode: 'local',
  remote: 'origin',
  createDraftPr: true,
  createIssue: false,
  watchChecks: false,
});

const SHA256 = (value) => crypto.createHash('sha256').update(String(value)).digest('hex');
const SAFE_REMOTE = /^[A-Za-z0-9][A-Za-z0-9._/-]*$/;
const SAFE_BRANCH = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,200}$/;
const PR_LIST_FIELDS = 'number,url,state,isDraft,title,body,headRefName,headRefOid,baseRefName';
const FULL_VIEW_FIELDS = ['number', 'url', 'state', 'isDraft', 'title', 'headRefName', 'headRefOid', 'baseRefName', 'reviewDecision', 'statusCheckRollup', 'mergeable', 'mergedAt'];
const PR_VIEW_FIELDS = [
  FULL_VIEW_FIELDS.join(','),
  'number,url,state,isDraft,title,headRefName,headRefOid,baseRefName',
  'number,url,state,title',
];
const REPORT_LIMIT = 60000;
const MESSAGE_LIMIT = 500;

class DeliveryError extends Error {
  constructor(code, message, { stage = null, command = null, detail = '' } = {}) {
    super(message);
    this.name = 'DeliveryError';
    this.code = code;
    this.stage = stage;
    this.command = command;
    this.detail = detail;
  }
}

/** Normalize full settings or a bare delivery settings object. Defaults stay local. */
export function normalizeDeliverySettings(input = {}) {
  const raw = input && typeof input === 'object' && input.delivery && typeof input.delivery === 'object'
    ? input.delivery
    : input && typeof input === 'object' && typeof input.mode === 'string' ? input : {};
  const remote = typeof raw.remote === 'string' && raw.remote.trim() ? raw.remote.trim() : DEFAULT_DELIVERY_SETTINGS.remote;
  return {
    mode: raw.mode === 'github' ? 'github' : 'local',
    remote,
    createDraftPr: raw.createDraftPr !== false,
    createIssue: raw.createIssue === true,
    watchChecks: raw.watchChecks === true,
  };
}

/**
 * Parse common GitHub HTTPS/SSH/scp-style remotes without retaining credentials.
 * Returns null for malformed remotes or non-GitHub hosts.
 */
export function parseGitHubRemote(input) {
  if (typeof input !== 'string') return null;
  const raw = input.trim();
  if (!raw) return null;
  let host;
  let pathname;
  if (raw.includes('://')) {
    let url;
    try {
      url = new URL(raw);
    } catch {
      return null;
    }
    if (!['http:', 'https:', 'ssh:', 'git:'].includes(url.protocol)) return null;
    host = url.hostname.toLowerCase();
    pathname = url.pathname;
  } else {
    const match = raw.match(/^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/);
    if (!match) return null;
    host = match[1].toLowerCase();
    pathname = match[2];
  }
  if (!(host === 'github.com' || host.startsWith('github.'))) return null;
  const segments = pathname.replace(/^\/+/, '').replace(/\/+$/, '').split('/').filter(Boolean);
  if (segments.length !== 2) return null;
  let [owner, repo] = segments;
  try {
    owner = decodeURIComponent(owner);
    repo = decodeURIComponent(repo);
  } catch {
    return null;
  }
  if (repo.endsWith('.git')) repo = repo.slice(0, -4);
  const validPart = /^[A-Za-z0-9_.-]+$/;
  if (!validPart.test(owner) || !validPart.test(repo) || ['.', '..'].includes(owner) || ['.', '..'].includes(repo)) return null;
  return { host, owner, repo, slug: `${owner}/${repo}`, webUrl: `https://${host}/${owner}/${repo}` };
}

/** Stable, shell-free branch name for a run. Unsafe ids use a sanitized slug plus hash. */
export function deliveryBranchForRun(runId) {
  const id = String(runId ?? '');
  const plain = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)
    && !id.includes('..') && !id.endsWith('.') && !id.endsWith('.lock');
  if (plain) return `loopautogo/${id}`;
  const digest = SHA256(id).slice(0, 12);
  const slug = id.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/g, '');
  return `loopautogo/${slug ? `${slug}-${digest}` : `run-${digest}`}`;
}

function markerIdForRun(runId) {
  const id = String(runId ?? '');
  return /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id) && !id.includes('--') ? id : SHA256(id).slice(0, 16);
}

export function deliveryMarker(runId) {
  return `<!-- loopautogo:run:${markerIdForRun(runId)} -->`;
}

/**
 * Remove credentials from arbitrary command errors before they are stored or
 * shown. Extra secrets are redacted literally before token patterns run.
 */
export function sanitizeDeliveryError(input, extraSecrets = []) {
  let text = '';
  if (typeof input === 'string') {
    text = input;
  } else if (input instanceof Error) {
    const parts = [];
    if (input.message) parts.push(String(input.message));
    for (const key of ['stderr', 'stdout']) {
      const value = input[key];
      if (value !== undefined && value !== null && String(value).trim()) parts.push(String(value));
    }
    text = parts.join('\n');
  } else if (input && typeof input === 'object') {
    const parts = [];
    for (const key of ['message', 'stderr', 'stdout', 'detail']) {
      if (input[key] !== undefined && input[key] !== null && String(input[key]).trim()) parts.push(String(input[key]));
    }
    text = parts.join('\n');
  } else if (input !== undefined && input !== null) {
    text = String(input);
  }
  if (!text) return '';

  const secrets = Array.isArray(extraSecrets) ? extraSecrets : [extraSecrets];
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 3) text = text.split(secret).join('[REDACTED]');
  }
  text = text.replace(/Authorization\s*[:=]\s*(?:(?:Bearer|Basic|token|Digest)\s+)?[A-Za-z0-9._~+/=-]+/gi, 'Authorization: [REDACTED]');
  text = text.replace(/([a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi, '$1[REDACTED]@');
  text = text.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,})\b/g, '[REDACTED]');
  text = text.replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [REDACTED]');
  text = text.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED]');
  text = text.replace(
    /\b(access[_-]?token|refresh[_-]?token|auth[_-]?token|api[_-]?key|password|passwd|secret|token)\b\s*[:=]\s*["']?[^\s"',;]+/gi,
    '$1=[REDACTED]',
  );
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length >= 3) text = text.split(secret).join('[REDACTED]');
  }
  text = text.replace(/\s+/g, ' ').trim();
  return text.length > MESSAGE_LIMIT ? `${text.slice(0, MESSAGE_LIMIT - 1)}…` : text;
}

/** Summarize gh statusCheckRollup without changing run or delivery success semantics. */
export function summarizeChecks(rollup) {
  if (!Array.isArray(rollup)) return null;
  const summary = { total: rollup.length, passing: 0, failing: 0, pending: 0, unknown: 0, failedChecks: [] };
  for (const item of rollup) {
    if (!item || typeof item !== 'object') {
      summary.unknown += 1;
      continue;
    }
    const isCheckRun = item.__typename === 'CheckRun'
      || (Object.hasOwn(item, 'conclusion') && Object.hasOwn(item, 'status'))
      || (Object.hasOwn(item, 'name') && !Object.hasOwn(item, 'state'));
    let state;
    let name;
    let url;
    if (isCheckRun) {
      const conclusion = String(item.conclusion ?? '').toUpperCase();
      const status = String(item.status ?? '').toUpperCase();
      if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(conclusion)) state = 'passing';
      else if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE', 'STALE'].includes(conclusion)) state = 'failing';
      else if (['IN_PROGRESS', 'QUEUED', 'PENDING', 'WAITING', 'REQUESTED', 'EXPECTED'].includes(status)) state = 'pending';
      else state = 'unknown';
      name = item.name ?? item.context ?? 'check';
      url = item.detailsUrl ?? item.targetUrl ?? null;
    } else {
      const status = String(item.state ?? '').toUpperCase();
      if (['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(status)) state = 'passing';
      else if (['FAILURE', 'ERROR'].includes(status)) state = 'failing';
      else if (['PENDING', 'EXPECTED'].includes(status)) state = 'pending';
      else state = 'unknown';
      name = item.context ?? item.name ?? 'status';
      url = item.targetUrl ?? item.detailsUrl ?? null;
    }
    summary[state] += 1;
    if (state === 'failing' && summary.failedChecks.length < 20) {
      summary.failedChecks.push({
        name,
        status: item.status ?? item.state ?? null,
        conclusion: item.conclusion ?? null,
        url,
      });
    }
  }
  return summary;
}

/**
 * Default production runner: execFile with an argv array, shell disabled,
 * non-interactive environment, a timeout, and a bounded output buffer.
 */
export function execFileDeliveryRunner(command, args, options = {}) {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      ...(options.env ?? {}),
      GIT_TERMINAL_PROMPT: '0',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GCM_INTERACTIVE: 'never',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      NO_COLOR: '1',
    };
    execFile(command, args, {
      cwd: options.cwd,
      env,
      timeout: options.timeout,
      maxBuffer: options.maxBuffer,
      windowsHide: true,
      shell: false,
      encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (error) {
        if (stderr !== undefined) error.stderr = stderr;
        if (error.stdout === undefined) error.stdout = stdout;
        reject(error);
        return;
      }
      resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

function positiveNumber(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function isUnsupportedFieldError(error) {
  const text = `${error?.message ?? ''} ${error?.detail ?? ''}`;
  return /unknown json field|unknown field|could not resolve to a field|invalid field|unsupported|not supported/i.test(text);
}

function isAuthFailure(text) {
  return /not logged in|not logged into|authentication|auth login|bad credentials|requires authentication|to get started with github cli|gh_token|401 unauthorized|403 forbidden/i.test(text);
}

function safeBranchName(branch) {
  return typeof branch === 'string' && SAFE_BRANCH.test(branch)
    && !branch.includes('..') && !branch.includes('//') && !branch.includes('@{')
    && !/[~^:?*[\]\\]/.test(branch) && !branch.endsWith('/') && !branch.endsWith('.') && !branch.endsWith('.lock');
}

function normalizePr(raw, fallback = null) {
  if (!raw || typeof raw !== 'object') return fallback ? { ...fallback } : null;
  const pr = fallback ? { ...fallback } : {};
  for (const key of ['number', 'url', 'state', 'isDraft', 'title', 'headRefName', 'headRefOid', 'baseRefName', 'reviewDecision', 'mergeable', 'mergedAt', 'mergeBlocked']) {
    if (raw[key] !== undefined) pr[key] = raw[key];
  }
  if (pr.number !== undefined && pr.number !== null) pr.number = Number(pr.number);
  if (typeof raw.body === 'string') pr.body = raw.body;
  if (raw.statusCheckRollup !== undefined) pr.checks = summarizeChecks(raw.statusCheckRollup);
  else if (!Object.hasOwn(pr, 'checks')) pr.checks = null;
  return pr;
}

function normalizeIssue(raw) {
  return {
    number: Number(raw.number),
    url: raw.url ?? null,
    state: raw.state ?? null,
    title: raw.title ?? null,
  };
}

function parseUrlNumber(text, pattern) {
  const single = new RegExp(pattern.source, pattern.flags.replace(/g/g, ''));
  const match = String(text ?? '').match(single);
  return match ? Number(match[match.length - 1]) : null;
}

export class GitHubDelivery {
  constructor(options = {}) {
    if (typeof options === 'function') options = { runner: options };
    this.runner = options.runner ?? execFileDeliveryRunner;
    this.now = options.now ?? (() => new Date().toISOString());
    this.timeoutMs = positiveNumber(options.commandTimeoutMs ?? options.timeoutMs, 60000);
    this.maxOutputBytes = positiveNumber(options.maxOutputBytes, 1024 * 1024);
  }

  _clock() {
    const value = typeof this.now === 'function' ? this.now() : this.now;
    if (value instanceof Date) return value.toISOString();
    return value === undefined || value === null ? new Date().toISOString() : String(value);
  }

  _env() {
    return {
      ...process.env,
      GIT_TERMINAL_PROMPT: '0',
      GH_PROMPT_DISABLED: '1',
      GH_NO_UPDATE_NOTIFIER: '1',
      GCM_INTERACTIVE: 'never',
      GIT_PAGER: 'cat',
      PAGER: 'cat',
      NO_COLOR: '1',
    };
  }

  _assertSafe(command, args) {
    const forbidden = new Set(['-f', '--force', '--mirror', '--delete', '--all', '--tags', '--prune', '--admin', '--auto']);
    for (const arg of args) {
      const value = String(arg).toLowerCase();
      if (forbidden.has(value) || value.startsWith('--force-')) {
        throw new DeliveryError('UNSAFE_COMMAND', `拒绝执行不安全的交付命令：${command}`, { command, detail: value });
      }
    }
    if (command === 'git') {
      if (args[0] !== '-C' || typeof args[1] !== 'string') {
        throw new DeliveryError('UNSAFE_COMMAND', 'git 命令必须明确指定工作目录', { command });
      }
      const sub = args[2];
      if (!['remote', 'rev-parse', 'ls-remote', 'push', 'merge-base'].includes(sub)) {
        throw new DeliveryError('UNSAFE_COMMAND', `不允许的 git 子命令：${sub ?? '—'}`, { command });
      }
      if (sub === 'remote' && args[3] !== 'get-url') {
        throw new DeliveryError('UNSAFE_COMMAND', '只允许读取 git remote URL', { command });
      }
      if (sub === 'push') {
        const refspec = args[args.length - 1];
        if (typeof refspec !== 'string' || refspec.startsWith('+') || refspec.includes('*') || !refspec.includes(':refs/heads/')) {
          throw new DeliveryError('UNSAFE_COMMAND', '只允许向明确的交付分支执行非强制推送', { command, detail: String(refspec ?? '') });
        }
      }
      return;
    }
    if (command !== 'gh') {
      throw new DeliveryError('UNSAFE_COMMAND', `不允许的交付命令：${command}`, { command });
    }
    if (args[0] === 'pr') {
      if (!['list', 'view', 'create', 'edit'].includes(args[1])) {
        throw new DeliveryError('UNSAFE_COMMAND', `不允许的 gh pr 动作：${args[1] ?? '—'}`, { command });
      }
      if (args[1] === 'create' && !args.includes('--draft')) {
        throw new DeliveryError('UNSAFE_COMMAND', 'gh pr create 必须带 --draft', { command });
      }
      if (!['list', 'view', 'create', 'edit'].includes(args[1])) {
        throw new DeliveryError('UNSAFE_COMMAND', '不允许的 gh pr 动作', { command });
      }
      return;
    }
    if (args[0] === 'issue') {
      if (!['list', 'create'].includes(args[1])) {
        throw new DeliveryError('UNSAFE_COMMAND', `不允许的 gh issue 动作：${args[1] ?? '—'}`, { command });
      }
      return;
    }
    throw new DeliveryError('UNSAFE_COMMAND', `不允许的 gh 子命令：${args[0] ?? '—'}`, { command });
  }

  _normalizeRunnerError(error, command, stage) {
    const rawCode = typeof error?.code === 'string' ? error.code : '';
    const detail = sanitizeDeliveryError(error).slice(0, 300);
    if (rawCode === 'ENOENT') {
      return new DeliveryError('COMMAND_NOT_FOUND', `未找到命令 ${command}，请确认已安装并在 PATH 中`, { stage, command, detail: command });
    }
    if (rawCode === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
      return new DeliveryError('OUTPUT_LIMIT', `${command} 输出超过上限`, { stage, command, detail });
    }
    if (error?.killed === true || error?.signal || rawCode === 'ETIMEDOUT') {
      return new DeliveryError('COMMAND_TIMEOUT', `${command} 命令被超时终止`, { stage, command, detail });
    }
    const message = detail ? `${command} 命令失败：${detail}` : `${command} 命令失败`;
    return new DeliveryError('COMMAND_FAILED', message, { stage, command, detail });
  }

  async _exec(command, args, { cwd, stage }) {
    this._assertSafe(command, args);
    let timer;
    const timeoutMs = this.timeoutMs;
    try {
      const raced = await Promise.race([
        Promise.resolve().then(() => this.runner(command, args, {
          cwd,
          env: this._env(),
          timeout: timeoutMs,
          maxBuffer: this.maxOutputBytes,
          windowsHide: true,
          shell: false,
        })),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new DeliveryError('COMMAND_TIMEOUT', `${command} 命令超时（${timeoutMs}ms）`, { stage, command, detail: 'timeout' })), timeoutMs);
        }),
      ]);
      clearTimeout(timer);
      const toText = (value) => (Buffer.isBuffer(value) ? value.toString('utf8') : String(value ?? ''));
      let stdout = '';
      let stderr = '';
      if (typeof raced === 'string') stdout = raced;
      else if (raced && typeof raced === 'object') {
        stdout = toText(raced.stdout);
        stderr = toText(raced.stderr);
      }
      const bytes = Buffer.byteLength(stdout, 'utf8') + Buffer.byteLength(stderr, 'utf8');
      if (bytes > this.maxOutputBytes) {
        throw new DeliveryError('OUTPUT_LIMIT', `${command} 输出超过上限（${this.maxOutputBytes} 字节）`, { stage, command });
      }
      return { stdout, stderr };
    } catch (error) {
      clearTimeout(timer);
      if (error instanceof DeliveryError) {
        if (!error.stage) error.stage = stage;
        if (!error.command) error.command = command;
        throw error;
      }
      throw this._normalizeRunnerError(error, command, stage);
    }
  }

  _reason(error, fallbackStage = 'deliver') {
    if (!(error instanceof DeliveryError)) {
      return { code: 'DELIVERY_FAILED', message: sanitizeDeliveryError(error) || '交付失败', stage: fallbackStage };
    }
    let code = error.code || 'DELIVERY_FAILED';
    const stage = error.stage ?? fallbackStage;
    const detail = `${error.detail ?? ''} ${error.message ?? ''}`;
    if (code === 'COMMAND_NOT_FOUND') {
      code = error.command === 'gh' ? 'GH_NOT_FOUND' : 'GIT_NOT_FOUND';
    } else if (code === 'COMMAND_FAILED') {
      switch (stage) {
        case 'resolve':
          code = 'INTEGRATION_UNAVAILABLE';
          break;
        case 'root':
          code = 'GIT_FAILED';
          break;
        case 'remote':
          code = /no such remote|not a git repository|does not appear to be a git repository/i.test(detail) ? 'REMOTE_NOT_FOUND' : 'GIT_FAILED';
          break;
        case 'ls-remote':
          code = 'REMOTE_LOOKUP_FAILED';
          break;
        case 'merge-base':
          code = 'REMOTE_BRANCH_DIVERGED';
          break;
        case 'push':
          code = 'PUSH_FAILED';
          break;
        case 'pr-list':
          code = isAuthFailure(detail) ? 'GH_AUTH_REQUIRED' : 'PR_LOOKUP_FAILED';
          break;
        case 'pr-create':
          code = isAuthFailure(detail) ? 'GH_AUTH_REQUIRED' : 'PR_CREATE_FAILED';
          break;
        case 'pr-edit':
          code = isAuthFailure(detail) ? 'GH_AUTH_REQUIRED' : 'PR_UPDATE_FAILED';
          break;
        case 'pr-view':
          code = isAuthFailure(detail) ? 'GH_AUTH_REQUIRED' : 'REFRESH_FAILED';
          break;
        case 'issue-list':
          code = isAuthFailure(detail) ? 'GH_AUTH_REQUIRED' : 'ISSUE_LOOKUP_FAILED';
          break;
        case 'issue-create':
          code = isAuthFailure(detail) ? 'GH_AUTH_REQUIRED' : 'ISSUE_CREATE_FAILED';
          break;
        default:
          code = 'DELIVERY_FAILED';
      }
    }
    return {
      code,
      message: sanitizeDeliveryError(error.message || '交付失败'),
      stage,
    };
  }

  _parseJsonArray(stdout, stage) {
    let parsed;
    try {
      parsed = JSON.parse(String(stdout ?? '').trim());
    } catch {
      throw new DeliveryError('INVALID_OUTPUT', 'gh 返回的不是有效 JSON', { stage, command: 'gh' });
    }
    if (!Array.isArray(parsed)) {
      throw new DeliveryError('INVALID_OUTPUT', 'gh 返回的不是 JSON 数组', { stage, command: 'gh' });
    }
    return parsed;
  }

  _parseJsonObject(stdout, stage) {
    let parsed;
    try {
      parsed = JSON.parse(String(stdout ?? '').trim());
    } catch {
      throw new DeliveryError('INVALID_OUTPUT', 'gh 返回的不是有效 JSON', { stage, command: 'gh' });
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new DeliveryError('INVALID_OUTPUT', 'gh 返回的不是 JSON 对象', { stage, command: 'gh' });
    }
    return parsed;
  }

  _validateRun(run, { requireBase = true } = {}) {
    if (!run || typeof run !== 'object' || typeof run.id !== 'string' || !run.id.trim() || run.status !== 'succeeded') {
      throw new DeliveryError('RUN_NOT_SUCCEEDED', '只有具备有效 ID 且状态为 succeeded 的运行才能交付');
    }
    const info = run.workspaceInfo;
    if (!info || info.available !== true) {
      throw new DeliveryError('WORKSPACE_UNAVAILABLE', '该运行没有可用的 Git worktree 集成工作区');
    }
    if (requireBase && (typeof info.originalBranch !== 'string' || !info.originalBranch.trim())) {
      throw new DeliveryError('BASE_BRANCH_UNKNOWN', '无法确定原分支作为 PR 的 base');
    }
  }

  _knownCommits(run, previous, integrationHead) {
    const known = new Set();
    const add = (value) => {
      if (typeof value !== 'string') return;
      const commit = value.trim().toLowerCase();
      if (/^[0-9a-f]{7,64}$/.test(commit)) known.add(commit);
    };
    add(integrationHead);
    const info = run.workspaceInfo ?? {};
    for (const item of Array.isArray(info.commits) ? info.commits : []) {
      add(typeof item === 'string' ? item : item?.commit ?? item?.sha ?? item?.head);
    }
    for (const item of Array.isArray(info.merges) ? info.merges : []) {
      add(typeof item === 'string' ? item : item?.commit ?? item?.mergeCommit ?? item?.sha);
    }
    for (const item of Array.isArray(run.checkpoints) ? run.checkpoints : []) add(item?.commit);
    add(info.finalized?.integrationCommit);
    add(info.finalized?.commit);
    add(info.integrationCommit);
    if (previous) {
      add(previous.commit);
      add(previous.pushedCommit);
      for (const item of Array.isArray(previous.knownCommits) ? previous.knownCommits : []) add(item);
    }
    return known;
  }

  async _resolveIntegration(run, ctx) {
    const info = run.workspaceInfo;
    const integrationPath = typeof info.integrationPath === 'string' && info.integrationPath.trim()
      ? info.integrationPath
      : typeof info.integration === 'string' && info.integration.trim() ? info.integration : null;
    const cwdBase = info.repoRoot || integrationPath || run.workspace;
    if (typeof cwdBase !== 'string' || !cwdBase.trim()) {
      throw new DeliveryError('INTEGRATION_UNAVAILABLE', '无法确定集成工作区路径', { stage: 'resolve' });
    }
    let integrationHead = '';
    if (typeof info.integrationBranch === 'string' && info.integrationBranch.trim()) {
      try {
        const out = await this._exec('git', ['-C', cwdBase, 'rev-parse', '--verify', `refs/heads/${info.integrationBranch}`], { cwd: cwdBase, stage: 'resolve' });
        integrationHead = out.stdout.trim();
      } catch (error) {
        if (!integrationPath || !(error instanceof DeliveryError) || error.code !== 'COMMAND_FAILED') throw error;
        const out = await this._exec('git', ['-C', integrationPath, 'rev-parse', 'HEAD'], { cwd: integrationPath, stage: 'resolve' });
        integrationHead = out.stdout.trim();
      }
    } else if (integrationPath) {
      const out = await this._exec('git', ['-C', integrationPath, 'rev-parse', 'HEAD'], { cwd: integrationPath, stage: 'resolve' });
      integrationHead = out.stdout.trim();
    } else {
      throw new DeliveryError('INTEGRATION_UNAVAILABLE', '该运行没有集成分支或集成工作区 HEAD', { stage: 'resolve' });
    }
    if (!/^[0-9a-f]{7,64}$/i.test(integrationHead)) {
      throw new DeliveryError('INTEGRATION_UNAVAILABLE', '集成分支 HEAD 不是有效的提交 SHA', { stage: 'resolve' });
    }
    let repoRoot = typeof info.repoRoot === 'string' && info.repoRoot.trim() ? info.repoRoot : null;
    if (!repoRoot) {
      const out = await this._exec('git', ['-C', cwdBase, 'rev-parse', '--show-toplevel'], { cwd: cwdBase, stage: 'root' });
      repoRoot = out.stdout.trim();
      if (!repoRoot) throw new DeliveryError('INTEGRATION_UNAVAILABLE', '无法确定仓库根目录', { stage: 'root' });
    }
    ctx.repoRoot = repoRoot;
    ctx.integrationHead = integrationHead.toLowerCase();
    ctx.sourceRef = typeof info.integrationBranch === 'string' && info.integrationBranch.trim()
      ? `refs/heads/${info.integrationBranch}`
      : ctx.integrationHead;
  }

  async _withTempFile(prefix, content, action) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-delivery-'));
    try {
      const file = path.join(directory, `${prefix}.md`);
      await fs.writeFile(file, content, { encoding: 'utf8', mode: 0o600 });
      return await action(file);
    } finally {
      await fs.rm(directory, { recursive: true, force: true }).catch(() => {});
    }
  }

  async _buildBody(run, { marker, reportPath, kind }) {
    let report = '';
    if (typeof reportPath === 'string' && reportPath.trim()) {
      try {
        report = (await fs.readFile(reportPath, 'utf8')).slice(0, REPORT_LIMIT);
      } catch {
        report = '';
      }
    }
    const title = typeof run.title === 'string' && run.title.trim() ? run.title.trim() : run.id;
    const lines = [
      marker,
      '',
      `## LoopAutoGo ${kind === 'issue' ? '问题' : '交付'}`,
      '',
      `- 运行：${title}`,
      `- 运行 ID：\`${run.id}\``,
    ];
    if (kind !== 'issue') lines.push(`- 集成分支：\`${run.workspaceInfo?.integrationBranch ?? '—'}\``);
    if (report) {
      lines.push('', '<details>', '<summary>最终交付报告</summary>', '', report, '', '</details>');
    }
    lines.push('');
    return lines.join('\n');
  }

  async _ensureDraftPr(run, cfg, ctx, previousPr, finalReportPath) {
    const marker = deliveryMarker(run.id);
    const title = typeof run.title === 'string' && run.title.trim() ? run.title.trim() : run.id;
    const listOut = await this._exec('gh', [
      'pr', 'list', '--head', ctx.branch, '--state', 'all', '--json', PR_LIST_FIELDS, '--limit', '20',
    ], { cwd: ctx.repoRoot, stage: 'pr-list' });
    const listed = this._parseJsonArray(listOut.stdout, 'pr-list');
    const candidates = listed.filter((item) => item && typeof item === 'object'
      && (item.headRefName === undefined || item.headRefName === ctx.branch));
    const existing = candidates.find((item) => typeof item.body === 'string' && item.body.includes(marker)) ?? candidates[0];
    if (existing) {
      let pr = normalizePr(existing, previousPr);
      if (typeof existing.body !== 'string' || !existing.body.includes(marker)) {
        const original = typeof existing.body === 'string' ? existing.body.trimEnd() : '';
        const content = `${original ? `${original}\n\n` : ''}${marker}\n`;
        const ref = existing.number !== undefined && existing.number !== null ? String(existing.number) : existing.url;
        if (!ref) throw new DeliveryError('INVALID_OUTPUT', '已有 PR 缺少编号与 URL', { stage: 'pr-edit', command: 'gh' });
        await this._withTempFile('pr-body', content, async (file) => {
          await this._exec('gh', ['pr', 'edit', ref, `--body-file=${file}`], { cwd: ctx.repoRoot, stage: 'pr-edit' });
        });
        pr = { ...pr, body: content };
      }
      return { pr, reused: true, created: false };
    }
    const body = await this._buildBody(run, { marker, reportPath: finalReportPath, kind: 'pr' });
    const created = await this._withTempFile('pr-body', body, async (file) => {
      const out = await this._exec('gh', [
        'pr', 'create', '--draft', `--base=${ctx.base}`, `--head=${ctx.branch}`, `--title=${title}`, `--body-file=${file}`,
      ], { cwd: ctx.repoRoot, stage: 'pr-create' });
      const url = String(out.stdout ?? '').trim().split(/\r?\n/).reverse().find((line) => /^https?:\/\/\S+/.test(line.trim()))?.trim() ?? null;
      const number = parseUrlNumber(url, /\/pull\/(\d+)(?:[/?#]|$)/g);
      if (!url || !number) {
        throw new DeliveryError('INVALID_OUTPUT', 'gh pr create 没有返回可解析的 PR URL', { stage: 'pr-create', command: 'gh' });
      }
      return { url, number };
    });
    return {
      pr: {
        number: created.number,
        url: created.url,
        state: 'OPEN',
        isDraft: true,
        title,
        headRefName: ctx.branch,
        headRefOid: ctx.integrationHead,
        baseRefName: ctx.base,
        reviewDecision: null,
        checks: null,
      },
      reused: false,
      created: true,
    };
  }

  _failureState(previous, cfg, ctx, reason) {
    const next = {
      ...(previous ?? {}),
      mode: 'github',
      status: ctx?.pushed === true ? 'degraded' : 'failed',
      remote: cfg.remote,
      base: ctx?.base ?? previous?.base ?? null,
      branch: ctx?.branch ?? previous?.branch ?? null,
      commit: ctx?.integrationHead ?? previous?.commit ?? null,
      pushed: ctx?.pushed === true || previous?.pushed === true,
      pushedNow: false,
      created: false,
      reused: false,
      reason,
      updatedAt: this._clock(),
    };
    if (!Object.hasOwn(next, 'pr')) next.pr = null;
    return next;
  }

  /**
   * Explicitly deliver a succeeded run. Returns a new `delivery` state and
   * never mutates the run. Optional PR failures degrade only this state.
   */
  async deliver(run, { settings, finalReportPath } = {}) {
    const cfg = normalizeDeliverySettings(settings);
    if (cfg.mode !== 'github') return { mode: 'local', status: 'disabled' };
    const previous = run?.delivery && typeof run.delivery === 'object' ? run.delivery : null;
    const ctx = { base: null, branch: null, integrationHead: null, pushed: false };
    try {
      this._validateRun(run, { requireBase: true });
      if (!SAFE_REMOTE.test(cfg.remote) || cfg.remote.includes('..')) {
        throw new DeliveryError('INVALID_REMOTE_NAME', 'GitHub 交付的 remote 名称不合法');
      }
      ctx.base = run.workspaceInfo.originalBranch.trim();
      const derivedBranch = deliveryBranchForRun(run.id);
      ctx.branch = typeof previous?.branch === 'string' && previous.branch ? previous.branch : derivedBranch;
      if (!safeBranchName(ctx.branch)) {
        throw new DeliveryError('DELIVERY_RECORD_MISMATCH', '已记录的交付分支名不安全，拒绝继续');
      }
      if (previous?.remote && previous.remote !== cfg.remote) {
        throw new DeliveryError('DELIVERY_RECORD_MISMATCH', '设置的 remote 与已记录的交付 remote 不一致，拒绝静默改投');
      }

      await this._resolveIntegration(run, ctx);
      await this._exec('git', ['-C', ctx.repoRoot, 'remote', 'get-url', cfg.remote], { cwd: ctx.repoRoot, stage: 'remote' });

      const targetRef = `refs/heads/${ctx.branch}`;
      const remoteOut = await this._exec('git', ['-C', ctx.repoRoot, 'ls-remote', '--heads', cfg.remote, targetRef], { cwd: ctx.repoRoot, stage: 'ls-remote' });
      let remoteSha = null;
      for (const line of String(remoteOut.stdout ?? '').split(/\r?\n/)) {
        const [sha, ref] = line.trim().split(/\s+/);
        if (ref === targetRef && /^[0-9a-f]{7,64}$/i.test(sha ?? '')) {
          remoteSha = sha.toLowerCase();
          break;
        }
      }
      const known = this._knownCommits(run, previous, ctx.integrationHead);
      let needsPush = true;
      if (remoteSha) {
        if (!known.has(remoteSha)) {
          throw new DeliveryError('REMOTE_BRANCH_CONFLICT', `远端分支 ${ctx.branch} 已存在且不属于本运行，拒绝覆盖`, { stage: 'ls-remote' });
        }
        if (remoteSha === ctx.integrationHead) {
          needsPush = false;
        } else {
          await this._exec('git', ['-C', ctx.repoRoot, 'merge-base', '--is-ancestor', remoteSha, ctx.integrationHead], { cwd: ctx.repoRoot, stage: 'merge-base' });
        }
      }

      let pushedNow = false;
      if (needsPush) {
        const refspec = `${ctx.sourceRef}:${targetRef}`;
        await this._exec('git', ['-C', ctx.repoRoot, 'push', cfg.remote, refspec], { cwd: ctx.repoRoot, stage: 'push' });
        pushedNow = true;
      }
      ctx.pushed = true;

      let pr = previous?.pr ?? null;
      let created = false;
      let reused = false;
      if (cfg.createDraftPr) {
        const outcome = await this._ensureDraftPr(run, cfg, ctx, previous?.pr ?? null, finalReportPath);
        pr = outcome.pr;
        created = outcome.created;
        reused = outcome.reused;
      }

      const next = {
        ...(previous ?? {}),
        mode: 'github',
        status: 'succeeded',
        remote: cfg.remote,
        base: ctx.base,
        branch: ctx.branch,
        integrationBranch: run.workspaceInfo.integrationBranch ?? previous?.integrationBranch ?? null,
        commit: ctx.integrationHead,
        pushed: true,
        pushedNow,
        pr: cfg.createDraftPr ? pr : previous?.pr ?? null,
        created,
        reused,
        reason: null,
        knownCommits: [...known].slice(-100),
        updatedAt: this._clock(),
      };
      if (cfg.createDraftPr) delete next.prSkipped;
      else next.prSkipped = true;
      return next;
    } catch (error) {
      return this._failureState(previous, cfg, ctx, this._reason(error, 'deliver'));
    }
  }

  _refreshFailure(previous, reason) {
    return {
      ...previous,
      mode: 'github',
      status: previous.status === 'failed' ? 'failed' : 'degraded',
      reason,
      refresh: { ok: false, at: this._clock(), code: reason.code },
      updatedAt: this._clock(),
    };
  }

  /**
   * Read-only refresh of PR state, draft flag, review decision, and checks.
   * Unsupported gh JSON fields are retried with smaller field sets.
   */
  async refresh(run, { settings } = {}) {
    const cfg = normalizeDeliverySettings(settings);
    if (cfg.mode !== 'github') return { mode: 'local', status: 'disabled' };
    const previous = run?.delivery && typeof run.delivery === 'object' ? run.delivery : null;
    const at = this._clock();
    if (!previous) {
      return {
        mode: 'github', status: 'failed', pr: null, reason: { code: 'DELIVERY_NOT_FOUND', message: '该运行尚无 GitHub 交付记录', stage: 'refresh' }, updatedAt: at,
      };
    }
    const ref = previous.pr?.number ?? previous.pr?.url;
    if (!ref) {
      return {
        ...previous, mode: 'github', status: 'failed', reason: { code: 'DELIVERY_NOT_FOUND', message: '交付记录中没有可刷新的 PR', stage: 'refresh' }, updatedAt: at,
      };
    }
    const info = run?.workspaceInfo;
    const cwd = [info?.repoRoot, info?.integrationPath, info?.integration, run?.workspace].find((value) => typeof value === 'string' && value.trim());
    if (!cwd) {
      return this._refreshFailure(previous, { code: 'REFRESH_FAILED', message: '无法确定 PR 所在仓库目录', stage: 'refresh' });
    }
    let view = null;
    let usedIndex = -1;
    let lastReason = null;
    for (let index = 0; index < PR_VIEW_FIELDS.length; index += 1) {
      try {
        const out = await this._exec('gh', ['pr', 'view', String(ref), '--json', PR_VIEW_FIELDS[index]], { cwd, stage: 'pr-view' });
        view = this._parseJsonObject(out.stdout, 'pr-view');
        usedIndex = index;
        break;
      } catch (error) {
        lastReason = this._reason(error, 'pr-view');
        if (!isUnsupportedFieldError(error)) return this._refreshFailure(previous, lastReason);
      }
    }
    if (!view) {
      return this._refreshFailure(previous, lastReason ?? { code: 'REFRESH_FAILED', message: '无法读取 PR 状态', stage: 'pr-view' });
    }
    const pr = normalizePr(view, previous.pr);
    const chosen = new Set(PR_VIEW_FIELDS[usedIndex].split(','));
    const omitted = FULL_VIEW_FIELDS.filter((field) => !chosen.has(field));
    let status = previous.status ?? 'succeeded';
    if (status === 'failed' || status === 'disabled') status = 'degraded';
    return {
      ...previous,
      mode: 'github',
      status,
      pr,
      reason: previous.status === 'degraded' ? previous.reason ?? null : null,
      refresh: { ok: true, at, degraded: usedIndex > 0, omitted },
      updatedAt: at,
    };
  }

  /**
   * Explicit issue creation. Searches the issue marker first and reuses an
   * existing issue. Never called implicitly by deliver().
   */
  async createIssue(run, { settings, title, body, finalReportPath } = {}) {
    const cfg = normalizeDeliverySettings(settings);
    if (cfg.mode !== 'github') return { mode: 'local', status: 'disabled' };
    const previous = run?.delivery && typeof run.delivery === 'object' ? run.delivery : null;
    try {
      this._validateRun(run, { requireBase: false });
      const info = run.workspaceInfo;
      const cwd = [info.repoRoot, info.integrationPath, info.integration, run.workspace].find((value) => typeof value === 'string' && value.trim());
      if (!cwd) throw new DeliveryError('WORKSPACE_UNAVAILABLE', '无法确定仓库目录以创建 issue', { stage: 'issue-list' });
      const marker = deliveryMarker(run.id);
      const markerId = markerIdForRun(run.id);
      const issueTitle = typeof title === 'string' && title.trim() ? title.trim() : run.title?.trim() || run.id;
      const query = `in:body "loopautogo:run:${markerId}"`;
      const listOut = await this._exec('gh', [
        'issue', 'list', '--state', 'all', `--search=${query}`, '--json', 'number,url,state,title,body', '--limit', '50',
      ], { cwd, stage: 'issue-list' });
      let issues;
      try {
        issues = this._parseJsonArray(listOut.stdout, 'issue-list');
      } catch (error) {
        if (error instanceof DeliveryError) error.stage = 'issue-list';
        throw error;
      }
      const existing = issues.find((item) => item && typeof item === 'object'
        && typeof item.body === 'string' && item.body.includes(marker));
      const baseStatus = previous?.status && previous.status !== 'disabled' ? previous.status : 'succeeded';
      if (existing) {
        return {
          ...(previous ?? {}),
          mode: 'github',
          status: baseStatus,
          issue: normalizeIssue(existing),
          issueReused: true,
          issueCreated: false,
          reason: previous?.reason ?? null,
          updatedAt: this._clock(),
        };
      }
      let content;
      if (typeof body === 'string' && body.trim()) {
        content = body.includes(marker) ? body : `${body.trimEnd()}\n\n${marker}\n`;
      } else {
        content = await this._buildBody(run, { marker, reportPath: finalReportPath, kind: 'issue' });
      }
      const created = await this._withTempFile('issue-body', content, async (file) => {
        const out = await this._exec('gh', [
          'issue', 'create', `--title=${issueTitle}`, `--body-file=${file}`,
        ], { cwd, stage: 'issue-create' });
        const url = String(out.stdout ?? '').trim().split(/\r?\n/).reverse().find((line) => /^https?:\/\/\S+/.test(line.trim()))?.trim() ?? null;
        const number = parseUrlNumber(url, /\/issues\/(\d+)(?:[/?#]|$)/g);
        if (!url || !number) {
          throw new DeliveryError('INVALID_OUTPUT', 'gh issue create 没有返回可解析的 issue URL', { stage: 'issue-create', command: 'gh' });
        }
        return { url, number };
      });
      return {
        ...(previous ?? {}),
        mode: 'github',
        status: baseStatus,
        issue: { number: created.number, url: created.url, state: 'OPEN', title: issueTitle },
        issueReused: false,
        issueCreated: true,
        reason: previous?.reason ?? null,
        updatedAt: this._clock(),
      };
    } catch (error) {
      const reason = this._reason(error, 'issue');
      const deliveredBefore = previous?.pushed === true || previous?.pr;
      return {
        ...(previous ?? {}),
        mode: 'github',
        status: deliveredBefore ? 'degraded' : 'failed',
        reason,
        updatedAt: this._clock(),
      };
    }
  }
}
