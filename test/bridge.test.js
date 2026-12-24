import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createRpcHandler, isSameOriginLoopback } from '../src/bridge.js';
import { createLoopAutoGoTool } from '../src/tool.js';
import {
  withSandbox,
  waitFor,
  waitForRun,
  assertError,
  describeRun,
} from './helpers.js';

function originRequest({
  host = '127.0.0.1:53436',
  origin = 'http://127.0.0.1:53436',
  fetchSite,
  remote = '127.0.0.1',
} = {}) {
  const headers = {};
  // null explicitly means "omit this header"; undefined uses the default.
  if (host !== null) headers.host = host;
  if (origin !== null) headers.origin = origin;
  if (fetchSite !== undefined) headers['sec-fetch-site'] = fetchSite;
  return {
    headers,
    socket: remote === null ? {} : { remoteAddress: remote },
  };
}

test('isSameOriginLoopback accepts only loopback same-origin requests', () => {
  assert.equal(isSameOriginLoopback(originRequest()), true);
  assert.equal(
    isSameOriginLoopback(originRequest({
      host: 'localhost:3000',
      origin: 'http://localhost:3000',
      remote: '::1',
    })),
    true,
  );
  assert.equal(
    isSameOriginLoopback(originRequest({
      host: '[::1]:3000',
      origin: 'http://[::1]:3000',
      remote: '::1',
    })),
    true,
  );
  assert.equal(
    isSameOriginLoopback(originRequest({
      host: '127.0.0.1:3000',
      origin: null,
      remote: '::ffff:127.0.0.1',
    })),
    true,
  );

  assert.equal(isSameOriginLoopback(originRequest({ origin: 'http://evil.example' })), false);
  assert.equal(isSameOriginLoopback(originRequest({ origin: 'http://127.0.0.1:9999' })), false);
  assert.equal(isSameOriginLoopback(originRequest({ origin: 'null' })), false);
  assert.equal(isSameOriginLoopback(originRequest({ fetchSite: 'cross-site' })), false);
  assert.equal(
    isSameOriginLoopback(originRequest({
      host: 'localhost.evil.example:53436',
      origin: 'http://localhost.evil.example:53436',
    })),
    false,
  );
  assert.equal(
    isSameOriginLoopback(originRequest({
      host: '192.168.1.5:53436',
      origin: 'http://192.168.1.5:53436',
      remote: '192.168.1.5',
    })),
    false,
  );
  assert.equal(isSameOriginLoopback(originRequest({ host: null, origin: null })), false);
  assert.equal(isSameOriginLoopback(originRequest({ remote: '10.0.0.8' })), false);
  assert.equal(isSameOriginLoopback(originRequest({ remote: null })), false);
  assert.equal(
    isSameOriginLoopback({
      headers: { host: '127.0.0.1:1', origin: 'not a url' },
      socket: { remoteAddress: '127.0.0.1' },
    }),
    false,
  );
});

