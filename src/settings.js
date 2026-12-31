import fs from 'node:fs';
import path from 'node:path';
import { LoopAutoGoError } from './errors.js';

export const PROVIDER_IDS = ['claude-code', 'codex', 'opencode', 'dsh'];
export const PROVIDER_LABELS = {
  auto: '自动选择可用 CLI',
  mock: '模拟执行（验收 / 演示）',
  'claude-code': 'Claude Code',
  codex: 'Codex CLI',
  opencode: 'OpenCode',
  dsh: 'DeepSeek Harness',
};
export const PROVIDER_PERMISSION_OPTIONS = {
  'claude-code': ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan'],
  codex: ['read-only', 'workspace-write', 'danger-full-access'],
  opencode: ['safe', 'auto'],
  // DSH rc.5's default permission presets are workspace-write and
  // danger-full-access. "read-only" is a sandbox mode, not a headless
  // --permission-mode preset, so offering it here would fail at startup.
  dsh: ['workspace-write', 'danger-full-access'],
};

export const DEFAULT_SETTINGS = Object.freeze({
  defaultProvider: 'auto',
  maxParallel: 2,
  nodeTimeoutSec: 1800,
  maxAttempts: 2,
  autoStartPlans: true,
  allowScriptNodes: false,
  autoResumeInterrupted: false,
  defaultWorkspace: '',
  mockDelayMs: 120,
  // LoopAutoGo 0.3: execution / budget / rework behavior. All defaults keep
  // the 0.2 behavior unless the user opts into a different value.
  workspaceMode: 'auto',
  idleTimeoutSec: 300,
  autoReworkMax: 1,
  maxTokensPerRun: 0,
  notifications: { browser: false, sound: false },
  delivery: {
    mode: 'local', remote: 'origin', createDraftPr: true, createIssue: false, watchChecks: false,
  },
  providers: {
    'claude-code': { enabled: true, executable: '', model: '', permission: 'acceptEdits' },
    codex: { enabled: true, executable: '', model: '', permission: 'workspace-write' },
    opencode: { enabled: true, executable: '', model: '', permission: 'safe' },
    dsh: { enabled: true, executable: '', model: '', permission: 'workspace-write' },
  },
});

export function cloneSettings(input = DEFAULT_SETTINGS) {
  return structuredClone(input);
}

export function defaultWorkspace(settings = DEFAULT_SETTINGS) {
  // Never silently suggest the Host process cwd: in DSH Desktop that can be
  // the user's profile directory. The UI must ask for an explicit project
  // path; tools derive cwd from the originating Session or this setting.
  return typeof settings.defaultWorkspace === 'string' ? settings.defaultWorkspace : '';
}

