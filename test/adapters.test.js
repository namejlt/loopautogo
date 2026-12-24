import test from 'node:test';
import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  parseProviderOutput,
  AdapterRegistry,
  resolveProvider,
  resolveProviderForNode,
  runAgentProvider,
} from '../src/adapters/index.js';
import { runProcess } from '../src/adapters/process.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { assertError } from './helpers.js';

test('parseProviderOutput prefers Claude result over assistant text and reports errors/missing terminal states', () => {
  const normal = [
    JSON.stringify({ type: 'system', subtype: 'init', model: 'claude-init' }),
    'plain startup noise',
    JSON.stringify({
      type: 'assistant',
      message: { model: 'claude-assistant', content: [{ type: 'text', text: '这是中间草稿' }] },
    }),
    JSON.stringify({
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: '最终结果：中文 😀',
      usage: { input_tokens: 7 },
    }),
  ].join('\n');
  const parsed = parseProviderOutput('claude-code', normal);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.terminal, true);
  assert.equal(parsed.text, '最终结果：中文 😀');
  assert.equal(parsed.error, '');
  assert.equal(parsed.model, 'claude-assistant');
  assert.deepEqual(parsed.usage, { input_tokens: 7 });
  assert.equal(parsed.noise, 1);

  const failed = parseProviderOutput('claude-code', JSON.stringify({
    type: 'result',
    subtype: 'error',
    is_error: true,
    result: '额度已耗尽',
  }));
  assert.equal(failed.ok, false);
  assert.equal(failed.terminal, true);
  assert.equal(failed.error, '额度已耗尽');

  const missingTerminal = parseProviderOutput('claude-code', JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'text', text: '只有中间输出' }] },
  }));
  assert.equal(missingTerminal.ok, false);
  assert.equal(missingTerminal.terminal, false);
  assert.equal(missingTerminal.text, '只有中间输出');

  const empty = parseProviderOutput('claude-code', '');
  assert.equal(empty.ok, false);
  assert.equal(empty.terminal, false);
  assert.equal(empty.text, '');

  const noisy = parseProviderOutput('claude-code', 'banner line\n{not valid json');
  assert.equal(noisy.ok, false);
  assert.equal(noisy.terminal, false);
  assert.equal(noisy.noise, 2);
  assert.equal(noisy.text, '');
});

test('parseProviderOutput handles Codex turn completion, agent messages, and turn.failed', () => {
  const normal = [
    JSON.stringify({ type: 'thread.started', model: 'gpt-codex-test' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', aggregated_output: 'TOOL_OUTPUT_MUST_NOT_LEAK' } }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '最终交付：中文 🚀' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 9, output_tokens: 4 } }),
  ].join('\n');
  const parsed = parseProviderOutput('codex', normal);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.terminal, true);
  assert.equal(parsed.text, '最终交付：中文 🚀');
  assert.ok(!parsed.text.includes('TOOL_OUTPUT_MUST_NOT_LEAK'));
  assert.equal(parsed.model, 'gpt-codex-test');
  assert.deepEqual(parsed.usage, { input_tokens: 9, output_tokens: 4 });
  assert.equal(parsed.error, '');

  const failed = [
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '未完成的草稿' } }),
    JSON.stringify({ type: 'turn.failed', error: { message: 'rate limit exceeded' } }),
  ].join('\n');
  const turnFailed = parseProviderOutput('codex', failed);
  assert.equal(turnFailed.ok, false);
  assert.equal(turnFailed.terminal, true);
  assert.equal(turnFailed.error, 'rate limit exceeded');
  assert.equal(turnFailed.text, '未完成的草稿');

  const missingTerminal = parseProviderOutput('codex', JSON.stringify({
    type: 'item.completed',
    item: { type: 'agent_message', text: '结束事件缺失' },
  }));
  assert.equal(missingTerminal.ok, false);
  assert.equal(missingTerminal.terminal, false);
  assert.equal(missingTerminal.text, '结束事件缺失');

  const empty = parseProviderOutput('codex', '');
  assert.equal(empty.ok, false);
  assert.equal(empty.terminal, false);
  const noisy = parseProviderOutput('codex', 'codex banner\nnot-json');
  assert.equal(noisy.ok, false);
  assert.equal(noisy.terminal, false);
  assert.equal(noisy.noise, 2);
});

