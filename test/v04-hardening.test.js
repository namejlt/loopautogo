import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { withSandbox, waitForRun } from './helpers.js';
import { parseProviderOutput, runAgentProvider } from '../src/adapters/index.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import { writeAtomic } from '../src/store.js';

const execFileAsync = promisify(execFile);

async function git(cwd, ...args) {
  const { stdout } = await execFileAsync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd, timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

async function initRepo(workspace) {
  await git(workspace, 'init', '--quiet', '-b', 'main');
  await git(workspace, 'config', 'core.autocrlf', 'false');
  await fs.writeFile(path.join(workspace, 'shared.txt'), 'base\n', 'utf8');
  await git(workspace, 'add', 'shared.txt');
  await git(workspace, 'commit', '--quiet', '--no-verify', '-m', 'fixture baseline');
}

function fakeCodex(marker, body) {
  return [
    "const fs = require('node:fs'); const path = require('node:path');",
    `const marker = ${JSON.stringify(marker)};`,
    "let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk);",
    "process.stdin.on('end', () => {",
    "  const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');",
    "  const result = (value, text) => {",
    "    const fenced = '执行结果摘要\\n```loopautogo-result\\n' + JSON.stringify(value) + '\\n```';",
    "    emit({ type: 'thread.started', thread_id: '019c0a2b-7d33-7c71-9e62-123456789abc', model: 'fixture-model' });",
    "    emit({ type: 'item.completed', item: { type: 'agent_message', text: fenced } });",
    "    emit({ type: 'turn.completed', usage: { input_tokens: 80, output_tokens: 20 } });",
    '  };',
    body,
    '});',
  ].join('\n');
}

test('Node-based Codex entry receives its script base argument exactly once at runtime', async () => {
  await withSandbox({}, async (sandbox) => {
    const executable = path.join(sandbox.root, 'native-codex.js');
    const artifactDir = path.join(sandbox.root, 'artifacts');
    await fs.writeFile(executable, [
      "const path = require('node:path'); let input = '';",
      "process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk);",
      "process.stdin.on('end', () => {",
      "  if (process.argv[2] && path.resolve(process.argv[2]) === path.resolve(__filename)) { process.stderr.write('node entry script was prepended twice\\n'); process.exit(12); }",
      "  if (process.argv[2] !== 'exec') { process.stderr.write('missing exec business args: ' + process.argv.slice(2).join(' ')); process.exit(13); }",
      "  const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');",
      "  emit({ type: 'thread.started', thread_id: '019c0a2b-7d33-7c71-9e62-123456789abc', model: 'fixture-native' });",
      "  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'native entry ok' } });",
      "  emit({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });",
      '});',
    ].join('\n'), 'utf8');
    const settings = structuredClone(DEFAULT_SETTINGS);
    settings.providers.codex = { ...settings.providers.codex, enabled: true, executable, model: '', permission: 'workspace-write' };
    const result = await runAgentProvider({
      provider: 'codex', prompt: '仅验证参数与输出协议', workspace: sandbox.workspace, artifactDir,
      settings, registry: null, node: {}, nodeDef: {}, attempt: 1, goal: 'fixture',
    });
    assert.equal(result.text, 'native entry ok');
    assert.equal(result.sessionId, '019c0a2b-7d33-7c71-9e62-123456789abc');
  });
});

test('OpenCode parser accumulates usage across multiple step_finish events', () => {
  const stdout = [
    { type: 'step_finish', part: { type: 'step_finish', reason: 'tool-calls', tokens: { input: 11, output: 7 } } },
    { type: 'text', part: { type: 'text', text: '多步任务完成' } },
    { type: 'step_finish', part: { type: 'step_finish', reason: 'stop', tokens: { input: 22, output: 5 } } },
  ].map((item) => JSON.stringify(item)).join('\n');
  const parsed = parseProviderOutput('opencode', stdout);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.text, '多步任务完成');
  assert.equal(parsed.usage.input, 33);
  assert.equal(parsed.usage.output, 12);
});

test('failed CLI execution still accounts reported usage and triggers the token budget gate', async () => {
  await withSandbox({}, async (sandbox) => {
    const executable = path.join(sandbox.root, 'usage-then-fail.cjs');
    await fs.writeFile(executable, [
      "let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', chunk => input += chunk);",
      "process.stdin.on('end', () => {",
      "  const emit = event => process.stdout.write(JSON.stringify(event) + '\\n');",
      "  emit({ type: 'thread.started', thread_id: '019c0a2b-7d33-7c71-9e62-123456789abc', model: 'fixture-usage' });",
      "  emit({ type: 'turn.completed', usage: { input_tokens: 700, output_tokens: 400 } });",
      "  process.stderr.write('provider failed after reporting usage\\n'); process.exit(4);",
      '});',
    ].join('\n'), 'utf8');
    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0, maxTokensPerRun: 1000,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '失败也计费', goal: '报告用量后非零退出仍必须计入预算并暂停', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, maxTokensPerRun: 1000, workspaceMode: 'shared' },
      nodes: [
        { id: 'expensive-failure', title: '付费后失败', type: 'agent', role: 'builder', provider: 'codex', instructions: '报告用量后失败', artifacts: [] },
        { id: 'waiting', title: '等待预算确认', type: 'agent', role: 'builder', provider: 'mock', instructions: '独立就绪节点', artifacts: [] },
      ],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const run = await waitForRun(engine, started.id, (value) => value.status === 'paused' || value.status === 'failed' ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'paused', JSON.stringify({ status: run.status, tokens: run.metrics.tokens, nodes: Object.fromEntries(Object.entries(run.nodes).map(([id, node]) => [id, [node.status, node.error]])) }));
    assert.equal(run.budgetExceeded, true);
    assert.equal(run.nodes['expensive-failure'].status, 'failed');
    assert.equal(run.nodes.waiting.status, 'pending');
    assert.ok(run.metrics.tokens.total >= 1100, `reported failed usage must be billed, got ${JSON.stringify(run.metrics.tokens)}`);
    assert.equal(run.nodes['expensive-failure'].tokenUsage.total, 1100);
    assert.equal(run.nodes['expensive-failure'].tokenUsage.estimated, false);
  });
});

test('maxParallel is a hard global cap across independent concurrent runs', async () => {
  await withSandbox({ settings: { mockDelayMs: 140, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const makePlan = async (prefix) => engine.createPlanFromWorkflow({
      title: `跨运行并发 ${prefix}`, goal: `验证多个运行共享全局并发上限 ${prefix}`, workspace,
      policy: { maxParallel: 4, maxAttempts: 1, workspaceMode: 'shared' },
      nodes: ['one', 'two', 'three', 'four'].map((name) => ({
        id: `${prefix}-${name}`, title: `并发节点 ${prefix}-${name}`, type: 'agent', role: 'builder', provider: 'mock',
        instructions: '模拟短任务', artifacts: [], dependsOn: [],
      })),
      edges: [],
    });
    const planA = await makePlan('alpha');
    const planB = await makePlan('beta');
    const startedA = await engine.startRun(planA.id);
    const startedB = await engine.startRun(planB.id);
    let peak = 0;
    let sawBothRuns = false;
    let lastA;
    let lastB;
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      [lastA, lastB] = await Promise.all([engine.getRun(startedA.id), engine.getRun(startedB.id)]);
      const countA = Object.values(lastA.nodes).filter((node) => node.status === 'running').length;
      const countB = Object.values(lastB.nodes).filter((node) => node.status === 'running').length;
      if (countA && countB) sawBothRuns = true;
      peak = Math.max(peak, countA + countB);
      assert.ok(countA + countB <= 2, `global cap exceeded: runA=${countA}, runB=${countB}`);
      if (lastA.status === 'succeeded' && lastB.status === 'succeeded') break;
      if (['failed', 'cancelled'].includes(lastA.status) || ['failed', 'cancelled'].includes(lastB.status)) break;
      await new Promise((resolve) => setTimeout(resolve, 12));
    }
    assert.equal(lastA.status, 'succeeded');
    assert.equal(lastB.status, 'succeeded');
    assert.equal(peak, 2);
    assert.ok(Object.values(lastA.nodes).every((node) => node.status === 'succeeded'));
    assert.ok(Object.values(lastB.nodes).every((node) => node.status === 'succeeded'));
  });
});

