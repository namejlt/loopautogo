import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { redactSecrets } from '../src/engine.js';
import { safeJoin } from '../src/store.js';
import {
  withSandbox,
  waitForRun,
  waitFor,
  assertError,
  sleep,
  describeRun,
} from './helpers.js';

const execFileAsync = promisify(execFile);

function agentDefinition(id, extra = {}) {
  return {
    id,
    title: `执行 ${id}`,
    type: 'agent',
    role: 'custom',
    provider: 'mock',
    instructions: `完成 ${id} 的模拟工作并汇报`,
    artifacts: [],
    ...extra,
  };
}

function scriptDefinition(id, command, extra = {}) {
  return {
    id,
    title: `脚本 ${id}`,
    type: 'script',
    role: 'custom',
    command,
    instructions: `运行 ${id}`,
    artifacts: [],
    ...extra,
  };
}

function oneScriptWorkflow(workspace, command, extra = {}) {
  return {
    title: '脚本工作流',
    goal: '验证脚本节点',
    workspace,
    policy: { maxParallel: 1, maxAttempts: 1, allowScripts: true },
    nodes: [scriptDefinition('script', command, extra.node)],
    edges: [],
    ...extra.workflow,
  };
}

test('standard template stops at the human gate and succeeds only after explicit approval', async () => {
  await withSandbox({ settings: { mockDelayMs: 10, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const goal = '交付一个可由人工验收的 loopautogo 测试目标';
    const plan = await engine.generatePlan({
      goal,
      workspace,
      provider: 'mock',
      template: 'standard',
    });
    const started = await engine.startRun(plan.id);
    assert.equal(started.status, 'running');

    const waiting = await waitForRun(engine, started.id, (run) => run.status === 'waiting_approval', {
      label: 'standard workflow reaches the human gate',
    });
    assert.equal(waiting.status, 'waiting_approval');
    assert.equal(waiting.finalReport, undefined);
    assert.equal(waiting.endedAt, undefined);
    for (const id of ['architect', 'builder', 'tester', 'reviewer', 'reporter']) {
      assert.equal(waiting.nodes[id].status, 'succeeded', `${id} must finish before the gate`);
      assert.equal(waiting.nodes[id].attempt, 1);
    }
    assert.equal(waiting.nodes.approval.status, 'waiting_approval');
    assert.equal(waiting.nodes.approval.gate.status, 'pending');
    assert.equal(waiting.nodes.approval.attempt, 1);

    // There is no timer or automatic approval path: the gate remains pending.
    await sleep(70);
    const stillWaiting = await engine.getRun(started.id);
    assert.equal(stillWaiting.status, 'waiting_approval');
    assert.notEqual(stillWaiting.status, 'succeeded');
    assert.equal(stillWaiting.nodes.approval.gate.status, 'pending');

    await assertError(() => engine.control(started.id, 'approve'), 'INVALID_OPERATION');
    const afterInvalidControl = await engine.getRun(started.id);
    assert.equal(afterInvalidControl.status, 'waiting_approval');
    assert.equal(afterInvalidControl.nodes.approval.gate.status, 'pending');

    const approved = await engine.approveGate(started.id, 'approval', 'LGTM 验收通过');
    assert.equal(approved.nodes.approval.gate.status, 'approved');
    assert.equal(approved.nodes.approval.gate.decidedBy, 'user');
    assert.equal(approved.nodes.approval.gate.comment, 'LGTM 验收通过');

    const done = await waitForRun(engine, started.id, (run) => run.status === 'succeeded', {
      label: 'approved workflow succeeds',
    });
    for (const node of Object.values(done.nodes)) assert.equal(node.status, 'succeeded');
    assert.ok(done.endedAt >= done.startedAt);
    assert.ok(done.finalReport, 'finalReport must exist after success');
    assert.equal(done.finalReport.kind, 'report');
    assert.equal(done.finalReport.runId, done.id);
    assert.ok(done.artifacts.every((artifact) => artifact.active !== false), 'all final artifacts stay active');
    for (const id of ['architect', 'builder', 'tester', 'reviewer', 'reporter']) {
      const active = done.artifacts.filter((artifact) => artifact.nodeId === id && artifact.active !== false);
      assert.ok(active.some((artifact) => artifact.kind === 'contract'), `${id} has an active contract artifact`);
      assert.ok(active.some((artifact) => artifact.kind === 'stdout'), `${id} has an active stdout artifact`);
    }
    assert.equal(
      done.artifacts.filter((artifact) => artifact.id === done.finalReport.id).length,
      1,
      'the final report is listed exactly once',
    );

    const report = await engine.readArtifact(done.id, done.finalReport.id);
    assert.equal(report.textual, true);
    assert.equal(report.active, true);
    assert.match(report.text, /^# .*交付报告/);
    assert.ok(report.text.includes(goal), 'final report contains the goal');
    for (const def of done.workflow.nodes) {
      assert.ok(report.text.includes(def.title), `final report contains node title ${def.title}`);
      assert.ok(report.text.includes(`| ${def.title} |`), `final report has a table row for ${def.title}`);
    }
    assert.ok(report.text.includes('LGTM 验收通过'), 'final report contains the approval comment');
    assert.ok(report.text.includes('reporter/attempt-1/05-delivery.md'), 'final report links active artifacts');

    const delivery = done.artifacts.find((artifact) => (
      artifact.nodeId === 'reporter' && artifact.kind === 'contract' && artifact.active !== false
    ));
    const deliveryText = await engine.readArtifact(done.id, delivery.id);
    assert.ok(deliveryText.text.includes(goal));
    assert.match(deliveryText.text, /模拟执行/);
  });
});

async function runCapScenario({ globalMax, planMax, mockDelayMs = 140 }) {
  await withSandbox({ settings: { mockDelayMs, maxParallel: globalMax } }, async ({ engine, workspace }) => {
    const cap = Math.min(globalMax, planMax);
    const workflow = {
      title: `并发上限 ${globalMax}/${planMax}`,
      goal: '验证调度器不会超过全局与计划中较小的并发上限',
      workspace,
      policy: { maxParallel: planMax, maxAttempts: 1 },
      nodes: [
        agentDefinition('builder', { role: 'builder', title: '先构建' }),
        ...['tester', 'reviewer', 'extra1', 'extra2'].map((id) => agentDefinition(id, {
          role: id === 'tester' ? 'tester' : id === 'reviewer' ? 'reviewer' : 'custom',
          title: `并行 ${id}`,
          dependsOn: ['builder'],
        })),
      ],
      edges: [],
    };
    const plan = await engine.createPlanFromWorkflow(workflow);
    const started = await engine.startRun(plan.id);

    let maxSeen = 0;
    let sawTesterAndReviewer = false;
    const violations = [];
    const finished = await waitForRun(engine, started.id, (run) => {
      const running = Object.entries(run.nodes)
        .filter(([, node]) => node.status === 'running')
        .map(([id]) => id);
      maxSeen = Math.max(maxSeen, running.length);
      if (running.length > cap) violations.push(`observed ${running.length} running (${running.join(', ')}), cap=${cap}`);
      if (running.includes('tester') && running.includes('reviewer')) sawTesterAndReviewer = true;
      for (const id of running) {
        if (id !== 'builder' && run.nodes.builder.status !== 'succeeded') {
          violations.push(`${id} was running while builder was ${run.nodes.builder.status}`);
        }
      }
      return run.status === 'succeeded' || run.status === 'failed' ? run : null;
    }, {
      timeout: 8000,
      interval: 12,
      label: `concurrency scenario global=${globalMax} plan=${planMax}`,
    });

    assert.equal(finished.status, 'succeeded', describeRun(finished));
    assert.deepEqual(violations, [], `concurrency invariant violations: ${violations.join('; ')}`);
    assert.equal(maxSeen, cap, `expected peak running to equal min(global=${globalMax}, plan=${planMax})=${cap}`);
    assert.ok(sawTesterAndReviewer, 'tester and reviewer must be observed running at the same time');
    assert.ok(sawTesterAndReviewer, 'the standard parallel roles must overlap');
    assert.ok(finished.nodes.builder.endedAt <= finished.nodes.tester.startedAt, 'builder ends before tester starts');
    assert.ok(finished.nodes.builder.endedAt <= finished.nodes.reviewer.startedAt, 'builder ends before reviewer starts');
    for (const id of ['tester', 'reviewer', 'extra1', 'extra2']) {
      assert.ok(finished.nodes.builder.endedAt <= finished.nodes[id].startedAt, `builder ends before ${id} starts`);
    }
  });
}

test('standard template runs tester and reviewer concurrently after builder succeeds', async () => {
  await withSandbox({ settings: { mockDelayMs: 120, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const plan = await engine.generatePlan({
      goal: '验证并行测试和评审',
      workspace,
      provider: 'mock',
      template: 'standard',
    });
    const started = await engine.startRun(plan.id);
    let sawBoth = false;
    let observedRunning = 0;
    const finished = await waitForRun(engine, started.id, (run) => {
      const testerRunning = run.nodes.tester.status === 'running';
      const reviewerRunning = run.nodes.reviewer.status === 'running';
      if (testerRunning && reviewerRunning) sawBoth = true;
      if (testerRunning || reviewerRunning) {
        assert.equal(run.nodes.builder.status, 'succeeded', 'fork nodes must not run before builder completes');
      }
      observedRunning = Math.max(
        observedRunning,
        Object.values(run.nodes).filter((node) => node.status === 'running').length,
      );
      return run.status === 'waiting_approval' ? run : null;
    }, { timeout: 7000, interval: 10, label: 'standard parallel test/review reach gate' });

    assert.ok(sawBoth, `tester and reviewer were never running simultaneously; ${describeRun(finished)}`);
    assert.ok(observedRunning <= 2, `running nodes exceeded global/plan cap: ${observedRunning}`);
    assert.ok(finished.nodes.builder.endedAt <= finished.nodes.tester.startedAt);
    assert.ok(finished.nodes.builder.endedAt <= finished.nodes.reviewer.startedAt);
  });
});

test('scheduler enforces min(global, plan) = 2 for global=2/plan=3', async () => {
  await runCapScenario({ globalMax: 2, planMax: 3 });
});

test('scheduler enforces min(global, plan) = 2 for global=3/plan=2', async () => {
  await runCapScenario({ globalMax: 3, planMax: 2 });
});

test('scheduler enforces min(global, plan) = 3 when both allow three', async () => {
  await runCapScenario({ globalMax: 3, planMax: 3 });
});

test('rejecting a gate resets builder and downstream nodes, reruns them, and archives old artifacts', async () => {
  await withSandbox({ settings: { mockDelayMs: 15 } }, async ({ engine, workspace }) => {
    const plan = await engine.generatePlan({ goal: '实现后按人工反馈返工', workspace, provider: 'mock' });
    const started = await engine.startRun(plan.id);
    const first = await waitForRun(engine, started.id, (run) => run.status === 'waiting_approval');

    await assertError(
      () => engine.rejectGate(started.id, 'approval', { comment: '   ' }),
      'REWORK_COMMENT_REQUIRED',
    );
    await assertError(
      () => engine.rejectGate(started.id, 'architect', { comment: '不是关口' }),
      'NOT_A_GATE',
    );
    await assertError(
      () => engine.rejectGate(started.id, 'missing-node', { comment: '不存在' }),
      'NOT_A_GATE',
    );
    await assertError(
      () => engine.rejectGate(started.id, 'approval', { comment: '退回自身', targetNodeId: 'approval' }),
      'INVALID_REWORK_TARGET',
    );
    await assertError(
      () => engine.rejectGate(started.id, 'approval', { comment: '未知目标', targetNodeId: 'ghost' }),
      'INVALID_REWORK_TARGET',
    );

    const untouched = await engine.getRun(started.id);
    assert.equal(untouched.status, 'waiting_approval');
    assert.equal(untouched.nodes.approval.gate.status, 'pending');
    assert.deepEqual(untouched.gateHistory, []);
    assert.deepEqual(untouched.reworkFeedback, {});
    assert.equal(untouched.nodes.builder.attempt, first.nodes.builder.attempt);

    const comment = '请补充错误处理路径并添加回归测试';
    // targetNodeId is omitted deliberately: the gate's rejectTo=builder must be used.
    const rejected = await engine.rejectGate(started.id, 'approval', { comment });
    assert.equal(rejected.status, 'running');
    assert.equal(rejected.nodes.architect.status, 'succeeded');
    for (const id of ['builder', 'tester', 'reviewer', 'reporter', 'approval']) {
      assert.equal(rejected.nodes[id].status, 'pending', `reject snapshot resets ${id}`);
    }
    assert.equal(rejected.nodes.builder.attempt, 1, 'the next dispatch increments builder attempt');
    assert.equal(rejected.reworkFeedback.builder.length, 1);
    assert.equal(rejected.reworkFeedback.builder[0].comment, comment);
    assert.equal(rejected.reworkFeedback.builder[0].from, 'approval');
    assert.equal(rejected.reworkFeedback.builder[0].round, 1);
    assert.equal(rejected.gateHistory.length, 1);
    assert.equal(rejected.gateHistory[0].decision, 'rejected');
    assert.equal(rejected.gateHistory[0].targetNodeId, 'builder');

    const second = await waitForRun(engine, started.id, (run) => (
      run.status === 'waiting_approval'
      && run.nodes.builder.attempt > 1
      && run.nodes.approval.attempt > 1
    ), { label: 'reworked run returns to the human gate' });

    assert.equal(second.nodes.architect.status, 'succeeded');
    assert.equal(second.nodes.architect.attempt, 1, 'architect must not be rerun by a builder rework');
    for (const id of ['builder', 'tester', 'reviewer', 'reporter']) {
      assert.equal(second.nodes[id].status, 'succeeded');
      assert.equal(second.nodes[id].attempt, 2, `${id} reruns as attempt 2`);
      assert.equal(second.nodes[id].history.length, 2);
    }
    assert.equal(second.nodes.builder.history[0].status, 'succeeded');
    assert.equal(second.nodes.builder.history[1].status, 'succeeded');
    assert.equal(second.nodes.approval.status, 'waiting_approval');
    assert.equal(second.nodes.approval.attempt, 2);
    assert.equal(second.nodes.approval.gate.status, 'pending');
    assert.equal(second.reworkFeedback.builder.length, 1);
    assert.equal(second.finalReport, undefined);

    for (const artifact of second.artifacts) {
      if (artifact.nodeId === 'architect') {
        assert.notEqual(artifact.active, false, 'architect artifacts stay active');
      } else if (artifact.attempt === 1) {
        assert.equal(artifact.active, false, `attempt-1 artifact ${artifact.id} must be archived`);
      } else {
        assert.notEqual(artifact.active, false, `attempt-2 artifact ${artifact.id} must be active`);
      }
    }
    for (const id of ['builder', 'tester', 'reviewer', 'reporter']) {
      assert.ok(second.artifacts.some((artifact) => artifact.nodeId === id && artifact.attempt === 2 && artifact.active !== false));
    }

    const approved = await engine.approveGate(started.id, 'approval', '第二次通过');
    assert.equal(approved.nodes.approval.gate.status, 'approved');
    const done = await waitForRun(engine, started.id, (run) => run.status === 'succeeded', {
      label: 'second approval succeeds',
    });
    assert.equal(done.gateHistory.length, 2);
    assert.equal(done.gateHistory[0].decision, 'rejected');
    assert.equal(done.gateHistory[0].targetNodeId, 'builder');
    assert.equal(done.gateHistory[0].comment, comment);
    assert.equal(done.gateHistory[1].decision, 'approved');
    assert.equal(done.gateHistory[1].comment, '第二次通过');

    const report = await engine.readArtifact(done.id, done.finalReport.id);
    assert.match(report.text, /第 2 次尝试/, 'final report must contain the new attempt outputs');
    assert.ok(report.text.includes('已收到人工返工要求'), 'final report reflects rework-aware builder output');
    assert.ok(report.text.includes(comment), 'final report records the rework request');
    assert.ok(report.text.includes('第二次通过'), 'final report records the second approval');
    assert.ok(report.text.includes('builder/attempt-2/02-implementation.md'), 'new builder artifact is linked');
    assert.doesNotMatch(report.text, /builder\/attempt-1\//, 'archived builder artifacts are not linked');
    assert.ok(done.artifacts.filter((artifact) => artifact.active !== false).every((artifact) => (
      artifact.nodeId === 'architect' || artifact.attempt === 2 || artifact.kind === 'report'
    )));
  });
});

test('failed provider executions auto-retry to maxAttempts and manual run retry increases attempts', async () => {
  await withSandbox({ settings: { mockDelayMs: 5, maxAttempts: 2 } }, async ({ engine, workspace, root }) => {
    const missing = path.join(root, 'definitely-missing-codex-cli.exe');
    await engine.saveSettings({ providers: { codex: { executable: missing } } });
    const plan = await engine.createPlanFromWorkflow({
      title: '失败与重试',
      goal: '验证执行器失败信息与尝试次数',
      workspace,
      policy: { maxParallel: 1, maxAttempts: 2 },
      nodes: [agentDefinition('builder', {
        role: 'builder',
        provider: 'codex',
        maxAttempts: 2,
        instructions: '执行必然失败的 provider 调用',
      })],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const failed = await waitForRun(engine, started.id, (run) => run.status === 'failed', {
      label: 'node exhausts automatic attempts and run fails',
    });
    const node = failed.nodes.builder;
    assert.equal(node.status, 'failed');
    assert.equal(node.attempt, 2);
    assert.equal(node.history.length, 2);
    assert.deepEqual(node.history.map((entry) => entry.attempt), [1, 2]);
    assert.equal(node.history[0].status, 'retrying');
    assert.equal(node.history[1].status, 'failed');
    assert.ok(node.history[1].error, 'terminal history keeps the error');
    assert.ok(node.error.includes('找不到配置的可执行文件'), `unexpected error: ${node.error}`);
    assert.ok(node.error.includes(missing), 'error identifies the configured executable');
    assert.equal(failed.events.filter((event) => event.type === 'node/started' && event.nodeId === 'builder').length, 2);
    assert.equal(failed.events.filter((event) => event.type === 'node/retry').length, 1);
    assert.equal(failed.events.filter((event) => event.type === 'node/failed').length, 1);
    assert.ok(failed.endedAt);
    assert.equal(failed.finalReport, undefined);

    const retried = await engine.control(failed.id, 'retry');
    assert.equal(retried.status, 'running');
    const failedAgain = await waitForRun(engine, failed.id, (run) => (
      run.status === 'failed' && run.nodes.builder.attempt === 3
    ), { label: 'manual run retry executes another attempt' });
    const retryNode = failedAgain.nodes.builder;
    assert.equal(retryNode.status, 'failed');
    assert.equal(retryNode.attempt, 3);
    assert.equal(retryNode.history.length, 3);
    assert.deepEqual(retryNode.history.map((entry) => entry.attempt), [1, 2, 3]);
    assert.equal(retryNode.history[1].status, 'failed');
    assert.equal(retryNode.history[2].status, 'failed');
    assert.ok(retryNode.error.includes('找不到配置的可执行文件'));
  });
});

test('a disabled explicit provider fails with an explanatory error', async () => {
  await withSandbox({ settings: { mockDelayMs: 5 } }, async ({ engine, workspace }) => {
    await engine.saveSettings({ providers: { codex: { enabled: false } } });
    const plan = await engine.createPlanFromWorkflow({
      title: '禁用的执行器',
      goal: '验证禁用 provider 的错误',
      workspace,
      policy: { maxParallel: 1, maxAttempts: 1 },
      nodes: [agentDefinition('builder', {
        provider: 'codex',
        maxAttempts: 1,
        instructions: '调用已禁用的 Codex',
      })],
      edges: [],
    });
    const started = await engine.startRun(plan.id);
    const failed = await waitForRun(engine, started.id, (run) => run.status === 'failed');
    assert.equal(failed.nodes.builder.attempt, 1);
    assert.match(failed.nodes.builder.error, /禁用/);
    assert.equal(failed.nodes.builder.history.length, 1);
    await assertError(
      () => engine.createPlanFromWorkflow({
        title: '未知执行器',
        goal: '验证未知 provider 被拒绝',
        workspace,
        nodes: [agentDefinition('builder', { provider: 'not-a-provider' })],
        edges: [],
      }),
      'INVALID_WORKFLOW',
    );
  });
});

test('a cancelled run can be retried and the interrupted node runs again', async () => {
  await withSandbox({ settings: { mockDelayMs: 220 } }, async ({ engine, workspace }) => {
    const plan = await engine.generatePlan({
      goal: '取消后可重试',
      workspace,
      provider: 'mock',
      template: 'quick',
      includeApproval: false,
    });
    const started = await engine.startRun(plan.id);
    await waitForRun(engine, started.id, (run) => run.nodes.builder.status === 'running', {
      label: 'builder running before cancellation',
    });
    const cancelled = await engine.control(started.id, 'cancel');
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.nodes.builder.status, 'cancelled');
    assert.equal(cancelled.nodes.builder.attempt, 1);
    assert.equal(cancelled.nodes.builder.history.at(-1).status, 'cancelled');
    assert.equal(cancelled.nodes.reporter.status, 'cancelled');

    const retried = await engine.control(started.id, 'retry');
    assert.equal(retried.status, 'running');
    assert.equal(retried.nodes.builder.status, 'pending');
    await waitForRun(engine, started.id, (run) => (
      run.nodes.builder.status === 'running' && run.nodes.builder.attempt === 2
    ), { label: 'retried run executes a second builder attempt' });
    const done = await waitForRun(engine, started.id, (run) => run.status === 'succeeded', {
      label: 'retried run reaches success',
      timeout: 8000,
    });
    assert.equal(done.nodes.builder.status, 'succeeded');
    assert.equal(done.nodes.builder.attempt, 2);
    assert.equal(done.nodes.builder.history.length, 2);
    assert.equal(done.nodes.builder.history[0].status, 'cancelled');
    assert.equal(done.nodes.builder.history[1].status, 'succeeded');
    assert.equal(done.nodes.reporter.attempt, 1, 'reporter was still pending before cancel, so its first run is attempt 1');
    assert.ok(done.finalReport);
  });
});

test('pause lets in-flight nodes finish without scheduling more, resume reaches gate, and active runs cannot be deleted', async () => {
  await withSandbox({ settings: { mockDelayMs: 180 } }, async ({ engine, workspace, dataDir }) => {
    const plan = await engine.generatePlan({ goal: '暂停恢复取消删除', workspace, provider: 'mock' });
    const started = await engine.startRun(plan.id);
    await waitForRun(engine, started.id, (run) => run.nodes.architect.status === 'running', {
      label: 'architect in flight before pause',
    });

    const paused = await engine.control(started.id, 'pause');
    assert.equal(paused.status, 'paused');
    const drained = await waitForRun(engine, started.id, (run) => run.nodes.architect.status === 'succeeded', {
      label: 'in-flight architect drains while paused',
    });
    assert.equal(drained.status, 'paused');
    assert.equal(drained.nodes.builder.status, 'pending');
    assert.equal(drained.nodes.builder.attempt, 0);
    await sleep(220);
    const stillPaused = await engine.getRun(started.id);
    assert.equal(stillPaused.status, 'paused');
    assert.equal(stillPaused.nodes.builder.status, 'pending', 'paused run must not start builder');
    assert.equal(stillPaused.nodes.builder.attempt, 0);
    assert.ok(stillPaused.events.some((event) => event.type === 'run/paused'));

    const resumed = await engine.control(started.id, 'resume');
    assert.equal(resumed.status, 'running');
    const waiting = await waitForRun(engine, started.id, (run) => run.status === 'waiting_approval', {
      timeout: 8000,
      label: 'resumed run reaches human gate',
    });
    assert.ok(waiting.events.some((event) => event.type === 'run/resumed'));
    assert.equal(waiting.nodes.architect.attempt, 1);
    assert.equal(waiting.nodes.builder.attempt, 1);

    await assertError(() => engine.deleteRun(started.id), 'RUN_ACTIVE', { status: 409 });
    const artifactRoot = path.join(dataDir, 'artifacts', started.id);
    await fs.access(artifactRoot);

    const cancelled = await engine.control(started.id, 'cancel');
    assert.equal(cancelled.status, 'cancelled');
    const terminal = new Set(['succeeded', 'failed', 'cancelled']);
    for (const [id, node] of Object.entries(cancelled.nodes)) {
      assert.ok(terminal.has(node.status), `${id} must be terminal after cancel, got ${node.status}`);
    }
    assert.equal(cancelled.nodes.approval.status, 'cancelled');
    assert.equal(cancelled.nodes.reporter.status, 'succeeded');

    await assertError(() => engine.approveGate(started.id, 'approval', '太晚了'), 'RUN_ENDED', { status: 409 });
    await assertError(
      () => engine.rejectGate(started.id, 'approval', { comment: '取消后不能退回' }),
      'RUN_ENDED',
      { status: 409 },
    );

    const deleted = await engine.deleteRun(started.id);
    assert.equal(deleted.id, started.id);
    await assertError(() => engine.getRun(started.id), 'RUN_NOT_FOUND', { status: 404 });
    await assert.rejects(fs.access(artifactRoot), (error) => error.code === 'ENOENT');
    await assert.rejects(
      fs.access(path.join(dataDir, 'runs', `${started.id}.json`)),
      (error) => error.code === 'ENOENT',
    );
  });
});

test('an inline quoted node -e script produces stdout and a stdout artifact', async () => {
  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace }) => {
    const command = 'node -e "console.log(\'script-ok\')"';
    const plan = await engine.createPlanFromWorkflow(oneScriptWorkflow(workspace, command));
    const started = await engine.startRun(plan.id);
    const finished = await waitForRun(engine, started.id, (run) => (
      run.status === 'succeeded' || run.status === 'failed' ? run : null
    ), { label: 'inline script workflow finishes', timeout: 5000 });

    assert.equal(finished.status, 'succeeded', describeRun(finished));
    const output = finished.nodes.script.output ?? '';
    assert.ok(
      output.includes('script-ok'),
      `inline node -e stdout was lost; node.output=${JSON.stringify(output)} stderr=${JSON.stringify(finished.nodes.script.stderr)}`,
    );
    const stdoutArtifact = finished.artifacts.find((artifact) => artifact.nodeId === 'script' && artifact.kind === 'stdout');
    assert.ok(stdoutArtifact, 'script node always records stdout artifact');
    const text = await engine.readArtifact(finished.id, stdoutArtifact.id);
    assert.ok(text.text.includes('script-ok'), 'stdout artifact contains script output');
    assert.ok(finished.finalReport, 'gate-less automatic workflow generates a final report');
  });
});

test('a gate-less script workflow using a helper file succeeds and collects stdout', async () => {
  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace }) => {
    await fs.writeFile(path.join(workspace, 'print.cjs'), "process.stdout.write('script-helper-ok');\n", 'utf8');
    const plan = await engine.createPlanFromWorkflow(oneScriptWorkflow(workspace, 'node print.cjs'));
    assert.equal(plan.policy.allowScripts, true);
    assert.equal(plan.nodes.length, 1);
    assert.equal(plan.nodes[0].type, 'script');
    const started = await engine.startRun(plan.id);
    const done = await waitForRun(engine, started.id, (run) => run.status === 'succeeded', {
      label: 'single script node auto workflow succeeds',
      timeout: 6000,
    });
    assert.equal(done.nodes.script.status, 'succeeded');
    assert.equal(done.nodes.script.output, 'script-helper-ok');
    assert.equal(done.nodes.script.provider, 'script');
    const stdout = done.artifacts.find((artifact) => artifact.kind === 'stdout');
    assert.ok(stdout && stdout.active !== false);
    const artifact = await engine.readArtifact(done.id, stdout.id);
    assert.ok(artifact.text.includes('script-helper-ok'));
    assert.ok(done.finalReport);
    const report = await engine.readArtifact(done.id, done.finalReport.id);
    assert.ok(report.text.includes('script-helper-ok'));
  });
});