test('parseProviderOutput handles OpenCode text/step_finish success and error events', () => {
  const normal = [
    'OpenCode banner',
    JSON.stringify({ type: 'text', part: { type: 'text', text: '完成：中文 ✅' } }),
    JSON.stringify({
      type: 'step_finish',
      part: { type: 'step_finish', reason: 'stop', tokens: { input: 11, output: 22 } },
    }),
  ].join('\n');
  const parsed = parseProviderOutput('opencode', normal);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.terminal, true);
  assert.equal(parsed.text, '完成：中文 ✅');
  assert.equal(parsed.reason, 'stop');
  assert.deepEqual(parsed.usage, { input: 11, output: 22 });
  assert.equal(parsed.error, '');
  assert.equal(parsed.noise, 1);

  const failed = [
    JSON.stringify({ type: 'text', part: { type: 'text', text: '部分输出' } }),
    JSON.stringify({ type: 'error', error: { data: { message: '模型暂不可用' } } }),
    JSON.stringify({ type: 'step_finish', part: { type: 'step_finish', reason: 'stop' } }),
  ].join('\n');
  const error = parseProviderOutput('opencode', failed);
  assert.equal(error.ok, false);
  assert.equal(error.terminal, true);
  assert.equal(error.error, '模型暂不可用');
  assert.equal(error.text, '部分输出');

  const stillUsingTools = [
    JSON.stringify({ type: 'text', part: { type: 'text', text: '工具调用前的话' } }),
    JSON.stringify({ type: 'step_finish', part: { type: 'step_finish', reason: 'tool-calls' } }),
  ].join('\n');
  const missingTerminal = parseProviderOutput('opencode', stillUsingTools);
  assert.equal(missingTerminal.ok, false);
  assert.equal(missingTerminal.terminal, false);
  assert.equal(missingTerminal.reason, 'tool-calls');

  const empty = parseProviderOutput('opencode', '');
  assert.equal(empty.ok, false);
  assert.equal(empty.terminal, false);
  const noisy = parseProviderOutput('opencode', 'ascii art banner\nnot-json');
  assert.equal(noisy.ok, false);
  assert.equal(noisy.terminal, false);
  assert.equal(noisy.noise, 2);
});

test('parseProviderOutput requires a completed DSH final and handles failed finals', () => {
  const normal = [
    JSON.stringify({ type: 'session', model: 'deepseek-test' }),
    'noise before stream',
    JSON.stringify({ type: 'text', text: '中间草稿' }),
    JSON.stringify({
      type: 'final',
      reason: { kind: 'completed' },
      text: '最终答复：中文 🎉',
      usage: { input_tokens: 3, output_tokens: 8 },
    }),
  ].join('\n');
  const parsed = parseProviderOutput('dsh', normal);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.terminal, true);
  assert.equal(parsed.text, '最终答复：中文 🎉');
  assert.equal(parsed.model, 'deepseek-test');
  assert.deepEqual(parsed.usage, { input_tokens: 3, output_tokens: 8 });
  assert.equal(parsed.error, '');
  assert.equal(parsed.noise, 1);

  const failed = parseProviderOutput('dsh', JSON.stringify({
    type: 'final',
    reason: { kind: 'failed', message: '上下文超限' },
    text: '部分输出',
  }));
  assert.equal(failed.ok, false);
  assert.equal(failed.terminal, true);
  assert.equal(failed.error, '上下文超限');
  assert.equal(failed.text, '部分输出');

  const missingFinal = parseProviderOutput('dsh', JSON.stringify({ type: 'text', text: '没有 final 事件' }));
  assert.equal(missingFinal.ok, false);
  assert.equal(missingFinal.terminal, false);
  assert.equal(missingFinal.text, '没有 final 事件');

  const empty = parseProviderOutput('dsh', '');
  assert.equal(empty.ok, false);
  assert.equal(empty.terminal, false);
  const noisy = parseProviderOutput('dsh', 'plain noise\nnot-json');
  assert.equal(noisy.ok, false);
  assert.equal(noisy.terminal, false);
  assert.equal(noisy.noise, 2);
});

