import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import path from 'node:path';
import { createRpcHandler } from '../src/bridge.js';
import { createLoopAutoGoTool } from '../src/tool.js';
import { withSandbox, waitForRun } from './helpers.js';
import { PRODUCT_VERSION } from '../src/version.js';

test('v0.3 RPC exposes metrics/diagnostics, template params/version and enforces checklist evidence', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 8, autoReworkMax: 0, maxTokensPerRun: 0 } }, async ({ engine, workspace }) => {
    const server = http.createServer(createRpcHandler({ engine, getConnection: () => ({ admit: () => ({ peer: { authenticated: true } }) }) }));
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
    const url = `http://127.0.0.1:${server.address().port}/api/loopautogo/rpc`;
    const rpc = async (action, payload = {}) => {
      const response = await fetch(url, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-loopautogo': '1' },
        body: JSON.stringify({ action, ...payload }),
      });
      return { status: response.status, ...(await response.json()) };
    };
    try {
      let result = await rpc('state');
      assert.equal(result.status, 200);
      assert.equal(result.value.settings.workspaceMode, 'auto');
      assert.equal(result.value.settings.idleTimeoutSec, 300);
      assert.equal(result.value.settings.autoReworkMax, 0);
      assert.equal(result.value.settings.maxTokensPerRun, 0);
      assert.ok(result.value.metrics);
      assert.equal(result.value.metrics.total, 0);
      assert.ok(result.value.templates.every((item) => Number.isInteger(item.version ?? 1)));

      const workflow = {
        title: '{{title}}', nodes: [
          { id: 'builder', title: '实现', type: 'agent', role: 'builder', provider: 'auto', instructions: '读者={{audience}}；目标={{goal}}', dependsOn: [], artifacts: [] },
          { id: 'approval', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['builder'], rejectTo: 'builder', instructions: '核对', checklist: ['结果可复现', '风险已记录'], requireChecklist: true },
        ], edges: [],
      };
      const params = [{ key: 'audience', label: '受众', required: true }];
      result = await rpc('saveTemplate', { title: 'RPC 参数模板', description: '用于验证参数', workflow, params });
      assert.equal(result.status, 200);
      assert.equal(result.value.version, 1);
      assert.equal(result.value.params[0].key, 'audience');
      const templateId = result.value.id;
      result = await rpc('getTemplate', { templateId });
      assert.equal(result.value.version, 1);
      assert.equal(result.value.params.length, 1);
      result = await rpc('saveTemplate', { templateId, title: 'RPC 参数模板 v2', description: '更新', workflow, params });
      assert.equal(result.value.version, 2);

      result = await rpc('generatePlan', { template: templateId, goal: '缺参数应拒绝', workspace });
      assert.equal(result.status, 400);
      assert.equal(result.error.code, 'TEMPLATE_VARIABLE_REQUIRED');
      result = await rpc('generatePlan', { template: templateId, goal: 'RPC 参数实例', workspace, provider: 'mock', variables: { audience: '验收人' } });
      assert.equal(result.status, 200);
      assert.equal(result.value.nodes[0].instructions, '读者=验收人；目标=RPC 参数实例');
      assert.equal(result.value.templateName, 'RPC 参数模板 v2');
      assert.equal(result.value.nodes[1].requireChecklist, true);
      const planId = result.value.id;

      result = await rpc('startRun', { planId });
      assert.equal(result.status, 200);
      let run = await waitForRun(engine, result.value.id, (current) => current.status === 'waiting_approval' ? current : null, { timeout: 10000 });
      result = await rpc('approveGate', { runId: run.id, nodeId: 'approval', comment: '通过' });
      assert.equal(result.status, 409);
      assert.equal(result.error.code, 'CHECKLIST_INCOMPLETE');
      result = await rpc('approveGate', { runId: run.id, nodeId: 'approval', comment: '已核对', checkedItems: ['结果可复现', '风险已记录'] });
      assert.equal(result.status, 200);
      assert.deepEqual(result.value.nodes.approval.gate.checkedItems, ['结果可复现', '风险已记录']);
      run = await waitForRun(engine, run.id, (current) => current.status === 'succeeded' ? current : null, { timeout: 10000 });

      result = await rpc('getMetrics');
      assert.equal(result.status, 200);
      assert.equal(result.value.total, 1);
      assert.equal(result.value.succeeded, 1);
      assert.ok(result.value.totalTokens > 0);
      result = await rpc('diagnostics', { runId: run.id });
      assert.equal(result.status, 200);
      assert.ok(result.value.traceId);
      assert.equal(result.value.status, 'succeeded');
      assert.equal(result.value.product, 'loopautogo');
      assert.equal(result.value.version, PRODUCT_VERSION);
      assert.ok(!JSON.stringify(result.value).includes('读者=验收人'), 'diagnostics must not dump prompts/content');
      result = await rpc('diagnostics', {});
      assert.equal(result.status, 200);
      assert.equal(result.value.product, 'loopautogo');
      assert.ok(result.value.providers.some((item) => item.id === 'mock' && item.available));

      const tool = createLoopAutoGoTool({ engine, ctx: {} });
      assert.ok(tool.parameters.properties.action.enum.includes('diagnostics'));
      assert.equal(tool.parameters.properties.action.enum.includes('approve'), false);
      const summary = await tool.execute({ action: 'diagnostics', runId: run.id }, {});
      assert.equal(summary.traceId, result.value.recentRuns[0]?.traceId ?? summary.traceId);
      const listed = await tool.execute({ action: 'templates' }, {});
      const saved = listed.templates.find((item) => item.id === templateId);
      assert.equal(saved.version, 2);
      assert.equal(saved.params[0].key, 'audience');
      const unsaved = await tool.execute({ action: 'save_template', title: 'Tool 参数', description: 'd', params: [{ key: 'env', default: 'dev' }], workflow }, {});
      assert.equal(unsaved.template.version, 1);
      assert.equal(unsaved.template.params[0].key, 'env');
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