test('HTTP RPC bridge rejects forged/cross-site requests and drives human-only approval', async () => {
  await withSandbox({ settings: { mockDelayMs: 12, maxParallel: 2 } }, async ({ engine, workspace }) => {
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
    const url = `http://127.0.0.1:${port}/api/loopautogo/rpc`;

    const rpc = async (payload, {
      headers = {},
      clientHeader = true,
      method = 'POST',
      rawBody,
    } = {}) => {
      const requestHeaders = { 'content-type': 'application/json', ...headers };
      if (clientHeader) requestHeaders['x-loopautogo'] = '1';
      const response = await fetch(url, {
        method,
        headers: requestHeaders,
        body: method === 'GET' ? undefined : (rawBody ?? JSON.stringify(payload)),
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

    try {
      let response = await rpc({ action: 'state' }, { clientHeader: false });
      assert.equal(response.status, 403);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'MISSING_CLIENT_HEADER');

      response = await rpc({ action: 'state' }, { headers: { origin: 'http://evil.example' } });
      assert.equal(response.status, 403);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'FORBIDDEN_ORIGIN');

      response = await rpc({ action: 'state' }, { headers: { 'sec-fetch-site': 'cross-site' } });
      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'FORBIDDEN_ORIGIN');

      response = await rpc({ action: 'state' }, { headers: { 'content-type': 'text/plain' } });
      assert.equal(response.status, 415);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'CONTENT_TYPE');

      response = await rpc({ action: 'doesNotExist' });
      assert.equal(response.status, 400);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'UNKNOWN_ACTION');

      response = await rpc(null, { rawBody: '{broken json' });
      assert.equal(response.status, 400);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'INVALID_JSON');

      response = await rpc({ action: 'state' });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      assert.equal(response.body.value.settings.mockDelayMs, 12);
      assert.ok(Array.isArray(response.body.value.plans));
      assert.ok(Array.isArray(response.body.value.runs));
      assert.ok(response.body.value.providers.some((provider) => provider.id === 'mock'));
      assert.match(response.headers.get('cache-control'), /no-store/);

      const goal = '通过真实 HTTP bridge 完成审批';
      response = await rpc({
        action: 'generatePlan',
        goal,
        workspace,
        provider: 'mock',
        template: 'standard',
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      const plan = response.body.value;
      assert.ok(plan.id);
      assert.equal(plan.goal, goal);
      assert.equal(plan.nodes.length, 6);

      response = await rpc({ action: 'startRun', planId: plan.id });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      const runId = response.body.value.id;

      const getRun = async () => {
        const result = await rpc({ action: 'getRun', runId });
        assert.equal(result.status, 200);
        assert.equal(result.body.ok, true);
        return result.body.value;
      };
      const waiting = await waitFor(async () => {
        const run = await getRun();
        return run.status === 'waiting_approval' ? run : null;
      }, {
        timeout: 7000,
        interval: 20,
        label: 'RPC-created run reaches human gate',
        details: async () => describeRun(await getRun()),
      });
      assert.equal(waiting.nodes.approval.status, 'waiting_approval');
      assert.equal(waiting.nodes.approval.gate.status, 'pending');
      assert.equal(waiting.finalReport, undefined);

      // A cross-site rejection is stopped before dispatch and must not alter the gate.
      response = await rpc(
        { action: 'rejectGate', runId, nodeId: 'approval', comment: '跨站退回企图' },
        { headers: { origin: 'http://evil.example' } },
      );
      assert.equal(response.status, 403);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'FORBIDDEN_ORIGIN');

      response = await rpc(
        { action: 'approveGate', runId, nodeId: 'approval', comment: '跨站通过企图' },
        { headers: { origin: 'http://evil.example' } },
      );
      assert.equal(response.status, 403);
      assert.equal(response.body.error.code, 'FORBIDDEN_ORIGIN');
      let unchanged = await getRun();
      assert.equal(unchanged.status, 'waiting_approval');
      assert.equal(unchanged.nodes.approval.gate.status, 'pending');
      assert.deepEqual(unchanged.gateHistory, []);

      response = await rpc({ action: 'rejectGate', runId, nodeId: 'approval', comment: '' });
      assert.equal(response.status, 400);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'REWORK_COMMENT_REQUIRED');

      response = await rpc({ action: 'rejectGate', runId, nodeId: 'approval', comment: '   ' });
      assert.equal(response.status, 400);
      assert.equal(response.body.error.code, 'REWORK_COMMENT_REQUIRED');

      response = await rpc({ action: 'rejectGate', runId, nodeId: 'approval', comment: 123 });
      assert.equal(response.status, 400);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'BAD_REQUEST');

      response = await rpc({
        action: 'rejectGate',
        runId,
        nodeId: 'approval',
        comment: '过'.repeat(4001),
      });
      assert.equal(response.status, 400);
      assert.equal(response.body.ok, false);
      assert.equal(response.body.error.code, 'BAD_REQUEST');

      unchanged = await getRun();
      assert.equal(unchanged.status, 'waiting_approval');
      assert.equal(unchanged.nodes.approval.gate.status, 'pending');
      assert.deepEqual(unchanged.gateHistory, []);
      assert.deepEqual(unchanged.reworkFeedback, {});

      response = await rpc({
        action: 'approveGate',
        runId,
        nodeId: 'approval',
        comment: 'LGTM over HTTP',
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      assert.equal(response.body.value.nodes.approval.gate.status, 'approved');
      assert.equal(response.body.value.nodes.approval.gate.comment, 'LGTM over HTTP');

      const succeeded = await waitFor(async () => {
        const run = await getRun();
        return run.status === 'succeeded' ? run : null;
      }, {
        timeout: 7000,
        interval: 20,
        label: 'HTTP-approved run succeeds',
        details: async () => describeRun(await getRun()),
      });
      assert.ok(succeeded.finalReport);
      for (const node of Object.values(succeeded.nodes)) assert.equal(node.status, 'succeeded');

      response = await rpc({
        action: 'readArtifact',
        runId,
        artifactId: succeeded.finalReport.id,
      });
      assert.equal(response.status, 200);
      assert.equal(response.body.ok, true);
      assert.equal(response.body.value.textual, true);
      assert.equal(response.body.value.name, 'FINAL_REPORT.md');
      assert.ok(path.isAbsolute(response.body.value.path));
      assert.ok(response.body.value.text.includes(goal));
      assert.ok(response.body.value.text.includes('LGTM over HTTP'));
      assert.ok(response.body.value.text.includes('reporter/attempt-1/05-delivery.md'));
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(() => resolve()));
    }
  });
});