test('round-robin scheduling gives a waiting run the next released global slot', async () => {
  await withSandbox({ settings: { mockDelayMs: 120, maxParallel: 1 } }, async ({ engine, workspace }) => {
    const planA = await engine.createPlanFromWorkflow({
      title: '公平调度 A', goal: '长 run 连续多个独立节点', workspace,
      policy: { maxParallel: 3, maxAttempts: 1, workspaceMode: 'shared' },
      nodes: ['a1', 'a2', 'a3'].map((id) => ({
        id, title: id, type: 'agent', role: 'builder', provider: 'mock', instructions: '模拟短任务', artifacts: [],
      })),
      edges: [],
    });
    const planB = await engine.createPlanFromWorkflow({
      title: '公平调度 B', goal: '短 run 只等一个节点', workspace,
      policy: { maxParallel: 1, maxAttempts: 1, workspaceMode: 'shared' },
      nodes: [{
        id: 'b1', title: 'b1', type: 'agent', role: 'builder', provider: 'mock', instructions: '模拟短任务', artifacts: [],
      }],
      edges: [],
    });
    const order = [];
    const originalStart = engine._startNode.bind(engine);
    engine._startNode = (run, def) => {
      order.push(def.id);
      return originalStart(run, def);
    };
    const startedA = await engine.startRun(planA.id);
    const startedB = await engine.startRun(planB.id);
    const [runA, runB] = await Promise.all([
      waitForRun(engine, startedA.id, (run) => ['failed', 'cancelled', 'succeeded'].includes(run.status) ? run : null, { timeout: 15000 }),
      waitForRun(engine, startedB.id, (run) => ['failed', 'cancelled', 'succeeded'].includes(run.status) ? run : null, { timeout: 15000 }),
    ]);
    assert.equal(runA.status, 'succeeded', runA.nodes.a1.error ?? '');
    assert.equal(runB.status, 'succeeded', runB.nodes.b1.error ?? '');
    assert.deepEqual(order, ['a1', 'b1', 'a2', 'a3'], 'the waiting run must receive the first released slot; ready A work must not monopolize the queue');
  });
});

test('newly arriving runs queue behind an older waiter and cannot starve it', async () => {
  await withSandbox({ settings: { maxParallel: 1 } }, async ({ engine }) => {
    const makeRun = (id, nodeIds) => ({
      id, status: 'running', updatedAt: engine.now(),
      policy: { maxParallel: 1, maxTokensPerRun: 0 },
      metrics: { tokens: { total: 0 } },
      workflow: {
        nodes: nodeIds.map((nodeId) => ({ id: nodeId, title: nodeId, type: 'agent', dependsOn: [], artifacts: [] })),
        edges: [],
      },
      nodes: Object.fromEntries(nodeIds.map((nodeId) => [nodeId, { status: 'pending', attempt: 0, history: [] }])),
    });
    const runA = makeRun('run_a', ['a1', 'a2', 'a3']);
    const runB = makeRun('run_b', ['b1']);
    runB.nodes.b1.status = 'running';
    const runD = makeRun('run_d', ['d1']);
    for (const run of [runA, runB, runD]) engine.runs.set(run.id, run);
    const order = [];
    engine._startNode = (_run, def) => {
      order.push(def.id);
      _run.nodes[def.id].status = 'running';
    };
    try {
      // B holds the only global slot while A and D become eligible.
      engine._drainGlobalSlots();
      // E and F arrive before B releases the slot; they must not jump A or D.
      for (const id of ['run_e', 'run_f']) engine.runs.set(id, makeRun(id, [`${id.slice(-1)}1`]));
      engine._drainGlobalSlots();
      // On release the oldest zero-grant waiter A gets the slot.
      runB.nodes.b1.status = 'succeeded';
      runB.status = 'succeeded';
      engine._drainGlobalSlots();
      assert.deepEqual(order, ['a1']);
      // Every next completion adds a fresh run. They must join the queue tail
      // rather than repeatedly bypass A (which still has a2 pending).
      const arrivals = ['run_g', 'run_h', 'run_i', 'run_j'];
      for (const [index, id] of arrivals.entries()) {
        const previous = ['a1', 'd1', 'e1', 'f1'][index];
        const [runId] = [...engine.runs.values()].filter((run) => run.nodes[previous]).map((run) => run.id);
        engine.runs.get(runId).nodes[previous].status = 'succeeded';
        engine.runs.set(id, makeRun(id, [`${id.slice(-1)}1`]));
        engine._drainGlobalSlots();
      }
      assert.deepEqual(order, ['a1', 'd1', 'e1', 'f1', 'a2']);
    } finally {
      engine.runs.clear();
      engine._schedulerWaiters = [];
    }
  });
});

test('manual retry reopens conditional branches that were skipped only because their source failed', async () => {
  await withSandbox({}, async (sandbox) => {
    const marker = path.join(sandbox.root, 'route-count.txt');
    const executable = path.join(sandbox.root, 'route-codex.cjs');
    await fs.writeFile(executable, fakeCodex(marker, [
      "  const count = (() => { try { return Number(fs.readFileSync(marker, 'utf8')); } catch { return 0; } })();",
      "  try { fs.writeFileSync(marker, String(count + 1)); } catch {}",
      "  if (count === 0) { process.stderr.write('simulated transient provider outage\\n'); process.exit(7); }",
      "  result({ verdict: 'pass', summary: '路由成功', route: ['small'], findings: [], checks: [] });",
    ].join('\n')), 'utf8');

    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const agent = (id, extra = {}) => ({
      id, title: id, type: 'agent', role: 'builder', provider: 'mock',
      instructions: `完成 ${id} 的任务`, artifacts: [], ...extra,
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '重试重新判定条件路由', goal: '先失败后成功，原本跳过的分支必须被重新评估', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'shared', joinRule: 'all_success' },
      nodes: [
        agent('classifier', { provider: 'codex', instructions: '首次失败，重试时路由到 small' }),
        agent('small', { dependsOn: ['classifier'] }),
        agent('large', { dependsOn: ['classifier'] }),
      ],
      edges: [
        { from: 'classifier', to: 'small', when: { route: 'small' } },
        { from: 'classifier', to: 'large', when: { route: 'large' } },
      ],
    });
    let run = await engine.startRun(plan.id);
    run = await waitForRun(engine, run.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'failed');
    assert.equal(run.nodes.classifier.status, 'failed');
    assert.equal(run.nodes.small.status, 'skipped');
    assert.equal(run.nodes.large.status, 'skipped');

    run = await engine.control(run.id, 'retry');
    assert.equal(run.nodes.classifier.status, 'pending');
    assert.equal(run.nodes.small.status, 'pending', 'an inactive conditional branch must be reopened when its source is retried');
    assert.equal(run.nodes.large.status, 'pending');
    run = await waitForRun(engine, run.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'succeeded', JSON.stringify(Object.fromEntries(Object.entries(run.nodes).map(([id, node]) => [id, [node.status, node.error]]))));
    assert.equal(run.nodes.classifier.attempt, 2);
    assert.deepEqual(run.nodes.classifier.route, ['small']);
    assert.equal(run.nodes.small.status, 'succeeded');
    assert.equal(run.nodes.small.attempt, 1);
    assert.equal(run.nodes.large.status, 'skipped');
  });
});

