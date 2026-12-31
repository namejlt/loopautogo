import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LoopAutoGoError, abortError } from '../errors.js';
import { PROVIDER_IDS, PROVIDER_LABELS, PROVIDER_PERMISSION_OPTIONS } from '../settings.js';
import { runProcess } from './process.js';
import { runMock } from './mock.js';

const DEFAULT_COMMANDS = {
  'claude-code': 'claude',
  codex: 'codex',
  opencode: 'opencode',
  dsh: 'dsh',
};
const VERSION_TIMEOUT_MS = 5000;
const MAX_PROMPT_FOR_OPENCODE_ARGV = 16000;
const PROVIDER_ID_RE = /^[a-z][a-z0-9][a-z0-9_-]{1,47}$/;
const RESERVED_PROVIDER_IDS = new Set(['auto', 'mock', ...PROVIDER_IDS]);

// Only capabilities that were actually wired and confirmed against the CLI
// help/source belong here. `claude-code` accepted `--effort <level>` in its
// help (low/medium/high/xhigh/max). `codex` has no dedicated effort flag,
// `opencode --variant` is provider-specific and DSH headless has neither
// `--model` nor `--effort`; those stay undeclared instead of being guessed.
const BUILTIN_CAPABILITIES = {
  mock: () => ({
    models: { kind: 'freeform', values: [], default: 'deterministic-local' },
    efforts: { values: [] },
    supportsModel: true,
    supportsEffort: true,
    resume: false,
    permissionOptions: [],
  }),
  'claude-code': () => ({
    models: { kind: 'freeform', values: [] },
    efforts: { values: ['low', 'medium', 'high', 'xhigh', 'max'] },
    supportsModel: true,
    supportsEffort: true,
    resume: true,
    permissionOptions: [...(PROVIDER_PERMISSION_OPTIONS['claude-code'] ?? [])],
  }),
  codex: () => ({
    models: { kind: 'freeform', values: [] },
    efforts: { values: [] },
    supportsModel: true,
    supportsEffort: false,
    resume: true,
    permissionOptions: [...(PROVIDER_PERMISSION_OPTIONS.codex ?? [])],
  }),
  opencode: () => ({
    models: { kind: 'freeform', values: [] },
    efforts: { values: [] },
    supportsModel: true,
    supportsEffort: false,
    resume: true,
    permissionOptions: [...(PROVIDER_PERMISSION_OPTIONS.opencode ?? [])],
  }),
  dsh: () => ({
    // Headless DSH runs the profile's own model route: no model/effort flag.
    // Historical `providers.dsh.model` values remain loadable, but the honest
    // applied model is the profile default (see planExecution degradation).
    models: { kind: 'enumerated', values: [], default: 'profile-default' },
    efforts: { values: [] },
    supportsModel: false,
    supportsEffort: false,
    resume: true,
    permissionOptions: [...(PROVIDER_PERMISSION_OPTIONS.dsh ?? [])],
  }),
};

function providerLabel(id) {
  return PROVIDER_LABELS[id] ?? id;
}

/**
 * Declared execution capabilities for a built-in provider. `config` is accepted
 * for forward-compatible per-config narrowing; built-ins currently declare the
 * same confirmed capability set regardless of configuration.
 */
export function capabilitiesFor(id, config) {
  void config;
  const factory = BUILTIN_CAPABILITIES[id];
  if (!factory || id === 'auto') {
    throw new LoopAutoGoError(`未知执行器：${id}`, { code: 'UNKNOWN_PROVIDER' });
  }
  return { id, ...factory() };
}

function normalizeCapabilityShape(raw, id) {
  const invalid = (message) => new LoopAutoGoError(`执行器扩展 ${id} 的能力声明无效：${message}`, { code: 'INVALID_CAPABILITIES' });
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('capabilities 必须是对象或返回对象的函数');
  const allowed = new Set(['models', 'efforts', 'supportsModel', 'supportsEffort', 'resume', 'permissionOptions']);
  for (const key of Object.keys(raw)) {
    if (!allowed.has(key)) throw invalid(`不支持的字段 ${key}`);
  }
  const models = raw.models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) throw invalid('缺少 models 声明');
  if (!['freeform', 'enumerated'].includes(models.kind)) throw invalid('models.kind 必须是 freeform 或 enumerated');
  const modelValues = models.values ?? [];
  if (!Array.isArray(modelValues) || modelValues.some((value) => typeof value !== 'string' || !value.trim())) {
    throw invalid('models.values 必须是字符串数组');
  }
  if (models.kind === 'freeform' && modelValues.length) throw invalid('freeform 模型不能声明枚举值');
  if (models.kind === 'enumerated' && !modelValues.length) throw invalid('enumerated 模型必须列出至少一个可用值');
  if (models.default !== undefined && (typeof models.default !== 'string' || !models.default.trim())) throw invalid('models.default 必须是非空字符串');
  const efforts = raw.efforts ?? { values: [] };
  if (!efforts || typeof efforts !== 'object' || Array.isArray(efforts)) throw invalid('efforts 必须是对象');
  for (const key of Object.keys(efforts)) {
    if (!['values', 'default'].includes(key)) throw invalid(`efforts 不支持字段 ${key}`);
  }
  const effortValues = efforts.values ?? [];
  if (!Array.isArray(effortValues) || effortValues.some((value) => typeof value !== 'string' || !value.trim())) {
    throw invalid('efforts.values 必须是字符串数组');
  }
  if (efforts.default !== undefined) {
    if (typeof efforts.default !== 'string' || !efforts.default.trim()) throw invalid('efforts.default 必须是非空字符串');
    if (effortValues.length && !effortValues.includes(efforts.default)) throw invalid('efforts.default 必须在 efforts.values 中');
  }
  const permissionOptions = raw.permissionOptions ?? [];
  if (!Array.isArray(permissionOptions) || permissionOptions.some((value) => typeof value !== 'string' || !value.trim())) {
    throw invalid('permissionOptions 必须是字符串数组');
  }
  return {
    id,
    models: {
      kind: models.kind,
      values: [...modelValues],
      ...(models.default !== undefined ? { default: models.default } : {}),
    },
    efforts: {
      values: [...effortValues],
      ...(efforts.default !== undefined ? { default: efforts.default } : {}),
    },
    supportsModel: raw.supportsModel === true,
    supportsEffort: raw.supportsEffort === true,
    resume: raw.resume === true,
    permissionOptions: [...permissionOptions],
  };
}

