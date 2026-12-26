import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { withSandbox, waitFor, waitForRun, assertError } from './helpers.js';
import { DEFAULT_SETTINGS, validateSettings, publicSettings } from '../src/settings.js';
import { parseStructuredResult } from '../src/result-protocol.js';
import { OrchestratorEngine } from '../src/engine.js';

const execFileAsync = promisify(execFile);

function fakeCodexSource() {
  return [
    "let input = ''; process.stdin.setEncoding('utf8'); process.stdin.on('data', c => input += c);",
    "process.stdin.on('end', () => {",
    "  const firstReview = input.includes('节点 ID：reviewer') && input.includes('第 1 次尝试') && input.includes('FAKE_REVISE_ONCE');",
    "  const resumed = process.argv.includes('resume') && process.argv.includes('019c0a2b-7d33-7c71-9e62-123456789abc');",
    "  if (!firstReview && input.includes('节点 ID：reviewer') && input.includes('FAKE_REVISE_ONCE') && !resumed) { console.error('expected resumed reviewer args, got: ' + process.argv.slice(2).join(' ')); process.exit(9); }",
    "  const route = input.includes('节点 ID：classifier') && input.includes('FAKE_ROUTE_SMALL') ? ['small'] : [];",
    "  const verdict = firstReview ? 'revise' : 'pass';",
    "  const result = { verdict, summary: firstReview ? '发现高严重度测试缺口，需要返工' : '验收通过', route, findings: firstReview ? [{severity:'high', title:'边界回归缺失', evidence:'tester-not-run', suggestion:'补充边界用例'}] : [], checks: [{name:'回归', status: firstReview ? 'failed' : 'passed', evidence:'fixture'}] };",
    "  const text = '执行结果摘要\\n```loopautogo-result\\n' + JSON.stringify(result) + '\\n```';",
    "  const emit = e => process.stdout.write(JSON.stringify(e) + '\\n');",
    "  emit({type:'thread.started', thread_id:'019c0a2b-7d33-7c71-9e62-123456789abc', model:'fake-resumable-codex'});",
    "  emit({type:'item.completed', item:{type:'agent_message', text}});",
    "  emit({type:'turn.completed', usage:{input_tokens:120, output_tokens:30}});",
    "});",
  ].join('\n');
}

async function withFakeCodex(sandbox) {
  const file = path.join(sandbox.root, 'fake-codex.cjs');
  await fs.writeFile(file, fakeCodexSource(), 'utf8');
  const engine = await sandbox.newEngine({
    defaultProvider: 'mock', mockDelayMs: 8, autoReworkMax: 1,
    providers: { codex: { enabled: true, executable: file, model: '', permission: 'workspace-write' } },
  });
  return { engine, file };
}

function compactAgent(id, extra = {}) {
  return {
    id, title: id, type: 'agent', role: id === 'reviewer' ? 'reviewer' : 'builder', provider: 'mock',
    instructions: `完成 ${id} 的任务`, artifacts: [], ...extra,
  };
}

function gateNode(id, deps, extra = {}) {
  return { id, title: '人工验收', type: 'human_gate', role: 'human', dependsOn: deps, instructions: '检查结果', rejectTo: deps[0], ...extra };
}

test('0.3 settings expose validated workspace idle auto-rework and token budget defaults', () => {
  const settings = validateSettings({});
  assert.equal(settings.workspaceMode, 'auto');
  assert.equal(settings.idleTimeoutSec, 300);
  assert.equal(settings.autoReworkMax, 1);
  assert.equal(settings.maxTokensPerRun, 0);
  assert.equal(publicSettings(settings).workspaceMode, 'auto');
  for (const [patch, pattern] of [
    [{ workspaceMode: 'worktree' }, /workspaceMode/],
    [{ idleTimeoutSec: 29 }, /idleTimeoutSec/],
    [{ autoReworkMax: 4 }, /autoReworkMax/],
    [{ maxTokensPerRun: 999 }, /maxTokensPerRun/],
  ]) {
    assert.throws(() => validateSettings(patch), pattern);
  }
  assert.equal(validateSettings({ maxTokensPerRun: 1000 }).maxTokensPerRun, 1000);
  assert.equal(DEFAULT_SETTINGS.allowScriptNodes, false);
});

