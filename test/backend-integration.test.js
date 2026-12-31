import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRpcHandler } from '../src/bridge.js';
import { withSandbox, waitForRun, assertError } from './helpers.js';

function agent(id, extra = {}) {
  return {
    id, title: `节点 ${id}`, type: 'agent', role: 'custom', provider: 'mock',
    instructions: `原始指令 ${id}`, artifacts: [], ...extra,
  };
}

function gate(id, dependsOn) {
  return {
    id, title: '人工验收', type: 'human_gate', role: 'custom',
    instructions: '检查证据', dependsOn, artifacts: [],
  };
}

function workflow(workspace, nodes, extra = {}) {
  return {
    title: '后端集成验收', goal: '验证增量后端契约', workspace,
    policy: { maxParallel: 3, maxAttempts: 1 }, nodes, edges: [], ...extra,
  };
}

test('节点重跑保留其他节点与旧证据，重置下游 gate，并要求副作用确认', async () => {
  await withSandbox({ settings: { mockDelayMs: 5, maxParallel: 3 } }, async ({ engine, workspace }) => {
    const plan = await engine.createPlanFromWorkflow(workflow(workspace, [
      agent('a', { workspaceAccess: 'read' }),
      agent('b', { dependsOn: ['a'] }),
      agent('c', { dependsOn: ['b'], workspaceAccess: 'read' }),
      gate('approval', ['c']),
      agent('d', { workspaceAccess: 'read' }),
    ]));
    const started = await engine.startRun(plan.id);
    let run = await waitForRun(engine, started.id, (item) => item.status === 'waiting_approval');
    assert.ok(run.preflight, '启动时保存 preflight 快照');
    assert.equal(typeof run.preflight.ok, 'boolean');
    assert.equal(run.nodes.a.attempts.length, 1);
    const oldBArtifacts = run.artifacts.filter((item) => item.nodeId === 'b').map((item) => item.id);
    const aBefore = structuredClone(run.nodes.a);
    const dBefore = structuredClone(run.nodes.d);
    const cBefore = structuredClone(run.nodes.c);
    await engine.approveGate(run.id, 'approval', '首轮通过', {
      actor: { kind: 'host-user', principalKind: 'user', peerId: 'tester', verified: true, source: 'host-test' },
    });
    run = await waitForRun(engine, run.id, (item) => item.status === 'succeeded');

    const changes = { instructions: '重跑专用指令', model: 'mock-rerun-model' };
    const preview = await engine.previewNodeRerun(run.id, 'b', changes);
    assert.deepEqual(preview.resetNodeIds, ['b', 'c', 'approval']);
    assert.deepEqual(preview.affectedNodes.map((item) => item.id), ['b', 'c', 'approval']);
    assert.equal(preview.affectedNodes.some((item) => item.id === 'a' || item.id === 'd'), false);
    assert.equal(preview.writeSideEffects.requiresConfirmation, true);
    await assertError(
      () => engine.rerunNode(run.id, 'b', changes, { previewId: preview.previewId }),
      'RERUN_CONFIRM_REQUIRED', { status: 409 },
    );
    // A rejected confirmation does not consume the single-use preview.
    const rerun = await engine.rerunNode(run.id, 'b', changes, {
      previewId: preview.previewId, confirmed: true,
      actor: { kind: 'host-peer', principalKind: 'user', peerId: 'peer-7', verified: true },
    });
    assert.equal(rerun.status, 'running');
    assert.equal(rerun.workflow.nodes.find((item) => item.id === 'b').instructions, changes.instructions);
    run = await waitForRun(engine, run.id, (item) => item.status === 'waiting_approval');
    assert.equal(run.nodes.approval.gate.status, 'pending', '旧 gate 不会自动通过');
    assert.equal(run.nodes.b.attempt, 2);
    assert.equal(run.nodes.c.attempt, 2);
    assert.equal(run.nodes.b.requested.model, changes.model);
    assert.ok(run.nodes.b.attempts.some((item) => item.attempt === 1));
    assert.ok(run.nodes.b.attempts.some((item) => item.attempt === 2));
    assert.equal(run.nodes.a.attempt, aBefore.attempt);
    assert.equal(run.nodes.d.attempt, dBefore.attempt);
    assert.deepEqual(run.nodes.a.artifacts, aBefore.artifacts);
    assert.deepEqual(run.nodes.d.artifacts, dBefore.artifacts);
    assert.ok(oldBArtifacts.length > 0);
    for (const id of oldBArtifacts) {
      const old = run.artifacts.find((item) => item.id === id);
      assert.equal(old.active, false);
      assert.equal(old.inactiveReason, 'node-rerun');
    }
    const oldC = run.artifacts.find((item) => item.nodeId === 'c' && item.attempt === cBefore.attempt);
    assert.equal(oldC.active, false);
    await engine.approveGate(run.id, 'approval', '重跑后重新通过');
    await waitForRun(engine, run.id, (item) => item.status === 'succeeded');
    await assertError(
      () => engine.rerunNode(run.id, 'b', changes, { previewId: preview.previewId, confirmed: true }),
      'RERUN_PREVIEW_INVALID',
    );
    const audit = await engine.audit.verify();
    assert.equal(audit.ok, true);
    const entries = await engine.audit.read();
    assert.ok(entries.some((item) => item.action === 'node.rerun'));
    assert.ok(entries.some((item) => item.action === 'gate.approved'));
  });
});