test('AdapterRegistry detects installed Claude Code, Codex, and OpenCode with versions', async (t) => {
  const registry = new AdapterRegistry();
  const detected = await registry.detectAll(DEFAULT_SETTINGS, { force: true });
  const byId = new Map(detected.map((entry) => [entry.id, entry]));
  assert.ok(byId.has('mock'));
  for (const id of ['claude-code', 'codex', 'opencode']) {
    await t.test(id, (subtest) => {
      const entry = byId.get(id);
      assert.ok(entry, `detectAll must include ${id}`);
      if (!entry.installed) {
        subtest.skip(`${id} CLI is not installed in this environment: ${entry.reason}`);
        return;
      }
      assert.equal(entry.installed, true);
      assert.equal(entry.available, true);
      assert.ok(typeof entry.version === 'string' && entry.version.trim().length > 0, `${id} needs a version`);
      assert.ok(entry.path, `${id} needs a resolved path`);
      assert.equal(entry.reason, '');
    });
  }
});

test('resolveProvider resolves native Windows entries instead of .cmd shims', async (t) => {
  for (const id of ['claude-code', 'codex', 'opencode']) {
    await t.test(id, (subtest) => {
      let resolved;
      try {
        resolved = resolveProvider(id, {});
      } catch (error) {
        if (error.code === 'PROVIDER_NOT_FOUND') {
          subtest.skip(`${id} is not installed here: ${error.message}`);
          return;
        }
        throw error;
      }
      assert.ok(resolved, `${id} resolution returned nothing`);
      assert.equal(resolved.wrapper, false, `${id} must not resolve to a shell wrapper on this host`);
      assert.ok(fsSyncExists(resolved.file), `${id} executable does not exist: ${resolved.file}`);
      assert.doesNotMatch(resolved.file, /\.(cmd|bat)$/i);
      for (const arg of resolved.baseArgs) {
        if (path.isAbsolute(arg)) assert.ok(fsSyncExists(arg), `base arg does not exist: ${arg}`);
      }
      if (process.platform === 'win32') {
        if (id === 'claude-code') {
          assert.equal(path.basename(resolved.file).toLowerCase(), 'claude.exe');
          assert.equal(resolved.source, 'native-package-entry');
        } else if (id === 'codex') {
          assert.equal(path.basename(resolved.file).toLowerCase(), 'node.exe');
          assert.ok(resolved.baseArgs.length >= 1, 'Codex must run codex.js via node');
          assert.match(resolved.baseArgs[0], /codex\.js$/i);
          assert.ok(fsSyncExists(resolved.baseArgs[0]));
          assert.equal(resolved.source, 'native-node-entry');
        } else if (id === 'opencode') {
          assert.equal(path.basename(resolved.file).toLowerCase(), 'opencode.exe');
          assert.equal(resolved.source, 'native-package-entry');
        }
      }
    });
  }
});

function fsSyncExists(file) {
  try {
    // Existence is enough here; spawning is intentionally not done by this test.
    return fsSync.existsSync(file);
  } catch {
    return false;
  }
}

test('resolveProviderForNode rejects unknown and disabled providers with clear codes', async () => {
  const settings = structuredClone(DEFAULT_SETTINGS);
  settings.providers.codex.enabled = false;
  const registry = new AdapterRegistry();

  await assertError(
    () => resolveProviderForNode('codex', settings, registry),
    'PROVIDER_DISABLED',
    { message: /禁用/ },
  );
  await assertError(
    () => resolveProviderForNode('not-a-real-provider', settings, registry),
    'UNKNOWN_PROVIDER',
    { message: /未知执行器/ },
  );
  assert.equal(await resolveProviderForNode('mock', settings, registry), 'mock');
});