test('cancelling a hanging script terminates the owned process tree within three seconds', async () => {
  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace }) => {
    // The 6s safety exit only prevents a permanently leaked child when this
    // assertion fails; cancellation is still required to complete under 3s.
    await fs.writeFile(
      path.join(workspace, 'hang.cjs'),
      'setInterval(() => {}, 1000);\nsetTimeout(() => process.exit(97), 6000);\n',
      'utf8',
    );
    const plan = await engine.createPlanFromWorkflow(oneScriptWorkflow(workspace, 'node hang.cjs'));
    const started = await engine.startRun(plan.id);
    await waitForRun(engine, started.id, (run) => run.nodes.script.status === 'running', {
      label: 'hanging script node is running',
    });
    await sleep(80);
    assert.equal((await engine.getRun(started.id)).nodes.script.status, 'running', 'script must really be hanging');

    const beginning = Date.now();
    await engine.control(started.id, 'cancel');
    let cancellationError = null;
    try {
      await waitFor(() => engine.controllers.size === 0, {
        timeout: 3000,
        interval: 20,
        label: 'hanging script process closes after cancel',
        details: async () => `controllers=${engine.controllers.size}; ${describeRun(await engine.getRun(started.id))}`,
      });
    } catch (error) {
      cancellationError = error;
      // Let the test process's own safety exit close the leaked child before
      // cleanup, so the failure is reported without leaving an orphan behind.
      await waitFor(() => engine.controllers.size === 0, {
        timeout: 4500,
        interval: 50,
        label: 'safety exit cleanup for hanging script',
      }).catch(() => {});
    }
    if (cancellationError) throw cancellationError;
    const elapsed = Date.now() - beginning;
    assert.ok(elapsed < 3000, `cancel + process-tree close took ${elapsed}ms`);
    const cancelled = await engine.getRun(started.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.nodes.script.status, 'cancelled');
    assert.ok(cancelled.nodes.script.endedAt);
  });
});