function customCapabilities(custom, config) {
  const raw = typeof custom.capabilities === 'function' ? custom.capabilities(config ?? {}) : custom.capabilities;
  return normalizeCapabilityShape(raw, custom.id);
}

function normalizeRequestedText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Pure request planner shared by runAgentProvider and tests. Splits the
 * requested model/effort into what may be passed to the CLI and what must be
 * reported as a degradation. A value that originates from settings defaults
 * (`config.model` / `config.effort`) never throws: DSH's historical model
 * setting must stay loadable, so it is ignored and reported instead. Only an
 * explicit request (a caller-supplied value that differs from the settings
 * value) for an undeclared capability is refused with MODEL_UNSUPPORTED /
 * EFFORT_UNSUPPORTED before any process is spawned.
 */
export function planExecution(provider, config = {}, { model, effort } = {}) {
  return planWithCapabilities(provider, config, capabilitiesFor(provider, config), { model, effort });
}

function planWithCapabilities(provider, config, caps, { model, effort } = {}) {
  const cfgModel = normalizeRequestedText(config.model);
  const cfgEffort = normalizeRequestedText(config.effort);
  const argModel = normalizeRequestedText(model);
  const argEffort = normalizeRequestedText(effort);
  const explicitModel = Boolean(argModel && argModel !== cfgModel);
  const explicitEffort = Boolean(argEffort && argEffort !== cfgEffort);
  const requestedModel = argModel || cfgModel;
  const requestedEffort = argEffort || cfgEffort;
  const degradation = [];
  const label = providerLabel(provider);

  let modelForCli = '';
  if (requestedModel) {
    const enumeratedMismatch = caps.models.kind === 'enumerated'
      && caps.models.values.length > 0
      && !caps.models.values.includes(requestedModel);
    const allowed = caps.supportsModel && !enumeratedMismatch;
    if (allowed) modelForCli = requestedModel;
    else if (explicitModel) {
      throw new LoopAutoGoError(`执行器 ${label} 不支持请求的模型 "${requestedModel}"`, { code: 'MODEL_UNSUPPORTED' });
    } else {
      degradation.push({
        code: 'MODEL_NOT_SUPPORTED',
        message: caps.supportsModel
          ? `执行器 ${label} 不支持模型 "${requestedModel}"，已忽略该模型，实际按 ${caps.models.default ?? 'provider-default'} 运行`
          : `执行器 ${label} 不支持模型选择，已忽略请求的模型 "${requestedModel}"，实际按 ${caps.models.default ?? 'provider-default'} 运行`,
      });
    }
  }

  let effortForCli = '';
  if (requestedEffort) {
    const valueMismatch = caps.efforts.values.length > 0 && !caps.efforts.values.includes(requestedEffort);
    const allowed = caps.supportsEffort && !valueMismatch;
    if (allowed) effortForCli = requestedEffort;
    else if (explicitEffort) {
      const detail = caps.supportsEffort ? `（可用值：${caps.efforts.values.join(', ')}）` : '';
      throw new LoopAutoGoError(`执行器 ${label} 不支持请求的推理强度 "${requestedEffort}"${detail}`, { code: 'EFFORT_UNSUPPORTED' });
    } else {
      degradation.push({
        code: 'EFFORT_NOT_SUPPORTED',
        message: caps.supportsEffort
          ? `执行器 ${label} 不支持推理强度 "${requestedEffort}"，已忽略该设置`
          : `执行器 ${label} 不支持推理强度设置，已忽略请求的强度 "${requestedEffort}"`,
      });
    }
  }

  return {
    requested: {
      provider,
      model: requestedModel || null,
      effort: requestedEffort || null,
    },
    modelForCli,
    effortForCli,
    appliedEffort: effortForCli || null,
    defaultAppliedModel: caps.models.default ?? 'provider-default',
    degradation,
  };
}

export class AdapterRegistry {
  constructor() {
    this.cache = null;
    this.cacheKey = '';
    this.cacheAt = 0;
    this.providers = new Map();
  }