test('the model-facing tool can plan/run/read artifacts but has no approval capability', async () => {
  await withSandbox({ settings: { mockDelayMs: 8, maxParallel: 2 } }, async ({ engine, workspace }) => {
    const tool = createLoopAutoGoTool({ engine, ctx: {} });
    const actions = tool.parameters.properties.action.enum;
    const controlOps = tool.parameters.properties.op.enum;
    assert.ok(actions.includes('plan_from_conversation'));
    for (const forbidden of ['approveGate', 'rejectGate', 'approve', 'reject']) {
      assert.ok(!actions.includes(forbidden), `tool action enum must not contain ${forbidden}`);
    }
    assert.equal(actions.some((action) => /approve|reject/i.test(action)), false);
    assert.equal(controlOps.some((op) => /approve|reject/i.test(op)), false);
    assert.deepEqual(controlOps, ['pause', 'resume', 'cancel', 'retry']);
    assert.match(tool.description, /cannot approve/i);
    assert.match(tool.description, /NEVER auto-approve/i);
    assert.match(tool.description, /Human approval/i);

    const exec = {
      agent: {
        id: 'session-tool-test',
        session: {
          id: 'session-tool-test',
          events: [
            {
              type: 'user/message',
              time: 1,
              data: {
                source: { kind: 'user' },
                content: [{ type: 'text', text: '请实现一个带人工审批的演示功能' }],
              },
            },
            {
              type: 'user/message',
              time: 2,
              data: {
                source: { kind: 'runtime-context' },
                content: 'RUNTIME_CONTEXT_MUST_NOT_BE_INCLUDED',
              },
            },
            {
              type: 'user/message',
              time: 3,
              data: {
                source: { kind: 'approval' },
                content: 'APPROVAL_POLICY_MUST_NOT_BE_INCLUDED',
              },
            },
            {
              type: 'assistant/message',
              time: 4,
              data: { source: { kind: 'assistant' }, content: 'ASSISTANT_TEXT_MUST_NOT_BE_INCLUDED' },
            },
          ],
        },
      },
    };

    const planned = await tool.execute({
      action: 'plan_from_conversation',
      workspace,
      provider: 'mock',
      start: false,
    }, exec);
    assert.ok(planned.planId);
    assert.equal(planned.run, undefined, 'start:false must not create a run');
    const storedPlan = await engine.getPlan(planned.planId);
    assert.equal(storedPlan.source.kind, 'conversation');
    assert.equal(storedPlan.source.sessionId, 'session-tool-test');
    assert.match(storedPlan.conversationContext, /请实现一个带人工审批的演示功能/);
    assert.match(storedPlan.goal, /请实现一个带人工审批的演示功能/);
    for (const forbiddenText of [
      'RUNTIME_CONTEXT_MUST_NOT_BE_INCLUDED',
      'APPROVAL_POLICY_MUST_NOT_BE_INCLUDED',
      'ASSISTANT_TEXT_MUST_NOT_BE_INCLUDED',
    ]) {
      assert.ok(!storedPlan.conversationContext.includes(forbiddenText));
    }
    assert.ok((await engine.listRuns()).length === 0);

    // A delegated sub-agent sees only an agent-message turn; it must still be able to plan.
    const delegated = await tool.execute({
      action: 'plan_from_conversation',
      workspace,
      provider: 'mock',
      start: false,
    }, {
      agent: {
        id: 'delegated-child-agent',
        session: {
          id: 'delegated-child-agent',
          events: [
            {
              type: 'user/message',
              time: 10,
              data: {
                source: { kind: 'agent-message' },
                content: 'Agent lead sent a message:\n\n请完成委派子任务并回报证据',
              },
            },
            {
              type: 'user/message',
              time: 11,
              data: { source: { kind: 'runtime-context' }, content: 'CHILD_RUNTIME_ONLY' },
            },
          ],
        },
      },
    });
    assert.ok(delegated.planId);
    const delegatedPlan = await engine.getPlan(delegated.planId);
    assert.equal(delegatedPlan.source.kind, 'conversation');
    assert.equal(delegatedPlan.source.sessionId, 'delegated-child-agent');
    assert.match(delegatedPlan.conversationContext, /请完成委派子任务并回报证据/);
    assert.match(delegatedPlan.goal, /请完成委派子任务并回报证据/);
    assert.ok(!delegatedPlan.conversationContext.includes('Agent lead sent a message'));
    assert.ok(!delegatedPlan.conversationContext.includes('CHILD_RUNTIME_ONLY'));
    assert.ok((await engine.listRuns()).length === 0);

    const started = await tool.execute({
      action: 'plan_from_conversation',
      conversation: '实现需要人工审核后才能交付的功能',
      workspace,
      provider: 'mock',
      start: true,
    }, exec);
    assert.ok(started.run?.id);
    assert.match(started.next, /人工/);
    const runId = started.run.id;
    const waiting = await waitForRun(engine, runId, (run) => run.status === 'waiting_approval', {
      label: 'tool-created run must stop at the human gate',
    });
    assert.equal(waiting.status, 'waiting_approval');
    assert.notEqual(waiting.status, 'succeeded');
    assert.equal(waiting.nodes.approval.gate.status, 'pending');

    for (const action of ['approveGate', 'rejectGate', 'approve', 'reject']) {
      await assertError(
        () => tool.execute({ action, runId, nodeId: 'approval', comment: 'tool 伪造审批' }, exec),
        'BAD_REQUEST',
      );
    }
    await assertError(
      () => tool.execute({ action: 'control', runId, op: 'approve' }, exec),
      'INVALID_OPERATION',
    );
    let status = await tool.execute({ action: 'status', runId }, exec);
    assert.equal(status.run.status, 'waiting_approval', 'tool attempts must not approve the gate');
    assert.ok(status.run.pendingGates.some((gate) => gate.nodeId === 'approval'));
    const stillWaiting = await engine.getRun(runId);
    assert.equal(stillWaiting.nodes.approval.gate.status, 'pending');
    assert.deepEqual(stillWaiting.gateHistory, []);

    // Approval is available here only through the UI-facing engine method (the bridge test above).
    await engine.approveGate(runId, 'approval', '用户通过 UI 审批');
    const done = await waitForRun(engine, runId, (run) => run.status === 'succeeded', {
      label: 'user approval through UI path lets run finish',
    });
    assert.ok(done.finalReport);

    status = await tool.execute({ action: 'status', runId }, exec);
    assert.equal(status.run.status, 'succeeded');
    assert.equal(status.run.finalReport.id, done.finalReport.id);
    assert.ok(status.run.nodes.some((node) => node.id === 'approval' && node.status === 'succeeded'));

    const statusWithoutId = await tool.execute({ action: 'status' }, exec);
    assert.ok(statusWithoutId.runs.some((run) => run.id === runId));
    assert.ok(statusWithoutId.plans.some((plan) => plan.id === planned.planId));

    const listed = await tool.execute({ action: 'list' }, exec);
    assert.ok(listed.runs.some((run) => run.id === runId && run.status === 'succeeded'));
    assert.ok(listed.plans.some((plan) => plan.id === planned.planId));
    assert.ok(listed.providers.some((provider) => provider.id === 'mock' && provider.available));

    const artifactListing = await tool.execute({ action: 'artifacts', runId }, exec);
    assert.equal(artifactListing.runId, runId);
    assert.equal(artifactListing.status, 'succeeded');
    assert.ok(artifactListing.artifacts.some((artifact) => artifact.id === done.finalReport.id && artifact.kind === 'report'));
    assert.ok(artifactListing.artifacts.every((artifact) => artifact.id && artifact.relativePath));

    const read = await tool.execute({
      action: 'read_artifact',
      runId,
      artifactId: done.finalReport.id,
    }, exec);
    assert.equal(read.id, done.finalReport.id);
    assert.equal(read.textual, true);
    assert.equal(read.truncated, false);
    assert.ok(path.isAbsolute(read.path));
    assert.ok(read.text.includes('实现需要人工审核后才能交付的功能'));
    assert.ok(read.text.includes('用户通过 UI 审批'));
    assert.equal(read.binaryOmitted, undefined);

    await assertError(
      () => tool.execute({ action: 'read_artifact', runId, artifactId: 'missing-artifact' }, exec),
      'ARTIFACT_NOT_FOUND',
      { status: 404 },
    );
  });
});
