import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { runPreflight, buildFailureSummary } from '../src/preflight.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { LoopAutoGoError } from '../src/errors.js';

function gitSync(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
}

async function makeRepo(label = 'repo') {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), `loopautogo-preflight-${label}-`));
  const repo = path.join(temp, 'project');
  await fs.mkdir(repo, { recursive: true });
  gitSync(repo, ['init', '-b', 'main']);
  gitSync(repo, ['config', 'user.name', 'LoopAutoGo Test']);
  gitSync(repo, ['config', 'user.email', 'test@example.invalid']);
  gitSync(repo, ['config', 'commit.gpgsign', 'false']);
  await fs.writeFile(path.join(repo, 'README.md'), '# preflight fixture\n', 'utf8');
  gitSync(repo, ['add', 'README.md']);
  gitSync(repo, ['commit', '-m', 'initial commit']);
  return { temp, repo };
}

function registryWith(entries) {
  const calls = { detectAll: 0 };
  return {
    calls,
    registry: {
      async detectAll() {
        calls.detectAll += 1;
        return entries;
      },
      getProvider(id) {
        return entries.find((entry) => entry.id === id && entry.custom) ?? null;
      },
    },
  };
}

const HEALTHY = [
  { id: 'claude-code', label: 'Claude Code', installed: true, enabled: true, available: true, version: 'claude 1.0', path: 'C:/bin/claude.exe' },
  { id: 'codex', label: 'Codex', installed: false, enabled: true, available: false, version: '', path: '', reason: '未在 PATH 中找到 codex' },
  { id: 'opencode', label: 'OpenCode', installed: false, enabled: true, available: false, version: '', path: '', reason: '未在 PATH 中找到 opencode' },
  { id: 'dsh', label: 'DSH', installed: false, enabled: true, available: false, version: '', path: '', reason: '未在 PATH 中找到 dsh' },
];

function byId(result) {
  return Object.fromEntries(result.checks.map((item) => [item.id, item]));
}