test('dispose recovers interrupted nodes and pauses the run; waiting_approval survives restarts', async () => {
  await withSandbox({ settings: { mockDelayMs: 300 } }, async (sandbox) => {
    const { workspace } = sandbox;
    const engine = sandbox.engine;
    const plan = await engine.generatePlan({ goal: '验证重启恢复与人工关口持久化', workspace, provider: 'mock' });
    const started = await engine.startRun(plan.id);
    await waitForRun(engine, started.id, (run) => run.nodes.builder?.status === 'running', {
      timeout: 5000,
      label: 'builder running before simulated host unload',
    });

    await engine.dispose();
    const unloaded = await engine.getRun(started.id);
    assert.equal(unloaded.status, 'paused');
    assert.equal(unloaded.nodes.architect.status, 'succeeded');
    assert.equal(unloaded.nodes.builder.status, 'pending');
    assert.equal(unloaded.nodes.builder.interrupted, true);
    assert.equal(unloaded.nodes.builder.history.at(-1).status, 'interrupted');
    assert.ok(unloaded.events.some((event) => event.type === 'run/recovered'));
    const recoveredEventCount = unloaded.events.filter((event) => event.type === 'run/recovered').length;

    const second = await sandbox.newEngine();
    const loaded = await second.getRun(started.id);
    assert.equal(loaded.status, 'paused');
    for (const id of ['builder', 'tester', 'reviewer', 'reporter', 'approval']) {
      assert.notEqual(loaded.nodes[id].status, 'running');
    }
    assert.equal(loaded.nodes.builder.status, 'pending');
    assert.equal(loaded.nodes.builder.interrupted, true);
    assert.equal(loaded.nodes.builder.history.at(-1).status, 'interrupted');
    assert.equal(loaded.nodes.architect.status, 'succeeded');
    assert.equal(
      loaded.events.filter((event) => event.type === 'run/recovered').length,
      recoveredEventCount,
      'loading an already recovered run must not duplicate recovery events',
    );

    const resumed = await second.control(started.id, 'resume');
    assert.equal(resumed.status, 'running');
    const waiting = await waitForRun(second, started.id, (run) => run.status === 'waiting_approval', {
      timeout: 9000,
      label: 'recovered run reaches waiting_approval after resume',
    });
    assert.equal(waiting.nodes.builder.status, 'succeeded');
    assert.equal(waiting.nodes.builder.attempt, 2, 'interrupted attempt 1 is followed by a new attempt');
    assert.equal(waiting.nodes.builder.history.length, 2);
    assert.equal(waiting.nodes.approval.status, 'waiting_approval');
    assert.equal(waiting.nodes.approval.gate.status, 'pending');

    await second.dispose();
    const third = await sandbox.newEngine();
    const stillAtGate = await third.getRun(started.id);
    assert.equal(stillAtGate.status, 'waiting_approval', 'waiting_approval must survive a restart');
    assert.equal(stillAtGate.nodes.approval.status, 'waiting_approval');
    assert.equal(stillAtGate.nodes.approval.gate.status, 'pending');
    assert.equal(stillAtGate.nodes.approval.gate.decidedAt, undefined);
    assert.equal(stillAtGate.finalReport, undefined);

    await third.approveGate(started.id, 'approval', '重启后仍可审批');
    const done = await waitForRun(third, started.id, (run) => run.status === 'succeeded', {
      label: 'gate approval succeeds after second restart',
    });
    assert.ok(done.finalReport);
    const report = await third.readArtifact(done.id, done.finalReport.id);
    assert.ok(report.text.includes('重启后仍可审批'));
  });
});