  invalidate() {
    this.cache = null;
    this.cacheAt = 0;
  }

  capabilitiesFor(id, config) {
    const custom = this.providers.get(id);
    if (custom) return customCapabilities(custom, config ?? {});
    return capabilitiesFor(id, config);
  }

  /**
   * Register an in-process trusted provider adapter object. No string/module
   * loading: `run` must already be a function. Built-in/reserved IDs and
   * unknown descriptor fields are rejected so detection stays deterministic.
   */
  registerProvider(id, descriptor) {
    if (typeof id !== 'string' || !PROVIDER_ID_RE.test(id)) {
      throw new LoopAutoGoError(`执行器扩展 ID 不合法：${String(id)}（需匹配 ${PROVIDER_ID_RE}）`, { code: 'INVALID_PROVIDER_ID' });
    }
    if (RESERVED_PROVIDER_IDS.has(id)) {
      throw new LoopAutoGoError(`执行器扩展 ID 为保留 ID：${id}`, { code: 'PROVIDER_ID_RESERVED' });
    }
    if (this.providers.has(id)) {
      throw new LoopAutoGoError(`执行器扩展已注册：${id}`, { code: 'PROVIDER_EXISTS' });
    }
    const invalid = (message) => new LoopAutoGoError(`执行器扩展 ${id} 无效：${message}`, { code: 'INVALID_PROVIDER' });
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) throw invalid('descriptor 必须是对象');
    for (const key of Object.keys(descriptor)) {
      if (!['label', 'description', 'capabilities', 'run'].includes(key)) throw invalid(`不支持的字段 ${key}`);
    }
    if (typeof descriptor.run !== 'function') throw invalid('run 必须是函数（不支持通过字符串/模块路径加载代码）');
    if (descriptor.capabilities === undefined) throw invalid('缺少 capabilities 声明');
    if (typeof descriptor.capabilities !== 'function') normalizeCapabilityShape(descriptor.capabilities, id);
    const label = typeof descriptor.label === 'string' && descriptor.label.trim() ? descriptor.label.trim().slice(0, 80) : id;
    const description = typeof descriptor.description === 'string' ? descriptor.description.trim().slice(0, 280) : '';
    const record = Object.freeze({ id, label, description, capabilities: descriptor.capabilities, run: descriptor.run });
    this.providers.set(id, record);
    return this.getProvider(id);
  }

  unregisterProvider(id) {
    return this.providers.delete(id);
  }

  getProvider(id) {
    return this.providers.get(id) ?? null;
  }

  listProviders() {
    return [...this.providers.values()].map((item) => ({ id: item.id, label: item.label, description: item.description }));
  }

  /**
   * Non-spawning installation check. Built-in providers are located exactly the
   * way `runAgentProvider` locates them (PATH / configured executable lookup
   * only). Unlike `detectAll` this never executes `<cli> --version`, so a
   * read-only preflight cannot produce observable side effects or block on a
   * slow CLI. `installed` therefore means "an executable could be located";
   * auth state stays unknown and version is not probed.
   */
  locateProvider(id, settings) {
    const custom = this.providers.get(id);
    if (custom) {
      return {
        id, label: custom.label, custom: true, probe: 'skipped',
        installed: true, enabled: true, available: true, version: '', path: '', source: 'extension', reason: '',
      };
    }
    const label = PROVIDER_LABELS[id] ?? id;
    if (id === 'mock') {
      return {
        id, label, custom: false, probe: 'skipped',
        installed: true, enabled: true, available: true, version: 'built-in', path: 'in-process', source: 'mock', reason: '',
      };
    }
    const config = settings?.providers?.[id] ?? {};
    const enabled = config.enabled !== false;
    try {
      const resolved = resolveProvider(id, config);
      return {
        id, label, custom: false, probe: 'skipped', installed: true, enabled, available: enabled,
        version: '', path: resolved.displayPath ?? resolved.file ?? '', source: String(resolved.source ?? ''),
        reason: enabled ? '' : '已在设置中禁用',
      };
    } catch (error) {
      return {
        id, label, custom: false, probe: 'skipped', installed: false, enabled, available: false,
        version: '', path: '', source: '', reason: error?.message ?? String(error),
      };
    }
  }

  /** Non-spawning counterpart of `detectAll`: built-ins + mock, no CLI run. */
  locateAll(settings) {
    const entries = [this.locateProvider('mock', settings), ...PROVIDER_IDS.map((id) => this.locateProvider(id, settings))];
    return entries;
  }

  async detectAll(settings, { force = false } = {}) {
    const key = JSON.stringify(settings.providers ?? {});
    const now = Date.now();
    if (!force && this.cache && this.cacheKey === key && now - this.cacheAt < 15000) return this.cache;
    const entries = await Promise.all(PROVIDER_IDS.map((id) => detectProvider(id, settings)));
    const mock = {
      id: 'mock', label: PROVIDER_LABELS.mock, installed: true, enabled: true, available: true,
      version: 'built-in', path: 'in-process', source: 'mock', reason: '', permission: null,
    };
    const result = [mock, ...entries];
    this.cache = result;
    this.cacheKey = key;
    this.cacheAt = now;
    return result;
  }
}