test('runPreflight passes on a clean git repo and reports branch/HEAD/provider/budget read-only', async () => {
  const { temp, repo } = await makeRepo('clean');
  try {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.maxTokensPerRun = 1000;
    const { registry, calls } = registryWith(HEALTHY);
    const workflow = {
      nodes: [
        { id: 'plan', type: 'agent', provider: 'claude-code' },
        { id: 'gate', type: 'human_gate' },
      ],
      policy: { maxTokensPerRun: 5000, nodeTimeoutSec: 600 },
    };
    const before = gitSync(repo, ['status', '--porcelain=v1', '--untracked-files=all']);
    const result = await runPreflight({ workspace: repo, workflow, settings, registry, now: () => Date.UTC(2026, 0, 2, 3, 4, 5) });
    const after = gitSync(repo, ['status', '--porcelain=v1', '--untracked-files=all']);

    assert.equal(result.at, '2026-01-02T03:04:05.000Z');
    assert.equal(result.ok, true);
    assert.deepEqual(result.warnings, []);
    assert.deepEqual(result.blocking, []);
    const map = byId(result);
    assert.equal(map.workspace.status, 'pass');
    assert.equal(map['git.repository'].status, 'pass');
    assert.equal(map['git.branch'].status, 'pass');
    assert.equal(map['git.branch'].details.branch, 'main');
    assert.match(map['git.head'].details.head, /^[0-9a-f]{40}$/);
    assert.equal(map['git.status'].code, 'GIT_CLEAN');
    assert.equal(map['git.locks'].code, 'GIT_NO_LOCKS');
    assert.equal(map['git.operation'].code, 'GIT_IDLE');
    assert.equal(map['provider.claude-code'].status, 'pass');
    assert.equal(map['provider.claude-code'].details.provider, 'claude-code');
    assert.equal(map['provider.claude-code.auth'].status, 'unknown');
    assert.equal(map['provider.claude-code.auth'].code, 'AUTH_UNKNOWN');
    assert.equal(map['budget.tokens'].code, 'BUDGET_SET');
    assert.equal(map['budget.tokens'].details.maxTokensPerRun, 5000);
    assert.equal(map.timeout.code, 'TIMEOUT_SET');
    assert.equal(map.timeout.details.nodeTimeoutSec, 600);
    assert.ok(Number.isFinite(map.timeout.details.idleTimeoutSec));
    assert.equal(calls.detectAll, 1);
    assert.equal(before, after, 'preflight must not modify the working tree');
    for (const item of result.checks) {
      assert.ok(['pass', 'warn', 'fail', 'unknown'].includes(item.status));
      assert.equal(typeof item.code, 'string');
      assert.equal(typeof item.message, 'string');
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runPreflight reports dirty tree, git locks and merge markers as non-blocking warnings and never deletes locks', async () => {
  const { temp, repo } = await makeRepo('dirty');
  try {
    await fs.writeFile(path.join(repo, 'README.md'), '# changed\n', 'utf8');
    await fs.writeFile(path.join(repo, 'untracked.txt'), 'new file\n', 'utf8');
    const lockFile = path.join(repo, '.git', 'index.lock');
    const mergeHead = path.join(repo, '.git', 'MERGE_HEAD');
    await fs.writeFile(lockFile, 'locked\n', 'utf8');
    await fs.writeFile(mergeHead, 'deadbeef\n', 'utf8');

    const settings = structuredClone(DEFAULT_SETTINGS);
    const { registry } = registryWith(HEALTHY);
    const workflow = { nodes: [{ id: 'build', type: 'agent', provider: 'claude-code' }] };
    const result = await runPreflight({ workspace: repo, workflow, settings, registry });
    const map = byId(result);

    assert.equal(map['git.status'].status, 'warn');
    assert.equal(map['git.status'].code, 'GIT_DIRTY');
    assert.equal(map['git.status'].details.count, 2);
    assert.deepEqual([...map['git.status'].details.files].sort(), ['README.md', 'untracked.txt']);
    assert.equal(map['git.locks'].status, 'warn');
    assert.equal(map['git.locks'].code, 'GIT_LOCK_PRESENT');
    assert.deepEqual(map['git.locks'].details.files, ['index.lock']);
    assert.equal(map['git.operation'].status, 'warn');
    assert.equal(map['git.operation'].code, 'GIT_OPERATION_IN_PROGRESS');
    assert.deepEqual(map['git.operation'].details.markers, ['MERGE_HEAD']);
    // Default settings have no token budget cap: advisory warning, not blocking.
    assert.equal(map['budget.tokens'].status, 'warn');
    assert.equal(map['budget.tokens'].code, 'BUDGET_UNLIMITED');
    assert.equal(result.ok, true);
    assert.deepEqual(result.blocking, []);
    assert.ok(result.warnings.includes('GIT_DIRTY'));
    assert.ok(result.warnings.includes('GIT_LOCK_PRESENT'));
    assert.ok(result.warnings.includes('GIT_OPERATION_IN_PROGRESS'));
    assert.ok(result.warnings.includes('BUDGET_UNLIMITED'));
    // Preflight must leave the lock files (and merge state) untouched.
    assert.equal(await fs.readFile(lockFile, 'utf8'), 'locked\n');
    assert.equal(await fs.readFile(mergeHead, 'utf8'), 'deadbeef\n');
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runPreflight fails on missing/non-directory workspace and skips git checks as unknown', async () => {
  const { temp, repo } = await makeRepo('missing');
  try {
    const { registry } = registryWith(HEALTHY);
    const workflow = { nodes: [{ id: 'build', type: 'agent', provider: 'claude-code' }] };
    const missing = await runPreflight({ workspace: path.join(temp, 'does-not-exist'), workflow, settings: structuredClone(DEFAULT_SETTINGS), registry });
    const missingMap = byId(missing);
    assert.equal(missing.ok, false);
    assert.deepEqual(missing.blocking, ['WORKSPACE_MISSING']);
    assert.equal(missingMap.workspace.status, 'fail');
    assert.equal(missingMap['git.repository'].status, 'unknown');
    assert.equal(missingMap['git.repository'].code, 'GIT_SKIPPED');
    assert.equal(missingMap['provider.claude-code'].status, 'pass', 'provider checks still run');

    const notDirectory = await runPreflight({ workspace: path.join(repo, 'README.md'), workflow, settings: structuredClone(DEFAULT_SETTINGS), registry });
    assert.equal(byId(notDirectory).workspace.code, 'WORKSPACE_NOT_DIRECTORY');
    assert.equal(notDirectory.ok, false);
    assert.deepEqual(notDirectory.blocking, ['WORKSPACE_NOT_DIRECTORY']);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runPreflight warns (not blocks) for a non-git workspace directory', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-preflight-nogit-'));
  try {
    const { registry } = registryWith(HEALTHY);
    const result = await runPreflight({
      workspace: temp,
      workflow: { nodes: [{ id: 'build', type: 'agent', provider: 'claude-code' }] },
      settings: structuredClone(DEFAULT_SETTINGS),
      registry,
    });
    const map = byId(result);
    assert.equal(map['git.repository'].status, 'warn');
    assert.equal(map['git.repository'].code, 'GIT_NOT_REPO');
    assert.equal(result.ok, true);
    assert.deepEqual(result.blocking, []);
    assert.ok(result.warnings.includes('GIT_NOT_REPO'));
    assert.equal(map['git.branch'], undefined);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runPreflight blocks on disabled, missing, unknown or unavailable providers and reports unknown when detection is impossible', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-preflight-provider-'));
  try {
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.providers.codex = { ...settings.providers.codex, enabled: false };
    const { registry, calls } = registryWith(HEALTHY);
    const workflow = {
      nodes: [
        { id: 'a', type: 'agent', provider: 'codex' },
        { id: 'b', type: 'agent', provider: 'opencode' },
        { id: 'c', type: 'agent', provider: 'mystery-cli' },
      ],
    };
    const result = await runPreflight({ workspace: temp, workflow, settings, registry });
    const map = byId(result);
    assert.equal(map['provider.codex'].status, 'fail');
    assert.equal(map['provider.codex'].code, 'PROVIDER_DISABLED');
    assert.equal(map['provider.opencode'].status, 'fail');
    assert.equal(map['provider.opencode'].code, 'PROVIDER_NOT_INSTALLED');
    assert.match(map['provider.opencode'].message, /未在 PATH 中找到 opencode/);
    assert.equal(map['provider.mystery-cli'].status, 'fail');
    assert.equal(map['provider.mystery-cli'].code, 'UNKNOWN_PROVIDER');
    assert.deepEqual(result.blocking, ['PROVIDER_DISABLED', 'PROVIDER_NOT_INSTALLED', 'UNKNOWN_PROVIDER']);
    assert.equal(result.ok, false);
    assert.equal(map['provider.codex.auth'], undefined, 'disabled providers do not get an auth probe');
    assert.equal(calls.detectAll, 1, 'one detection pass serves all providers in a preflight');

    // Auto selection with nothing installed fails; with an available CLI it passes.
    const autoWorkflow = { nodes: [{ id: 'a', type: 'agent', provider: 'auto' }] };
    const noneSettings = structuredClone(DEFAULT_SETTINGS);
    noneSettings.providers['claude-code'] = { ...noneSettings.providers['claude-code'], enabled: false };
    const none = await runPreflight({ workspace: temp, workflow: autoWorkflow, settings: noneSettings, registry: registryWith(HEALTHY).registry });
    assert.equal(byId(none)['provider.auto'].status, 'fail');
    assert.equal(byId(none)['provider.auto'].code, 'NO_PROVIDER');
    assert.deepEqual(none.blocking, ['NO_PROVIDER']);
    const some = await runPreflight({ workspace: temp, workflow: autoWorkflow, settings: structuredClone(DEFAULT_SETTINGS), registry: registryWith(HEALTHY).registry });
    assert.equal(byId(some)['provider.auto'].status, 'pass');
    assert.equal(byId(some)['provider.auto'].code, 'PROVIDER_AUTO');
    assert.equal(byId(some)['provider.auto'].details.chosen, 'claude-code');

    // Concrete defaultProvider replaces auto detection.
    const routed = structuredClone(DEFAULT_SETTINGS);
    routed.defaultProvider = 'mock';
    const viaDefault = await runPreflight({ workspace: temp, workflow: autoWorkflow, settings: routed, registry: registryWith(HEALTHY).registry });
    assert.equal(byId(viaDefault)['provider.mock'].status, 'pass');
    assert.equal(byId(viaDefault)['provider.auto'], undefined);

    // No registry: status unknown (never a crash, never a false pass).
    const unknown = await runPreflight({ workspace: temp, workflow: { nodes: [{ id: 'a', type: 'agent', provider: 'claude-code' }] }, settings: structuredClone(DEFAULT_SETTINGS), registry: null });
    assert.equal(byId(unknown)['provider.claude-code'].status, 'unknown');
    assert.equal(byId(unknown)['provider.claude-code'].code, 'PROVIDER_STATUS_UNKNOWN');
    assert.deepEqual(unknown.blocking, []);

    // Detection that throws is also unknown, not fatal.
    const throwing = { async detectAll() { throw new Error('probe exploded'); } };
    const thrown = await runPreflight({ workspace: temp, workflow: { nodes: [{ id: 'a', type: 'agent', provider: 'claude-code' }] }, settings: structuredClone(DEFAULT_SETTINGS), registry: throwing });
    assert.equal(byId(thrown)['provider.claude-code'].status, 'unknown');
    assert.equal(thrown.ok, true);

    // Trained custom providers registered in the adapter registry pass without detection.
    const customRegistry = {
      calls: 0,
      async detectAll() { this.calls += 1; return HEALTHY; },
      getProvider(id) { return id === 'acme-llm' ? { id, label: 'Acme', capabilities: {}, run() {} } : null; },
    };
    const custom = await runPreflight({ workspace: temp, workflow: { nodes: [{ id: 'a', type: 'agent', provider: 'acme-llm' }] }, settings: structuredClone(DEFAULT_SETTINGS), registry: customRegistry });
    assert.equal(byId(custom)['provider.acme-llm'].status, 'pass');
    assert.equal(byId(custom)['provider.acme-llm'].details.source, 'extension');
    assert.equal(customRegistry.calls, 0);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runPreflight validates budget and timeout configuration', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-preflight-budget-'));
  try {
    const { registry } = registryWith(HEALTHY);
    const run = (policy, settingsPatch = {}) => {
      const settings = { ...structuredClone(DEFAULT_SETTINGS), ...settingsPatch };
      return runPreflight({ workspace: temp, workflow: { nodes: [{ id: 'a', type: 'agent', provider: 'mock' }], policy }, settings, registry });
    };
    const invalidBudget = await run({ maxTokensPerRun: -5 });
    assert.equal(byId(invalidBudget)['budget.tokens'].status, 'fail');
    assert.equal(byId(invalidBudget)['budget.tokens'].code, 'BUDGET_INVALID');
    assert.ok(invalidBudget.blocking.includes('BUDGET_INVALID'));
    assert.equal(invalidBudget.ok, false);

    const invalidTimeout = await run({ nodeTimeoutSec: 0 });
    assert.equal(byId(invalidTimeout).timeout.status, 'fail');
    assert.equal(byId(invalidTimeout).timeout.code, 'TIMEOUT_INVALID');
    assert.ok(invalidTimeout.blocking.includes('TIMEOUT_INVALID'));

    const invalidIdle = await run({ idleTimeoutSec: Number.NaN });
    assert.equal(byId(invalidIdle).timeout.code, 'TIMEOUT_INVALID');

    const fallback = await run({}, { maxTokensPerRun: 2000, nodeTimeoutSec: 900, idleTimeoutSec: 120 });
    assert.equal(byId(fallback)['budget.tokens'].code, 'BUDGET_SET');
    assert.equal(byId(fallback)['budget.tokens'].details.maxTokensPerRun, 2000);
    assert.equal(byId(fallback).timeout.details.nodeTimeoutSec, 900);
    assert.equal(byId(fallback).timeout.details.idleTimeoutSec, 120);
    assert.equal(fallback.ok, true);
    // mock provider never triggers detection
    assert.equal(registryWith(HEALTHY).calls.detectAll, 0);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('buildFailureSummary maps error codes to fixed categories, keeps rawError and artifact ids, and emits no commands', () => {
  const rawMessage = 'CLI 退出码 1\nstderr 尾部：fatal: model not found';
  const error = new LoopAutoGoError(rawMessage, { code: 'CLI_FAILED' });
  error.exitCode = 1;
  error.stderr = 'fatal: model not found';
  const node = { id: 'impl', attempt: 2, artifacts: ['art-report'] };
  const run = {
    id: 'run-1',
    status: 'failed',
    artifacts: [
      { id: 'art-report', nodeId: 'impl', attempt: 2 },
      { id: 'art-old', nodeId: 'impl', attempt: 1 },
      { id: 'art-other', nodeId: 'review', attempt: 2 },
    ],
  };
  const summary = buildFailureSummary({ error, node, run });
  assert.deepEqual(Object.keys(summary).sort(), ['category', 'code', 'evidence', 'kind', 'reason', 'retry', 'schemaVersion', 'suggestions', 'title']);
  assert.equal(summary.schemaVersion, 1);
  assert.equal(summary.kind, 'execution');
  assert.equal(summary.code, 'CLI_FAILED');
  assert.equal(summary.category, 'environment');
  assert.equal(summary.title, '执行器 CLI 执行失败');
  assert.match(summary.reason, /CLI 退出码 1/);
  assert.deepEqual(summary.retry, { scope: 'node', retryable: true });
  assert.equal(summary.evidence.nodeId, 'impl');
  assert.equal(summary.evidence.attempt, 2);
  assert.deepEqual(summary.evidence.artifactIds, ['art-report']);
  assert.equal(summary.evidence.rawError.name, 'LoopAutoGoError');
  assert.equal(summary.evidence.rawError.code, 'CLI_FAILED');
  assert.equal(summary.evidence.rawError.message, rawMessage, 'raw error message must be preserved verbatim');
  assert.equal(summary.evidence.rawError.stderr, 'fatal: model not found');
  assert.equal(summary.evidence.rawError.exitCode, 1);
  assert.ok(summary.suggestions.length > 0);
  for (const suggestion of summary.suggestions) {
    assert.deepEqual(Object.keys(suggestion).sort(), ['code', 'label']);
    assert.match(suggestion.code, /^[A-Z_]+$/);
    assert.doesNotMatch(suggestion.label, /`|\$|&&|\|\||>[^ ]|npm |npx |git |node /, 'suggestions are labels, never runnable commands');
  }

  // Budget exhaustion: not retryable as-is, points at the budget setting.
  const budget = buildFailureSummary({ error: { code: 'BUDGET_EXCEEDED', message: 'Token 预算已耗尽' }, node, run });
  assert.equal(budget.kind, 'budget');
  assert.equal(budget.category, 'budget');
  assert.equal(budget.retry.retryable, false);
  assert.ok(budget.suggestions.some((item) => item.code === 'ADJUST_BUDGET'));

  // Run-level (no node): scope run.
  const runLevel = buildFailureSummary({ error: { code: 'PROVIDER_DISABLED', message: '执行器已禁用' }, run });
  assert.equal(runLevel.retry.scope, 'run');
  assert.equal(runLevel.kind, 'provider');
  assert.equal(runLevel.category, 'configuration');
  assert.equal(runLevel.evidence.nodeId, null);
  assert.equal(runLevel.evidence.attempt, null);
  assert.deepEqual(runLevel.evidence.artifactIds, []);

  // Neither node nor run: scope none.
  const bare = buildFailureSummary({ error: { code: 'EFFORT_UNSUPPORTED', message: '不支持推理强度' } });
  assert.equal(bare.retry.scope, 'none');
  assert.equal(bare.retry.retryable, false);
  assert.equal(bare.schemaVersion, 1);

  // Unknown code: preserved verbatim, mapped to the fixed unknown fallback.
  const unknown = buildFailureSummary({ error: { code: 'SOMETHING_NEW', message: '全新错误' }, node, run });
  assert.equal(unknown.code, 'SOMETHING_NEW');
  assert.equal(unknown.kind, 'runtime');
  assert.equal(unknown.category, 'unknown');
  assert.equal(unknown.retry.retryable, false);
  assert.equal(unknown.evidence.rawError.code, 'SOMETHING_NEW');
  assert.equal(unknown.evidence.rawError.message, '全新错误');

  // String errors and node-only error fields are tolerated.
  const stringError = buildFailureSummary({ error: '纯文本错误' });
  assert.equal(stringError.code, 'UNKNOWN_ERROR');
  assert.equal(stringError.evidence.rawError.message, '纯文本错误');
  assert.equal(stringError.reason, '纯文本错误');
  const nodeOnly = buildFailureSummary({ node: { id: 'n1', attempt: 1, error: '节点超时', errorCode: 'TIMEOUT' }, run });
  assert.equal(nodeOnly.code, 'TIMEOUT');
  assert.equal(nodeOnly.kind, 'timeout');
  assert.equal(nodeOnly.retry.retryable, true);
  assert.ok(nodeOnly.suggestions.length > 0);
  assert.equal(nodeOnly.evidence.rawError.message, '节点超时');
  assert.equal(JSON.stringify(nodeOnly).includes('undefined'), false);

  // Fixed category mapping examples.
  const table = [
    ['MODEL_UNSUPPORTED', 'provider', 'configuration', false],
    ['EFFORT_UNSUPPORTED', 'provider', 'configuration', false],
    ['PROVIDER_DISABLED', 'provider', 'configuration', false],
    ['PROVIDER_NOT_FOUND', 'provider', 'configuration', false],
    ['TIMEOUT', 'timeout', 'transient', true],
    ['BUDGET_EXCEEDED', 'budget', 'budget', false],
    ['PROTOCOL_ERROR', 'execution', 'environment', true],
    ['SCRIPT_FAILED', 'script', 'execution', true],
    ['ARTIFACT_MISSING', 'artifact', 'execution', true],
    ['WORKSPACE_NOT_FOUND', 'workspace', 'configuration', false],
    ['UNKNOWN_PROVIDER', 'provider', 'configuration', false],
  ];
  for (const [code, kind, category, retryable] of table) {
    const item = buildFailureSummary({ error: { code, message: code }, node, run });
    assert.equal(item.code, code);
    assert.equal(item.kind, kind, `${code} kind`);
    assert.equal(item.category, category, `${code} category`);
    assert.equal(item.retry.retryable, retryable, `${code} retryable`);
    assert.ok(item.suggestions.length > 0, `${code} suggestions`);
  }
});

test('runPreflight never spawns a provider CLI: AdapterRegistry locateAll is used instead of the --version probe', async () => {
  const { AdapterRegistry } = await import('../src/adapters/index.js');
  const { temp, repo } = await makeRepo('nospawn');
  try {
    // A codex "executable" that records every invocation. If preflight ran
    // `detectAll` (which executes `<cli> --version`) this marker would appear.
    const marker = path.join(temp, 'spawned.jsonl');
    const executable = path.join(temp, 'codex.cjs');
    await fs.writeFile(executable, [
      "const fs = require('node:fs');",
      `fs.appendFileSync(${JSON.stringify(marker)}, JSON.stringify(process.argv.slice(2)) + '\\n');`,
      "process.stdout.write('codex-cli 0.0.0-fixture\\n');",
    ].join('\n'), 'utf8');
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.providers.codex = { ...settings.providers.codex, enabled: true, executable };
    const registry = new AdapterRegistry();
    const result = await runPreflight({
      workspace: repo,
      workflow: { nodes: [{ id: 'builder', type: 'agent', provider: 'codex' }] },
      settings,
      registry,
    });
    const map = byId(result);
    assert.equal(map['provider.codex'].status, 'pass', JSON.stringify(map['provider.codex']));
    assert.equal(map['provider.codex'].details.provider, 'codex');
    assert.equal(map['provider.codex.auth'].status, 'unknown');
    await assert.rejects(fs.access(marker), 'preflight must not spawn the configured CLI');
    // The non-spawning locator still refuses to invent availability.
    const located = registry.locateAll(settings).find((entry) => entry.id === 'codex');
    assert.equal(located.installed, true);
    assert.equal(located.enabled, true);
    assert.equal(located.probe, 'skipped');
    settings.providers.codex = { ...settings.providers.codex, enabled: false };
    const disabled = await runPreflight({
      workspace: repo,
      workflow: { nodes: [{ id: 'builder', type: 'agent', provider: 'codex' }] },
      settings,
      registry,
    });
    assert.equal(byId(disabled)['provider.codex'].code, 'PROVIDER_DISABLED');
    assert.equal(byId(disabled)['provider.codex'].status, 'fail');
    settings.providers.codex = { ...settings.providers.codex, enabled: true, executable: path.join(temp, 'missing-codex.cjs') };
    const missing = await runPreflight({
      workspace: repo,
      workflow: { nodes: [{ id: 'builder', type: 'agent', provider: 'codex' }] },
      settings,
      registry,
    });
    assert.equal(byId(missing)['provider.codex'].code, 'PROVIDER_NOT_INSTALLED');
    assert.equal(byId(missing)['provider.codex'].status, 'fail');
    assert.equal(missing.ok, false);
    await assert.rejects(fs.access(marker), 'no probe ran for installed, disabled or missing providers');
    // Defensive: a registry whose locateAll throws degrades to unknown, never a crash or a false pass.
    const broken = {
      locateAll() { throw new Error('locate exploded'); },
      async detectAll() { throw new Error('must not be called when locateAll exists'); },
      getProvider() { return null; },
    };
    const unknown = await runPreflight({
      workspace: repo,
      workflow: { nodes: [{ id: 'builder', type: 'agent', provider: 'codex' }] },
      settings: structuredClone(DEFAULT_SETTINGS),
      registry: broken,
    });
    assert.equal(byId(unknown)['provider.codex'].status, 'unknown');
    assert.equal(byId(unknown)['provider.codex'].code, 'PROVIDER_STATUS_UNKNOWN');
    // Unknown is advisory, never a blocking fail and never a silent pass.
    assert.deepEqual(unknown.blocking, []);
    assert.equal(unknown.ok, true);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