test('预设冻结、默认草稿、复制不拷状态且删除源不影响预设', async () => {
  await withSandbox({ settings: { mockDelayMs: 5 } }, async ({ engine, workspace }) => {
    const wf = workflow(workspace, [agent('one', { workspaceAccess: 'read' })]);
    const plan = await engine.createPlanFromWorkflow(wf);
    const started = await engine.startRun(plan.id);
    const finished = await waitForRun(engine, started.id, (item) => item.status === 'succeeded');
    const saved = await engine.savePreset({ title: '我的预设', workflow: wf });
    assert.equal((await engine.listPresets()).length, 1);
    const copyPlan = await engine.duplicatePlan(plan.id);
    assert.equal(copyPlan.id === plan.id, false);
    assert.equal(copyPlan.draft, true);
    assert.equal(copyPlan.nodes[0].status, undefined);
    const copyRun = await engine.duplicateRun(finished.id);
    assert.equal(copyRun.draft, true);
    assert.equal(copyRun.copiedFromRunId, finished.id);
    assert.equal((await engine.getState()).runs.length, 1, '复制不会自动启动');
    await engine.deletePlan(plan.id);
    await engine.deleteRun(finished.id);
    const launched = await engine.launchPreset(saved.id);
    assert.equal(launched.draft, true);
    assert.equal((await engine.getState()).runs.length, 0, '预设缺省不自动 start');
    const again = await engine.launchPreset(saved.id, { start: true });
    assert.equal(again.plan.draft, true);
    assert.equal(again.run.draft, undefined);
    await waitForRun(engine, again.run.id, (item) => item.status === 'succeeded');
    await engine.deletePreset(saved.id);
    assert.equal((await engine.listPresets()).length, 0);
    assert.equal((await engine.getRun(again.run.id)).status, 'succeeded', '删除预设不删除运行');
  });
});

test('历史 keyset 分页、归档保留状态与收件箱、清理只删候选且审计身份', async () => {
  await withSandbox({ settings: { mockDelayMs: 3, maxParallel: 3 } }, async ({ engine, workspace }) => {
    const ids = [];
    for (let i = 0; i < 3; i += 1) {
      const p = await engine.createPlanFromWorkflow(workflow(workspace, [
        agent('done', { workspaceAccess: 'read' }),
      ], { title: `分页运行 ${i}` }));
      const r = await engine.startRun(p.id);
      await waitForRun(engine, r.id, (item) => item.status === 'succeeded');
      ids.push(r.id);
    }
    const page1 = await engine.queryRuns({ limit: 2, status: 'succeeded' });
    assert.equal(page1.items.length, 2);
    assert.equal(page1.hasMore, true);
    assert.equal(page1.items[0].events, undefined);
    const page2 = await engine.queryRuns({ limit: 2, cursor: page1.nextCursor });
    assert.equal(page2.items.length, 1);
    assert.equal(page2.hasMore, false);
    assert.equal(new Set([...page1.items, ...page2.items].map((item) => item.id)).size, 3);
    const searched = await engine.queryRuns({ q: '分页运行 1' });
    assert.equal(searched.items.length, 1);

    const gatePlan = await engine.createPlanFromWorkflow(workflow(workspace, [
      agent('work', { workspaceAccess: 'read' }), gate('approval', ['work']),
    ], { title: '待审归档' }));
    const waiting = await engine.startRun(gatePlan.id);
    await waitForRun(engine, waiting.id, (item) => item.status === 'waiting_approval');
    const archived = await engine.archiveRun(waiting.id);
    assert.equal(archived.status, 'waiting_approval');
    const inbox = await engine.approvalInbox();
    assert.equal(inbox.total, 1);
    assert.equal(inbox.items[0].archived, true);
    assert.ok(inbox.items[0].waitingMs >= 0);
    await engine.restoreRun(waiting.id);
    await engine.approveGate(waiting.id, 'approval', '通过');
    await waitForRun(engine, waiting.id, (item) => item.status === 'succeeded');

    await engine.pinRun(ids[0], true);
    const preview = await engine.previewCleanup({ olderThanDays: 0 });
    assert.ok(preview.confirmToken);
    assert.equal(preview.candidates.some((item) => item.id === ids[0]), false, '固定运行不进入候选');
    assert.equal(preview.candidates.some((item) => item.id === ids[1]), true);
    const removed = await engine.cleanupRuns(
      { candidateIds: [ids[1]], confirmToken: preview.confirmToken },
      { actor: { kind: 'host-peer', principalKind: 'admin', peerId: 'peer-clean', verified: true } },
    );
    assert.deepEqual(removed.deleted, [ids[1]]);
    await assertError(() => engine.getRun(ids[1]), 'RUN_NOT_FOUND');
    const kept = await engine.getRun(ids[2]);
    assert.equal(kept.status, 'succeeded');
    assert.ok(kept.artifacts.length > 0, '未选中的尝试证据仍保留');
    const audit = await engine.audit.verify();
    assert.equal(audit.ok, true);
    const entry = (await engine.audit.read()).find((item) => item.action === 'run.cleanup');
    assert.match(entry.actor, /admin:peer-clean/);
    assert.equal(entry.source, 'dsh-host:admin');
    await assertError(
      () => engine.cleanupRuns({ candidateIds: [ids[2]], confirmToken: preview.confirmToken }),
      'CLEANUP_TOKEN_INVALID',
    );
  });
});