test('Windows .cmd wrappers are flagged and refuse unsafe OpenCode prompt arguments', async (t) => {
  if (process.platform !== 'win32') {
    t.skip('This security boundary is specific to Windows cmd.exe shims');
    return;
  }
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-wrapper-'));
  try {
    const cmd = path.join(temp, 'fake-opencode.cmd');
    await fs.writeFile(cmd, '@echo off\r\necho SHOULD_NOT_RUN\r\n', 'utf8');
    const resolved = resolveProvider('opencode', { executable: cmd });
    assert.equal(resolved.wrapper, true);
    assert.equal(resolved.source, 'windows-cmd-wrapper');
    assert.equal(path.resolve(resolved.file), path.resolve(cmd));

    const workspace = path.join(temp, 'workspace');
    const artifactDir = path.join(temp, 'artifacts');
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(artifactDir, { recursive: true });
    const sentinel = path.join(temp, 'pwned.txt');
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.providers.opencode.executable = cmd;
    settings.providers.opencode.permission = 'safe';
    const prompt = `请完成工作 & echo PWNED> "${sentinel}"`;

    await assertError(
      () => runAgentProvider({
        provider: 'opencode',
        prompt,
        workspace,
        artifactDir,
        node: {},
        nodeDef: {},
        attempt: 1,
        goal: 'wrapper safety',
        signal: new AbortController().signal,
        settings,
        registry: new AdapterRegistry(),
      }),
      'UNSAFE_WRAPPER',
      { message: /包装器|原生/ },
    );
    await assert.rejects(fs.access(sentinel), (error) => error.code === 'ENOENT');
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runAgentProvider executes a fake native Codex entry and maps exit-0 empty/noisy output to PROTOCOL_ERROR', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-codex-fake-'));
  try {
    const fake = async (name, source) => {
      const file = path.join(temp, name);
      await fs.writeFile(file, source, 'utf8');
      return file;
    };
    const successFile = await fake('codex-success.cjs', [
      "process.stdout.write(JSON.stringify({ type: 'thread.started', model: 'fake-model' }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: '假 CLI 完成：中文 😀' } }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 2 } }) + '\\n');",
    ].join('\n'));
    const noiseFile = await fake('codex-noise.cjs', "process.stdout.write('noisy banner, not protocol json\\n');\n");
    const emptyFile = await fake('codex-empty.cjs', '// exit 0 without stdout\n');

    const execute = async (file, label) => {
      const settings = structuredClone(DEFAULT_SETTINGS);
      settings.providers.codex = {
        ...settings.providers.codex,
        executable: file,
        permission: 'read-only',
      };
      const workspace = path.join(temp, `workspace-${label}`);
      const artifactDir = path.join(temp, `artifacts-${label}`);
      await fs.mkdir(workspace, { recursive: true });
      await fs.mkdir(artifactDir, { recursive: true });
      return runAgentProvider({
        provider: 'codex',
        prompt: '请根据目标完成任务',
        workspace,
        artifactDir,
        node: {},
        nodeDef: {},
        attempt: 1,
        goal: '测试假 Codex CLI',
        signal: new AbortController().signal,
        settings,
        registry: new AdapterRegistry(),
      });
    };

    const success = await execute(successFile, 'success');
    assert.equal(success.provider, 'codex');
    assert.equal(success.exitCode, 0);
    assert.equal(success.terminal, true);
    assert.equal(success.text, '假 CLI 完成：中文 😀');

    for (const [file, label] of [[noiseFile, 'noise'], [emptyFile, 'empty']]) {
      const error = await assertError(
        () => execute(file, label),
        'PROTOCOL_ERROR',
        { message: /协议未返回成功终态事件/ },
      );
      assert.match(error.message, /CLI 退出码|协议未返回成功终态事件/);
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('real Codex argv sets non-interactive approval policy and artifactDir write root', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-codex-argv-'));
  try {
    const probe = path.join(temp, 'argv.json');
    const file = path.join(temp, 'codex-argv.cjs');
    await fs.writeFile(file, [
      "require('node:fs').writeFileSync(process.env.LOOPAUTOGO_ARGV_PROBE, JSON.stringify(process.argv.slice(2)));",
      "process.stdout.write(JSON.stringify({ type: 'thread.started', model: 'argv-probe' }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'argv probe ok' } }) + '\\n');",
      "process.stdout.write(JSON.stringify({ type: 'turn.completed' }) + '\\n');",
    ].join('\n'), 'utf8');
    const workspace = path.join(temp, 'project');
    const artifactDir = path.join(temp, 'run-artifacts', 'builder', 'attempt-1');
    await fs.mkdir(workspace, { recursive: true });
    await fs.mkdir(artifactDir, { recursive: true });
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.providers.codex = { ...settings.providers.codex, executable: file, permission: 'workspace-write' };
    process.env.LOOPAUTOGO_ARGV_PROBE = probe;
    const result = await runAgentProvider({
      provider: 'codex', prompt: '真实 Codex 参数回归', workspace, artifactDir, node: {}, nodeDef: {}, attempt: 1,
      goal: 'argv', signal: new AbortController().signal, settings, registry: new AdapterRegistry(),
    });
    assert.equal(result.text, 'argv probe ok');
    const argv = JSON.parse(await fs.readFile(probe, 'utf8'));
    // Electron may prepend its bootstrap script to process.argv; locate the
    // Codex subcommand instead of assuming a fixed zero index.
    assert.ok(argv.indexOf('exec') >= 0, 'Codex exec subcommand must be present');
    assert.ok(argv.includes('--json'));
    assert.equal(argv[argv.indexOf('-s') + 1], 'workspace-write');
    assert.equal(argv[argv.indexOf('--config') + 1], 'approval_policy="never"');
    assert.equal(argv[argv.indexOf('--add-dir') + 1], artifactDir);
    assert.ok(argv.includes('--skip-git-repo-check'));
    assert.equal(argv[argv.indexOf('-C') + 1], workspace);
    assert.equal(argv.at(-1), '-');
  } finally {
    delete process.env.LOOPAUTOGO_ARGV_PROBE;
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runProcess captures stdout, stderr, and nonzero exit codes independently', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-proc-'));
  try {
    const ok = await runProcess({
      file: process.execPath,
      args: ['-e', "process.stdout.write('out'); process.stderr.write('err')"],
      cwd: temp,
      stdinText: null,
    });
    assert.equal(ok.code, 0);
    assert.equal(ok.stdout, 'out');
    assert.equal(ok.stderr, 'err');
    assert.equal(ok.aborted, false);
    assert.equal(ok.stdoutOverflow, false);
    assert.equal(ok.stderrOverflow, false);

    const nonzero = await runProcess({
      file: process.execPath,
      args: ['-e', "process.stderr.write('bad'); process.exit(3)"],
      cwd: temp,
      stdinText: null,
    });
    assert.equal(nonzero.code, 3);
    assert.equal(nonzero.stdout, '');
    assert.equal(nonzero.stderr, 'bad');
    assert.equal(nonzero.aborted, false);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runProcess echoes UTF-8 stdin including Chinese and emoji', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-proc-stdin-'));
  try {
    const input = '你好，世界 😀\n第二行';
    const code = "process.stdin.setEncoding('utf8');let s='';process.stdin.on('data',d=>s+=d).on('end',()=>process.stdout.write(s))";
    const result = await runProcess({
      file: process.execPath,
      args: ['-e', code],
      cwd: temp,
      stdinText: input,
    });
    assert.equal(result.code, 0);
    assert.equal(result.stdout, input);
    assert.equal(result.stderr, '');
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('runProcess abort resolves with aborted=true and closes a hanging direct child within three seconds', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-proc-abort-'));
  try {
    const controller = new AbortController();
    const started = Date.now();
    const promise = runProcess({
      file: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000); setTimeout(() => process.exit(97), 5000);'],
      cwd: temp,
      stdinText: null,
      signal: controller.signal,
    });
    const abortTimer = setTimeout(() => controller.abort(new Error('test abort')), 80);
    let deadlineTimer;
    const deadline = new Promise((_, reject) => {
      deadlineTimer = setTimeout(() => reject(new Error('runProcess did not close within 3000ms after abort')), 3000);
    });
    let result;
    let failure;
    try {
      result = await Promise.race([promise, deadline]);
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(abortTimer);
      clearTimeout(deadlineTimer);
    }
    if (failure) {
      // Let the fixture's own 5s safety exit close the pipe before cleanup.
      await promise.catch(() => {});
      assert.fail(failure.message);
    }
    const elapsed = Date.now() - started;
    assert.equal(result.aborted, true);
    assert.ok(result.code === null || typeof result.code === 'number');
    assert.ok(elapsed < 3000, `aborted runProcess resolved after ${elapsed}ms`);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 }).catch(() => {});
  }
});