test('automatic rework preserves an independent writer already merged into integration', async () => {
  await withSandbox({}, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const marker = path.join(sandbox.root, 'review-count.txt');
    const executable = path.join(sandbox.root, 'writer-review-codex.cjs');
    await fs.writeFile(executable, fakeCodex(marker, [
      "  if (input.includes('节点 ID：builderA')) {",
      "    const version = input.includes('第 2 次尝试') ? 'v2' : 'v1';",
      "    fs.writeFileSync(path.join(process.cwd(), 'builderA.txt'), version + '\\n');",
      "    result({ verdict: 'pass', summary: '实现完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：builderB')) {",
      "    fs.writeFileSync(path.join(process.cwd(), 'builderB.txt'), 'independent sibling\\n');",
      "    result({ verdict: 'pass', summary: '独立工作完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：reviewer')) {",
      "    const count = (() => { try { return Number(fs.readFileSync(marker, 'utf8')); } catch { return 0; } })();",
      "    fs.writeFileSync(marker, String(count + 1));",
      "    const siblingPresent = fs.existsSync(path.join(process.cwd(), 'builderB.txt'));",
      "    if (count === 0) {",
      "      result({ verdict: 'revise', summary: '上游实现需要修订', findings: [{ severity: 'high', title: '需返工', evidence: 'fixture', suggestion: '重试 builderA' }], checks: [] });",
      '    } else {',
      "      result({ verdict: siblingPresent ? 'pass' : 'fail', summary: siblingPresent ? '返工通过且独立产物流失' : '返工通过但独立 writer 的产物丢失', findings: [], checks: [{ name: '独立产物', status: siblingPresent ? 'passed' : 'failed', evidence: 'builderB.txt' }] });",
      '    }',
      "    return;",
      '  }',
      "  result({ verdict: 'fail', summary: 'unknown node', findings: [], checks: [] });",
    ].join('\n')), 'utf8');

    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '返工不得丢失并行独立产物', goal: '自动返工只回退目标及其下游，保留其它已合并写者', workspace: sandbox.workspace,
      policy: { maxParallel: 2, maxAttempts: 1, autoReworkMax: 1, workspaceMode: 'auto', joinRule: 'all_success' },
      nodes: [
        { id: 'builderA', title: 'Builder A', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write', instructions: '写入 builderA.txt', artifacts: [] },
        { id: 'builderB', title: 'Builder B', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write', instructions: '写入 builderB.txt', artifacts: [] },
        { id: 'reviewer', title: 'Reviewer', type: 'agent', role: 'reviewer', provider: 'codex', workspaceAccess: 'read', dependsOn: ['builderA', 'builderB'], feedbackTo: 'builderA', instructions: '首次返回 revise，第二次验收', artifacts: [] },
      ],
      edges: [],
    });
    let run = await engine.startRun(plan.id);
    run = await waitForRun(engine, run.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 30000 });
    assert.equal(run.status, 'succeeded', JSON.stringify(Object.fromEntries(Object.entries(run.nodes).map(([id, node]) => [id, [node.status, node.error]]))));
    assert.equal(run.autoReworkCount, 1);
    assert.equal(run.nodes.builderA.attempt, 2);
    assert.equal(run.nodes.reviewer.attempt, 2);
    assert.equal(run.nodes.builderB.attempt, 1);
    assert.equal(run.nodes.reviewer.result.verdict, 'pass');
    const integration = run.workspaceInfo.integrationPath;
    assert.equal((await fs.readFile(path.join(integration, 'builderA.txt'), 'utf8')).trim(), 'v2');
    assert.equal((await fs.readFile(path.join(integration, 'builderB.txt'), 'utf8')).trim(), 'independent sibling');
    assert.equal(run.workspaceInfo.finalized.merged, true);
    assert.equal((await fs.readFile(path.join(sandbox.workspace, 'builderB.txt'), 'utf8')).trim(), 'independent sibling');
  });
});

test('read-only git node sees upstream output in an isolated view and cannot pollute integration', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const writer = path.join(sandbox.root, 'writer.cjs');
    const reader = path.join(sandbox.root, 'reader.cjs');
    await fs.writeFile(writer, "require('node:fs').writeFileSync('builder.txt', 'upstream result\\n', 'utf8');\n", 'utf8');
    await fs.writeFile(reader, [
      "const fs = require('node:fs');",
      "const upstream = fs.readFileSync('builder.txt', 'utf8').trim();",
      "fs.writeFileSync('polluted.txt', 'must not escape the read view\\n', 'utf8');",
      "process.stdout.write('observed ' + upstream + '\\n');",
    ].join('\n'), 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '只读边界', goal: '只读节点可以读取上游但不能写集成树', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'writer', title: 'Writer', type: 'script', role: 'builder', command: `node ${JSON.stringify(writer)}`, workspaceAccess: 'write', artifacts: [] },
        { id: 'reader', title: 'Reader', type: 'script', role: 'reviewer', command: `node ${JSON.stringify(reader)}`, workspaceAccess: 'read', dependsOn: ['writer'], artifacts: [] },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const run = await waitForRun(sandbox.engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 20000 });
    assert.equal(run.status, 'failed', 'a read-only node that modifies its workspace must be rejected');
    assert.match(run.nodes.reader.error ?? '', /READ_ONLY|只读/);
    assert.ok(run.nodes.reader.output.includes('observed upstream result') || run.nodes.reader.liveOutput?.includes('observed upstream result'));
    const integration = run.workspaceInfo.integrationPath;
    await assert.rejects(fs.access(path.join(integration, 'polluted.txt')));
    await assert.rejects(fs.access(path.join(sandbox.workspace, 'polluted.txt')));
    assert.equal((await fs.readFile(path.join(integration, 'builder.txt'), 'utf8')).trim(), 'upstream result');
    assert.equal((await git(integration, 'status', '--porcelain=v1')).trim(), '');
  });
});

test('read-only node in shared non-git workspace fails closed when it changes its snapshot', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await fs.writeFile(path.join(sandbox.workspace, 'input.txt'), 'shared original\n', 'utf8');
    const reader = path.join(sandbox.root, 'shared-reader.cjs');
    await fs.writeFile(reader, [
      "const fs = require('node:fs');",
      "const value = fs.readFileSync('input.txt', 'utf8').trim();",
      "fs.writeFileSync('scratch.txt', 'local only\\n', 'utf8');",
      "process.stdout.write('read ' + value + '\\n');",
    ].join('\n'), 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '共享工作区只读快照', goal: '非 Git 回退模式下只读节点不污染原工作区', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'reader', title: 'Reader', type: 'script', role: 'reviewer', command: `node ${JSON.stringify(reader)}`, workspaceAccess: 'read', artifacts: [] },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const run = await waitForRun(sandbox.engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'failed');
    assert.match(run.nodes.reader.error ?? '', /只读节点修改了工作区/);
    assert.equal(run.nodes.reader.exitCode, 0, 'the reader itself ran successfully before its write was rejected');
    assert.equal(run.workspaceInfo.available, false);
    assert.match(run.nodes.reader.output, /read shared original/);
    assert.equal((await fs.readFile(path.join(sandbox.workspace, 'input.txt'), 'utf8')).trim(), 'shared original');
    await assert.rejects(fs.access(path.join(sandbox.workspace, 'scratch.txt')));
  });
});