export function validateSettings(input, { base = DEFAULT_SETTINGS } = {}) {
  const value = input && typeof input === 'object' ? input : {};
  const merged = cloneSettings(base);
  if (value.defaultProvider !== undefined) {
    if (!['auto', 'mock', ...PROVIDER_IDS].includes(value.defaultProvider)) {
      throw new LoopAutoGoError('默认执行器无效', { code: 'INVALID_SETTINGS' });
    }
    merged.defaultProvider = value.defaultProvider;
  }
  if (value.maxParallel !== undefined) {
    merged.maxParallel = requireInt(value.maxParallel, 'maxParallel', 1, 8);
  }
  if (value.nodeTimeoutSec !== undefined) {
    merged.nodeTimeoutSec = requireInt(value.nodeTimeoutSec, 'nodeTimeoutSec', 10, 7200);
  }
  if (value.maxAttempts !== undefined) {
    merged.maxAttempts = requireInt(value.maxAttempts, 'maxAttempts', 1, 5);
  }
  if (value.mockDelayMs !== undefined) {
    merged.mockDelayMs = requireInt(value.mockDelayMs, 'mockDelayMs', 0, 10000);
  }
  if (value.workspaceMode !== undefined) {
    if (!['auto', 'shared'].includes(value.workspaceMode)) {
      throw new LoopAutoGoError('workspaceMode 必须是 auto 或 shared', { code: 'INVALID_SETTINGS' });
    }
    merged.workspaceMode = value.workspaceMode;
  }
  if (value.idleTimeoutSec !== undefined) {
    merged.idleTimeoutSec = requireInt(value.idleTimeoutSec, 'idleTimeoutSec', 30, 3600);
  }
  if (value.autoReworkMax !== undefined) {
    merged.autoReworkMax = requireInt(value.autoReworkMax, 'autoReworkMax', 0, 3);
  }
  if (value.maxTokensPerRun !== undefined) {
    const budget = requireInt(value.maxTokensPerRun, 'maxTokensPerRun', 0, 100000000);
    if (budget !== 0 && budget < 1000) {
      throw new LoopAutoGoError('maxTokensPerRun 必须是 0（不限制）或 1000–100000000 的整数', { code: 'INVALID_SETTINGS' });
    }
    merged.maxTokensPerRun = budget;
  }
  for (const key of ['autoStartPlans', 'allowScriptNodes', 'autoResumeInterrupted']) {
    if (value[key] !== undefined) {
      if (typeof value[key] !== 'boolean') {
        throw new LoopAutoGoError(`${key} 必须是布尔值`, { code: 'INVALID_SETTINGS' });
      }
      merged[key] = value[key];
    }
  }
  if (value.notifications !== undefined) {
    if (!value.notifications || typeof value.notifications !== 'object' || Array.isArray(value.notifications)) {
      throw new LoopAutoGoError('notifications 必须是对象', { code: 'INVALID_SETTINGS' });
    }
    for (const key of ['browser', 'sound']) {
      if (value.notifications[key] === undefined) continue;
      if (typeof value.notifications[key] !== 'boolean') {
        throw new LoopAutoGoError(`notifications.${key} 必须是布尔值`, { code: 'INVALID_SETTINGS' });
      }
      merged.notifications[key] = value.notifications[key];
    }
  }
  if (value.delivery !== undefined) {
    const delivery = value.delivery;
    if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery)) {
      throw new LoopAutoGoError('delivery 必须是对象', { code: 'INVALID_SETTINGS' });
    }
    if (delivery.mode !== undefined) {
      if (!['local', 'github'].includes(delivery.mode)) {
        throw new LoopAutoGoError('delivery.mode 必须是 local 或 github', { code: 'INVALID_SETTINGS' });
      }
      merged.delivery.mode = delivery.mode;
    }
    if (delivery.remote !== undefined) {
      const remote = cleanString(delivery.remote, 'delivery.remote', 80);
      if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(remote)) {
        throw new LoopAutoGoError('delivery.remote 名称无效', { code: 'INVALID_SETTINGS' });
      }
      merged.delivery.remote = remote;
    }
    for (const key of ['createDraftPr', 'createIssue', 'watchChecks']) {
      if (delivery[key] === undefined) continue;
      if (typeof delivery[key] !== 'boolean') {
        throw new LoopAutoGoError(`delivery.${key} 必须是布尔值`, { code: 'INVALID_SETTINGS' });
      }
      merged.delivery[key] = delivery[key];
    }
  }
  if (value.defaultWorkspace !== undefined) {
    const workspace = cleanString(value.defaultWorkspace, 'defaultWorkspace', 1000);
    if (workspace && !path.isAbsolute(workspace)) {
      throw new LoopAutoGoError('默认工作目录必须是绝对路径', { code: 'INVALID_SETTINGS' });
    }
    if (workspace) assertExistingDir(workspace, '默认工作目录');
    merged.defaultWorkspace = workspace;
  }
  if (value.providers !== undefined) {
    if (!value.providers || typeof value.providers !== 'object') {
      throw new LoopAutoGoError('providers 必须是对象', { code: 'INVALID_SETTINGS' });
    }
    for (const id of PROVIDER_IDS) {
      const patch = value.providers[id];
      if (patch === undefined) continue;
      if (!patch || typeof patch !== 'object') {
        throw new LoopAutoGoError(`${id} 的执行器设置无效`, { code: 'INVALID_SETTINGS' });
      }
      const current = merged.providers[id];
      if (patch.enabled !== undefined) {
        if (typeof patch.enabled !== 'boolean') throw new LoopAutoGoError(`${id}.enabled 必须是布尔值`, { code: 'INVALID_SETTINGS' });
        current.enabled = patch.enabled;
      }
      if (patch.executable !== undefined) {
        const executable = cleanString(patch.executable, `${id}.executable`, 1000);
        if (executable && /[\r\n\0]/.test(executable)) {
          throw new LoopAutoGoError(`${id} 的可执行文件包含非法字符`, { code: 'INVALID_SETTINGS' });
        }
        current.executable = executable;
      }
      if (patch.model !== undefined) current.model = cleanString(patch.model, `${id}.model`, 160);
      if (patch.permission !== undefined) {
        if (!PROVIDER_PERMISSION_OPTIONS[id].includes(patch.permission)) {
          throw new LoopAutoGoError(`${id} 的权限模式无效`, { code: 'INVALID_SETTINGS' });
        }
        current.permission = patch.permission;
      }
    }
  }
  // Changing the default executor to a disabled one is a likely configuration mistake.
  if (merged.defaultProvider !== 'auto' && merged.defaultProvider !== 'mock') {
    const p = merged.providers[merged.defaultProvider];
    if (p && p.enabled === false) {
      throw new LoopAutoGoError('默认执行器已禁用，请先启用或改用“自动选择”', { code: 'INVALID_SETTINGS' });
    }
  }
  return merged;
}

export function publicSettings(settings) {
  return {
    ...cloneSettings(settings),
    suggestedWorkspace: defaultWorkspace(settings),
    providerLabels: PROVIDER_LABELS,
    providerPermissionOptions: PROVIDER_PERMISSION_OPTIONS,
  };
}

function requireInt(value, name, min, max) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) {
    throw new LoopAutoGoError(`${name} 必须是 ${min}–${max} 的整数`, { code: 'INVALID_SETTINGS' });
  }
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new LoopAutoGoError(`${name} 必须是 ${min}–${max} 的整数`, { code: 'INVALID_SETTINGS' });
  }
  return number;
}

function cleanString(value, name, max) {
  if (typeof value !== 'string') throw new LoopAutoGoError(`${name} 必须是字符串`, { code: 'INVALID_SETTINGS' });
  const trimmed = value.trim();
  if (trimmed.length > max) throw new LoopAutoGoError(`${name} 不能超过 ${max} 个字符`, { code: 'INVALID_SETTINGS' });
  return trimmed;
}

export function assertExistingDir(dir, label = '工作目录') {
  let stat;
  try {
    stat = fs.statSync(dir);
  } catch {
    throw new LoopAutoGoError(`${label}不存在：${dir}`, { code: 'WORKSPACE_NOT_FOUND' });
  }
  if (!stat.isDirectory()) throw new LoopAutoGoError(`${label}不是文件夹：${dir}`, { code: 'WORKSPACE_NOT_DIRECTORY' });
}
