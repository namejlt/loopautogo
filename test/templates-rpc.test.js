import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRpcHandler } from '../src/bridge.js';
import { createLoopAutoGoTool } from '../src/tool.js';
import {
  withSandbox,
  waitFor,
  waitForRun,
  assertError,
  describeRun,
} from './helpers.js';

function templateWorkflow({ explicitProviders = false } = {}) {
  return {
    title: 'RPC/工具模板骨架',
    goal: '占位目标',
    policy: { maxParallel: 2, maxAttempts: 1, allowScripts: false },
    nodes: [
      {
        id: 'build', title: '实现 {{title}}', type: 'agent', role: 'builder',
        provider: explicitProviders ? 'codex' : 'mock', dependsOn: [],
        instructions: '实现目标：{{goal}}。用户对话：{{conversation}}',
        artifacts: [{ id: 'implementation', name: '实现说明', path: 'implementation.md' }],
      },
      {
        id: 'review', title: '人工验收 {{title}}', type: 'human_gate', role: 'human',
        dependsOn: ['build'], rejectTo: 'build',
        instructions: '请验收 {{title}}；核对目标与对话约束。',
        checklist: ['{{goal}} 已实现并验证', '{{title}} 的对话约束已满足'],
        requireComment: true,
      },
      {
        id: 'report', title: '交付汇总 {{title}}', type: 'agent', role: 'reporter',
        provider: explicitProviders ? 'codex' : 'mock', dependsOn: ['review'],
        instructions: '汇总 {{goal}} 的实现证据和审批意见。',
        artifacts: [{ id: 'delivery', name: '交付说明', path: 'delivery.md' }],
      },
    ],
    edges: [{ from: 'build', to: 'review' }, { from: 'review', to: 'report' }],
  };
}