test('模型能力显式不支持拒绝，DSH 全局模型兼容加载，执行优先级冻结', async () => {
  await withSandbox({ settings: { mockDelayMs: 3 } }, async ({ engine, workspace }) => {
    await assertError(
      () => engine.generatePlan({ goal: '测试能力', workspace, provider: 'codex', effort: 'high' }),
      'EFFORT_UNSUPPORTED',
    );
    await engine.saveSettings({ providers: { dsh: { enabled: true, model: 'legacy-profile-model' } } });
    const dsh = await engine.generatePlan({ goal: '兼容 DSH 全局模型', workspace, provider: 'dsh' });
    assert.ok(dsh.nodes.some((item) => item.provider === 'dsh'));
    assert.equal(engine.settings.providers.dsh.model, 'legacy-profile-model');
    assert.doesNotThrow(() => engine._assertExplicitCapabilities('dsh', { model: 'legacy-profile-model' }));
    const explicit = await engine.createPlanFromWorkflow(workflow(workspace, [
      agent('one', { provider: 'mock', model: 'node-model', effort: 'high', workspaceAccess: 'read' }),
      agent('two', { provider: 'mock', workspaceAccess: 'read' }),
    ], { execution: { provider: 'mock', model: 'workflow-model', effort: 'low' } }));
    assert.deepEqual(explicit.execution, { provider: 'mock', model: 'workflow-model', effort: 'low' });
    assert.deepEqual(engine._resolveNodeExecution({ workflow: explicit }, explicit.nodes[0]), {
      provider: 'mock', model: 'node-model', effort: 'high',
    });
    assert.deepEqual(engine._resolveNodeExecution({ workflow: explicit }, explicit.nodes[1]), {
      provider: 'mock', model: 'workflow-model', effort: 'low',
    });
  });
});