test('structured result parser extracts the last verdict, route, findings and checks safely', () => {
  const text = [
    '普通回复',
    '```loopautogo-result',
    JSON.stringify({ verdict: 'pass', summary: 'first', route: ['a'], findings: [], checks: [] }),
    '```',
    '```loopautogo-result',
    JSON.stringify({ verdict: 'REVISE', summary: '需要修订', route: ['small', 'small', 'small'], findings: [{ severity: 'HIGH', title: '缺测试', evidence: 'src/x.js', suggestion: '加用例' }], checks: [{ name: 'build', status: 'failed', evidence: 'exit 2' }] }),
    '```',
  ].join('\n');
  const result = parseStructuredResult(text);
  assert.equal(result.verdict, 'revise');
  assert.equal(result.summary, '需要修订');
  assert.deepEqual(result.route, ['small']);
  assert.equal(result.findings[0].severity, 'high');
  assert.equal(result.findings[0].title, '缺测试');
  assert.equal(result.checks[0].status, 'failed');
  assert.equal(parseStructuredResult('no fence'), null);
  assert.equal(parseStructuredResult('```loopautogo-result\n{bad}\n```'), null);
  assert.equal(parseStructuredResult('```loopautogo-result\n{"verdict":"unknown"}\n```'), null);
  assert.deepEqual(parseStructuredResult('```loopautogo-result\n{"verdict":"pass","findings":"bad","checks":[null]}\n```').findings, []);
});