test('readArtifact reports unknown, missing, and oversized files without reading outside paths', async () => {
  await withSandbox({ settings: { mockDelayMs: 5 } }, async ({ engine, workspace, dataDir }) => {
    const goal = '验证产物读取边界';
    const plan = await engine.generatePlan({
      goal,
      workspace,
      provider: 'mock',
      template: 'quick',
      includeApproval: false,
    });
    const started = await engine.startRun(plan.id);
    const done = await waitForRun(engine, started.id, (run) => run.status === 'succeeded', {
      label: 'artifact fixture run succeeds',
    });

    await assertError(() => engine.readArtifact(done.id, 'artifact-that-does-not-exist'), 'ARTIFACT_NOT_FOUND', {
      status: 404,
    });
    const report = await engine.readArtifact(done.id, done.finalReport.id);
    assert.ok(report.text.includes(goal));

    const contract = done.artifacts.find((artifact) => artifact.kind === 'contract' && artifact.active !== false);
    assert.ok(contract);
    const contractFile = path.join(dataDir, 'artifacts', done.id, contract.relativePath);
    assert.ok((await engine.readArtifact(done.id, contract.id)).text.length > 0);
    await fs.rm(contractFile);
    await assertError(() => engine.readArtifact(done.id, contract.id), 'ARTIFACT_MISSING', { status: 404 });

    const reportFile = path.join(dataDir, 'artifacts', done.id, done.finalReport.relativePath);
    const oversizedBytes = 4 * 1024 * 1024 + 1;
    await fs.writeFile(reportFile, Buffer.alloc(oversizedBytes, 0x61));
    const tooLarge = await assertError(
      () => engine.readArtifact(done.id, done.finalReport.id),
      'ARTIFACT_TOO_LARGE',
      { status: 413 },
    );
    assert.equal(tooLarge.details.size, oversizedBytes);

    const artifactRoot = path.join(dataDir, 'artifacts', 'run-safejoin');
    assert.equal(safeJoin(artifactRoot, 'nested/report.md'), path.join(artifactRoot, 'nested', 'report.md'));
    const escaping = [
      `..${path.sep}outside.txt`,
      `nested${path.sep}..${path.sep}..${path.sep}outside.txt`,
      path.resolve(artifactRoot, '..', 'outside-absolute.txt'),
    ];
    for (const candidate of escaping) {
      assert.throws(
        () => safeJoin(artifactRoot, candidate),
        (error) => error.code === 'PATH_ESCAPE',
        `safeJoin must reject ${candidate}`,
      );
    }
  });
});