test('RPC 审批保留 host actor/source，忽略 body 伪造字段，旧通道为 unverified-local', async () => {
  await withSandbox({ settings: { mockDelayMs: 5 } }, async ({ engine, workspace }) => {
    let admission = { actor: { kind: 'host-user', principalKind: 'user', peerId: 'alice', verified: true, source: 'dsh-admit' } };
    const handler = createRpcHandler({ engine, getConnection: () => ({ admit: () => admission }) });
    const server = http.createServer((req, res) => { Promise.resolve(handler(req, res)).catch(() => res.destroy()); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/loopautogo/rpc`;
    const rpc = async (payload) => {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-loopautogo': '1' }, body: JSON.stringify(payload),
      });
      return response.json();
    };
    try {
      const plan = await engine.createPlanFromWorkflow(workflow(workspace, [
        agent('work', { workspaceAccess: 'read' }), gate('approval', ['work']),
      ]));
      const started = await engine.startRun(plan.id);
      await waitForRun(engine, started.id, (item) => item.status === 'waiting_approval');
      let response = await rpc({
        action: 'approveGate', runId: started.id, nodeId: 'approval', comment: 'ok',
        actor: { kind: 'host-peer', principalKind: 'admin', peerId: 'forged', verified: true }, decidedBy: 'admin',
      });
      assert.equal(response.ok, true);
      let run = await engine.getRun(started.id);
      assert.equal(run.nodes.approval.gate.decidedBy, 'user');
      assert.equal(run.nodes.approval.gate.actor.kind, 'host-user');
      assert.equal(run.nodes.approval.gate.actor.peerId, 'alice');
      assert.equal(run.nodes.approval.gate.actor.source, 'dsh-admit');
      assert.equal(run.gateHistory.at(-1).source, 'host-user');
      assert.equal(run.gateHistory.at(-1).actor.peerId, 'alice');

      const second = await engine.createPlanFromWorkflow(workflow(workspace, [
        agent('work2', { workspaceAccess: 'read' }), gate('approval2', ['work2']),
      ]));
      const secondRun = await engine.startRun(second.id);
      await waitForRun(engine, secondRun.id, (item) => item.status === 'waiting_approval');
      admission = { peer: {} };
      response = await rpc({
        action: 'approveGate', runId: secondRun.id, nodeId: 'approval2', comment: 'ok',
        actor: { kind: 'host-peer', principalKind: 'admin', peerId: 'forged', verified: true },
      });
      assert.equal(response.ok, true);
      run = await engine.getRun(secondRun.id);
      assert.equal(run.nodes.approval2.gate.actor.kind, 'unverified-local');
      assert.equal(run.nodes.approval2.gate.actor.verified, false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

test('RPC 透传每计划模型与推理强度，并给界面安全的能力投影', async () => {
  await withSandbox({ settings: { mockDelayMs: 3 } }, async ({ engine, workspace }) => {
    const handler = createRpcHandler({
      engine,
      getConnection: () => ({
        admit: () => ({ actor: { kind: 'host-user', principalKind: 'user', peerId: 'tester', verified: true, source: 'test' } }),
      }),
    });
    const server = http.createServer((req, res) => { Promise.resolve(handler(req, res)).catch(() => res.destroy()); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/loopautogo/rpc`;
    const rpc = async (payload) => {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-loopautogo': '1' }, body: JSON.stringify(payload),
      });
      return response.json();
    };
    try {
      const created = await rpc({
        action: 'generatePlan', goal: '把模型和推理强度冻结进计划', workspace, template: 'quick',
        provider: 'mock', model: 'mock-model-a', effort: 'high', includeApproval: false,
      });
      assert.equal(created.ok, true, JSON.stringify(created));
      assert.equal(created.value.execution.model, 'mock-model-a');
      assert.equal(created.value.execution.effort, 'high');

      const unsupported = await rpc({
        action: 'generatePlan', goal: '不支持的推理强度必须失败', workspace, template: 'quick',
        provider: 'codex', effort: 'high', includeApproval: false,
      });
      assert.equal(unsupported.ok, false);
      assert.equal(unsupported.error.code, 'EFFORT_UNSUPPORTED');

      const state = await rpc({ action: 'state' });
      assert.equal(state.ok, true);
      const mock = state.value.providers.find((provider) => provider.id === 'mock');
      const codex = state.value.providers.find((provider) => provider.id === 'codex');
      assert.equal(mock.capabilities.models.kind, 'freeform');
      assert.equal(codex.capabilities.supportsEffort, false);
      assert.deepEqual(codex.capabilities.efforts.values, []);
      assert.equal('executable' in codex, false);
      assert.equal('env' in codex, false);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

test('节点日志 RPC 只读取本次运行的已脱敏输出，缺失节点返回明确错误', async () => {
  await withSandbox({ settings: { mockDelayMs: 3 } }, async ({ engine, workspace }) => {
    const handler = createRpcHandler({
      engine,
      getConnection: () => ({
        admit: () => ({ actor: { kind: 'host-user', principalKind: 'user', peerId: 'tester', verified: true, source: 'test' } }),
      }),
    });
    const server = http.createServer((req, res) => { Promise.resolve(handler(req, res)).catch(() => res.destroy()); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${server.address().port}/api/loopautogo/rpc`;
    const rpc = async (payload) => {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-loopautogo': '1' }, body: JSON.stringify(payload),
      });
      return response.json();
    };
    try {
      const plan = await engine.createPlanFromWorkflow(workflow(workspace, [
        agent('log-node', { workspaceAccess: 'read' }),
      ], { policy: { maxParallel: 1, maxAttempts: 1, autoReworkMax: 0, workspaceMode: 'shared' } }));
      const started = await engine.startRun(plan.id);
      await waitForRun(engine, started.id, (item) => item.status === 'succeeded' ? item : null, { timeout: 15000 });
      const log = await rpc({ action: 'getNodeLog', runId: started.id, nodeId: 'log-node' });
      assert.equal(log.ok, true, JSON.stringify(log));
      assert.equal(log.value.status, 'succeeded');
      assert.equal(log.value.attempt, 1);
      assert.ok(log.value.text.length > 0);
      assert.equal(log.value.bytes, Buffer.byteLength(log.value.text, 'utf8'));
      assert.match(log.value.text, /模拟|方案|PASS/);
      const missing = await rpc({ action: 'getNodeLog', runId: started.id, nodeId: 'not-a-node' });
      assert.equal(missing.ok, false);
      assert.equal(missing.error.code, 'NODE_NOT_FOUND');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