test('read-only node in shared non-git workspace can read a clean disposable snapshot', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await fs.writeFile(path.join(sandbox.workspace, 'input.txt'), 'shared clean input\n', 'utf8');
    const reader = path.join(sandbox.root, 'shared-clean-reader.cjs');
    await fs.writeFile(reader, [
      "const fs = require('node:fs');",
      "process.stdout.write('read ' + fs.readFileSync('input.txt', 'utf8').trim() + '\\n');",
    ].join('\n'), 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '共享工作区干净只读快照', goal: '只读节点不改文件时应成功', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'reader', title: 'Reader', type: 'script', role: 'reviewer', command: `node ${JSON.stringify(reader)}`, workspaceAccess: 'read', artifacts: [] },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const run = await waitForRun(sandbox.engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'succeeded', run.nodes.reader.error ?? '');
    assert.match(run.nodes.reader.output, /shared clean input/);
    assert.equal((await fs.readFile(path.join(sandbox.workspace, 'input.txt'), 'utf8')).trim(), 'shared clean input');
  });
});

test('approve and reject on the same gate serialize across an asynchronous worktree rewind', async () => {
  await withSandbox({ settings: { mockDelayMs: 80, maxParallel: 1 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '人工关口并发裁决', goal: '退回等待工作区回退时，并发批准不得抢先生效', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'foundation', title: '实现', type: 'agent', role: 'builder', provider: 'mock', instructions: '实现', artifacts: [] },
        { id: 'gate', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['foundation'], rejectTo: 'foundation', instructions: '审核' },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    await waitForRun(sandbox.engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' ? run : null, { timeout: 10000 });

    const originalRewind = sandbox.engine.workspaces.rewindToNode.bind(sandbox.engine.workspaces);
    let enteredRewind;
    const rewindEntered = new Promise((resolve) => { enteredRewind = resolve; });
    let releaseRewind;
    const rewindGate = new Promise((resolve) => { releaseRewind = resolve; });
    let rewindCalls = 0;
    sandbox.engine.workspaces.rewindToNode = async (...args) => {
      rewindCalls += 1;
      enteredRewind();
      await rewindGate;
      return originalRewind(...args);
    };

    const rejecting = sandbox.engine.rejectGate(started.id, 'gate', { targetNodeId: 'foundation', comment: '需要重新实现' });
    await rewindEntered;
    const approving = sandbox.engine.approveGate(started.id, 'gate', '与退回并发的批准');
    await new Promise((resolve) => setTimeout(resolve, 40));
    const whileRewinding = await sandbox.engine.getRun(started.id);
    assert.equal(whileRewinding.nodes.gate.status, 'waiting_approval', 'approve must not be visible while reject owns the decision');
    assert.equal(whileRewinding.nodes.gate.gate.status, 'pending');
    releaseRewind();

    const [rejectResult, approveResult] = await Promise.allSettled([rejecting, approving]);
    assert.equal(rejectResult.status, 'fulfilled');
    assert.equal(approveResult.status, 'rejected');
    assert.equal(approveResult.reason?.code, 'GATE_NOT_PENDING');
    assert.equal(rewindCalls, 1);
    const reopened = await waitForRun(sandbox.engine, started.id, (run) => (
      run.nodes.gate?.status === 'waiting_approval' && run.nodes.gate?.attempt >= 2 ? run : null
    ), { timeout: 15000 });
    assert.equal(reopened.gateHistory.length, 1);
    assert.equal(reopened.gateHistory[0].decision, 'rejected');
    assert.equal(reopened.nodes.foundation.attempt, 2);
    const approved = await sandbox.engine.approveGate(started.id, 'gate', '复核通过');
    assert.equal(approved.gateHistory.length, 2);
    assert.deepEqual(approved.gateHistory.map((entry) => entry.decision), ['rejected', 'approved']);
    const finished = await waitForRun(sandbox.engine, started.id, (run) => ['succeeded', 'failed'].includes(run.status) ? run : null, { timeout: 15000 });
    assert.equal(finished.status, 'succeeded');
  });
});

test('manual gate rewind preserves an independent merged writer and refreshes the rejected branch', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const writeA = path.join(sandbox.root, 'write-a.cjs');
    const writeB = path.join(sandbox.root, 'write-b.cjs');
    await fs.writeFile(writeA, "require('node:fs').writeFileSync('a.txt', 'A result\\n', 'utf8');\n", 'utf8');
    await fs.writeFile(writeB, "require('node:fs').writeFileSync('b.txt', 'B independent result\\n', 'utf8');\n", 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '人工退回保留并行产物', goal: '退回 A 后重跑 A，已合并的独立 B 产物必须保留', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'writerA', title: '写入 A', type: 'script', role: 'builder', command: `node ${JSON.stringify(writeA)}`, dependsOn: [], workspaceAccess: 'write', artifacts: [] },
        { id: 'writerB', title: '写入 B', type: 'script', role: 'builder', command: `node ${JSON.stringify(writeB)}`, dependsOn: [], workspaceAccess: 'write', artifacts: [] },
        { id: 'gate', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['writerA', 'writerB'], rejectTo: 'writerA', instructions: '验收 A 和 B' },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const waiting = await waitForRun(sandbox.engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' ? run : null, { timeout: 20000 });
    assert.equal(waiting.nodes.writerA.status, 'succeeded');
    assert.equal(waiting.nodes.writerB.status, 'succeeded');
    const rejected = await sandbox.engine.rejectGate(started.id, 'gate', { targetNodeId: 'writerA', comment: '请重新生成 A' });
    assert.equal(rejected.nodes.writerA.status, 'pending');
    assert.equal(rejected.nodes.writerB.status, 'succeeded');
    const reopened = await waitForRun(sandbox.engine, started.id, (run) => (
      run.nodes.gate?.status === 'waiting_approval' && run.nodes.gate?.attempt >= 2 ? run : null
    ), { timeout: 20000 });
    assert.equal(reopened.nodes.writerA.attempt, 2);
    assert.equal(reopened.nodes.writerB.attempt, 1, 'independent writer B must not rerun');
    const integration = reopened.workspaceInfo.integrationPath;
    assert.equal((await fs.readFile(path.join(integration, 'a.txt'), 'utf8')).trim(), 'A result');
    assert.equal((await fs.readFile(path.join(integration, 'b.txt'), 'utf8')).trim(), 'B independent result');
    const approved = await sandbox.engine.approveGate(started.id, 'gate', '通过');
    const finished = await waitForRun(sandbox.engine, started.id, (run) => ['succeeded', 'failed'].includes(run.status) ? run : null, { timeout: 20000 });
    assert.equal(finished.status, 'succeeded', finished.nodes.writerA.error ?? '');
    assert.equal((await fs.readFile(path.join(sandbox.workspace, 'b.txt'), 'utf8')).trim(), 'B independent result');
  });
});