test('artifact collection rejects symlinks that escape the attempt directory', async (t) => {
  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace, dataDir, root }) => {
    const outside = path.join(root, 'outside-secret.txt');
    await fs.writeFile(outside, 'OUTSIDE_SECRET_MUST_NOT_BE_COLLECTED', 'utf8');
    const helper = [
      "const fs = require('node:fs');",
      "const path = require('node:path');",
      'const dir = process.env.LOOPAUTOGO_ARTIFACT_DIR;',
      'try {',
      `  fs.symlinkSync(${JSON.stringify(outside)}, path.join(dir, 'report.md'), 'file');`,
      '} catch (error) {',
      "  fs.writeFileSync(path.join(dir, 'symlink-status.txt'), String(error && error.code || error));",
      '}',
    ].join('\n');
    await fs.writeFile(path.join(workspace, 'make-link.cjs'), helper, 'utf8');
    const workflow = oneScriptWorkflow(workspace, 'node make-link.cjs', {
      node: {
        artifacts: [{
          id: 'report',
          name: '实现报告',
          path: 'report.md',
          mediaType: 'text/markdown',
          required: true,
        }],
      },
    });
    const plan = await engine.createPlanFromWorkflow(workflow);
    const started = await engine.startRun(plan.id);
    const failed = await waitForRun(engine, started.id, (run) => run.status === 'failed', {
      label: 'symlink-escape workflow fails',
      timeout: 6000,
    });
    const linkPath = path.join(dataDir, 'artifacts', failed.id, 'script', 'attempt-1', 'report.md');
    let stat;
    try {
      stat = await fs.lstat(linkPath);
    } catch {
      stat = null;
    }
    if (!stat?.isSymbolicLink()) {
      t.diagnostic(`symlink creation was unavailable in this environment; node.error=${failed.nodes.script.error}`);
      // Even without symlink privileges the required artifact must not be fabricated.
      assert.match(failed.nodes.script.error, /缺少必需产物/);
      return;
    }

    t.diagnostic('symlink was created; verifying the escape is rejected before any artifact is recorded');
    assert.match(failed.nodes.script.error, /逃出产物目录/);
    assert.equal(failed.artifacts.filter((artifact) => artifact.nodeId === 'script' && artifact.kind === 'contract').length, 0);
    await assertError(
      () => engine.readArtifact(failed.id, 'art_script_1_report'),
      'ARTIFACT_NOT_FOUND',
      { status: 404 },
    );
  });
});