test('real-tagged structured review auto-reworks upstream once with findings, resumes session, then requires checklist approval', async () => {
  await withSandbox({}, async (sandbox) => {
    const { engine } = await withFakeCodex(sandbox);
    const plan = await engine.createPlanFromWorkflow({
      title: '自动返工与检查清单', goal: '验证结构化自动评审', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 1, workspaceMode: 'shared', joinRule: 'all_success' },
      nodes: [
        compactAgent('builder'),
        compactAgent('reviewer', { provider: 'codex', dependsOn: ['builder'], feedbackTo: 'builder', workspaceAccess: 'read', instructions: '执行 FAKE_REVISE_ONCE 评审' }),
        compactAgent('reporter', { dependsOn: ['reviewer'], instructions: '汇总验证结果' }),
        gateNode('approval', ['reporter'], { checklist: ['验证通过', '已知风险'], requireChecklist: true }),
      ],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    let run = await waitForRun(engine, started.id, (value) => value.status === 'waiting_approval' ? value : null, { timeout: 18000 });
    assert.equal(run.nodes.builder.status, 'succeeded');
    assert.equal(run.nodes.builder.attempt, 2);
    assert.equal(run.nodes.reviewer.status, 'succeeded');
    assert.equal(run.nodes.reviewer.attempt, 2);
    assert.equal(run.nodes.reviewer.sessionId, '019c0a2b-7d33-7c71-9e62-123456789abc');
    assert.equal(run.nodes.reporter.attempt, 1);
    assert.equal(run.autoReworkCount, 1);
    assert.equal(run.autoReworks.length, 1);
    assert.equal(run.autoReworks[0].from, 'reviewer');
    assert.equal(run.autoReworks[0].target, 'builder');
    const feedback = run.reworkFeedback.builder[0];
    assert.equal(feedback.kind, 'auto_review');
    assert.match(feedback.comment, /边界回归缺失/);
    assert.equal(feedback.findings[0].severity, 'high');
    assert.ok((run.nodes.builder.prompt ?? '').includes('边界回归缺失'));
    assert.ok((run.nodes.builder.prompt ?? '').includes('loopautogo-result'));
    assert.equal(run.nodes.reviewer.result.verdict, 'pass');
    const history = run.nodes.reviewer.history.map((entry) => entry.verdict).filter(Boolean);
    assert.ok(history.includes('revise') && history.includes('pass'));
    // No automatic approval: gate must wait for explicit user evidence.
    await assertError(() => engine.approveGate(run.id, 'approval', '可以'), 'CHECKLIST_INCOMPLETE');
    await assertError(() => engine.approveGate(run.id, 'approval', '可以', { checkedItems: ['验证通过'] }), 'CHECKLIST_INCOMPLETE');
    run = await engine.approveGate(run.id, 'approval', '已逐项核对', { checkedItems: ['验证通过', '已知风险', '验证通过'] });
    run = await waitForRun(engine, run.id, (value) => value.status === 'succeeded' ? value : null);
    assert.deepEqual(run.gateHistory[0].checkedItems, ['验证通过', '已知风险']);
    const report = await engine.readArtifact(run.id, 'art_final_report');
    assert.match(report.text, /自动返工/);
    assert.match(report.text, /已确认清单：验证通过；已知风险/);
    const metrics = engine.getMetrics();
    assert.equal(metrics.total, 1);
    assert.equal(metrics.succeeded, 1);
    assert.equal(metrics.autoReworks, 1);
    assert.equal(metrics.totalTokens, run.metrics.tokens.total);
    assert.ok(metrics.totalTokens >= 300, 'structured provider usage must be accumulated');
  });
});

test('conditional routes skip unselected branches, honor default edge and join with none_failed_min_one_success', async () => {
  await withSandbox({}, async (sandbox) => {
    const { engine } = await withFakeCodex(sandbox);
    const classify = compactAgent('classifier', { provider: 'codex', instructions: 'FAKE_ROUTE_SMALL 按小改动分类' });
    const small = compactAgent('small', { dependsOn: ['classifier'] });
    const large = compactAgent('large');
    const fallback = compactAgent('fallback');
    const merge = compactAgent('merge', { dependsOn: ['small', 'large', 'fallback'] });
    const plan = await engine.createPlanFromWorkflow({
      title: '条件路由测试', goal: '选择小任务分支并汇合', workspace: sandbox.workspace,
      policy: { maxParallel: 3, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'shared', joinRule: 'none_failed_min_one_success' },
      nodes: [classify, small, large, fallback, merge],
      edges: [
        { from: 'classifier', to: 'small', when: { route: 'small' } },
        { from: 'classifier', to: 'large', when: { route: ['large', 'complex'] } },
        { from: 'classifier', to: 'fallback', default: true },
      ],
    });
    assert.deepEqual(plan.nodes.find((node) => node.id === 'small').dependsOn, ['classifier']);
    const started = await engine.startRun(plan.id);
    const done = await waitForRun(engine, started.id, (value) => ['succeeded', 'failed'].includes(value.status) ? value : null, { timeout: 16000 });
    assert.equal(done.status, 'succeeded', JSON.stringify(Object.fromEntries(Object.entries(done.nodes).map(([k, v]) => [k, [v.status, v.error]]))));
    assert.equal(done.nodes.classifier.status, 'succeeded');
    assert.deepEqual(done.nodes.classifier.result.route, ['small']);
    assert.equal(done.nodes.small.status, 'succeeded');
    assert.equal(done.nodes.large.status, 'skipped');
    assert.equal(done.nodes.fallback.status, 'skipped');
    assert.equal(done.nodes.merge.status, 'succeeded');
    assert.equal(done.nodes.merge.provider, 'mock');
    assert.ok(done.events.some((event) => event.type === 'node/skipped' && event.nodeId === 'large'));
    assert.ok(done.nodes.large.history.some((entry) => entry.status === 'skipped'));
    const report = await engine.readArtifact(done.id, 'art_final_report');
    assert.match(report.text, /未选择分支（跳过）：large/);
    assert.match(report.text, /未选择分支（跳过）：fallback/);
  });
});

test('token budget pauses before next node, resume records override and completes with metrics', async () => {
  await withSandbox({}, async (sandbox) => {
    const { engine } = await withFakeCodex(sandbox);
    await engine.saveSettings({ mockDelayMs: 10, maxTokensPerRun: 1000, autoReworkMax: 0 });
    const long = '请根据以下详细需求完成工作。'.repeat(900);
    const plan = await engine.createPlanFromWorkflow({
      title: '预算熔断测试', goal: '预算测试目标', workspace: sandbox.workspace,
      policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, maxTokensPerRun: 1000, workspaceMode: 'shared', joinRule: 'all_success' },
      nodes: [compactAgent('first', { instructions: long }), compactAgent('second', { dependsOn: ['first'] })],
      edges: [],
    });
    let run = await engine.startRun(plan.id);
    run = await waitForRun(engine, run.id, (value) => value.status === 'paused' ? value : null, { timeout: 10000 });
    assert.equal(run.budgetExceeded, true);
    assert.equal(run.nodes.first.status, 'succeeded');
    assert.equal(run.nodes.second.status, 'pending');
    assert.ok(run.metrics.tokens.total >= 1000);
    assert.ok(run.metrics.tokens.estimated >= 1);
    assert.ok(run.events.some((event) => event.type === 'budget/paused'));
    run = await engine.control(run.id, 'resume');
    assert.equal(run.status, 'running');
    assert.equal(run.budgetOverride, true);
    run = await waitForRun(engine, run.id, (value) => value.status === 'succeeded' ? value : null, { timeout: 10000 });
    assert.equal(run.nodes.second.attempt, 1);
    assert.equal(engine.getMetrics().budgetPauses, 1);
    const diagnostics = await engine.getDiagnostics(run.id);
    assert.ok(diagnostics.traceId);
    assert.equal(diagnostics.status, 'succeeded');
    assert.ok(diagnostics.metrics.tokens.total >= 1000);
    const global = await engine.getDiagnostics();
    assert.equal(global.product, 'loopautogo');
    assert.equal(global.metrics.succeeded, 1);
    assert.ok(!JSON.stringify(global).includes('stdinText'));
  });
});

