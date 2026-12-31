import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  AdapterRegistry,
  buildInvocation,
  capabilitiesFor,
  planExecution,
  resolveProviderForNode,
  runAgentProvider,
} from '../src/adapters/index.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { assertError, captureError } from './helpers.js';

test('capabilitiesFor declares only confirmed, wired capabilities per built-in provider', () => {
  const claude = capabilitiesFor('claude-code');
  assert.equal(claude.supportsModel, true);
  assert.equal(claude.models.kind, 'freeform');
  assert.equal(claude.supportsEffort, true);
  assert.deepEqual(claude.efforts.values, ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.equal(claude.resume, true);
  assert.deepEqual(claude.permissionOptions, ['acceptEdits', 'auto', 'bypassPermissions', 'manual', 'dontAsk', 'plan']);

  for (const id of ['codex', 'opencode']) {
    const caps = capabilitiesFor(id);
    assert.equal(caps.supportsModel, true, `${id} model was already wired`);
    assert.equal(caps.models.kind, 'freeform');
    assert.equal(caps.supportsEffort, false, `${id} effort must not be guessed`);
    assert.equal(caps.resume, true);
  }

  const dsh = capabilitiesFor('dsh');
  assert.equal(dsh.supportsModel, false);
  assert.equal(dsh.supportsEffort, false);
  assert.equal(dsh.models.kind, 'enumerated');
  assert.deepEqual(dsh.models.values, []);
  assert.equal(dsh.models.default, 'profile-default');
  assert.equal(dsh.resume, true);

  const mock = capabilitiesFor('mock');
  assert.equal(mock.supportsModel, true);
  assert.equal(mock.supportsEffort, true);
  assert.equal(mock.models.kind, 'freeform');
  assert.equal(mock.models.default, 'deterministic-local');
  assert.equal(mock.resume, false);

  // Fresh objects: callers cannot mutate shared capability state.
  claude.permissionOptions.push('evil');
  assert.ok(!capabilitiesFor('claude-code').permissionOptions.includes('evil'));

  const registry = new AdapterRegistry();
  assert.deepEqual(registry.capabilitiesFor('dsh'), capabilitiesFor('dsh'));
  assert.throws(() => capabilitiesFor('auto'), (error) => error.code === 'UNKNOWN_PROVIDER');
  assert.throws(() => capabilitiesFor('nope'), (error) => error.code === 'UNKNOWN_PROVIDER');
});

test('buildInvocation only emits --effort for claude-code and never for undeclared adapters', () => {
  const base = {
    resolved: { baseArgs: [], wrapper: false },
    config: {},
    prompt: '任务说明',
    workspace: 'C:/work',
    artifactDir: 'C:/artifacts',
  };
  const claude = buildInvocation('claude-code', { ...base, model: 'opus', effort: 'xhigh' });
  assert.equal(claude.args[claude.args.indexOf('--model') + 1], 'opus');
  assert.equal(claude.args[claude.args.indexOf('--effort') + 1], 'xhigh');
  const claudeNoEffort = buildInvocation('claude-code', { ...base, model: 'opus' });
  assert.ok(!claudeNoEffort.args.includes('--effort'));

  for (const id of ['codex', 'opencode', 'dsh']) {
    const invocation = buildInvocation(id, { ...base, model: 'requested-model', effort: 'high' });
    assert.ok(!invocation.args.includes('--effort'), `${id} must never receive --effort`);
  }
  // codex/opencode still get the model they always supported; dsh gets none.
  const codex = buildInvocation('codex', { ...base, model: 'gpt-x', effort: 'high' });
  assert.equal(codex.args[codex.args.indexOf('-m') + 1], 'gpt-x');
  const opencode = buildInvocation('opencode', { ...base, model: 'prov/model-x', effort: 'high' });
  assert.equal(opencode.args[opencode.args.indexOf('-m') + 1], 'prov/model-x');
  const dsh = buildInvocation('dsh', { ...base, model: 'should-not-appear', effort: 'high' });
  assert.ok(!dsh.args.includes('--model'));
  assert.ok(!dsh.args.some((arg) => arg.includes('should-not-appear')));
});

test('planExecution refuses explicit undeclared capabilities but degrades settings defaults honestly', () => {
  assert.throws(() => planExecution('dsh', {}, { model: 'deepseek-chat' }), (error) => error.code === 'MODEL_UNSUPPORTED');
  assert.throws(() => planExecution('dsh', {}, { effort: 'high' }), (error) => error.code === 'EFFORT_UNSUPPORTED');
  assert.throws(() => planExecution('codex', {}, { effort: 'high' }), (error) => error.code === 'EFFORT_UNSUPPORTED');
  assert.throws(() => planExecution('opencode', {}, { effort: 'high' }), (error) => error.code === 'EFFORT_UNSUPPORTED');
  assert.throws(() => planExecution('claude-code', {}, { effort: 'turbo' }), (error) => error.code === 'EFFORT_UNSUPPORTED');

  // DSH historical settings: the model is ignored, not passed, and reported.
  const dsh = planExecution('dsh', { model: 'deepseek-chat', effort: 'high' }, {});
  assert.equal(dsh.modelForCli, '');
  assert.equal(dsh.effortForCli, '');
  assert.equal(dsh.appliedEffort, null);
  assert.deepEqual(dsh.requested, { provider: 'dsh', model: 'deepseek-chat', effort: 'high' });
  assert.deepEqual(dsh.degradation.map((entry) => entry.code), ['MODEL_NOT_SUPPORTED', 'EFFORT_NOT_SUPPORTED']);
  assert.ok(dsh.degradation.every((entry) => typeof entry.message === 'string' && entry.message.length > 0));
  assert.equal(dsh.defaultAppliedModel, 'profile-default');

  // Passing the settings value explicitly is still config-level: the DSH
  // historical configuration keeps loading instead of hard-failing.
  const sameAsConfig = planExecution('dsh', { model: 'deepseek-chat' }, { model: 'deepseek-chat' });
  assert.equal(sameAsConfig.modelForCli, '');
  assert.deepEqual(sameAsConfig.degradation.map((entry) => entry.code), ['MODEL_NOT_SUPPORTED']);
  // A different explicit value is a real request and is refused.
  assert.throws(() => planExecution('dsh', { model: 'deepseek-chat' }, { model: 'deepseek-chat-2' }), (error) => error.code === 'MODEL_UNSUPPORTED');

  const codex = planExecution('codex', { effort: 'high', model: 'gpt-5' }, {});
  assert.equal(codex.modelForCli, 'gpt-5');
  assert.equal(codex.effortForCli, '');
  assert.deepEqual(codex.degradation.map((entry) => entry.code), ['EFFORT_NOT_SUPPORTED']);
  assert.deepEqual(codex.requested, { provider: 'codex', model: 'gpt-5', effort: 'high' });

  const claude = planExecution('claude-code', { model: 'sonnet' }, { effort: 'high' });
  assert.equal(claude.modelForCli, 'sonnet');
  assert.equal(claude.effortForCli, 'high');
  assert.equal(claude.appliedEffort, 'high');
  assert.deepEqual(claude.degradation, []);
  assert.deepEqual(claude.requested, { provider: 'claude-code', model: 'sonnet', effort: 'high' });

  const mock = planExecution('mock', {}, { model: 'm-1', effort: 'extreme' });
  assert.equal(mock.modelForCli, 'm-1');
  assert.equal(mock.effortForCli, 'extreme');
  assert.deepEqual(mock.degradation, []);
});

test('runAgentProvider reports requested/applied/degradation and lets a CLI-reported model override applied.model', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-cap-codex-'));
  try {
    const probe = path.join(temp, 'argv.json');
    const sentinel = path.join(temp, 'spawned.txt');
    const file = path.join(temp, 'codex-cap.cjs');
    await fs.writeFile(file, [
      "const fs = require('node:fs');",
      'fs.writeFileSync(process.env.LOOPAUTOGO_CAP_SENTINEL, String(Date.now()));',
      "fs.writeFileSync(process.env.LOOPAUTOGO_CAP_PROBE, JSON.stringify(process.argv.slice(2)));",
      "process.stdout.write(JSON.stringify({ type: 'thread.started', model: 'cli-reported-model' }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'cap probe ok' } }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'turn.completed' }) + '\\n');",
    ].join('\n'), 'utf8');
    const workspace = path.join(temp, 'project');
    const artifactDir = path.join(temp, 'artifacts');
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(artifactDir, { recursive: true });
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.providers.codex = { ...settings.providers.codex, executable: file, permission: 'workspace-write', model: 'cfg-model', effort: 'high' };
    process.env.LOOPAUTOGO_CAP_PROBE = probe;
    process.env.LOOPAUTOGO_CAP_SENTINEL = sentinel;

    const execute = (extra = {}) => runAgentProvider({
      provider: 'codex', prompt: '能力探测', workspace, artifactDir, node: {}, nodeDef: {}, attempt: 1,
      goal: 'capabilities', signal: new AbortController().signal, settings, registry: new AdapterRegistry(),
      ...extra,
    });

    // Explicit unsupported effort is refused before any process spawn.
    const refused = await assertError(() => execute({ effort: 'max' }), 'EFFORT_UNSUPPORTED');
    assert.match(refused.message, /推理强度/);
    await assert.rejects(fs.stat(sentinel), /ENOENT/, 'no CLI process may be spawned for a refused request');

    const result = await execute({ model: 'requested-model' });
    assert.equal(result.text, 'cap probe ok');
    assert.deepEqual(result.requested, { provider: 'codex', model: 'requested-model', effort: 'high' });
    assert.deepEqual(result.applied, { provider: 'codex', model: 'cli-reported-model', effort: null });
    assert.deepEqual(result.degradation.map((entry) => entry.code), ['EFFORT_NOT_SUPPORTED']);
    assert.equal(result.model, 'cli-reported-model');

    const argv = JSON.parse(await fs.readFile(probe, 'utf8'));
    assert.equal(argv[argv.indexOf('-m') + 1], 'requested-model');
    assert.ok(!argv.includes('--effort'));
    assert.ok(!argv.some((arg) => arg === 'cfg-model' || arg === 'high'));
  } finally {
    delete process.env.LOOPAUTOGO_CAP_PROBE;
    delete process.env.LOOPAUTOGO_CAP_SENTINEL;
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runAgentProvider mock echoes freeform model/effort and dsh refuses explicit model without needing a binary', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-cap-mock-'));
  try {
    const workspace = path.join(temp, 'project');
    const artifactDir = path.join(temp, 'artifacts');
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(artifactDir, { recursive: true });
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.mockDelayMs = 1;
    const common = {
      prompt: '能力探测', workspace, artifactDir, node: {}, attempt: 1, goal: 'mock capabilities',
      signal: new AbortController().signal, settings, registry: new AdapterRegistry(),
    };
    const mock = await runAgentProvider({
      ...common, provider: 'mock', nodeDef: { title: '探测', role: 'worker', artifacts: [] },
      model: 'mock-model-x', effort: 'deep',
    });
    assert.deepEqual(mock.requested, { provider: 'mock', model: 'mock-model-x', effort: 'deep' });
    assert.deepEqual(mock.applied, { provider: 'mock', model: 'mock-model-x', effort: 'deep' });
    assert.deepEqual(mock.degradation, []);
    assert.equal(mock.model, 'mock-model-x');

    const dshError = await captureError(() => runAgentProvider({
      ...common, provider: 'dsh', nodeDef: {}, model: 'deepseek-chat',
    }));
    assert.equal(dshError.code, 'MODEL_UNSUPPORTED', 'validation happens before executable resolution');
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('AdapterRegistry registers trusted in-process provider adapters and rejects reserved/duplicate/illegal declarations', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-cap-ext-'));
  try {
    const registry = new AdapterRegistry();
    const workspace = path.join(temp, 'project');
    const artifactDir = path.join(temp, 'artifacts');
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(artifactDir, { recursive: true });
    const calls = [];
    const run = async (args) => {
      calls.push(args);
      return { text: `echo:${args.model ?? ''}:${args.effort ?? ''}:${args.prompt}`, model: 'acme-actual' };
    };
    const capabilities = {
      models: { kind: 'enumerated', values: ['acme-small', 'acme-large'], default: 'acme-small' },
      efforts: { values: ['fast', 'deep'] },
      supportsModel: true,
      supportsEffort: true,
      resume: false,
      permissionOptions: ['safe'],
    };
    registry.registerProvider('acme-llm', { label: 'Acme', description: '测试扩展', capabilities, run });
    assert.equal(registry.getProvider('acme-llm').label, 'Acme');
    assert.deepEqual(registry.listProviders().map((item) => item.id), ['acme-llm']);
    assert.equal(registry.capabilitiesFor('acme-llm').models.kind, 'enumerated');
    // Built-ins stay intact after registration.
    assert.equal(capabilitiesFor('dsh').supportsModel, false);

    // Rejections: duplicate, reserved, illegal IDs, smuggled fields, bad capabilities, non-function run.
    assert.throws(() => registry.registerProvider('acme-llm', { capabilities, run }), (error) => error.code === 'PROVIDER_EXISTS');
    assert.throws(() => registry.registerProvider('mock', { capabilities, run }), (error) => error.code === 'PROVIDER_ID_RESERVED');
    assert.throws(() => registry.registerProvider('codex', { capabilities, run }), (error) => error.code === 'PROVIDER_ID_RESERVED');
    assert.throws(() => registry.registerProvider('auto', { capabilities, run }), (error) => error.code === 'PROVIDER_ID_RESERVED');
    assert.throws(() => registry.registerProvider('Bad ID', { capabilities, run }), (error) => error.code === 'INVALID_PROVIDER_ID');
    assert.throws(() => registry.registerProvider('../evil', { capabilities, run }), (error) => error.code === 'INVALID_PROVIDER_ID');
    assert.throws(() => registry.registerProvider('acme-x', { capabilities, run, module: './evil.js' }), (error) => error.code === 'INVALID_PROVIDER');
    assert.throws(() => registry.registerProvider('acme-y', { capabilities, run: './evil.js' }), (error) => error.code === 'INVALID_PROVIDER');
    assert.throws(() => registry.registerProvider('acme-z', { capabilities: { models: { kind: 'enumerated', values: [] }, efforts: { values: [] } }, run }), (error) => error.code === 'INVALID_CAPABILITIES');
    assert.throws(() => registry.registerProvider('acme-w', { capabilities: { models: { kind: 'freeform', values: ['x'] }, efforts: { values: [] } }, run }), (error) => error.code === 'INVALID_CAPABILITIES');
    assert.equal(registry.listProviders().length, 1, 'rejected registrations must not be stored');

    const settings = structuredClone(DEFAULT_SETTINGS);
    assert.equal(await resolveProviderForNode('acme-llm', settings, registry), 'acme-llm');
    await assert.rejects(() => resolveProviderForNode('ghost-provider', settings, registry), (error) => error.code === 'UNKNOWN_PROVIDER');

    const result = await runAgentProvider({
      provider: 'acme-llm', prompt: 'hi', workspace, artifactDir, node: {}, nodeDef: {}, attempt: 1,
      goal: 'custom', signal: new AbortController().signal, settings, registry,
      model: 'acme-large', effort: 'deep',
    });
    assert.equal(result.text, 'echo:acme-large:deep:hi');
    assert.equal(result.model, 'acme-actual');
    assert.deepEqual(result.requested, { provider: 'acme-llm', model: 'acme-large', effort: 'deep' });
    assert.deepEqual(result.applied, { provider: 'acme-llm', model: 'acme-actual', effort: 'deep' });
    assert.deepEqual(result.degradation, []);
    assert.equal(calls.length, 1);

    // Enumerated whitelist violations are refused before invoking the adapter.
    await assertError(() => runAgentProvider({
      provider: 'acme-llm', prompt: 'hi', workspace, artifactDir, node: {}, nodeDef: {}, attempt: 1,
      goal: 'custom', signal: new AbortController().signal, settings, registry,
      model: 'not-in-enum',
    }), 'MODEL_UNSUPPORTED');
    await assertError(() => runAgentProvider({
      provider: 'acme-llm', prompt: 'hi', workspace, artifactDir, node: {}, nodeDef: {}, attempt: 1,
      goal: 'custom', signal: new AbortController().signal, settings, registry,
      effort: 'slow',
    }), 'EFFORT_UNSUPPORTED');
    assert.equal(calls.length, 1, 'refused requests never reach the adapter');

    assert.equal(registry.unregisterProvider('acme-llm'), true);
    assert.equal(registry.unregisterProvider('acme-llm'), false);
    await assert.rejects(() => resolveProviderForNode('acme-llm', settings, registry), (error) => error.code === 'UNKNOWN_PROVIDER');
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('AdapterRegistry rejects a provider whose declared capability function returns an invalid shape', () => {
  const registry = new AdapterRegistry();
  registry.registerProvider('acme-dyn', {
    capabilities: () => ({ models: { kind: 'mystery' }, efforts: { values: [] } }),
    run: async () => ({ text: 'never' }),
  });
  assert.throws(() => registry.capabilitiesFor('acme-dyn'), (error) => error.code === 'INVALID_CAPABILITIES');
});