test('run state clips oversized script stdout and redacts obvious credentials from output artifacts', async () => {
  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace }) => {
    const secret = 'sk-testsecret1234567890abcdef';
    const output = `${secret}\n${'A'.repeat(33000)}\n`;
    await fs.writeFile(
      path.join(workspace, 'large-output.cjs'),
      `process.stdout.write(${JSON.stringify(output)});\n`,
      'utf8',
    );
    const plan = await engine.createPlanFromWorkflow(oneScriptWorkflow(workspace, 'node large-output.cjs'));
    const started = await engine.startRun(plan.id);
    const done = await waitForRun(engine, started.id, (run) => run.status === 'succeeded', {
      label: 'large-output script finishes',
      timeout: 6000,
    });
    const persistedOutput = done.nodes.script.output ?? '';

    assert.ok(persistedOutput.startsWith('[REDACTED_KEY]'));
    assert.ok(!persistedOutput.includes(secret), 'raw credential must not be persisted in run state');
    assert.ok(persistedOutput.includes('[REDACTED_KEY]'));
    assert.ok(persistedOutput.includes('已截断'), 'oversized node output must carry a truncation marker');
    assert.ok(persistedOutput.length < 32200, `node output should be clipped near 32 KiB, got ${persistedOutput.length}`);
    assert.ok(!JSON.stringify(done).includes(secret), 'serialized run must not contain the credential');

    const stdout = done.artifacts.find((artifact) => artifact.nodeId === 'script' && artifact.kind === 'stdout');
    assert.ok(stdout);
    const artifact = await engine.readArtifact(done.id, stdout.id);
    assert.ok(!artifact.text.includes(secret), 'stdout artifact must redact the credential');
    assert.ok(artifact.text.includes('[REDACTED_KEY]'));
    assert.ok(artifact.text.includes('A'.repeat(33000)), 'stdout artifact retains the un-clipped execution log');
  });
});

test('settings round-trip through a new engine and invalid updates are rejected without changing state', async () => {
  await withSandbox({ settings: { mockDelayMs: 5 } }, async ({ engine, newEngine, workspace }) => {
    const codexPath = path.join(workspace, 'configured-codex.exe');
    const desired = {
      defaultProvider: 'mock',
      maxParallel: 3,
      nodeTimeoutSec: 120,
      maxAttempts: 4,
      mockDelayMs: 42,
      autoStartPlans: false,
      allowScriptNodes: true,
      autoResumeInterrupted: true,
      defaultWorkspace: workspace,
      providers: {
        codex: { enabled: false, executable: codexPath, model: 'test-model', permission: 'read-only' },
        'claude-code': { model: 'claude-test-model' },
      },
    };
    await engine.saveSettings(desired);
    const saved = await engine.getSettings();
    assert.equal(saved.defaultProvider, 'mock');
    assert.equal(saved.maxParallel, 3);
    assert.equal(saved.nodeTimeoutSec, 120);
    assert.equal(saved.maxAttempts, 4);
    assert.equal(saved.mockDelayMs, 42);
    assert.equal(saved.autoStartPlans, false);
    assert.equal(saved.allowScriptNodes, true);
    assert.equal(saved.autoResumeInterrupted, true);
    assert.equal(saved.defaultWorkspace, workspace);
    assert.deepEqual(saved.providers.codex, {
      enabled: false,
      executable: codexPath,
      model: 'test-model',
      permission: 'read-only',
    });
    assert.equal(saved.providers['claude-code'].model, 'claude-test-model');

    const reloaded = await newEngine();
    const persisted = await reloaded.getSettings();
    assert.equal(persisted.defaultProvider, 'mock');
    assert.equal(persisted.maxParallel, 3);
    assert.equal(persisted.nodeTimeoutSec, 120);
    assert.equal(persisted.maxAttempts, 4);
    assert.equal(persisted.mockDelayMs, 42);
    assert.equal(persisted.autoStartPlans, false);
    assert.equal(persisted.allowScriptNodes, true);
    assert.equal(persisted.autoResumeInterrupted, true);
    assert.equal(persisted.defaultWorkspace, workspace);
    assert.deepEqual(persisted.providers.codex, saved.providers.codex);
    assert.equal(persisted.providers['claude-code'].model, 'claude-test-model');

    const invalid = [
      ['maxParallel below range', { maxParallel: 0 }],
      ['maxParallel above range', { maxParallel: 9 }],
      ['maxParallel non-integer', { maxParallel: 2.5 }],
      ['maxAttempts above range', { maxAttempts: 6 }],
      ['relative defaultWorkspace', { defaultWorkspace: 'relative/not/absolute' }],
      ['disabled default provider', {
        defaultProvider: 'codex',
        providers: { codex: { enabled: false } },
      }],
      ['non-boolean allowScriptNodes', { allowScriptNodes: 'yes' }],
      ['unknown permission', { providers: { codex: { permission: 'root-everything' } } }],
    ];
    for (const [label, patch] of invalid) {
      await assertError(() => engine.saveSettings(patch), 'INVALID_SETTINGS', { message: undefined });
      const unchanged = await engine.getSettings();
      assert.equal(unchanged.defaultProvider, 'mock', `settings changed after invalid update: ${label}`);
      assert.equal(unchanged.maxParallel, 3, `maxParallel changed after invalid update: ${label}`);
      assert.equal(unchanged.maxAttempts, 4, `maxAttempts changed after invalid update: ${label}`);
      assert.equal(unchanged.defaultWorkspace, workspace, `defaultWorkspace changed after invalid update: ${label}`);
    }
  });
});