test('mock agent streams liveLog while running and exposes activity/heartbeat fields', async () => {
  await withSandbox({}, async (sandbox) => {
    const engine = await sandbox.newEngine({ defaultProvider: 'mock', mockDelayMs: 500, autoReworkMax: 0 });
    const plan = await engine.generatePlan({ goal: '流式日志测试', workspace: sandbox.workspace, provider: 'mock', template: 'quick', includeApproval: false });
    const run = await engine.startRun(plan.id);
    const live = await waitForRun(engine, run.id, (value) => value.nodes.builder.status === 'running' && value.nodes.builder.liveLog?.length > 20 ? value : null, { timeout: 5000 });
    assert.match(live.nodes.builder.liveLog, /模拟执行|目标/);
    assert.ok(live.nodes.builder.lastActivityAt > 0);
    assert.ok(live.events.some((event) => event.type === 'node/live'));
    const done = await waitForRun(engine, run.id, (value) => value.status === 'succeeded' ? value : null, { timeout: 7000 });
    assert.equal(done.nodes.builder.result.verdict, 'pass');
    assert.ok(done.nodes.builder.tokenUsage.total > 0);
    assert.ok(done.usage.total > 0);
  });
});

test('custom template params interpolate once, required values enforced, updates bump version and list exposes schema', async () => {
  await withSandbox({}, async (sandbox) => {
    const engine = await sandbox.newEngine({ defaultProvider: 'mock', mockDelayMs: 5, autoReworkMax: 0 });
    const workflow = {
      title: '{{title}}', nodes: [
        { id: 'builder', title: '实现', type: 'agent', role: 'builder', provider: 'auto', instructions: '目标={{goal}}；读者={{audience}}；原文={{conversation}}', dependsOn: [], artifacts: [] },
        { id: 'approval', title: '验收', type: 'human_gate', role: 'human', dependsOn: ['builder'], rejectTo: 'builder', instructions: '验收 {{audience}}', checklist: ['目标已覆盖'] },
      ], edges: [],
    };
    const params = [{ key: 'audience', label: '目标读者', required: true, description: '交付对象' }, { key: 'style', default: 'concise' }];
    const saved = await engine.saveCustomTemplate({ title: '参数化交付', description: '带参数模板', workflow, params });
    assert.equal(saved.version, 1);
    assert.equal(saved.params.length, 2);
    assert.equal(saved.params[0].key, 'audience');
    assert.deepEqual(saved.params[0], { key: 'audience', label: '目标读者', description: '交付对象', default: '', required: true });
    let list = await engine.listTemplates();
    let custom = list.find((item) => item.id === saved.id);
    assert.equal(custom.version, 1);
    assert.equal(custom.params.length, 2);
    await assertError(() => engine.generatePlan({ template: saved.id, goal: '缺参数', workspace: sandbox.workspace }), 'TEMPLATE_VARIABLE_REQUIRED');
    const plan = await engine.generatePlan({ template: saved.id, goal: '带参数目标', workspace: sandbox.workspace, variables: { audience: '开发者 {{style}}' } });
    assert.equal(plan.nodes[0].instructions, '目标=带参数目标；读者=开发者 {{style}}；原文=');
    assert.equal(plan.nodes[1].instructions, '验收 开发者 {{style}}');
    assert.equal(plan.templateName, '参数化交付');
    await assertError(() => engine.generatePlan({ template: saved.id, goal: 'bad', workspace: sandbox.workspace, variables: { audience: 'x', ghost: 'y' } }), 'INVALID_WORKFLOW');
    const updated = await engine.saveCustomTemplate({ id: saved.id, title: '参数化交付 v2', description: '更新', workflow, params });
    assert.equal(updated.version, 2);
    list = await engine.listTemplates();
    assert.equal(list.find((item) => item.id === saved.id).version, 2);
    assert.equal(list.find((item) => item.id === saved.id).name.zh, '参数化交付 v2');
    // The earlier plan keeps its frozen content after template update.
    const frozen = await engine.getPlan(plan.id);
    assert.equal(frozen.nodes[0].instructions, '目标=带参数目标；读者=开发者 {{style}}；原文=');
  });
});