test('failed manual rewind restores integration and leaves the gate decision and task state untouched', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const writeA = path.join(sandbox.root, 'rewind-fail-a.cjs');
    const writeB = path.join(sandbox.root, 'rewind-fail-b.cjs');
    await fs.writeFile(writeA, "require('node:fs').writeFileSync('a.txt', 'A original\\n', 'utf8');\n", 'utf8');
    await fs.writeFile(writeB, "require('node:fs').writeFileSync('b.txt', 'B original\\n', 'utf8');\n", 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '回退失败无副作用', goal: '重放无关节点失败时必须恢复集成树且不能重置任务或关卡', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'writerA', title: '写入 A', type: 'script', role: 'builder', command: `node ${JSON.stringify(writeA)}`, dependsOn: [], workspaceAccess: 'write', artifacts: [] },
        { id: 'writerB', title: '写入 B', type: 'script', role: 'builder', command: `node ${JSON.stringify(writeB)}`, dependsOn: [], workspaceAccess: 'write', artifacts: [] },
        { id: 'gate', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['writerA', 'writerB'], rejectTo: 'writerA', instructions: '验收 A 和 B' },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const waiting = await waitForRun(sandbox.engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' ? run : null, { timeout: 20000 });
    assert.equal(waiting.gateHistory?.length ?? 0, 0);
    const live = sandbox.engine.runs.get(started.id);
    const info = live.workspaceInfo;
    const originalHead = (await git(info.integration, 'rev-parse', 'HEAD')).trim();
    // Simulate a corrupted unrelated merge record: cherry-pick must fail while
    // replaying writerB after writerA's baseline has been checked out.
    info.merges.find((record) => record.nodeId === 'writerB').commit = '0'.repeat(40);

    await assert.rejects(
      sandbox.engine.rejectGate(started.id, 'gate', { targetNodeId: 'writerA', comment: '应失败且不落状态' }),
      (error) => error.code === 'REWORK_REWIND_FAILED' && /无法安全回退工作区/.test(error.message),
    );
    const after = await sandbox.engine.getRun(started.id);
    assert.equal(after.nodes.gate.status, 'waiting_approval');
    assert.equal(after.nodes.gate.gate.status, 'pending');
    assert.equal(after.gateHistory?.length ?? 0, 0, 'a failed rewind must not append a rejected decision');
    assert.equal(after.nodes.writerA.status, 'succeeded');
    assert.equal(after.nodes.writerA.attempt, 1);
    assert.equal(after.nodes.writerB.status, 'succeeded');
    assert.equal(after.nodes.writerB.attempt, 1);
    assert.equal((await git(info.integration, 'rev-parse', 'HEAD')).trim(), originalHead, 'integration HEAD must be restored');
    assert.equal((await fs.readFile(path.join(info.integration, 'a.txt'), 'utf8')).trim(), 'A original');
    assert.equal((await fs.readFile(path.join(info.integration, 'b.txt'), 'utf8')).trim(), 'B original');
  });
});

test('deleteRun force-cleans a succeeded but unmerged run and never touches user work', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const userFile = path.join(sandbox.workspace, 'user-notes.txt');
    await fs.writeFile(userFile, 'uncommitted user work\n', 'utf8');
    const writer = path.join(sandbox.root, 'private-writer.cjs');
    await fs.writeFile(writer, "require('node:fs').writeFileSync('agent-result.txt', 'committed in integration only\\n', 'utf8');\n", 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '清理未合入交付', goal: '原工作区不干净时成功运行保留集成分支；显式删除必须清理私有工作区', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'writer', title: '写入结果', type: 'script', role: 'builder', command: `node ${JSON.stringify(writer)}`, workspaceAccess: 'write', artifacts: [] },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const run = await waitForRun(sandbox.engine, started.id, (value) => ['succeeded', 'failed'].includes(value.status) ? value : null, { timeout: 20000 });
    assert.equal(run.status, 'succeeded', run.nodes.writer.error ?? '');
    assert.equal(run.workspaceInfo.finalized.merged, false, 'dirty original must prevent automatic fast-forward');
    const info = run.workspaceInfo;
    assert.ok((await git(sandbox.workspace, 'branch', '--format=%(refname:short)')).split(/\r?\n/).includes(info.integrationBranch));
    await fs.access(info.integrationPath);

    await sandbox.engine.deleteRun(run.id);
    await assert.rejects(sandbox.engine.getRun(run.id), (error) => error.code === 'RUN_NOT_FOUND');
    await assert.rejects(fs.access(info.integrationPath));
    const branches = await git(sandbox.workspace, 'branch', '--format=%(refname:short)');
    assert.equal(branches.split(/\r?\n/).some((name) => name.startsWith('loopautogo/')), false, `private branches must be gone: ${branches}`);
    assert.equal((await fs.readFile(userFile, 'utf8')).trim(), 'uncommitted user work');
  });
});