test('startRun snapshots the complete workflow and embeds goal and conversation context in real node prompts', async () => {
  await withSandbox({ settings: { mockDelayMs: 15 } }, async ({ engine, workspace }) => {
    const goal = 'GOAL-SNAPSHOT-7431 交付可核查的真实提示词快照';
    const conversation = '用户补充约束：必须保留 CONTEXT-SNAPSHOT-9284 这条对话原文，不能只依据节点标题执行。';
    const plan = await engine.generatePlan({
      goal,
      conversation,
      workspace,
      provider: 'mock',
      template: 'quick',
      includeApproval: false,
    });
    const started = await engine.startRun(plan.id);

    assert.equal(started.workflow.goal, goal, 'startRun must persist the full workflow snapshot, including goal');
    assert.ok(
      started.workflow.conversationContext.includes('CONTEXT-SNAPSHOT-9284'),
      'startRun must persist conversationContext in the workflow snapshot',
    );

    const done = await waitForRun(engine, started.id, (run) => (
      run.status === 'succeeded' || run.status === 'failed' ? run : null
    ), { label: 'quick run used for prompt snapshot inspection' });
    assert.equal(done.status, 'succeeded', describeRun(done));
    assert.equal(done.workflow.goal, goal);
    assert.ok(done.workflow.conversationContext.includes('CONTEXT-SNAPSHOT-9284'));

    for (const id of ['builder', 'reporter']) {
      const prompt = done.nodes[id]?.prompt ?? '';
      assert.ok(
        prompt.includes(goal),
        `${id} received no overall goal in its actual prompt: ${JSON.stringify(prompt.slice(0, 800))}`,
      );
      assert.ok(
        prompt.includes('CONTEXT-SNAPSHOT-9284'),
        `${id} received no conversationContext in its actual prompt: ${JSON.stringify(prompt.slice(0, 1200))}`,
      );
      assert.match(prompt, /# 总体目标/);
      assert.match(prompt, /对话上下文与约束/);
    }
  });
});

test('pausing while the last automatic node is in flight freezes finalization until resume', async () => {
  await withSandbox({ settings: { mockDelayMs: 220, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const goal = 'PAUSE-LAST-NODE-6172 验证终态冻结';
    const plan = await engine.generatePlan({
      goal,
      workspace,
      provider: 'mock',
      template: 'quick',
      includeApproval: false,
    });
    assert.deepEqual(plan.nodes.map((node) => node.id), ['builder', 'reporter']);
    const started = await engine.startRun(plan.id);
    const inFlight = await waitForRun(engine, started.id, (run) => (
      run.nodes.reporter?.status === 'running' ? run : null
    ), { timeout: 5000, interval: 10, label: 'reporter is running before pause' });
    assert.equal(inFlight.status, 'running');
    assert.equal(inFlight.nodes.builder.status, 'succeeded');

    const paused = await engine.control(started.id, 'pause');
    assert.equal(paused.status, 'paused');

    const reporterDone = await waitForRun(engine, started.id, (run) => (
      run.nodes.reporter.status === 'succeeded' ? run : null
    ), { timeout: 3000, label: 'in-flight reporter finishes while the run remains paused' });
    assert.equal(reporterDone.status, 'paused', 'finishing the last node must not finalize a paused run');
    assert.equal(reporterDone.nodes.reporter.status, 'succeeded');
    assert.equal(reporterDone.finalReport, undefined, 'a paused run must not publish finalReport before resume');

    await sleep(100);
    const settled = await engine.getRun(started.id);
    assert.equal(settled.status, 'paused', describeRun(settled));
    assert.equal(settled.finalReport, undefined);
    assert.equal(settled.endedAt, undefined);
    assert.equal(settled.artifacts.some((artifact) => artifact.kind === 'report'), false);

    const resumed = await engine.control(started.id, 'resume');
    assert.equal(resumed.status, 'running');
    const completed = await waitForRun(engine, started.id, (run) => (
      run.status === 'succeeded' || run.status === 'failed' ? run : null
    ), { timeout: 3000, label: 'resumed quick run finalizes' });
    assert.equal(completed.status, 'succeeded', describeRun(completed));
    assert.ok(completed.finalReport);
    for (const node of Object.values(completed.nodes)) {
      assert.equal(node.status, 'succeeded', describeRun(completed));
    }
    const report = await engine.readArtifact(completed.id, completed.finalReport.id);
    assert.ok(report.text.includes(goal));
  });
});

test('cancelling a hanging script waits for process closure so deleteRun is immediately safe', async () => {
  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace, dataDir }) => {
    const helper = path.join(workspace, 'hang-cancel.cjs');
    await fs.writeFile(helper, [
      'setInterval(() => {}, 1000);',
      'setTimeout(() => process.exit(97), 6000);',
      '',
    ].join('\n'), 'utf8');
    const plan = await engine.createPlanFromWorkflow(oneScriptWorkflow(workspace, 'node hang-cancel.cjs'));
    const started = await engine.startRun(plan.id);
    await waitForRun(engine, started.id, (run) => (
      run.nodes.script?.status === 'running' ? run : null
    ), { timeout: 3000, label: 'hanging script starts for immediate-cleanup cancellation test' });
    await sleep(80);

    const before = Date.now();
    const cancelled = await engine.control(started.id, 'cancel');
    const elapsed = Date.now() - before;
    const remainingImmediately = engine.controllers.size;
    if (remainingImmediately > 0) {
      // Preserve the primary assertion below, then let the owner drop so the temp tree can be removed.
      await waitFor(() => engine.controllers.size === 0, {
        timeout: 4500,
        interval: 50,
        label: 'safety wait for prematurely returned cancellation',
      }).catch(() => {});
    }
    assert.equal(
      remainingImmediately,
      0,
      `control(cancel) resolved while ${remainingImmediately} child-process controller(s) were still active; ` +
        `elapsed=${elapsed}ms — deleteRun/retry would race the closing process`,
    );
    assert.ok(elapsed < 3000, `cancel took ${elapsed}ms for a hanging script, expected prompt process-tree cleanup`);
    assert.equal(cancelled.status, 'cancelled', describeRun(cancelled));
    assert.equal(cancelled.nodes.script.status, 'cancelled');

    const deleted = await engine.deleteRun(started.id);
    assert.deepEqual(deleted, { id: started.id });
    await assertError(() => engine.getRun(started.id), 'RUN_NOT_FOUND', { status: 404 });
    await assert.rejects(
      fs.access(path.join(dataDir, 'artifacts', started.id)),
      (error) => error.code === 'ENOENT',
      'deleted run artifacts directory should already be removable',
    );
  });
});