async function detectProvider(id, settings) {
  const config = settings.providers?.[id] ?? {};
  const base = {
    id,
    label: PROVIDER_LABELS[id] ?? id,
    installed: false,
    enabled: config.enabled !== false,
    available: false,
    version: '',
    path: '',
    source: '',
    reason: '',
    permission: config.permission ?? '',
    permissionOptions: PROVIDER_PERMISSION_OPTIONS[id] ?? [],
  };
  let resolved;
  try {
    resolved = resolveProvider(id, config);
  } catch (error) {
    return { ...base, reason: error.message };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('version probe timeout')), VERSION_TIMEOUT_MS);
  timer.unref?.();
  try {
    const probe = await runProcess({
      ...commandFor(resolved, ['--version']),
      cwd: process.cwd(),
      env: resolved.envPatch,
      stdinText: null,
      signal: controller.signal,
    });
    const text = stripAnsi(`${probe.stdout}\n${probe.stderr}`).trim();
    const version = text.split(/\r?\n/).map((line) => line.trim()).find(Boolean)?.slice(0, 128) ?? '';
    const ok = probe.code === 0;
    return {
      ...base,
      installed: ok,
      available: ok && base.enabled,
      version: ok ? version : '',
      path: resolved.displayPath ?? resolved.file,
      source: resolved.source,
      reason: ok ? (base.enabled ? '' : '已在设置中禁用') : `版本探测失败（退出码 ${probe.code ?? 'null'}）${text ? `：${text.slice(0, 240)}` : ''}`,
    };
  } catch (error) {
    return { ...base, reason: `无法启动：${error.message}` };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Decide which provider executes a node. The result is always concrete.
 */
export async function resolveProviderForNode(requested, settings, registry) {
  if (requested === 'mock') return 'mock';
  if (requested && requested !== 'auto') {
    const cfg = settings.providers?.[requested];
    const custom = typeof registry?.getProvider === 'function' ? registry.getProvider(requested) : null;
    if (custom && !cfg) {
      return requested;
    }
    if (!cfg) throw new LoopAutoGoError(`未知执行器：${requested}`, { code: 'UNKNOWN_PROVIDER' });
    if (cfg.enabled === false) throw new LoopAutoGoError(`执行器 ${PROVIDER_LABELS[requested] ?? requested} 已在设置中禁用`, { code: 'PROVIDER_DISABLED' });
    return requested;
  }
  const detected = await registry.detectAll(settings);
  for (const id of PROVIDER_IDS) {
    const item = detected.find((entry) => entry.id === id);
    if (item?.available) return id;
  }
  throw new LoopAutoGoError('没有可用的 Agent CLI。请安装并登录 Claude Code、Codex、OpenCode 或 DSH，或在设置中启用/指定可执行文件。', { code: 'NO_PROVIDER' });
}

export async function runAgentProvider({
  provider, prompt, workspace, artifactDir, node, nodeDef, attempt, goal, signal, settings, registry,
  onStdout, onStderr, onActivity, onSpawn, resumeSessionId, model, effort,
}) {
  if (provider === 'mock') {
    try { onSpawn?.({ pid: null }); onActivity?.('mock'); } catch {}
    const plan = planExecution('mock', settings.providers?.mock ?? {}, { model, effort });
    const result = await runMock({ prompt, workspace, artifactDir, node, nodeDef, attempt, goal, signal, settings, onStdout });
    const applied = { provider: 'mock', model: plan.modelForCli || plan.defaultAppliedModel, effort: plan.appliedEffort };
    return { ...result, model: applied.model, requested: plan.requested, applied, degradation: plan.degradation };
  }
  const custom = registry && typeof registry.getProvider === 'function' ? registry.getProvider(provider) : null;
  if (!custom && !PROVIDER_IDS.includes(provider)) throw new LoopAutoGoError(`不支持的执行器：${provider}`, { code: 'UNKNOWN_PROVIDER' });
  const config = settings.providers?.[provider] ?? {};
  if (config.enabled === false) throw new LoopAutoGoError(`执行器 ${providerLabel(provider)} 已禁用`, { code: 'PROVIDER_DISABLED' });
  // Validate/plan before any provider resolution or spawn: an explicit request
  // for an undeclared capability is refused, never silently passed or dropped.
  const caps = custom ? registry.capabilitiesFor(provider, config) : capabilitiesFor(provider, config);
  const plan = planWithCapabilities(provider, config, caps, { model, effort });
  const safeResume = typeof resumeSessionId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{5,127}$/.test(resumeSessionId) ? resumeSessionId : undefined;
  if (custom) {
    const started = Date.now();
    const customResult = await custom.run({
      provider, prompt, workspace, artifactDir, config, node, nodeDef, attempt, goal, signal,
      model: plan.modelForCli || undefined,
      effort: plan.effortForCli || undefined,
      resumeSessionId: safeResume,
      requested: plan.requested,
    });
    if (!customResult || typeof customResult !== 'object' || typeof customResult.text !== 'string') {
      throw new LoopAutoGoError(`扩展执行器 ${providerLabel(provider)} 未返回有效的 text 结果`, { code: 'PROTOCOL_ERROR' });
    }
    const reportedModel = typeof customResult.model === 'string' ? customResult.model.trim() : '';
    const appliedModel = reportedModel || plan.modelForCli || plan.defaultAppliedModel;
    return {
      provider,
      model: appliedModel,
      exitCode: customResult.exitCode ?? 0,
      text: customResult.text,
      stderr: typeof customResult.stderr === 'string' ? customResult.stderr : '',
      usage: customResult.usage ?? null,
      terminal: customResult.terminal ?? true,
      sessionId: customResult.sessionId ?? safeResume ?? null,
      resumed: Boolean(safeResume),
      durationMs: typeof customResult.durationMs === 'number' ? customResult.durationMs : Date.now() - started,
      requested: plan.requested,
      applied: { provider, model: appliedModel, effort: plan.appliedEffort },
      degradation: plan.degradation,
    };
  }
  const resolved = resolveProvider(provider, config);
  const spec = buildInvocation(provider, {
    resolved, config, prompt, workspace, artifactDir, resumeSessionId: safeResume,
    model: plan.modelForCli, effort: plan.effortForCli,
  });
  const started = Date.now();
  const proc = await runProcess({
    ...commandFor(resolved, spec.args),
    cwd: workspace,
    env: { ...resolved.envPatch, ...spec.envPatch },
    stdinText: spec.stdinText,
    signal,
    onStdout, onStderr, onActivity, onSpawn,
  });
  const durationMs = Date.now() - started;
  const cleanedStdout = stripAnsi(proc.stdout);
  const cleanedStderr = stripAnsi(proc.stderr).slice(-8000);
  const parsed = parseProviderOutput(provider, cleanedStdout);
  const withUsage = (error) => {
    // Even a failed/aborted/overlong process may already have reported real
    // token usage. Preserve it so the engine can bill the attempt and enforce
    // its budget gate before scheduling more work.
    error.usage = parsed.usage ?? null;
    error.rawStdout = cleanedStdout.slice(-4000);
    return error;
  };
  if (signal?.aborted) throw withUsage(signal.reason ?? abortError());
  if (proc.stdoutOverflow) {
    throw withUsage(new LoopAutoGoError('CLI 标准输出超过 8 MiB 上限，已停止解析', { code: 'OUTPUT_LIMIT' }));
  }
  const failed = proc.code !== 0 || !parsed.ok;
  if (failed) {
    const parts = [];
    if (proc.code !== 0) parts.push(`CLI 退出码 ${proc.code ?? 'null'}${proc.signal ? `（信号 ${proc.signal}）` : ''}`);
    if (parsed.error) parts.push(parsed.error);
    if (proc.code === 0 && !parsed.terminal) parts.push('协议未返回成功终态事件（可能是协议中断或输出格式不匹配）');
    if (cleanedStderr.trim()) parts.push(`stderr 尾部：\n${cleanedStderr.trim().slice(-1600)}`);
    const error = withUsage(new LoopAutoGoError(parts.join('\n') || `${provider} 执行失败`, { code: proc.code === 0 ? 'PROTOCOL_ERROR' : 'CLI_FAILED' }));
    error.stderr = cleanedStderr;
    throw error;
  }
  // A model actually reported by the CLI overrides whatever was requested.
  // Without a report we only claim the requested model when it was truly
  // passed on the command line; otherwise we report the provider default.
  const reportedModel = typeof parsed.model === 'string' ? parsed.model.trim() : '';
  const appliedModel = reportedModel || plan.modelForCli || plan.defaultAppliedModel;
  return {
    provider,
    model: appliedModel,
    exitCode: proc.code ?? 0,
    text: parsed.text,
    stderr: cleanedStderr,
    usage: parsed.usage ?? null,
    terminal: parsed.terminal,
    sessionId: parsed.sessionId ?? safeResume ?? null,
    resumed: Boolean(safeResume),
    durationMs,
    requested: plan.requested,
    applied: { provider, model: appliedModel, effort: plan.appliedEffort },
    degradation: plan.degradation,
  };
}

/**
 * Binary/entry resolution. Explicit configuration wins. On Windows a `.cmd`
 * shim is never used for user prompt text; we prefer the native entry behind
 * npm/nvm shims, and reject unsafe wrappers for positional prompts.
 */
export function resolveProvider(id, config = {}) {
  const explicit = typeof config.executable === 'string' ? config.executable.trim() : '';
  let found;
  if (explicit) {
    found = resolveExplicit(explicit, id);
    if (!found) throw new LoopAutoGoError(`找不到配置的可执行文件：${explicit}`, { code: 'PROVIDER_NOT_FOUND' });
  } else {
    found = locateOnPath(DEFAULT_COMMANDS[id]);
    if (!found) throw new LoopAutoGoError(`未在 PATH 中找到 ${DEFAULT_COMMANDS[id]}`, { code: 'PROVIDER_NOT_FOUND' });
  }
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(found.file)) {
    const native = !explicit ? nativeEntryFor(id, found.file) : null;
    if (native) return native;
    return { file: found.file, baseArgs: [], envPatch: {}, wrapper: true, source: 'windows-cmd-wrapper', displayPath: found.file };
  }
  if (id === 'codex' && /\.(js|mjs|cjs)$/i.test(found.file)) {
    const node = process.env.DSH_NODE_EXECUTABLE && process.versions.electron ? process.execPath : process.execPath;
    return { file: node, baseArgs: [found.file], envPatch: process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {}, wrapper: false, source: 'node-entry', displayPath: found.file };
  }
  return { file: found.file, baseArgs: [], envPatch: {}, wrapper: false, source: found.source, displayPath: found.file };
}