test('deleteRun surfaces private-workspace cleanup failure and preserves the run record for retry', async () => {
  await withSandbox({ settings: { mockDelayMs: 5, maxParallel: 1 } }, async ({ engine, workspace }) => {
    const plan = await engine.createPlanFromWorkflow({
      title: '清理失败可见', goal: '清理失败不得静默丢失运行记录', workspace,
      policy: { maxParallel: 1, maxAttempts: 1, workspaceMode: 'shared' },
      nodes: [{ id: 'only', title: '唯一节点', type: 'agent', role: 'builder', provider: 'mock', instructions: '完成', artifacts: [] }],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const run = await waitForRun(engine, started.id, (value) => ['succeeded', 'failed'].includes(value.status) ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'succeeded');
    const originalDispose = engine.workspaces.disposeRun.bind(engine.workspaces);
    engine.workspaces.disposeRun = async () => { throw new Error('simulated locked private worktree'); };
    await assert.rejects(engine.deleteRun(run.id), (error) => error.code === 'RUN_CLEANUP_FAILED' && /simulated locked private worktree/.test(error.message));
    const preserved = await engine.getRun(run.id);
    assert.equal(preserved.id, run.id);
    engine.workspaces.disposeRun = originalDispose;
    await engine.deleteRun(run.id);
    await assert.rejects(engine.getRun(run.id), (error) => error.code === 'RUN_NOT_FOUND');
  });
});

test('final report node table has a status header and a consistent column count', async () => {
  await withSandbox({ settings: { mockDelayMs: 5, maxParallel: 1 } }, async ({ engine, workspace }) => {
    const plan = await engine.createPlanFromWorkflow({
      title: '报告表格契约', goal: '生成的 Markdown 节点表头和数据列必须一致', workspace,
      policy: { maxParallel: 1, maxAttempts: 1, workspaceMode: 'shared' },
      nodes: [{ id: 'only', title: '唯一节点', type: 'agent', role: 'builder', provider: 'mock', instructions: '完成', artifacts: [] }],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const run = await waitForRun(engine, started.id, (value) => value.status === 'succeeded' ? value : null, { timeout: 15000 });
    const report = await engine.readArtifact(run.id, run.finalReport.id);
    const table = report.text.split(/\r?\n/).filter((line) => line.startsWith('|'));
    assert.match(table[0], /\|\s*状态\s*\|$/);
    const columns = (line) => line.split('|').length - 2;
    assert.equal(columns(table[0]), 6);
    assert.equal(columns(table[1]), 6);
    assert.equal(columns(table[2]), 6);
    assert.match(table[2], /\|\s*succeeded(?: ·|\s*\|)/);
  });
});

test('atomic writes retry transient rename locks and fail visibly without overwriting the old file', async () => {
  await withSandbox({}, async ({ root }) => {
    const target = path.join(root, 'settings-like.json');
    await fs.writeFile(target, '{"version":1}', 'utf8');
    let attempts = 0;
    await writeAtomic(target, '{"version":2}', {
      retryDelays: [1, 1],
      renameImpl: async (from, to) => {
        attempts += 1;
        if (attempts < 2) throw Object.assign(new Error('simulated indexer lock'), { code: 'EBUSY' });
        await fs.rename(from, to);
      },
    });
    assert.equal(attempts, 2);
    assert.equal(await fs.readFile(target, 'utf8'), '{"version":2}');

    await assert.rejects(
      writeAtomic(target, '{"version":"partial-would-be-bad"}', {
        retryDelays: [1, 1],
        renameImpl: async () => { throw Object.assign(new Error('simulated persistent lock'), { code: 'EPERM' }); },
      }),
      (error) => error.code === 'ATOMIC_WRITE_FAILED' && /EPERM/.test(error.message) && /未覆盖原文件/.test(error.message),
    );
    assert.equal(await fs.readFile(target, 'utf8'), '{"version":2}', 'failed atomic write must leave the old complete file untouched');
    assert.equal((await fs.readdir(root)).some((name) => name.endsWith('.tmp')), false, 'failed write must remove its sibling temp file');
  });
});

test('provider session IDs resume only on the same provider and a switch clears the stale binding', async () => {
  await withSandbox({}, async (sandbox) => {
    const marker = path.join(sandbox.root, 'session-argv.jsonl');
    const executable = path.join(sandbox.root, 'session-codex.cjs');
    await fs.writeFile(executable, fakeCodex(marker, [
      "  fs.appendFileSync(marker, JSON.stringify(process.argv.slice(2)) + '\\n');",
      "  result({ verdict: 'pass', summary: '会话执行完成', route: [], findings: [], checks: [] });",
    ].join('\n')), 'utf8');
    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '会话绑定执行器', goal: '同一执行器可续接，切换执行器不得传递旧会话 ID', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'shared' },
      nodes: [
        { id: 'builder', title: '实现', type: 'agent', role: 'builder', provider: 'codex', instructions: '完成实现', artifacts: [] },
        { id: 'gate', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['builder'], rejectTo: 'builder', instructions: '验收' },
      ],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const first = await waitForRun(engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' ? run : null, { timeout: 20000 });
    const sessionId = first.nodes.builder.sessionId;
    assert.equal(sessionId, '019c0a2b-7d33-7c71-9e62-123456789abc');
    assert.equal(first.nodes.builder.sessionProvider, 'codex');

    await engine.rejectGate(started.id, 'gate', { targetNodeId: 'builder', comment: '同供应商复核' });
    const resumed = await waitForRun(engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' && run.nodes.gate?.attempt >= 2 ? run : null, { timeout: 20000 });
    assert.equal(resumed.nodes.builder.attempt, 2);
    let calls = (await fs.readFile(marker, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(calls.length, 2);
    assert.equal(calls[1].includes('resume'), true, 'same-provider retry should use exec resume');
    assert.equal(calls[1].includes(sessionId), true, 'the original provider session ID should be resumed on the same provider');

    // A subsequent manual rework after switching to another provider must
    // discard the codex-scoped ID rather than send it to the new provider.
    engine.runs.get(started.id).workflow.nodes.find((node) => node.id === 'builder').provider = 'mock';
    await engine.rejectGate(started.id, 'gate', { targetNodeId: 'builder', comment: '切换执行器复核' });
    const switched = await waitForRun(engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' && run.nodes.gate?.attempt >= 3 ? run : null, { timeout: 20000 });
    assert.equal(switched.nodes.builder.provider, 'mock');
    assert.equal(switched.nodes.builder.attempt, 3);
    assert.equal(switched.nodes.builder.sessionId, null, 'an old provider session must not be retained after switching');
    assert.equal(switched.nodes.builder.sessionProvider, null);
    calls = (await fs.readFile(marker, 'utf8')).trim().split(/\r?\n/).map((line) => JSON.parse(line));
    assert.equal(calls.length, 2, 'the switched provider attempt must not invoke the codex resume path');
    const approved = await engine.approveGate(started.id, 'gate', '通过');
    assert.equal(approved.status, 'waiting_approval');
    const finished = await waitForRun(engine, started.id, (run) => ['succeeded', 'failed'].includes(run.status) ? run : null, { timeout: 15000 });
    assert.equal(finished.status, 'succeeded', finished.nodes.builder.error ?? '');
  });
});

test('concurrent auto-rework that cannot rewind safely fails closed instead of accepting revise', async () => {
  await withSandbox({}, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const marker = path.join(sandbox.root, 'busy-rework.txt');
    const executable = path.join(sandbox.root, 'busy-rework-codex.cjs');
    await fs.writeFile(executable, fakeCodex(marker, [
      "  if (input.includes('节点 ID：builderA')) {",
      "    fs.writeFileSync(path.join(process.cwd(), 'builderA.txt'), 'v1\\n');",
      "    result({ verdict: 'pass', summary: 'A 完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：builderB')) {",
      "    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10000);",
      "    fs.writeFileSync(path.join(process.cwd(), 'builderB.txt'), 'independent sibling\\n');",
      "    result({ verdict: 'pass', summary: 'B 完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：reviewer')) {",
      "    result({ verdict: 'revise', summary: '上游实现需要修订', findings: [{ severity: 'high', title: '需返工', evidence: 'fixture', suggestion: '重试 builderA' }], checks: [] }); return;",
      '  }',
      "  result({ verdict: 'fail', summary: 'unknown node', findings: [], checks: [] });",
    ].join('\n')), 'utf8');
    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '返工并发冲突必须失败关闭', goal: '另一个写者仍在执行时不得把 revise 当成功，也不得在活跃工作区上回退', workspace: sandbox.workspace,
      policy: { maxParallel: 2, maxAttempts: 1, autoReworkMax: 1, workspaceMode: 'auto', joinRule: 'all_success' },
      nodes: [
        { id: 'builderA', title: 'Builder A', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write', instructions: '写入 builderA.txt', artifacts: [] },
        { id: 'builderB', title: 'Builder B', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write', instructions: '写入 builderB.txt', artifacts: [] },
        { id: 'reviewer', title: 'Reviewer', type: 'agent', role: 'reviewer', provider: 'codex', workspaceAccess: 'read', dependsOn: ['builderA'], feedbackTo: 'builderA', instructions: '返回 revise', artifacts: [] },
      ],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const run = await waitForRun(engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 30000 });
    assert.equal(run.status, 'failed', JSON.stringify({
      message: 'revise must not be reported as success while safe auto-rework is unavailable',
      reviewer: { status: run.nodes.reviewer.status, attempt: run.nodes.reviewer.attempt, error: run.nodes.reviewer.error, result: run.nodes.reviewer.result },
      builderA: run.nodes.builderA.status,
      builderB: run.nodes.builderB.status,
      events: run.events?.map((event) => `${event.seq}:${event.type}:${event.nodeId ?? ''}:${event.attempt ?? ''}`),
      diagnostics: run.diagnostics?.slice(-8),
    }));
    assert.equal(run.nodes.reviewer.status, 'failed');
    assert.match(run.nodes.reviewer.error ?? '', /REWORK_BUSY|并行节点|返工/);
    assert.equal(run.autoReworkCount ?? 0, 0);
    assert.equal(run.nodes.builderA.attempt, 1, 'workspace must not be rewound while another writer is active');
    const integration = run.workspaceInfo.integrationPath;
    assert.equal((await fs.readFile(path.join(integration, 'builderA.txt'), 'utf8')).trim(), 'v1');
    assert.equal((await fs.readFile(path.join(integration, 'builderB.txt'), 'utf8')).trim(), 'independent sibling');
  });
});

test('manual rewind resets a downstream writer that edited the same file and reruns it cleanly', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const writeA = path.join(sandbox.root, 'same-file-a.cjs');
    const writeB = path.join(sandbox.root, 'same-file-b.cjs');
    await fs.writeFile(writeA, "require('node:fs').writeFileSync('dependency.txt', 'A1\\n', 'utf8');\n", 'utf8');
    await fs.writeFile(writeB, "require('node:fs').appendFileSync('dependency.txt', 'B1\\n', 'utf8');\n", 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '同文件下游必须随上游一起回退', goal: '退回 A 时旧 B 必须从集成树移除并在 A 重跑后重新生成', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'writerA', title: '写入 A', type: 'script', role: 'builder', command: `node ${JSON.stringify(writeA)}`, workspaceAccess: 'write', artifacts: [] },
        { id: 'writerB', title: '写入 B', type: 'script', role: 'builder', command: `node ${JSON.stringify(writeB)}`, dependsOn: ['writerA'], workspaceAccess: 'write', artifacts: [] },
        { id: 'gate', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['writerB'], rejectTo: 'writerA', instructions: '验收依赖链' },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const waiting = await waitForRun(sandbox.engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' ? run : null, { timeout: 20000 });
    const integration = waiting.workspaceInfo.integrationPath;
    assert.equal((await fs.readFile(path.join(integration, 'dependency.txt'), 'utf8')), 'A1\nB1\n', 'both writers must initially be merged');
    const rejected = await sandbox.engine.rejectGate(started.id, 'gate', { targetNodeId: 'writerA', comment: '请重做 A 及其依赖内容' });
    assert.equal(rejected.nodes.writerA.status, 'pending');
    assert.equal(rejected.nodes.writerB.status, 'pending', 'the downstream writer must be reset, not replayed from stale output');
    assert.equal((await fs.readFile(path.join(integration, 'dependency.txt'), 'utf8').catch((error) => error.code)), 'ENOENT', 'rewind must remove the old downstream contribution');
    const reopened = await waitForRun(sandbox.engine, started.id, (run) => (
      run.nodes.gate?.status === 'waiting_approval' && run.nodes.gate?.attempt >= 2 ? run : null
    ), { timeout: 20000 });
    assert.equal(reopened.nodes.writerA.attempt, 2);
    assert.equal(reopened.nodes.writerB.attempt, 2);
    assert.equal((await fs.readFile(path.join(integration, 'dependency.txt'), 'utf8')), 'A1\nB1\n', 'no stale B may be replayed on top of the rerun');
    await sandbox.engine.approveGate(started.id, 'gate', '返工验收通过');
    const finished = await waitForRun(sandbox.engine, started.id, (run) => ['succeeded', 'failed'].includes(run.status) ? run : null, { timeout: 20000 });
    assert.equal(finished.status, 'succeeded', finished.nodes.writerA.error ?? '');
  });
});

test('automatic revise rewinds a same-file dependency chain without replaying the stale downstream commit', async () => {
  await withSandbox({}, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const marker = path.join(sandbox.root, 'same-file-review-count.txt');
    const executable = path.join(sandbox.root, 'same-file-chain-codex.cjs');
    await fs.writeFile(executable, fakeCodex(marker, [
      "  if (input.includes('节点 ID：builderA')) {",
      "    const version = input.includes('第 2 次尝试') ? 'v2' : 'v1';",
      "    fs.writeFileSync(path.join(process.cwd(), 'chain.txt'), 'A-' + version + '\\n');",
      "    result({ verdict: 'pass', summary: 'A 完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：builderB')) {",
      "    const version = input.includes('第 2 次尝试') ? 'v2' : 'v1';",
      "    fs.appendFileSync(path.join(process.cwd(), 'chain.txt'), 'B-' + version + '\\n');",
      "    result({ verdict: 'pass', summary: 'B 完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：reviewer')) {",
      "    const count = (() => { try { return Number(fs.readFileSync(marker, 'utf8')); } catch { return 0; } })();",
      "    fs.writeFileSync(marker, String(count + 1));",
      "    if (count === 0) {",
      "      result({ verdict: 'revise', summary: '依赖链需要整体重做', findings: [{ severity: 'high', title: '重做', evidence: 'fixture', suggestion: '从 A 返工' }], checks: [] });",
      '    } else {',
      "      const content = fs.readFileSync(path.join(process.cwd(), 'chain.txt'), 'utf8');",
      "      const normalized = content.replace(/\\r\\n/g, '\\n');",
      "      const clean = normalized === 'A-v2\\nB-v2\\n';",
      "      result({ verdict: clean ? 'pass' : 'fail', summary: clean ? '返工链干净' : '旧下游仍残留', findings: [], checks: [{ name: '依赖链内容', status: clean ? 'passed' : 'failed', evidence: content.replace(/\\n/g, '|') }] });",
      '    }',
      '    return;',
      '  }',
      "  result({ verdict: 'fail', summary: 'unknown node', findings: [], checks: [] });",
    ].join('\n')), 'utf8');
    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '自动返工必须重置同文件下游', goal: 'reviewer 要求返工 A 时必须同时重置 B，不能在旧 B 上重跑', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 1, workspaceMode: 'auto', joinRule: 'all_success' },
      nodes: [
        { id: 'builderA', title: 'Builder A', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write', instructions: '写入 chain.txt', artifacts: [] },
        { id: 'builderB', title: 'Builder B', type: 'agent', role: 'builder', provider: 'codex', dependsOn: ['builderA'], workspaceAccess: 'write', instructions: '追加 chain.txt', artifacts: [] },
        { id: 'reviewer', title: 'Reviewer', type: 'agent', role: 'reviewer', provider: 'codex', workspaceAccess: 'read', dependsOn: ['builderB'], feedbackTo: 'builderA', instructions: '首次 revise，第二次验收', artifacts: [] },
      ],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const run = await waitForRun(engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 30000 });
    assert.equal(run.status, 'succeeded', JSON.stringify({
      nodes: Object.fromEntries(Object.entries(run.nodes).map(([id, node]) => [id, [node.status, node.attempt, node.error]])),
      diagnostics: run.diagnostics?.slice(-6),
    }));
    assert.equal(run.autoReworkCount, 1);
    assert.equal(run.nodes.builderA.attempt, 2);
    assert.equal(run.nodes.builderB.attempt, 2, 'the stale downstream B must be replayed by a fresh execution, not cherry-picked');
    assert.equal(run.nodes.reviewer.attempt, 2);
    const integration = run.workspaceInfo.integrationPath;
    assert.equal((await fs.readFile(path.join(integration, 'chain.txt'), 'utf8')), 'A-v2\nB-v2\n');
    assert.equal(run.nodes.reviewer.result.verdict, 'pass');
  });
});

test('cancel queued during a manual gate rewind leaves the run cancelled and starts no new node', async () => {
  await withSandbox({ settings: { mockDelayMs: 80, maxParallel: 1 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '取消与人工退回并发', goal: '退回正在回退工作区时发出取消，最终必须保持 cancelled 且不得重跑节点', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'foundation', title: '实现', type: 'agent', role: 'builder', provider: 'mock', instructions: '实现', artifacts: [] },
        { id: 'gate', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['foundation'], rejectTo: 'foundation', instructions: '审核' },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    await waitForRun(sandbox.engine, started.id, (run) => run.nodes.gate?.status === 'waiting_approval' ? run : null, { timeout: 10000 });
    const originalRewind = sandbox.engine.workspaces.rewindToNode.bind(sandbox.engine.workspaces);
    let enteredResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    let releaseResolve;
    const release = new Promise((resolve) => { releaseResolve = resolve; });
    sandbox.engine.workspaces.rewindToNode = async (...args) => {
      enteredResolve();
      await release;
      return originalRewind(...args);
    };
    const rejecting = sandbox.engine.rejectGate(started.id, 'gate', { targetNodeId: 'foundation', comment: '需要重做' });
    await entered;
    const cancelling = sandbox.engine.control(started.id, 'cancel');
    await new Promise((resolve) => setTimeout(resolve, 30));
    releaseResolve();
    const [rejectedResult, cancelledResult] = await Promise.allSettled([rejecting, cancelling]);
    assert.equal(rejectedResult.status, 'fulfilled', rejectedResult.reason?.message);
    assert.equal(cancelledResult.status, 'fulfilled', cancelledResult.reason?.message);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const final = await sandbox.engine.getRun(started.id);
    assert.equal(final.status, 'cancelled');
    assert.ok(Object.values(final.nodes).every((node) => node.status === 'cancelled'), JSON.stringify(Object.fromEntries(Object.entries(final.nodes).map(([id, node]) => [id, node.status]))));
    assert.equal(final.nodes.foundation.attempt, 1, 'cancel must not allow the reset foundation node to start again');
    assert.equal(final.nodes.gate.status, 'cancelled');
    assert.equal(sandbox.engine._controllerEntries(started.id).length, 0);
  });
});

test('cancel requested during automatic rework cannot revive the run or launch the reset node', async () => {
  await withSandbox({}, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const marker = path.join(sandbox.root, 'cancel-rework-review-count.txt');
    const executable = path.join(sandbox.root, 'cancel-rework-codex.cjs');
    await fs.writeFile(executable, fakeCodex(marker, [
      "  if (input.includes('节点 ID：builderA')) {",
      "    fs.writeFileSync(path.join(process.cwd(), 'builderA.txt'), 'version-one\\n');",
      "    result({ verdict: 'pass', summary: 'A 完成', findings: [], checks: [] }); return;",
      '  }',
      "  if (input.includes('节点 ID：reviewer')) {",
      "    result({ verdict: 'revise', summary: '需要返工', findings: [{ severity: 'high', title: '返工', evidence: 'fixture', suggestion: '重做 A' }], checks: [] }); return;",
      '  }',
      "  result({ verdict: 'fail', summary: 'unknown node', findings: [], checks: [] });",
    ].join('\n')), 'utf8');
    const engine = await sandbox.newEngine({
      defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0,
      providers: { codex: { enabled: true, executable, model: '', permission: 'workspace-write' } },
    });
    const plan = await engine.createPlanFromWorkflow({
      title: '取消与自动返工并发', goal: '自动返工正在回退时取消，最终不得恢复为运行中或重新启动节点', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 1, workspaceMode: 'auto' },
      nodes: [
        { id: 'builderA', title: 'Builder A', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write', instructions: '写入 builderA.txt', artifacts: [] },
        { id: 'reviewer', title: 'Reviewer', type: 'agent', role: 'reviewer', provider: 'codex', workspaceAccess: 'read', dependsOn: ['builderA'], feedbackTo: 'builderA', instructions: '返回 revise', artifacts: [] },
      ],
      edges: [],
    });
    const originalRewind = engine.workspaces.rewindToNode.bind(engine.workspaces);
    let enteredResolve;
    const entered = new Promise((resolve) => { enteredResolve = resolve; });
    let releaseResolve;
    const release = new Promise((resolve) => { releaseResolve = resolve; });
    let rewinds = 0;
    engine.workspaces.rewindToNode = async (...args) => {
      rewinds += 1;
      enteredResolve();
      await release;
      return originalRewind(...args);
    };
    const started = await engine.startRun(plan.id);
    await entered;
    const cancelling = engine.control(started.id, 'cancel');
    await new Promise((resolve) => setTimeout(resolve, 30));
    releaseResolve();
    const cancelled = await cancelling;
    assert.equal(cancelled.status, 'cancelled');
    await new Promise((resolve) => setTimeout(resolve, 250));
    const final = await engine.getRun(started.id);
    assert.equal(final.status, 'cancelled');
    assert.equal(rewinds, 1);
    assert.equal(final.nodes.builderA.attempt, 1, 'cancel must prevent the reset builder from starting a second attempt');
    assert.ok(Object.values(final.nodes).every((node) => node.status === 'cancelled'), JSON.stringify(Object.fromEntries(Object.entries(final.nodes).map(([id, node]) => [id, node.status]))));
    assert.equal(engine._controllerEntries(started.id).length, 0);
  });
});

test('read-only Git clone cannot move the source main ref and reports a metadata-only mutation', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const baseline = (await git(sandbox.workspace, 'rev-parse', 'main')).trim();
    const reader = path.join(sandbox.root, 'ref-reader.cjs');
    await fs.writeFile(reader, [
      "const { execFileSync } = require('node:child_process');",
      "const forged = execFileSync('git', ['-c', 'user.name=Reader', '-c', 'user.email=reader@example.invalid', 'commit-tree', 'HEAD^{tree}', '-m', 'forged in read view'], { encoding: 'utf8' }).trim();",
      "execFileSync('git', ['update-ref', 'refs/heads/main', forged]);",
      "process.stdout.write('tried metadata update ' + forged + '\\n');",
    ].join('\n'), 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '只读副本不得改写源分支', goal: '只读节点在自身视图更新 main 引用时源 main 不变且节点因只读违规失败', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'reader', title: 'Reader', type: 'script', role: 'reviewer', command: `node ${JSON.stringify(reader)}`, workspaceAccess: 'read', artifacts: [] },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const run = await waitForRun(sandbox.engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 20000 });
    assert.equal(run.status, 'failed');
    assert.match(run.nodes.reader.error ?? '', /只读节点修改了工作区|\.git refs changed/);
    assert.match(run.nodes.reader.output ?? run.nodes.reader.liveOutput ?? '', /tried metadata update/);
    assert.equal((await git(sandbox.workspace, 'rev-parse', 'main')).trim(), baseline, 'the source main ref must not move');
    assert.equal((await git(sandbox.workspace, 'status', '--porcelain=v1')).trim(), '', 'the source working tree must stay clean');
    assert.equal((await git(run.workspaceInfo.integrationPath, 'rev-parse', 'HEAD')).trim(), baseline, 'the integration ref must not move');
  });
});