test('HTTP RPC bridge exposes validated template CRUD and gates template-generated plans', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 8, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const handler = createRpcHandler({
      engine,
      getConnection: () => ({ admit: () => ({ peer: {} }) }),
    });
    const server = http.createServer((req, res) => {
      Promise.resolve(handler(req, res)).catch((error) => {
        if (!res.headersSent) {
          res.writeHead(500, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: { code: 'TEST_HANDLER_THREW', message: error.message } }));
        } else {
          res.destroy();
        }
      });
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const { port } = server.address();
    const endpoint = `http://127.0.0.1:${port}/api/loopautogo/rpc`;
    const rpc = async (payload, { headers = {}, clientHeader = true } = {}) => {
      const requestHeaders = { 'content-type': 'application/json', ...headers };
      if (clientHeader) requestHeaders['x-loopautogo'] = '1';
      const response = await fetch(endpoint, {
        method: 'POST', headers: requestHeaders, body: JSON.stringify(payload),
      });
      const text = await response.text();
      let body;
      try {
        body = JSON.parse(text);
      } catch {
        body = text;
      }
      return { status: response.status, headers: response.headers, body };
    };
    const readRun = async (runId) => {
      const response = await rpc({ action: 'getRun', runId });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      return response.body.value;
    };

    try {
      let response = await rpc({ action: 'saveTemplate', title: '缺少工作流' });
      assert.equal(response.status, 400);
      assert.equal(response.body.error.code, 'BAD_REQUEST');

      response = await rpc({
        action: 'saveTemplate',
        templateId: 'rpc-flow',
        title: 'RPC 模板',
        description: '通过真实 HTTP 管理',
        workflow: templateWorkflow(),
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      let saved = response.body.value;
      assert.equal(saved.id, 'rpc-flow');
      assert.equal(saved.title, 'RPC 模板');
      assert.equal(saved.description, '通过真实 HTTP 管理');
      assert.equal(saved.nodeCount, 3);
      assert.equal(saved.gateCount, 1);
      assert.ok(saved.workflow?.nodes?.length === 3);

      response = await rpc({ action: 'getTemplate', templateId: 'rpc-flow' });
      assert.equal(response.status, 200);
      assert.equal(response.body.value.id, 'rpc-flow');
      assert.equal(response.body.value.title, 'RPC 模板');
      assert.match(response.body.value.workflow.nodes[0].instructions, /\{\{goal\}\}/);
      assert.equal(response.body.value.nodeCount, 3);

      response = await rpc({ action: 'getTemplate', templateId: 'standard' });
      assert.equal(response.status, 409);
      assert.equal(response.body.error.code, 'BUILTIN_TEMPLATE_READONLY');
      response = await rpc({ action: 'getTemplate', templateId: 'not-present' });
      assert.equal(response.status, 404);
      assert.equal(response.body.error.code, 'TEMPLATE_NOT_FOUND');

      for (const bad of [
        { action: 'saveTemplate', templateId: '../escape', title: '逃逸 ID', workflow: templateWorkflow() },
        { action: 'saveTemplate', templateId: 'standard', title: '覆盖内置', workflow: templateWorkflow() },
      ]) {
        response = await rpc(bad);
        assert.equal(response.status, bad.templateId === 'standard' ? 409 : 400);
        assert.equal(response.body.ok, false);
        assert.equal(response.body.error.code, bad.templateId === 'standard' ? 'BUILTIN_TEMPLATE_READONLY' : 'INVALID_TEMPLATE_ID');
      }

      // A cross-site template deletion must be stopped before it reaches the engine.
      response = await rpc(
        { action: 'deleteTemplate', templateId: 'rpc-flow' },
        { headers: { origin: 'http://evil.example' } },
      );
      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'FORBIDDEN_ORIGIN');
      response = await rpc({ action: 'getTemplate', templateId: 'rpc-flow' });
      assert.equal(response.status, 200, 'cross-site delete must leave the template intact');

      // Omit templateId to exercise automatic custom IDs and listing.
      response = await rpc({ action: 'saveTemplate', title: '自动编号模板', workflow: templateWorkflow() });
      assert.equal(response.status, 200);
      saved = response.body.value;
      assert.notEqual(saved.id, 'rpc-flow');
      assert.ok(!['standard', 'quick'].includes(saved.id));
      response = await rpc({ action: 'state' });
      assert.equal(response.status, 200);
      assert.equal(response.body.value.templates.length, 12);
      assert.ok(response.body.value.templates.some((item) => item.id === 'rpc-flow' && item.builtin === false));
      assert.ok(response.body.value.templates.some((item) => item.id === 'standard' && item.builtin === true));

      const goal = '通过 RPC 模板交付登录限流';
      const conversation = '用户：每个 IP 每分钟最多十次，审核通过前不得发布。';
      const title = '限流发布验收';
      response = await rpc({
        action: 'generatePlan',
        template: 'rpc-flow', goal, conversation, title, workspace, provider: 'mock',
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      const plan = response.body.value;
      assert.equal(plan.template, 'rpc-flow');
      assert.equal(plan.templateName, 'RPC 模板');
      assert.equal(plan.goal, goal);
      assert.equal(plan.title, title);
      assert.equal(plan.conversationContext, conversation);
      const reviewDef = plan.nodes.find((node) => node.id === 'review');
      assert.deepEqual(reviewDef.checklist, [
        `${goal} 已实现并验证`,
        `${title} 的对话约束已满足`,
      ]);
      assert.equal(reviewDef.requireComment, true);
      assert.ok(plan.nodes.find((node) => node.id === 'report').instructions.includes(goal));
      assert.ok(!JSON.stringify(plan.nodes).includes('{{'), 'RPC plan contains an unexpanded placeholder');

      response = await rpc({
        action: 'generatePlan',
        template: 'rpc-flow', goal, conversation, title, workspace, provider: 'mock', includeApproval: false,
      });
      assert.equal(response.status, 200);
      const lean = response.body.value;
      assert.deepEqual(lean.nodes.map((node) => node.id), ['build', 'report']);
      assert.ok(lean.nodes.every((node) => node.type === 'agent'));
      assert.ok(lean.nodes.find((node) => node.id === 'report').dependsOn.includes('build'));
      assert.ok(lean.edges.every((edge) => edge.from !== 'review' && edge.to !== 'review'));

      response = await rpc({ action: 'startRun', planId: plan.id });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      const runId = response.body.value.id;
      const waiting = await waitFor(async () => {
        const run = await readRun(runId);
        return run.status === 'waiting_approval' && run.nodes.review?.status === 'waiting_approval' ? run : null;
      }, {
        timeout: 8000,
        interval: 20,
        label: 'RPC template run reaches its requireComment gate',
        details: async () => describeRun(await readRun(runId)),
      });
      assert.equal(waiting.nodes.review.gate.status, 'pending');
      assert.deepEqual(waiting.workflow.nodes.find((node) => node.id === 'review').checklist, [
        `${goal} 已实现并验证`,
        `${title} 的对话约束已满足`,
      ]);

      response = await rpc({ action: 'approveGate', runId, nodeId: 'review', comment: '  ' });
      assert.equal(response.status, 400);
      assert.equal(response.body.error.code, 'APPROVAL_COMMENT_REQUIRED');
      const unchanged = await readRun(runId);
      assert.equal(unchanged.status, 'waiting_approval');
      assert.equal(unchanged.nodes.review.gate.status, 'pending');
      assert.deepEqual(unchanged.gateHistory ?? [], []);

      response = await rpc({
        action: 'approveGate', runId, nodeId: 'review', comment: '已核对限流边界与回滚方案，允许发布',
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      assert.equal(response.body.value.nodes.review.gate.status, 'approved');
      const succeeded = await waitFor(async () => {
        const run = await readRun(runId);
        return run.status === 'succeeded' ? run : null;
      }, {
        timeout: 8000,
        interval: 20,
        label: 'RPC template run succeeds after approval',
        details: async () => describeRun(await readRun(runId)),
      });
      assert.ok(succeeded.finalReport?.id);
      response = await rpc({ action: 'readArtifact', runId, artifactId: succeeded.finalReport.id });
      assert.equal(response.status, 200);
      assert.equal(response.body.value.textual, true);
      assert.ok(response.body.value.text.includes(goal));
      assert.ok(response.body.value.text.includes('已核对限流边界与回滚方案'));

      response = await rpc({ action: 'deleteTemplate', templateId: 'rpc-flow' });
      assert.equal(response.status, 200);
      assert.equal(response.body.value.id, 'rpc-flow');
      response = await rpc({ action: 'getTemplate', templateId: 'rpc-flow' });
      assert.equal(response.status, 404);
      assert.equal(response.body.error.code, 'TEMPLATE_NOT_FOUND');
      response = await rpc({ action: 'deleteTemplate', templateId: 'rpc-flow' });
      assert.equal(response.status, 404);
      assert.equal(response.body.error.code, 'TEMPLATE_NOT_FOUND');
      response = await rpc({ action: 'deleteTemplate', templateId: 'standard' });
      assert.equal(response.status, 409);
      assert.equal(response.body.error.code, 'BUILTIN_TEMPLATE_READONLY');
      response = await rpc({ action: 'getRun', runId });
      assert.equal(response.status, 200);
      assert.equal(response.body.value.status, 'succeeded', 'deleting the template must not delete the completed run');
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });
});

test('model-facing tool lists, saves, and plans from custom templates without gaining approval power', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 8, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const tool = createLoopAutoGoTool({ engine, ctx: {} });
    const actions = tool.parameters.properties.action.enum;
    for (const action of ['templates', 'save_template', 'delete_template', 'plan_from_conversation']) {
      assert.ok(actions.includes(action), `tool action enum missing ${action}`);
    }
    assert.equal(tool.parameters.properties.template.enum, undefined, 'template must accept custom ids, not a builtin-only enum');
    assert.equal(actions.some((action) => /approve|reject/i.test(action)), false);
    assert.equal(tool.parameters.properties.op.enum.some((op) => /approve|reject/i.test(op)), false);
    assert.equal(tool.isConcurrencySafe({ action: 'templates' }), true);
    assert.equal(tool.isConcurrencySafe({ action: 'save_template' }), false);
    assert.equal(tool.isConcurrencySafe({ action: 'delete_template' }), false);
    assert.match(tool.description, /cannot approve/i);
    assert.match(tool.description, /NEVER auto-approve/i);
    assert.match(tool.description, /save_template/);

    const readOnlyExec = {
      agent: {
        id: 'template-tool-session',
        session: {
          id: 'template-tool-session',
          events: [
            {
              type: 'user/message',
              time: 1,
              data: {
                source: { kind: 'user' },
                content: [{ type: 'text', text: '按团队模板实现导出功能并等待人工验收' }],
              },
            },
            {
              type: 'user/message',
              time: 2,
              data: {
                source: { kind: 'runtime-context' },
                content: 'RUNTIME_TEMPLATE_CONTEXT_MUST_NOT_LEAK',
              },
            },
            {
              type: 'user/message',
              time: 3,
              data: {
                source: { kind: 'approval' },
                content: 'APPROVAL_TEMPLATE_CONTEXT_MUST_NOT_LEAK',
              },
            },
          ],
        },
      },
    };

    let listing = await tool.execute({ action: 'templates' }, readOnlyExec);
    assert.equal(listing.templates.length, 10);
    assert.ok(listing.templates.some((item) => item.id === 'feature-spec' && item.gateCount === 2));

    const saved = await tool.execute({
      action: 'save_template',
      templateId: 'tool-flow',
      title: '工具模板',
      description: '从模型工具保存用于测试',
      workflow: templateWorkflow(),
    }, readOnlyExec);
    assert.equal(saved.template.id, 'tool-flow');
    assert.equal(saved.template.title, '工具模板');
    assert.equal(saved.template.nodeCount, 3);
    assert.equal(saved.template.gateCount, 1);
    assert.match(saved.next, /tool-flow/);
    assert.match(saved.next, /plan_from_conversation/);

    listing = await tool.execute({ action: 'templates' }, readOnlyExec);
    assert.equal(listing.templates.length, 11);
    assert.ok(listing.templates.some((item) => item.id === 'tool-flow' && item.builtin === false));
    await assertError(
      () => tool.execute({ action: 'save_template', title: '没有 workflow' }, readOnlyExec),
      'BAD_REQUEST',
    );

    // Extraction from an independent exec session must ignore runtime/approval
    // reminders and feed only the real user turn into the custom template.
    const planned = await tool.execute({
      action: 'plan_from_conversation',
      template: 'tool-flow',
      workspace,
      provider: 'mock',
      start: false,
    }, readOnlyExec);
    assert.ok(planned.planId);
    assert.equal(planned.run, undefined, 'start:false must not create a run');
    const storedPlan = await engine.getPlan(planned.planId);
    assert.equal(storedPlan.template, 'tool-flow');
    assert.equal(storedPlan.templateName, '工具模板');
    assert.match(storedPlan.goal, /按团队模板实现导出功能并等待人工验收/);
    assert.match(storedPlan.conversationContext, /按团队模板实现导出功能并等待人工验收/);
    assert.ok(!storedPlan.conversationContext.includes('RUNTIME_TEMPLATE_CONTEXT_MUST_NOT_LEAK'));
    assert.ok(!storedPlan.conversationContext.includes('APPROVAL_TEMPLATE_CONTEXT_MUST_NOT_LEAK'));
    assert.ok(!JSON.stringify(storedPlan.nodes).includes('{{'), 'tool-generated custom plan left a placeholder unexpanded');
    const storedReview = storedPlan.nodes.find((node) => node.id === 'review');
    assert.equal(storedReview.requireComment, true);
    assert.equal(storedReview.checklist.length, 2);
    assert.ok(storedReview.checklist.every((item) => item.includes(storedPlan.goal)));
    assert.equal(storedPlan.nodes.find((node) => node.id === 'build').provider, 'mock');
    assert.equal((await engine.listRuns()).length, 0);

    const conversation = '实现导出功能并等待人工验收';
    const started = await tool.execute({
      action: 'plan_from_conversation',
      conversation,
      workspace,
      provider: 'mock',
      template: 'tool-flow',
      start: true,
    }, readOnlyExec);
    assert.ok(started.run?.id, 'start:true must create a run');
    assert.match(started.next, /人工/);
    const runId = started.run.id;
    const waiting = await waitForRun(
      engine, runId,
      (run) => run.status === 'waiting_approval' && run.nodes.review?.status === 'waiting_approval',
      { timeout: 8000 },
    );
    assert.equal(waiting.status, 'waiting_approval');
    assert.equal(waiting.status === 'succeeded', false);
    assert.equal(waiting.nodes.review.gate.status, 'pending');

    let status = await tool.execute({ action: 'status', runId }, readOnlyExec);
    assert.equal(status.run.status, 'waiting_approval');
    const pending = status.run.pendingGates.find((gate) => gate.nodeId === 'review');
    assert.ok(pending);
    assert.equal(pending.requireComment, true);
    assert.ok(pending.checklist.length >= 2);
    assert.ok(pending.checklist.every((item) => !item.includes('{{')));

    for (const action of ['approveGate', 'rejectGate', 'approve', 'reject']) {
      await assertError(
        () => tool.execute({ action, runId, nodeId: 'review', comment: '工具试图自行审批' }, readOnlyExec),
        'BAD_REQUEST',
      );
    }
    await assertError(
      () => tool.execute({ action: 'control', runId, op: 'approve' }, readOnlyExec),
      'INVALID_OPERATION',
    );
    const stillWaiting = await engine.getRun(runId);
    assert.equal(stillWaiting.status, 'waiting_approval');
    assert.equal(stillWaiting.nodes.review.gate.status, 'pending');
    assert.deepEqual(stillWaiting.gateHistory ?? [], []);
    assert.ok(tool.isConcurrencySafe({ action: 'save_template' }) === false, 'saving a template still cannot approve a gate');

    await engine.approveGate(runId, 'review', '用户已在界面核对模板交付');
    const finished = await waitForRun(
      engine, runId,
      (run) => run.status === 'succeeded' && run.nodes.report?.status === 'succeeded',
      { timeout: 8000 },
    );
    assert.ok(finished.finalReport?.id);

    status = await tool.execute({ action: 'status', runId }, readOnlyExec);
    assert.equal(status.run.status, 'succeeded');
    assert.equal(status.run.finalReport.id, finished.finalReport.id);
    const listed = await tool.execute({ action: 'list' }, readOnlyExec);
    assert.ok(listed.runs.some((run) => run.id === runId && run.status === 'succeeded'));
    assert.ok(listed.plans.some((plan) => plan.id === planned.planId));
    assert.ok(listed.templates.some((item) => item.id === 'tool-flow'));

    const artifactListing = await tool.execute({ action: 'artifacts', runId }, readOnlyExec);
    assert.equal(artifactListing.status, 'succeeded');
    assert.ok(artifactListing.artifacts.some((artifact) => artifact.id === finished.finalReport.id && artifact.kind === 'report'));
    const read = await tool.execute({
      action: 'read_artifact', runId, artifactId: finished.finalReport.id,
    }, readOnlyExec);
    assert.equal(read.textual, true);
    assert.ok(read.text.includes(conversation));
    assert.ok(read.text.includes('用户已在界面核对模板交付'));

    const deleted = await tool.execute({ action: 'delete_template', templateId: 'tool-flow' }, readOnlyExec);
    assert.deepEqual(deleted.deleted, { id: 'tool-flow' });
    listing = await tool.execute({ action: 'templates' }, readOnlyExec);
    assert.equal(listing.templates.length, 10);
    assert.ok(!listing.templates.some((item) => item.id === 'tool-flow'));
    await assertError(
      () => tool.execute({ action: 'delete_template', templateId: 'tool-flow' }, readOnlyExec),
      'TEMPLATE_NOT_FOUND', { status: 404 },
    );
    await assertError(
      () => tool.execute({ action: 'delete_template', templateId: 'standard' }, readOnlyExec),
      'BUILTIN_TEMPLATE_READONLY', { status: 409 },
    );
    const afterDelete = await engine.getRun(runId);
    assert.equal(afterDelete.status, 'succeeded', 'deleting the tool template must not disturb its finished run');
  });
});