function resolveExplicit(input, id) {
  if (path.isAbsolute(input) || /[\\/]/.test(input)) {
    const file = path.resolve(input);
    if (!fs.existsSync(file)) return null;
    return { file, baseArgs: [], envPatch: {}, source: 'configured', displayPath: file };
  }
  const found = locateOnPath(input);
  if (!found) return null;
  return { ...found, source: 'configured-path' };
}

function locateOnPath(command) {
  const extensions = process.platform === 'win32'
    ? (process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean).map((ext) => ext.toLowerCase())
    : [''];
  const dirs = String(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exact = path.extname(command) ? [''] : [];
  for (const dir of dirs) {
    for (const ext of exact.length ? exact : extensions) {
      const candidate = path.join(dir, `${command}${ext}`);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
        return { file: candidate, baseArgs: [], envPatch: {}, wrapper: false, source: 'path', displayPath: candidate };
      } catch {}
    }
  }
  return null;
}

function nativeEntryFor(id, shim) {
  if (id !== 'dsh') {
    const dir = path.dirname(shim);
    const modules = path.join(dir, 'node_modules');
    if (id === 'claude-code') {
      const file = path.join(modules, '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
      if (isFile(file)) return native(file, [], 'native-package-entry');
    }
    if (id === 'opencode') {
      const file = path.join(modules, 'opencode-ai', 'bin', 'opencode.exe');
      if (isFile(file)) return native(file, [], 'native-package-entry');
    }
    if (id === 'codex') {
      const exe = path.join(modules, '@openai', 'codex', 'bin', 'codex.exe');
      if (isFile(exe)) return native(exe, [], 'native-package-entry');
      const js = path.join(modules, '@openai', 'codex', 'bin', 'codex.js');
      const node = path.join(dir, 'node.exe');
      if (isFile(js) && isFile(node)) return native(node, [js], 'native-node-entry');
      if (isFile(js) && isFile(process.execPath)) return native(process.execPath, [js], 'native-node-entry', process.versions.electron ? { ELECTRON_RUN_AS_NODE: '1' } : {});
    }
    return null;
  }
  // dsh.cmd lives at <root>/resources/runtime/cli/bin/dsh.cmd and invokes
  // "<root>/DeepSeek Harness.exe" --expose-internals "<root>/resources/app.asar/.../cli.js".
  const binDir = path.dirname(shim);
  const resources = path.resolve(binDir, '..', '..', '..');
  const root = path.resolve(resources, '..');
  const exe = path.join(root, 'DeepSeek Harness.exe');
  const cli = path.join(resources, 'app.asar', 'dsh', 'node_modules', '@deepseek-ai', 'dsh-desktop-host', 'lib', 'cli.js');
  if (isFile(exe)) return native(exe, ['--expose-internals', cli], 'dsh-native-entry', { ELECTRON_RUN_AS_NODE: '1' });
  return null;
}

function native(file, baseArgs, source, envPatch = {}) {
  return { file, baseArgs, envPatch, wrapper: false, source, displayPath: file };
}

export function buildInvocation(id, { resolved, config, prompt, workspace, artifactDir, resumeSessionId, model: modelOverride, effort }) {
  const permission = PROVIDER_PERMISSION_OPTIONS[id]?.includes(config.permission)
    ? config.permission
    : PROVIDER_PERMISSION_OPTIONS[id]?.[0];
  const model = normalizeRequestedText(modelOverride) || normalizeRequestedText(config.model);
  let args = [];
  let stdinText;
  if (id === 'claude-code') {
    args = ['-p', '--output-format', 'stream-json', '--verbose', '--input-format', 'stream-json', '--permission-mode', permission];
    if (model) args.push('--model', model);
    // Confirmed against `claude --help`: --effort <low|medium|high|xhigh|max>.
    if (normalizeRequestedText(effort)) args.push('--effort', normalizeRequestedText(effort));
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    // Contract artifacts live outside the project workspace; grant only that
    // per-attempt directory without changing the configured permission mode.
    args.push('--add-dir', artifactDir);
    stdinText = `${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: prompt }] } })}\n`;
  } else if (id === 'codex') {
    // codex exec is non-interactive: without approval_policy=never it tries
    // to ask a human and rejects its own commands. Also add the artifact dir
    // as a writable root so contract files can be collected under sandbox.
    if (resumeSessionId) {
      // `exec resume` has a smaller option set; pass sandbox and the artifact
      // writable root via config and rely on the process cwd for the workspace.
      const roots = JSON.stringify([artifactDir.replace(/\\/g, '/')]);
      args = ['exec', 'resume', '--json', '-c', 'approval_policy="never"', '-c', `sandbox_mode="${permission}"`,
        '-c', `sandbox_workspace_write.writable_roots=${roots}`, '--skip-git-repo-check'];
      if (model) args.push('-m', model);
      args.push(resumeSessionId, '-');
    } else {
      args = ['exec', '--json', '-s', permission, '--config', 'approval_policy="never"', '--add-dir', artifactDir, '--skip-git-repo-check', '-C', workspace];
      if (model) args.push('-m', model);
      args.push('-');
    }
    stdinText = prompt;
  } else if (id === 'opencode') {
    args = ['run', '--format', 'json', '--thinking', '--dir', workspace];
    if (resumeSessionId) args.push('--session', resumeSessionId);
    if (model) args.push('-m', model);
    if (permission === 'auto') args.push('--auto');
    if (prompt.length > MAX_PROMPT_FOR_OPENCODE_ARGV) {
      throw new LoopAutoGoError('OpenCode 提示词过长；请缩短对话上下文或换用支持 stdin 的 CLI', { code: 'PROMPT_TOO_LONG' });
    }
    args.push('--', prompt);
  } else if (id === 'dsh') {
    args = ['--profile', 'headless', '--json', '--permission-mode', permission, '--approval-policy', 'never', '--add-dir', artifactDir];
    if (resumeSessionId) args.push('--session-id', resumeSessionId);
    args.push('-');
    // DSH headless has no --model flag (verified from its help); it uses the
    // selected headless profile's own model route. Do not inject an invalid flag.
    stdinText = prompt;
  }
  // commandFor() prepends the interpreter/entry base arguments exactly once.
  // Keeping them out of `args` prevents `node codex.js codex.js exec ...`
  // and duplicate DSH launcher arguments at runtime.
  const allArgs = [...args];
  if (resolved.wrapper) {
    const safe = [...resolved.baseArgs, ...allArgs].every((arg) => /^[A-Za-z0-9_./:=@+-]+$/.test(arg));
    if (!safe) {
      throw new LoopAutoGoError(`${PROVIDER_LABELS[id]} 仅解析到 Windows .cmd 包装器，无法安全传递参数。请在设置中指定原生可执行文件。`, { code: 'UNSAFE_WRAPPER' });
    }
  }
  return { args: allArgs, stdinText, envPatch: { LOOPAUTOGO_ARTIFACT_DIR: artifactDir } };
}

function commandFor(resolved, args) {
  return {
    file: resolved.file,
    args: [...resolved.baseArgs, ...args],
    wrapper: resolved.wrapper === true,
    env: resolved.envPatch,
  };
}

export function parseProviderOutput(provider, stdout) {
  const lines = String(stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  if (provider === 'claude-code') return parseClaude(lines);
  if (provider === 'codex') return parseCodex(lines);
  if (provider === 'opencode') return parseOpencode(lines);
  if (provider === 'dsh') return parseDsh(lines);
  return { ok: false, text: '', error: `未知执行器：${provider}`, terminal: false, noise: 0 };
}

function parseClaude(lines) {
  let terminal = false;
  let isError = false;
  let finalText = '';
  let assistantText = '';
  let error = '';
  let usage = null;
  let model = '';
  let noise = 0;
  let sessionId = '';
  for (const line of lines) {
    if (!line.startsWith('{')) { noise += 1; continue; }
    let event;
    try { event = JSON.parse(line); } catch { noise += 1; continue; }
    if (event.type === 'system' && event.subtype === 'init') {
      model = event.model ?? model;
      if (typeof event.session_id === 'string') sessionId = event.session_id;
    } else if (event.type === 'assistant') {
      const content = event.message?.content ?? event.content;
      const text = contentText(content);
      if (text) assistantText = text;
      model = event.message?.model ?? model;
    } else if (event.type === 'result') {
      terminal = true;
      if (typeof event.session_id === 'string') sessionId = event.session_id;
      isError = event.is_error === true || event.subtype === 'error';
      finalText = contentText(event.result ?? event.text ?? event.message?.content) || finalText;
      if (isError) error = finalText || event.subtype || 'Claude Code 返回了错误终态';
      if (event.usage) usage = event.usage;
    } else if (event.type === 'error') {
      error = event.error?.message ?? event.message ?? JSON.stringify(event);
    }
  }
  const text = stripAnsi(finalText || assistantText).trim();
  const ok = terminal && !isError && Boolean(text);
  if (!error && terminal && !text) error = 'Claude Code 返回了空的最终结果';
  return { ok, text, error, terminal, usage, model, noise, ...(sessionId ? { sessionId } : {}) };
}

function parseCodex(lines) {
  let terminal = false;
  let isError = false;
  let text = '';
  let error = '';
  let usage = null;
  let model = '';
  let noise = 0;
  let sessionId = '';
  for (const line of lines) {
    if (!line.startsWith('{')) { noise += 1; continue; }
    let event;
    try { event = JSON.parse(line); } catch { noise += 1; continue; }
    if (event.type === 'turn.completed') {
      terminal = true;
      usage = event.usage ?? usage;
    } else if (event.type === 'turn.failed') {
      terminal = true;
      isError = true;
      error = event.error?.message ?? event.message ?? 'Codex turn failed';
    } else if (event.type === 'error') {
      error = event.message ?? event.error?.message ?? error;
    } else if (event.type === 'item.completed' || event.type === 'item.updated') {
      const item = event.item ?? {};
      if (item.type === 'agent_message') {
        const value = item.text ?? item.message ?? contentText(item.content);
        if (value) text = value;
      } else if (item.type === 'error' && item.message) {
        error = item.message;
      }
    } else if (event.type === 'thread.started') {
      model = event.model ?? model;
      if (typeof event.thread_id === 'string') sessionId = event.thread_id;
      else if (typeof event.threadId === 'string') sessionId = event.threadId;
    }
  }
  text = stripAnsi(text).trim();
  return { ok: terminal && !isError && Boolean(text), text, error, terminal, usage, model, noise, ...(sessionId ? { sessionId } : {}) };
}

function parseOpencode(lines) {
  let terminal = false;
  let isError = false;
  let text = '';
  let error = '';
  let usage = null;
  let reason = '';
  let noise = 0;
  let sessionId = '';
  for (const line of lines) {
    if (!line.startsWith('{')) {
      // OpenCode may print an ASCII banner before JSON; it is noise, not output.
      noise += 1;
      continue;
    }
    let event;
    try { event = JSON.parse(line); } catch { noise += 1; continue; }
    const maybeSession = event.sessionID ?? event.session_id ?? event.session?.id ?? event.data?.sessionID ?? event.data?.session_id;
    if (typeof maybeSession === 'string' && maybeSession) sessionId = maybeSession;
    const type = event.type ?? event.part?.type ?? '';
    if (type === 'error') {
      isError = true;
      error = event.error?.data?.message ?? event.error?.message ?? event.message ?? event.part?.error ?? 'OpenCode error event';
      continue;
    }
    const part = event.part ?? event.data?.part ?? (event.type ? null : event);
    if (!part || typeof part !== 'object') continue;
    if (typeof part.sessionID === 'string' && part.sessionID) sessionId = part.sessionID;
    if ((type === 'text' || part.type === 'text') && typeof part.text === 'string') {
      text = part.text;
    }
    if ((type === 'step_finish' || part.type === 'step_finish') && part.reason !== undefined) {
      reason = String(part.reason);
      if (reason && reason !== 'tool-calls') terminal = true;
      if (part.tokens) usage = accumulateUsage(usage, part.tokens);
    }
  }
  text = stripAnsi(text).trim();
  if (isError && !error) error = 'OpenCode returned an error event';
  return { ok: terminal && !isError && Boolean(text), text, error, terminal, usage, reason, noise, ...(sessionId ? { sessionId } : {}) };
}

function accumulateUsage(current, next) {
  if (!next || typeof next !== 'object') return current;
  if (!current) return structuredClone(next);
  const merged = { ...current };
  for (const [key, value] of Object.entries(next)) {
    if (typeof value === 'number' && Number.isFinite(value)) {
      merged[key] = (typeof current[key] === 'number' ? current[key] : 0) + value;
    } else if (value && typeof value === 'object' && !Array.isArray(value)) {
      merged[key] = accumulateUsage(current[key], value);
    }
  }
  return merged;
}

function parseDsh(lines) {
  let terminal = false;
  let isError = false;
  let finalText = '';
  let fallbackText = '';
  let error = '';
  let usage = null;
  let model = '';
  let noise = 0;
  let sessionId = '';
  for (const line of lines) {
    if (!line.startsWith('{')) { noise += 1; continue; }
    let event;
    try { event = JSON.parse(line); } catch { noise += 1; continue; }
    if (event.type === 'final') {
      terminal = true;
      finalText = contentText(event.text ?? event.data?.text ?? event.message?.content) || finalText;
      const kind = event.reason?.kind ?? event.reason ?? event.data?.reason?.kind;
      if (kind !== 'completed') {
        isError = true;
        error = event.reason?.message ?? event.message ?? `DSH run ended with reason: ${String(kind ?? 'unknown')}`;
      }
      usage = event.usage ?? event.data?.usage ?? usage;
    } else if (event.type === 'error') {
      error = event.message ?? event.error?.message ?? JSON.stringify(event).slice(0, 500);
    } else if (event.type === 'text' && event.truncated !== true) {
      const piece = contentText(event.text ?? event.data?.text);
      if (piece) fallbackText = piece;
    } else if (event.type === 'status') {
      usage = event.usage ?? event.data?.usage ?? usage;
    } else if (event.type === 'session') {
      model = event.model ?? model;
      const id = event.sessionId ?? event.session_id ?? event.id ?? event.data?.sessionId ?? event.data?.id;
      if (typeof id === 'string') sessionId = id;
    }
  }
  const text = stripAnsi(finalText || fallbackText).trim();
  return { ok: terminal && !isError && Boolean(text), text, error, terminal, usage, model, noise, ...(sessionId ? { sessionId } : {}) };
}

function contentText(value) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return value.map((part) => typeof part === 'string' ? part : part?.type === 'text' || typeof part?.text === 'string' ? part.text ?? '' : '').join('');
  }
  if (value && typeof value === 'object' && typeof value.text === 'string') return value.text;
  return '';
}

function stripAnsi(text) {
  return String(text ?? '').replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, '').replace(/\u001b\][^\u0007]*(?:\u0007|\u001b\\)/g, '');
}

function isFile(file) {
  try { return fs.statSync(file).isFile(); } catch { return false; }
}