test('rejectGate refuses to reset a gate target while a parallel descendant is still running', async () => {
  await withSandbox({ settings: { mockDelayMs: 500, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const workflow = {
      title: '并行分支返工保护',
      goal: '验证并行节点运行时人工退回被拒绝且不改变状态',
      workspace,
      policy: { maxParallel: 2, maxAttempts: 1 },
      nodes: [
        agentDefinition('foundation', { title: '共享上游' }),
        {
          id: 'gate',
          title: '人工验收',
          type: 'human_gate',
          role: 'human',
          dependsOn: ['foundation'],
          rejectTo: 'foundation',
          instructions: '审核',
        },
        agentDefinition('slow-branch', { title: '并行下游', dependsOn: ['foundation'] }),
      ],
      edges: [],
    };
    const plan = await engine.createPlanFromWorkflow(workflow);
    const started = await engine.startRun(plan.id);
    const observed = await waitForRun(engine, started.id, (run) => (
      run.nodes.gate?.status === 'waiting_approval' &&
      run.nodes['slow-branch']?.status === 'running' ? run : null
    ), {
      timeout: 3500,
      interval: 10,
      label: 'gate waiting while its parallel sibling descendant is running',
    });
    assert.equal(observed.status, 'running');
    assert.equal(observed.nodes.foundation.status, 'succeeded');
    assert.equal(observed.nodes.gate.gate.status, 'pending');

    const error = await assertError(
      () => engine.rejectGate(started.id, 'gate', {
        targetNodeId: 'foundation',
        comment: '并行下游仍在运行时的返工请求',
      }),
      'NODES_RUNNING',
      { status: 409, message: '并行节点' },
    );
    assert.ok(error.details?.nodes?.includes('slow-branch'), `unexpected NODES_RUNNING details: ${JSON.stringify(error.details)}`);

    const after = await engine.getRun(started.id);
    assert.equal(after.status, 'running');
    assert.equal(
      after.nodes['slow-branch'].status,
      'running',
      `the test did not observe the mutation check while the parallel branch was active: ${describeRun(after)}`,
    );
    assert.equal(after.nodes.foundation.status, 'succeeded');
    assert.equal(after.nodes.gate.status, 'waiting_approval');
    assert.equal(after.nodes.gate.gate.status, 'pending');
    assert.equal(after.nodes.gate.attempt, 1);
    assert.equal(after.nodes.foundation.attempt, 1);
    assert.equal(after.nodes['slow-branch'].attempt, 1);
    assert.equal(after.nodes.foundation.history.length, observed.nodes.foundation.history.length);
    assert.equal(after.nodes['slow-branch'].history.length, observed.nodes['slow-branch'].history.length);
    assert.equal(after.nodes['slow-branch'].history.at(-1).status, 'running');
    assert.equal(after.nodes.gate.history.length, observed.nodes.gate.history.length);
    assert.deepEqual(after.gateHistory, []);
    assert.deepEqual(after.reworkFeedback, {});

    const cancelled = await engine.control(started.id, 'cancel');
    assert.equal(cancelled.status, 'cancelled');
  });
});

test('DSH permission options exclude read-only and settings validation enforces the exposed presets', async () => {
  await withSandbox({}, async ({ engine, newEngine }) => {
    const initial = await engine.getSettings();
    assert.ok(Array.isArray(initial.providerPermissionOptions?.dsh), 'DSH permission options must be exposed to the UI');
    assert.equal(initial.providerPermissionOptions.dsh.includes('read-only'), false);
    for (const permission of ['workspace-write', 'danger-full-access']) {
      assert.equal(initial.providerPermissionOptions.dsh.includes(permission), true, `missing DSH preset ${permission}`);
    }
    assert.equal(initial.providerPermissionOptions.codex.includes('read-only'), true, 'codex retains its read-only preset');
    const originalPermission = initial.providers.dsh.permission;

    await assertError(
      () => engine.saveSettings({ providers: { dsh: { permission: 'read-only' } } }),
      'INVALID_SETTINGS',
      { message: undefined },
    );
    assert.equal((await engine.getSettings()).providers.dsh.permission, originalPermission);

    for (const permission of ['workspace-write', 'danger-full-access']) {
      await engine.saveSettings({ providers: { dsh: { permission } } });
      assert.equal((await engine.getSettings()).providers.dsh.permission, permission);
    }
    await engine.saveSettings({ providers: { dsh: { permission: 'danger-full-access' } } });

    const reloaded = await newEngine();
    const persisted = await reloaded.getSettings();
    assert.equal(persisted.providers.dsh.permission, 'danger-full-access');
    assert.equal(persisted.providerPermissionOptions.dsh.includes('read-only'), false);
    await assertError(
      () => reloaded.saveSettings({ providers: { dsh: { permission: 'read-only' } } }),
      'INVALID_SETTINGS',
      { message: undefined },
    );
    assert.equal((await reloaded.getSettings()).providers.dsh.permission, 'danger-full-access');
  });
});

test('redactSecrets masks common credential shapes while preserving surrounding log text', () => {
  const cases = [
    {
      label: 'GitHub fine-grained PAT',
      raw: 'github_pat_11AAAAAAA0123456789BBBBBBBB_CCCCCCCCCCCCCCCC',
      marker: '[REDACTED_TOKEN]',
    },
    {
      label: 'Slack bot token',
      // Assembled at runtime so the synthetic fixture does not trip GitHub push protection.
      raw: ['xoxb', '123456789012', '123456789012', 'abcdefghijklmnopqrstuvwx'].join('-'),
      marker: '[REDACTED_TOKEN]',
    },
    {
      label: 'Google API key',
      raw: 'AIzaSyA1234567890abcdefghijklmnopqrstuv',
      marker: '[REDACTED_KEY]',
    },
    {
      label: 'JWT',
      raw: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      marker: '[REDACTED_JWT]',
    },
    {
      label: 'multiline PEM private key',
      raw: [
        '-----BEGIN PRIVATE KEY-----',
        'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDummyKeyMaterial',
        '-----END PRIVATE KEY-----',
      ].join('\n'),
      marker: '[REDACTED_PRIVATE_KEY]',
    },
    {
      label: 'Authorization Basic',
      raw: 'Authorization: Basic dXNlcjpwYXNzd29yZA==',
      marker: 'Authorization: Basic [REDACTED]',
    },
    {
      label: 'quoted password assignment',
      raw: 'password="s3cr3t-Value_42"',
      marker: 'password="[REDACTED]"',
    },
  ];
  const samples = cases.map((entry, index) => (
    `begin-${index} ${entry.raw} end-${index}`
  )).join('\n');
  const redacted = redactSecrets(samples);
  for (const [index, entry] of cases.entries()) {
    assert.equal(redacted.includes(`begin-${index}`), true, `lost prefix before ${entry.label}`);
    assert.equal(redacted.includes(`end-${index}`), true, `lost suffix after ${entry.label}`);
    assert.equal(redacted.includes(entry.raw), false, `${entry.label} plaintext leaked`);
    assert.equal(redacted.includes(entry.marker), true, `${entry.label} missing marker ${entry.marker}`);
  }
  assert.equal(redactSecrets('普通日志：构建成功 ✅'), '普通日志：构建成功 ✅');
});

test('git status and diff artifacts redact secrets written by a real script node', async (t) => {
  let gitAvailable = true;
  try {
    await execFileAsync('git', ['--version'], { timeout: 5000, windowsHide: true });
  } catch {
    gitAvailable = false;
  }
  if (!gitAvailable) {
    t.skip('git is not available on PATH; repository-artifact redaction was not exercised');
    return;
  }

  await withSandbox({ settings: { allowScriptNodes: true } }, async ({ engine, workspace }) => {
    const git = async (...args) => {
      const { stdout } = await execFileAsync('git', args, {
        cwd: workspace,
        timeout: 10000,
        windowsHide: true,
        maxBuffer: 4 * 1024 * 1024,
      });
      return stdout;
    };
    const trackedName = 'tracked-secret.txt';
    const trackedPath = path.join(workspace, trackedName);
    await fs.writeFile(trackedPath, 'original tracked content\n', 'utf8');
    await git('init', '--quiet');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'loopautogo Test');
    await git('config', 'commit.gpgsign', 'false');
    await git('config', 'core.autocrlf', 'false');
    await git('add', trackedName);
    await git('commit', '--quiet', '--no-verify', '-m', 'fixture baseline');

    const secrets = {
      pat: 'github_pat_11AAAAAAA0123456789BBBBBBBB_CCCCCCCCCCCCCCCC',
      slack: ['xoxb', '123456789012', '123456789012', 'abcdefghijklmnopqrstuvwx'].join('-'),
      google: 'AIzaSyA1234567890abcdefghijklmnopqrstuv',
      jwt: 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c',
      pem: [
        '-----BEGIN PRIVATE KEY-----',
        'MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQDummyKeyMaterial',
        '-----END PRIVATE KEY-----',
      ].join('\n'),
      basic: 'Basic dXNlcjpwYXNzd29yZA==',
      password: 's3cr3t-Value_42',
    };
    const leakedContent = [
      `pat=${secrets.pat}`,
      `slack=${secrets.slack}`,
      `google=${secrets.google}`,
      `jwt=${secrets.jwt}`,
      secrets.pem,
      `Authorization: ${secrets.basic}`,
      `password="${secrets.password}"`,
      '',
    ].join('\n');
    // Keep the helper outside the repository so status contains only the files changed by this fixture.
    const helper = path.join(path.dirname(workspace), 'mutate-repo.cjs');
    await fs.writeFile(helper, [
      "const fs = require('node:fs');",
      `fs.writeFileSync(${JSON.stringify(trackedName)}, ${JSON.stringify(leakedContent)}, 'utf8');`,
      "fs.writeFileSync('untracked-notes.txt', 'ordinary untracked note\\n', 'utf8');",
      "process.stdout.write('repo fixture updated\\n');",
      '',
    ].join('\n'), 'utf8');

    // With git worktree isolation each script runs in its own checkout, so the
    // fixture helper must be referenced by its absolute path rather than ../.
    const plan = await engine.createPlanFromWorkflow(oneScriptWorkflow(workspace, `node ${JSON.stringify(helper)}`));
    const started = await engine.startRun(plan.id);
    const done = await waitForRun(engine, started.id, (run) => (
      run.status === 'succeeded' || run.status === 'failed' ? run : null
    ), { timeout: 10000, label: 'git artifact fixture finishes' });
    assert.equal(done.status, 'succeeded', describeRun(done));

    const activeDiffs = done.artifacts.filter((artifact) => (
      artifact.active !== false && artifact.nodeId === 'script' && artifact.kind === 'diff'
    ));
    const statusArtifact = activeDiffs.find((artifact) => artifact.relativePath.endsWith('/git-status.txt'));
    const diffArtifact = activeDiffs.find((artifact) => artifact.relativePath.endsWith('/git-diff.patch'));
    assert.ok(statusArtifact, `missing active git-status artifact: ${JSON.stringify(done.artifacts)}`);
    assert.ok(diffArtifact, `missing active git-diff artifact: ${JSON.stringify(done.artifacts)}`);
    const statusText = (await engine.readArtifact(done.id, statusArtifact.id)).text;
    const diffText = (await engine.readArtifact(done.id, diffArtifact.id)).text;
    assert.ok(statusText.includes(trackedName), 'git status did not capture the modified tracked file');
    assert.ok(statusText.includes('untracked-notes.txt'), 'git status did not capture the untracked file');
    assert.ok(diffText.includes(trackedName), 'git diff did not capture the modified tracked file');
    assert.ok(diffText.includes('-original tracked content'), 'git diff did not capture the baseline removal');
    assert.ok(diffText.includes('+pat=[REDACTED_TOKEN]'), 'git diff did not contain the redacted changed content');
    for (const secret of Object.values(secrets)) {
      assert.equal(diffText.includes(secret), false, `git diff leaked a raw secret: ${JSON.stringify(secret.slice(0, 18))}`);
      assert.equal(statusText.includes(secret), false, 'git status leaked a raw secret');
    }
    for (const marker of [
      '[REDACTED_TOKEN]',
      '[REDACTED_KEY]',
      '[REDACTED_JWT]',
      '[REDACTED_PRIVATE_KEY]',
      'Basic [REDACTED]',
      'password="[REDACTED]"',
    ]) {
      assert.ok(diffText.includes(marker), `git diff missing redaction marker ${marker}`);
    }
  });
});