test('read-only Git clone rejects same-tree detached or head-ref forged metadata', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5, maxParallel: 2 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const baseline = (await git(sandbox.workspace, 'rev-parse', 'main')).trim();
    const detachReader = path.join(sandbox.root, 'detach-reader.cjs');
    const headRefReader = path.join(sandbox.root, 'head-ref-reader.cjs');
    await fs.writeFile(detachReader, [
      "const { execFileSync } = require('node:child_process');",
      "execFileSync('git', ['checkout', '--quiet', '--detach', 'HEAD']);",
      "process.stdout.write('detached same tree\\n');",
    ].join('\n'), 'utf8');
    await fs.writeFile(headRefReader, [
      "const { execFileSync } = require('node:child_process');",
      "const forged = execFileSync('git', ['-c', 'user.name=Reader', '-c', 'user.email=reader@example.invalid', 'commit-tree', 'HEAD^{tree}', '-m', 'forged head only'], { encoding: 'utf8' }).trim();",
      "execFileSync('git', ['update-ref', '--no-deref', 'HEAD', forged]);",
      "process.stdout.write('forged same-tree HEAD ' + forged + '\\n');",
    ].join('\n'), 'utf8');
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '只读副本 HEAD-only 元数据也必须失败', goal: '只读节点只改 HEAD（工作树/树对象不变）也必须 READ_ONLY_VIOLATION', workspace: sandbox.workspace,
      policy: { allowScripts: true, maxParallel: 2, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'auto' },
      nodes: [
        { id: 'detachReader', title: '分离 HEAD', type: 'script', role: 'reviewer', command: `node ${JSON.stringify(detachReader)}`, workspaceAccess: 'read', artifacts: [] },
        { id: 'headRefReader', title: '篡改 HEAD ref', type: 'script', role: 'reviewer', command: `node ${JSON.stringify(headRefReader)}`, workspaceAccess: 'read', artifacts: [] },
      ],
      edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const run = await waitForRun(sandbox.engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 20000 });
    assert.equal(run.status, 'failed');
    assert.match(run.nodes.detachReader.error ?? '', /只读节点修改了工作区.*\.git HEAD changed/);
    assert.match(run.nodes.headRefReader.error ?? '', /只读节点修改了工作区.*\.git HEAD changed/);
    assert.match(run.nodes.detachReader.output ?? run.nodes.detachReader.liveOutput ?? '', /detached same tree/);
    assert.match(run.nodes.headRefReader.output ?? run.nodes.headRefReader.liveOutput ?? '', /forged same-tree HEAD/);
    assert.equal((await git(sandbox.workspace, 'rev-parse', 'main')).trim(), baseline);
    assert.equal((await git(sandbox.workspace, 'status', '--porcelain=v1')).trim(), '');
    assert.equal((await git(run.workspaceInfo.integrationPath, 'rev-parse', 'HEAD')).trim(), baseline);
  });
});
