import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import {
  BUILTIN_TEMPLATE_IDS,
  builtinTemplateSummaries,
} from '../src/templates.js';
import { generatePlanFromBrief, validateWorkflow } from '../src/planner.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';
import {
  withSandbox,
  sleep,
  waitForRun,
  assertError,
  describeRun,
} from './helpers.js';

const FIXTURE_WORKSPACE = path.join(os.tmpdir(), 'loopautogo-validation-fixture');

// The exact shape the 0.2.0 built-ins are expected to expose. `gates` records
// the immediate upstream dependency, not the transitive closure added by
// validateWorkflow.
const BUILTINS = Object.freeze({
  standard: {
    name: '标准交付', tags: ['balanced', 'parallel-review'],
    nodes: ['architect', 'builder', 'tester', 'reviewer', 'reporter', 'approval'],
    gates: { approval: { from: 'reporter', rejectTo: 'builder', checklist: 4, requireComment: false } },
  },
  quick: {
    name: '快速执行', tags: ['fast'],
    nodes: ['builder', 'reporter', 'approval'],
    gates: { approval: { from: 'reporter', rejectTo: 'builder', checklist: 4, requireComment: false } },
  },
  bugfix: {
    name: '缺陷修复', tags: ['bug', 'regression', 'plan-gate'],
    nodes: ['triage', 'fix_approval', 'builder', 'tester', 'reviewer', 'reporter', 'approval'],
    gates: {
      fix_approval: { from: 'triage', rejectTo: 'triage', checklist: 4, requireComment: true },
      approval: { from: 'reporter', rejectTo: 'builder', checklist: 4, requireComment: false },
    },
  },
  'feature-spec': {
    name: '规格驱动特性', tags: ['spec-driven', 'plan-gate', 'tdd'],
    nodes: ['specifier', 'architect', 'plan_approval', 'builder', 'tester', 'reviewer', 'reporter', 'acceptance'],
    gates: {
      plan_approval: { from: 'architect', rejectTo: 'architect', checklist: 4, requireComment: true },
      acceptance: { from: 'reporter', rejectTo: 'builder', checklist: 4, requireComment: false },
    },
  },
  'review-only': {
    name: '只读多视角评审', tags: ['read-only', 'parallel-review', 'pr'],
    nodes: ['code_review', 'test_review', 'security_review', 'lead_reviewer', 'triage_decision'],
    gates: {
      triage_decision: { from: 'lead_reviewer', rejectTo: 'code_review', checklist: 4, requireComment: true },
    },
  },
  'test-hardening': {
    name: '测试加固', tags: ['testing', 'plan-gate', 'regression'],
    nodes: ['coverage_audit', 'test_plan', 'test_author', 'test_verifier', 'reviewer', 'reporter', 'approval'],
    gates: {
      test_plan: { from: 'coverage_audit', rejectTo: 'coverage_audit', checklist: 3, requireComment: true },
      approval: { from: 'reporter', rejectTo: 'test_author', checklist: 4, requireComment: false },
    },
  },
  refactor: {
    name: '安全重构', tags: ['refactor', 'plan-gate', 'regression'],
    nodes: ['baseline', 'plan_gate', 'refactorer', 'tester', 'reviewer', 'reporter', 'approval'],
    gates: {
      plan_gate: { from: 'baseline', rejectTo: 'baseline', checklist: 4, requireComment: true },
      approval: { from: 'reporter', rejectTo: 'refactorer', checklist: 4, requireComment: false },
    },
  },
  'release-ready': {
    name: '发布就绪检查', tags: ['release', 'read-only', 'risk-gate'],
    nodes: ['change_audit', 'verifier', 'security_check', 'release_notes', 'release_approval'],
    gates: {
      release_approval: { from: 'release_notes', rejectTo: 'release_notes', checklist: 4, requireComment: true },
    },
  },
  'security-audit': {
    name: '安全审计', tags: ['security', 'read-only', 'risk-gate'],
    nodes: ['threat_model', 'code_audit', 'dependency_audit', 'risk_synthesis', 'security_acceptance'],
    gates: {
      security_acceptance: { from: 'risk_synthesis', rejectTo: 'risk_synthesis', checklist: 4, requireComment: true },
    },
  },
  'docs-maintenance': {
    name: '文档维护', tags: ['docs', 'parallel-review'],
    nodes: ['doc_audit', 'doc_writer', 'accuracy_review', 'readability_review', 'reporter', 'approval'],
    gates: {
      approval: { from: 'reporter', rejectTo: 'doc_writer', checklist: 4, requireComment: false },
    },
  },
});

function assertValidDag(plan, label) {
  assert.ok(Array.isArray(plan.nodes), `${label}: nodes must be an array`);
  assert.ok(Array.isArray(plan.edges), `${label}: edges must be an array`);
  const byId = new Map(plan.nodes.map((node) => [node.id, node]));
  assert.equal(byId.size, plan.nodes.length, `${label}: duplicate node IDs`);

  const edgeKeys = new Set();
  for (const edge of plan.edges) {
    assert.ok(byId.has(edge.from), `${label}: edge from missing node ${edge.from}`);
    assert.ok(byId.has(edge.to), `${label}: edge to missing node ${edge.to}`);
    assert.notEqual(edge.from, edge.to, `${label}: self edge ${edge.from}`);
    const key = `${edge.from}->${edge.to}`;
    assert.ok(!edgeKeys.has(key), `${label}: duplicate edge ${key}`);
    edgeKeys.add(key);
  }

  for (const node of plan.nodes) {
    assert.ok(Array.isArray(node.dependsOn), `${label}/${node.id}: dependsOn must be an array`);
    assert.equal(new Set(node.dependsOn).size, node.dependsOn.length, `${label}/${node.id}: duplicate dependency`);
    for (const dep of node.dependsOn) {
      assert.ok(byId.has(dep), `${label}/${node.id}: unknown dependency ${dep}`);
      assert.notEqual(dep, node.id, `${label}/${node.id}: self dependency`);
      assert.ok(edgeKeys.has(`${dep}->${node.id}`), `${label}/${node.id}: missing edge from declared dependency ${dep}`);
    }
    if (node.type === 'human_gate') {
      assert.ok(node.rejectTo, `${label}/${node.id}: gate must have a rejectTo target`);
      assert.ok(byId.has(node.rejectTo), `${label}/${node.id}: unknown rejectTo ${node.rejectTo}`);
      const target = byId.get(node.rejectTo);
      assert.notEqual(target.type, 'human_gate', `${label}/${node.id}: cannot reject to a human gate`);
      const seen = new Set();
      const pending = [...node.dependsOn];
      while (pending.length) {
        const id = pending.pop();
        if (seen.has(id)) continue;
        seen.add(id);
        pending.push(...byId.get(id).dependsOn);
      }
      assert.ok(seen.has(node.rejectTo), `${label}/${node.id}: rejectTo ${node.rejectTo} is not an ancestor`);
      assert.ok(node.checklist.length > 0, `${label}/${node.id}: gate checklist is empty`);
      assert.ok(node.instructions.trim().length > 0, `${label}/${node.id}: gate instructions empty`);
    } else {
      assert.equal(node.checklist, undefined, `${label}/${node.id}: non-gate carries checklist`);
    }
  }

  // Kahn's algorithm over the explicit edge list proves the serialized graph is acyclic.
  const indegree = new Map(plan.nodes.map((node) => [node.id, 0]));
  const children = new Map(plan.nodes.map((node) => [node.id, []]));
  for (const edge of plan.edges) {
    indegree.set(edge.to, indegree.get(edge.to) + 1);
    children.get(edge.from).push(edge.to);
  }
  const queue = [...indegree].filter(([, count]) => count === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift();
    visited += 1;
    for (const child of children.get(id)) {
      const remaining = indegree.get(child) - 1;
      indegree.set(child, remaining);
      if (remaining === 0) queue.push(child);
    }
  }
  assert.equal(visited, plan.nodes.length, `${label}: graph contains a cycle`);
}

function gateWorkflow(gateOverrides = {}) {
  return {
    title: '人工关口校验',
    goal: '验证 checklist 与审批意见契约',
    workspace: FIXTURE_WORKSPACE,
    template: 'custom',
    policy: { maxParallel: 2, maxAttempts: 1, allowScripts: false },
    nodes: [
      {
        id: 'build', title: '实现', type: 'agent', role: 'builder', provider: 'mock',
        instructions: '完成实现', dependsOn: [],
      },
      {
        id: 'review', title: '人工验收', type: 'human_gate', role: 'human',
        dependsOn: ['build'], rejectTo: 'build', instructions: '逐项检查后作出决定',
        ...gateOverrides,
      },
    ],
    edges: [],
  };
}

function expectInvalidWorkflow(raw, pattern, settings = DEFAULT_SETTINGS) {
  assert.throws(
    () => validateWorkflow(raw, { settings }),
    (error) => {
      assert.equal(error.code, 'INVALID_WORKFLOW', `expected INVALID_WORKFLOW, got ${error.code}: ${error.message}`);
      if (pattern) assert.match(error.message, pattern);
      return true;
    },
  );
}

function simpleCustomWorkflow() {
  return {
    title: '示例自定义模板',
    goal: '占位目标',
    workspace: FIXTURE_WORKSPACE,
    policy: { maxParallel: 2, maxAttempts: 1, allowScripts: false },
    nodes: [
      {
        id: 'writer', title: '编写内容', type: 'agent', role: 'builder', provider: 'auto',
        instructions: '完成工作', dependsOn: [],
        artifacts: [{ id: 'draft', name: '草稿', path: 'draft.md' }],
      },
    ],
    edges: [],
  };
}

function richCustomWorkflow() {
  return {
    title: '模板骨架标题',
    goal: '模板占位目标',
    workspace: FIXTURE_WORKSPACE,
    policy: { maxParallel: 4, nodeTimeoutSec: 45, maxAttempts: 2, allowScripts: false },
    nodes: [
      {
        id: 'plan', title: '规划 {{title}}', type: 'agent', role: 'architect', provider: 'auto',
        dependsOn: [],
        instructions: '围绕 {{goal}} 制定可执行方案。\n对话依据：{{conversation}}',
        artifacts: [{ id: 'plan', name: '{{title}}方案', path: '01-plan.md' }],
      },
      {
        id: 'plan_gate', title: '确认 {{title}}', type: 'human_gate', role: 'human',
        dependsOn: ['plan'], rejectTo: 'plan',
        instructions: '审核 {{title}}：{{goal}}；原始要求：{{conversation}}',
        checklist: [
          '{{title}} 的范围与验收标准已确认',
          '方案覆盖目标：{{goal}}',
          '已考虑对话约束：{{conversation}}',
        ],
        requireComment: true,
      },
      {
        id: 'build', title: '实现 {{goal}}', type: 'agent', role: 'builder', provider: 'codex',
        dependsOn: ['plan_gate'],
        instructions: '按照 {{title}} 方案实现 {{goal}}，遵守对话约束：{{conversation}}',
        artifacts: [{ id: 'changes', name: '{{title}}实现说明', path: '02-build.md' }],
      },
    ],
    edges: [{ from: 'plan', to: 'plan_gate' }, { from: 'plan_gate', to: 'build' }],
  };
}

test('built-in template catalog exposes ten localized templates with stable metadata', () => {
  const expectedIds = Object.keys(BUILTINS);
  assert.deepEqual([...BUILTIN_TEMPLATE_IDS], expectedIds);
  assert.equal(expectedIds.length, 10);

  const summaries = builtinTemplateSummaries();
  assert.deepEqual(summaries.map((item) => item.id), expectedIds);
  for (const summary of summaries) {
    const expected = BUILTINS[summary.id];
    assert.equal(summary.builtin, true, `${summary.id}: builtin flag`);
    assert.equal(summary.name.zh, expected.name, `${summary.id}: zh name`);
    assert.ok(summary.name.en && summary.name.en.trim(), `${summary.id}: missing English name`);
    assert.ok(summary.description.zh.trim() && summary.description.en.trim(), `${summary.id}: missing description`);
    assert.ok(summary.bestFor.zh.trim() && summary.bestFor.en.trim(), `${summary.id}: missing bestFor`);
    assert.deepEqual(summary.tags, expected.tags, `${summary.id}: tags`);
    assert.equal(summary.nodeCount, expected.nodes.length, `${summary.id}: node count`);
    assert.equal(summary.gateCount, Object.keys(expected.gates).length, `${summary.id}: gate count`);
  }

  // Catalog snapshots must not leak shared mutable metadata between consumers.
  const first = builtinTemplateSummaries();
  first[0].tags.push('mutated-by-caller');
  first[0].name.zh = '污染';
  const second = builtinTemplateSummaries();
  assert.deepEqual(second[0].tags, BUILTINS.standard.tags);
  assert.equal(second[0].name.zh, BUILTINS.standard.name);
});

test('all ten built-ins generate acyclic plans with the expected stages, gates, and checklists', () => {
  for (const id of BUILTIN_TEMPLATE_IDS) {
    const expected = BUILTINS[id];
    const plan = generatePlanFromBrief({
      template: id,
      goal: `为 ${id} 模板交付可验证的目标`,
      conversation: '用户：保持范围清晰并给出验证证据。',
      workspace: FIXTURE_WORKSPACE,
      maxParallel: 3,
      maxAttempts: 2,
      nodeTimeoutSec: 120,
    }, DEFAULT_SETTINGS);
    assert.equal(plan.template, id, `${id}: template id not retained`);
    assert.equal(plan.goal, `为 ${id} 模板交付可验证的目标`);
    assert.deepEqual(plan.nodes.map((node) => node.id), expected.nodes, `${id}: stages/order`);
    assertValidDag(plan, id);
    assert.doesNotThrow(() => validateWorkflow(plan, { settings: DEFAULT_SETTINGS }), `${id}: serialized plan should revalidate`);

    for (const node of plan.nodes) {
      const gate = expected.gates[node.id];
      if (!gate) {
        assert.equal(node.type, 'agent', `${id}/${node.id}: expected agent`);
        assert.equal(node.checklist, undefined, `${id}/${node.id}: agent unexpectedly has checklist`);
        assert.ok(node.instructions.trim(), `${id}/${node.id}: missing instructions`);
        assert.ok(Array.isArray(node.artifacts) && node.artifacts.length > 0, `${id}/${node.id}: missing artifacts`);
        continue;
      }
      assert.equal(node.type, 'human_gate', `${id}/${node.id}: expected human gate`);
      assert.ok(node.dependsOn.includes(gate.from), `${id}/${node.id}: missing direct upstream ${gate.from}`);
      assert.equal(node.rejectTo, gate.rejectTo, `${id}/${node.id}: rejectTo`);
      assert.equal(node.requireComment === true, gate.requireComment, `${id}/${node.id}: requireComment`);
      assert.ok(Array.isArray(node.checklist), `${id}/${node.id}: checklist missing`);
      assert.equal(node.checklist.length, gate.checklist, `${id}/${node.id}: checklist length`);
      assert.equal(new Set(node.checklist).size, node.checklist.length, `${id}/${node.id}: duplicate checklist entry`);
      for (const item of node.checklist) {
        assert.equal(typeof item, 'string');
        assert.ok(item.trim().length > 0 && item.length <= 300, `${id}/${node.id}: invalid checklist entry`);
      }
    }
    assert.equal(plan.policy.maxParallel, 3);
    assert.equal(plan.policy.maxAttempts, 2);
    assert.equal(plan.policy.nodeTimeoutSec, 120);

    const second = generatePlanFromBrief({ template: id, goal: '第二个独立目标', workspace: FIXTURE_WORKSPACE }, DEFAULT_SETTINGS);
    assert.notEqual(plan.nodes, second.nodes, `${id}: plan calls must not share nodes arrays`);
    assert.notEqual(plan.nodes[0], second.nodes[0], `${id}: plan calls must not share node objects`);
  }
});

test('includeApproval:false removes every gate and reconnects dependencies for all built-ins', () => {
  for (const id of BUILTIN_TEMPLATE_IDS) {
    const expected = BUILTINS[id];
    const original = generatePlanFromBrief({
      template: id, goal: '比较默认与无人工关口计划', workspace: FIXTURE_WORKSPACE,
    }, DEFAULT_SETTINGS);
    const stripped = generatePlanFromBrief({
      template: id, goal: '比较默认与无人工关口计划', workspace: FIXTURE_WORKSPACE,
      includeApproval: false,
    }, DEFAULT_SETTINGS);
    assertValidDag(stripped, `${id}/includeApproval:false`);

    const removed = new Set(original.nodes.filter((node) => node.type === 'human_gate').map((node) => node.id));
    assert.deepEqual([...removed].sort(), Object.keys(expected.gates).sort(), `${id}: removed gates`);
    assert.deepEqual(stripped.nodes.map((node) => node.id), expected.nodes.filter((nodeId) => !removed.has(nodeId)), `${id}: remaining node order`);
    assert.ok(stripped.nodes.every((node) => node.type === 'agent'), `${id}: non-agent node remained without gate`);
    assert.ok(stripped.nodes.every((node) => !('rejectTo' in node)), `${id}: rejectTo leaked onto an agent`);
    for (const node of stripped.nodes) {
      assert.ok(!node.dependsOn.some((dep) => removed.has(dep)), `${id}/${node.id}: still depends on removed gate`);
      assert.ok(!node.dependsOn.some((dep) => dep === node.id), `${id}/${node.id}: self dependency`);
    }
    for (const edge of stripped.edges) {
      assert.ok(!removed.has(edge.from) && !removed.has(edge.to), `${id}: edge still references removed gate`);
      assert.ok(stripped.nodes.some((node) => node.id === edge.from) && stripped.nodes.some((node) => node.id === edge.to));
    }
    // Dependencies that did not point at a gate must not disappear. This also
    // checks reconnection in the dual-gate templates.
    for (const node of stripped.nodes) {
      const originalNode = original.nodes.find((item) => item.id === node.id);
      for (const dep of originalNode.dependsOn.filter((depId) => !removed.has(depId))) {
        assert.ok(node.dependsOn.includes(dep), `${id}/${node.id}: lost non-gate dependency ${dep}`);
      }
    }
    if (id === 'bugfix') {
      assert.ok(stripped.nodes.find((node) => node.id === 'builder').dependsOn.includes('triage'));
    }
    if (id === 'feature-spec') {
      const builder = stripped.nodes.find((node) => node.id === 'builder');
      assert.ok(builder.dependsOn.includes('specifier'));
      assert.ok(builder.dependsOn.includes('architect'));
    }
    if (id === 'test-hardening') {
      assert.ok(stripped.nodes.find((node) => node.id === 'test_author').dependsOn.includes('coverage_audit'));
    }
    if (id === 'refactor') {
      assert.ok(stripped.nodes.find((node) => node.id === 'refactorer').dependsOn.includes('baseline'));
    }
    if (id === 'docs-maintenance') {
      assert.ok(stripped.nodes.find((node) => node.id === 'doc_writer').dependsOn.includes('doc_audit'));
    }
  }
});

test('gate validation accepts and normalizes checklist boundaries and requireComment booleans', () => {
  const twelve = Array.from({ length: 12 }, (_, index) => `  检查项 ${index + 1}  `);
  twelve[0] = ` ${'验'.repeat(300)} `;
  const raw = gateWorkflow({ checklist: twelve, requireComment: true });
  const normalized = validateWorkflow(raw, { settings: DEFAULT_SETTINGS });
  const gate = normalized.nodes.find((node) => node.id === 'review');
  assert.equal(gate.checklist.length, 12);
  assert.equal(gate.checklist[0], '验'.repeat(300));
  assert.equal(gate.checklist[11], '检查项 12');
  assert.ok(gate.checklist.every((item) => item === item.trim()));
  assert.equal(gate.requireComment, true);

  const optional = validateWorkflow(gateWorkflow({ checklist: ['检查 A'], requireComment: false }), { settings: DEFAULT_SETTINGS });
  const optionalGate = optional.nodes.find((node) => node.id === 'review');
  assert.deepEqual(optionalGate.checklist, ['检查 A']);
  assert.equal(optionalGate.requireComment, undefined);

  const omitted = validateWorkflow(gateWorkflow({ checklist: [], requireComment: false }), { settings: DEFAULT_SETTINGS });
  const omittedGate = omitted.nodes.find((node) => node.id === 'review');
  assert.ok(!('checklist' in omittedGate), 'empty checklist should normalize to absent');
  assert.ok(!('requireComment' in omittedGate), 'false requireComment should normalize to absent');

  const noFields = validateWorkflow(gateWorkflow(), { settings: DEFAULT_SETTINGS });
  const plainGate = noFields.nodes.find((node) => node.id === 'review');
  assert.ok(!('checklist' in plainGate));
  assert.ok(!('requireComment' in plainGate));
});

test('gate checklist rejects non-arrays, non-strings, blank/overlong entries, and more than twelve entries', () => {
  for (const checklist of ['检查项', 42, true, null, { 0: '检查项' }]) {
    expectInvalidWorkflow(gateWorkflow({ checklist }), /checklist/);
  }
  for (const item of [42, null, true, ['嵌套'], { text: '检查项' }]) {
    expectInvalidWorkflow(gateWorkflow({ checklist: ['合法项', item] }), /checklist|字符串/);
  }
  for (const item of ['', '   ', '\t\n', 'x'.repeat(301), '超'.repeat(301)]) {
    expectInvalidWorkflow(gateWorkflow({ checklist: ['合法项', item] }), /checklist|1[–-]300|300/);
  }
  for (let count = 13; count <= 15; count += 1) {
    const checklist = Array.from({ length: count }, (_, index) => `检查项 ${index + 1}`);
    expectInvalidWorkflow(gateWorkflow({ checklist }), /checklist|12/);
  }
});

test('gate checklist rejects duplicate entries even when whitespace differs', () => {
  for (const checklist of [
    ['验收标准已确认', '验收标准已确认'],
    ['验收标准已确认', '  验收标准已确认  '],
    ['A', 'B', 'A', 'C'],
  ]) {
    expectInvalidWorkflow(gateWorkflow({ checklist }), /重复|checklist|最多/);
  }
});

test('checklist is forbidden on non-gate agents and script nodes regardless of its value', () => {
  const cases = [
    { name: 'nonempty agent', checklist: ['不得出现'], settings: DEFAULT_SETTINGS },
    { name: 'empty agent', checklist: [], settings: DEFAULT_SETTINGS },
    { name: 'string agent', checklist: '不得出现', settings: DEFAULT_SETTINGS },
    { name: 'number agent', checklist: 7, settings: DEFAULT_SETTINGS },
    { name: 'object agent', checklist: { item: '不得出现' }, settings: DEFAULT_SETTINGS },
  ];
  for (const entry of cases) {
    const raw = gateWorkflow();
    raw.nodes[0].checklist = entry.checklist;
    expectInvalidWorkflow(raw, /checklist.*(人工关口|gate)|人工关口.*checklist/, entry.settings);
  }

  const allowScripts = { ...DEFAULT_SETTINGS, allowScriptNodes: true };
  for (const checklist of [['脚本检查'], [], '脚本检查', 3]) {
    const raw = gateWorkflow();
    raw.policy.allowScripts = true;
    raw.nodes[0] = {
      id: 'build', title: '脚本', type: 'script', command: 'echo ok', dependsOn: [], checklist,
    };
    expectInvalidWorkflow(raw, /checklist.*(人工关口|gate)|人工关口.*checklist/, allowScripts);
  }
});

test('requireComment validation rejects non-booleans on gates and true on non-gates', () => {
  for (const requireComment of ['true', 'false', 1, 0, null, {}, []]) {
    expectInvalidWorkflow(gateWorkflow({ requireComment }), /requireComment|布尔/);
  }
  const rawAgent = gateWorkflow();
  rawAgent.nodes[0].requireComment = true;
  expectInvalidWorkflow(rawAgent, /requireComment.*(人工关口|gate)|人工关口.*requireComment/);

  const allowScripts = { ...DEFAULT_SETTINGS, allowScriptNodes: true };
  const rawScript = gateWorkflow();
  rawScript.policy.allowScripts = true;
  rawScript.nodes[0] = { id: 'build', title: '脚本', type: 'script', command: 'echo ok', dependsOn: [], requireComment: true };
  expectInvalidWorkflow(rawScript, /requireComment.*(人工关口|gate)|人工关口.*requireComment/, allowScripts);

  // false on a non-gate is not the forbidden truthy gate-only flag and should not crash.
  const rawFalse = gateWorkflow();
  rawFalse.nodes[0].requireComment = false;
  assert.doesNotThrow(() => validateWorkflow(rawFalse, { settings: DEFAULT_SETTINGS }));
});

test('custom template CRUD validates input, updates in place, persists, and rejects built-in mutation/lookup', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 5 } }, async ({ engine, newEngine }) => {
    assert.equal((await engine.listTemplates()).length, 10);
    await assertError(() => engine.getCustomTemplate('standard'), 'BUILTIN_TEMPLATE_READONLY', { status: 409 });
    await assertError(() => engine.getCustomTemplate('missing-template'), 'TEMPLATE_NOT_FOUND', { status: 404 });
    await assertError(() => engine.deleteCustomTemplate('standard'), 'BUILTIN_TEMPLATE_READONLY', { status: 409 });
    await assertError(() => engine.deleteCustomTemplate('missing-template'), 'TEMPLATE_NOT_FOUND', { status: 404 });

    const original = richCustomWorkflow();
    const saved = await engine.saveCustomTemplate({
      id: 'team-delivery', title: '团队交付模板', description: '用于独立回归', workflow: original,
    });
    assert.equal(saved.id, 'team-delivery');
    assert.equal(saved.title, '团队交付模板');
    assert.equal(saved.nodeCount, 3);
    assert.equal(saved.gateCount, 1);
    assert.equal(typeof saved.createdAt, 'number');
    assert.equal(saved.workflow.nodes.length, 3);

    let listed = await engine.listTemplates();
    assert.equal(listed.length, 11);
    assert.equal(listed.filter((item) => item.id === 'team-delivery').length, 1);
    assert.ok(listed.find((item) => item.id === 'team-delivery'));

    await sleep(8);
    const updatedWorkflow = richCustomWorkflow();
    updatedWorkflow.nodes[0].instructions += '\n更新：附上回滚方案。';
    const updated = await engine.saveCustomTemplate({
      id: 'team-delivery', title: '团队交付模板 v2', description: '更新后的描述', workflow: updatedWorkflow,
    });
    assert.equal(updated.id, saved.id);
    assert.equal(updated.createdAt, saved.createdAt, 'updating must preserve createdAt');
    assert.ok(updated.updatedAt >= saved.updatedAt);
    assert.equal(updated.title, '团队交付模板 v2');
    assert.equal(updated.description, '更新后的描述');
    listed = await engine.listTemplates();
    assert.equal(listed.length, 11, 'updating the same id must not create a duplicate');
    assert.equal(listed.filter((item) => item.id === 'team-delivery').length, 1);
    const fromGet = await engine.getCustomTemplate('team-delivery');
    assert.equal(fromGet.title, '团队交付模板 v2');
    assert.match(fromGet.workflow.nodes[0].instructions, /回滚方案/);

    // A second engine reading the same dataDir must see the persisted record.
    const reloaded = await newEngine();
    const afterReload = await reloaded.getCustomTemplate('team-delivery');
    assert.equal(afterReload.title, '团队交付模板 v2');
    assert.equal(afterReload.description, '更新后的描述');
    assert.equal(afterReload.nodeCount, 3);
    assert.equal(afterReload.gateCount, 1);
    assert.match(afterReload.workflow.nodes[0].instructions, /回滚方案/);
    const reloadedList = await reloaded.listTemplates();
    assert.equal(reloadedList.length, 11);
    assert.ok(reloadedList.some((item) => item.id === 'team-delivery'));

    const valid = richCustomWorkflow();
    for (const title of ['', '   ', 'x'.repeat(81), 42, null]) {
      await assertError(() => engine.saveCustomTemplate({ id: 'should-not-exist', title, workflow: valid }), 'INVALID_TEMPLATE');
    }
    for (const id of ['Bad ID', 'bad/id', 'bad.id', '-leading', 'x'.repeat(41), '../escape']) {
      await assertError(() => engine.saveCustomTemplate({ id, title: '非法 ID', workflow: valid }), 'INVALID_TEMPLATE_ID');
    }
    await assertError(
      () => engine.saveCustomTemplate({ id: 'standard', title: '试图覆盖内置', workflow: valid }),
      'BUILTIN_TEMPLATE_READONLY', { status: 409 },
    );
    for (const workflow of [undefined, null, {}, { nodes: [] }, { nodes: 'bad', edges: [] }]) {
      await assertError(() => engine.saveCustomTemplate({ id: 'empty-flow', title: '空流程', workflow }), 'INVALID_WORKFLOW');
    }
    const huge = simpleCustomWorkflow();
    huge.nodes[0].instructions = '超'.repeat(30000);
    await assertError(
      () => engine.saveCustomTemplate({ id: 'huge-flow', title: '过大模板', workflow: huge }),
      'TEMPLATE_TOO_LARGE',
    );

    const invalidGate = richCustomWorkflow();
    invalidGate.nodes[0] = {
      id: 'plan', title: '非法关口', type: 'human_gate', role: 'human', dependsOn: [], rejectTo: 'plan',
      instructions: '错误自环', checklist: ['检查'],
    };
    invalidGate.edges = [];
    await assertError(
      () => engine.saveCustomTemplate({ id: 'bad-gate', title: '非法关口模板', workflow: invalidGate }),
      'INVALID_WORKFLOW',
    );
    const badChecklist = richCustomWorkflow();
    badChecklist.nodes[1].checklist = ['合法项', '   '];
    await assertError(
      () => engine.saveCustomTemplate({ id: 'bad-checklist', title: '非法清单模板', workflow: badChecklist }),
      'INVALID_WORKFLOW',
    );

    listed = await engine.listTemplates();
    assert.equal(listed.length, 11, 'failed saves must not add records');
    for (const badId of ['should-not-exist', 'empty-flow', 'huge-flow', 'bad-gate', 'bad-checklist', 'bad.id', '../escape']) {
      await assertError(() => engine.getCustomTemplate(badId), 'TEMPLATE_NOT_FOUND', { status: 404 });
    }

    const deleted = await engine.deleteCustomTemplate('team-delivery');
    assert.equal(deleted.id, 'team-delivery');
    listed = await engine.listTemplates();
    assert.equal(listed.length, 10);
    assert.ok(!listed.some((item) => item.id === 'team-delivery'));
    await assertError(() => engine.getCustomTemplate('team-delivery'), 'TEMPLATE_NOT_FOUND', { status: 404 });
    await assertError(() => engine.deleteCustomTemplate('team-delivery'), 'TEMPLATE_NOT_FOUND', { status: 404 });

    const fresh = await newEngine();
    assert.equal((await fresh.listTemplates()).length, 10);
    await assertError(() => fresh.getCustomTemplate('team-delivery'), 'TEMPLATE_NOT_FOUND', { status: 404 });
  });
});

test('custom templates enforce a fifty-record limit while still permitting updates at capacity', async () => {
  let nextId = 100;
  const idFactory = (prefix) => `${prefix}-${nextId++}`;
  await withSandbox({ settings: { defaultProvider: 'mock' }, engineOptions: { idFactory } }, async ({ engine }) => {
    const workflow = simpleCustomWorkflow();
    const ids = [];
    for (let index = 0; index < 50; index += 1) {
      const saved = await engine.saveCustomTemplate({ title: `批量模板 ${index + 1}`, workflow });
      ids.push(saved.id);
    }
    assert.deepEqual(ids, Array.from({ length: 50 }, (_, index) => `tpl-${100 + index}`));
    assert.equal((await engine.listTemplates()).length, 60);

    const atLimit = await engine.saveCustomTemplate({ id: ids[0], title: '容量内更新', description: '允许', workflow });
    assert.equal(atLimit.id, ids[0]);
    assert.equal(atLimit.title, '容量内更新');
    assert.equal((await engine.listTemplates()).length, 60);

    await assertError(
      () => engine.saveCustomTemplate({ title: '第五十一条', workflow }),
      'TEMPLATE_LIMIT', { status: 409 },
    );
    await assertError(
      () => engine.saveCustomTemplate({ id: 'another-flow', title: '第五十一条显式 ID', workflow }),
      'TEMPLATE_LIMIT', { status: 409 },
    );
    assert.equal((await engine.listTemplates()).length, 60);

    await engine.deleteCustomTemplate(ids[1]);
    assert.equal((await engine.listTemplates()).length, 59);
    const replacement = await engine.saveCustomTemplate({ title: '释放名额后的新模板', workflow });
    assert.equal(replacement.id, 'tpl-150');
    assert.equal((await engine.listTemplates()).length, 60);
  });
});

test('custom template generation expands placeholders, applies provider/policy overrides, and strips gates', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 5 } }, async ({ engine, workspace }) => {
    const saved = await engine.saveCustomTemplate({
      id: 'team-delivery', title: '团队交付', description: '占位符替换回归', workflow: richCustomWorkflow(),
    });
    assert.equal(saved.id, 'team-delivery');

    const goal = '实现登录限流';
    const conversation = '用户：每个 IP 每分钟最多十次，并返回剩余额度。';
    const title = '登录限流发布';
    const plan = await engine.generatePlan({ template: 'team-delivery', goal, conversation, title, workspace });
    assert.equal(plan.template, 'team-delivery');
    assert.equal(plan.templateName, '团队交付');
    assert.equal(plan.goal, goal);
    assert.equal(plan.title, title);
    assert.equal(plan.workspace, workspace);
    assert.equal(plan.conversationContext, conversation);
    assert.equal(plan.source.kind, 'conversation');
    assertValidDag(plan, 'custom rendered plan');
    const byId = Object.fromEntries(plan.nodes.map((node) => [node.id, node]));
    assert.deepEqual(Object.keys(byId), ['plan', 'plan_gate', 'build']);

    assert.equal(byId.plan.title, `规划 ${title}`);
    assert.equal(byId.plan.instructions, `围绕 ${goal} 制定可执行方案。\n对话依据：${conversation}`);
    assert.equal(byId.plan.artifacts[0].name, `${title}方案`);
    assert.equal(byId.plan.provider, 'mock', 'auto provider must receive the saved default provider');
    assert.equal(byId.plan_gate.title, `确认 ${title}`);
    assert.equal(byId.plan_gate.instructions, `审核 ${title}：${goal}；原始要求：${conversation}`);
    assert.deepEqual(byId.plan_gate.checklist, [
      `${title} 的范围与验收标准已确认`,
      `方案覆盖目标：${goal}`,
      `已考虑对话约束：${conversation}`,
    ]);
    assert.equal(byId.plan_gate.requireComment, true);
    assert.equal(byId.build.title, `实现 ${goal}`);
    assert.equal(byId.build.instructions, `按照 ${title} 方案实现 ${goal}，遵守对话约束：${conversation}`);
    assert.equal(byId.build.artifacts[0].name, `${title}实现说明`);
    assert.equal(byId.build.provider, 'codex', 'explicit provider must survive default substitution');
    assert.ok(!JSON.stringify(plan.nodes).includes('{{'), 'unexpanded placeholder remained in nodes');
    assert.equal(plan.policy.maxParallel, 4);
    assert.equal(plan.policy.nodeTimeoutSec, 45);
    assert.equal(plan.policy.maxAttempts, 2);

    const overridden = await engine.generatePlan({
      template: 'team-delivery', goal, conversation, title, workspace,
      provider: 'claude-code', maxParallel: 1, maxAttempts: 1, nodeTimeoutSec: 600,
    });
    const overrideNodes = Object.fromEntries(overridden.nodes.map((node) => [node.id, node]));
    assert.equal(overrideNodes.plan.provider, 'claude-code');
    assert.equal(overrideNodes.plan_gate.provider, undefined);
    assert.equal(overrideNodes.build.provider, 'codex', 'explicit template provider must not be overwritten');
    assert.equal(overridden.policy.maxParallel, 1);
    assert.equal(overridden.policy.maxAttempts, 1);
    assert.equal(overridden.policy.nodeTimeoutSec, 600);

    const lean = await engine.generatePlan({
      template: 'team-delivery', goal, conversation, workspace, includeApproval: false,
    });
    assertValidDag(lean, 'custom includeApproval:false');
    assert.deepEqual(lean.nodes.map((node) => node.id), ['plan', 'build']);
    assert.deepEqual(lean.nodes.find((node) => node.id === 'build').dependsOn, ['plan']);
    assert.deepEqual(lean.edges, [{ from: 'plan', to: 'build' }]);
    assert.equal(lean.nodes.some((node) => node.type === 'human_gate'), false);
    assert.equal(lean.policy.maxParallel, 4);

    await assertError(
      () => engine.generatePlan({ template: 'not-a-template', goal, workspace }),
      'INVALID_TEMPLATE',
    );
  });
});

test('requireComment gate rejects blank approvals without mutation, can reject for rework, then succeeds with a comment', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 15 } }, async ({ engine, workspace }) => {
    const raw = {
      title: '带意见验收',
      goal: '验证人工审批意见契约',
      workspace,
      policy: { maxParallel: 2, maxAttempts: 1, allowScripts: false },
      nodes: [
        {
          id: 'build', title: '实现', type: 'agent', role: 'builder', provider: 'mock',
          instructions: 'prepare', dependsOn: [],
          artifacts: [{ id: 'draft', name: '草稿', path: 'draft.md' }],
        },
        {
          id: 'review', title: '验收关口', type: 'human_gate', role: 'human',
          dependsOn: ['build'], rejectTo: 'build', instructions: '检查结果并填写意见',
          checklist: ['功能完整', '回归通过'], requireComment: true,
        },
        {
          id: 'finalize', title: '汇总交付', type: 'agent', role: 'reporter', provider: 'mock',
          dependsOn: ['review'], instructions: 'finalize',
          artifacts: [{ id: 'final', name: '终稿', path: 'final.md' }],
        },
      ],
      edges: [],
    };
    const plan = await engine.createPlanFromWorkflow(raw);
    const started = await engine.startRun(plan.id);
    const waiting = await waitForRun(
      engine, started.id,
      (run) => run.status === 'waiting_approval' && run.nodes.review?.status === 'waiting_approval' && run.nodes.review?.gate?.status === 'pending',
      { timeout: 8000 },
    );
    assert.equal(waiting.nodes.review.attempt, 1);
    assert.deepEqual(
      waiting.workflow.nodes.find((node) => node.id === 'review').checklist,
      ['功能完整', '回归通过'],
    );
    const before = await engine.getRun(started.id);

    for (const comment of ['', '   \n\t  ', null, undefined]) {
      await assertError(
        () => engine.approveGate(started.id, 'review', comment),
        'APPROVAL_COMMENT_REQUIRED',
      );
      const after = await engine.getRun(started.id);
      assert.equal(after.status, 'waiting_approval');
      assert.deepEqual(after.nodes, before.nodes, 'blank approval must not mutate node state');
      assert.deepEqual(after.gateHistory ?? [], before.gateHistory ?? [], 'blank approval must not record a decision');
      assert.equal(after.finalReport, before.finalReport);
    }

    await assertError(
      () => engine.rejectGate(started.id, 'review', { targetNodeId: 'build', comment: '  ' }),
      'REWORK_COMMENT_REQUIRED',
    );
    const rejected = await engine.rejectGate(started.id, 'review', {
      targetNodeId: 'build', comment: '请补充异常输入的边界测试',
    });
    assert.equal(rejected.nodes.review.gate, undefined, 'reject must clear the pending gate decision');
    assert.equal(rejected.nodes.review.status, 'pending');
    assert.equal(rejected.nodes.build.status, 'pending');

    const secondWait = await waitForRun(
      engine, started.id,
      (run) => run.status === 'waiting_approval'
        && run.nodes.review?.status === 'waiting_approval'
        && run.nodes.review?.gate?.status === 'pending'
        && run.nodes.review?.attempt === 2,
      { timeout: 8000 },
    );
    assert.equal(secondWait.nodes.review.attempt, 2);
    assert.equal(secondWait.nodes.build.attempt, 2);
    assert.ok(secondWait.reworkFeedback.build.some((entry) => entry.comment.includes('边界测试')));
    assert.deepEqual(
      secondWait.workflow.nodes.find((node) => node.id === 'review').checklist,
      ['功能完整', '回归通过'],
      'checklist survives rework',
    );

    const decided = await engine.approveGate(started.id, 'review', '  证据已核对，允许交付  ');
    assert.equal(decided.nodes.review.gate.status, 'approved');
    assert.equal(decided.nodes.review.gate.comment, '证据已核对，允许交付');
    const finished = await waitForRun(
      engine, started.id,
      (run) => run.status === 'succeeded' && run.nodes.finalize?.status === 'succeeded',
      { timeout: 8000 },
    );
    assert.equal(finished.finalReport?.kind, 'report');
    assert.equal(finished.finalReport?.name, 'FINAL_REPORT.md');
    assert.deepEqual(finished.gateHistory.map((entry) => entry.decision), ['rejected', 'approved']);
    assert.equal(finished.gateHistory[1].comment, '证据已核对，允许交付');
  });
});

test('deleting a custom template leaves existing plans and active runs intact and operable', async () => {
  await withSandbox({ settings: { defaultProvider: 'mock', mockDelayMs: 5 } }, async ({ engine, workspace }) => {
    const runtimeWorkflow = richCustomWorkflow();
    runtimeWorkflow.nodes.find((node) => node.id === 'build').provider = 'mock';
    await engine.saveCustomTemplate({ id: 'live-flow', title: '在用模板', workflow: runtimeWorkflow });
    const plan = await engine.generatePlan({
      template: 'live-flow', goal: '删除模板不破坏在途任务', conversation: '用户：删除模板后既有运行仍可审批。', workspace,
    });
    const started = await engine.startRun(plan.id);
    await waitForRun(
      engine, started.id,
      (run) => run.status === 'waiting_approval' && run.nodes.plan_gate?.status === 'waiting_approval',
      { timeout: 8000 },
    );
    const snapshot = await engine.getRun(started.id);

    await engine.deleteCustomTemplate('live-flow');
    await assertError(() => engine.getCustomTemplate('live-flow'), 'TEMPLATE_NOT_FOUND', { status: 404 });
    await assertError(
      () => engine.generatePlan({ template: 'live-flow', goal: '新计划不可再实例化', workspace }),
      'INVALID_TEMPLATE',
    );

    const oldPlan = await engine.getPlan(plan.id);
    assert.equal(oldPlan.id, plan.id);
    assert.equal(oldPlan.template, 'live-flow');
    assert.equal(oldPlan.nodes.length, 3);
    const oldRun = await engine.getRun(started.id);
    assert.equal(oldRun.status, 'waiting_approval');
    assert.equal(oldRun.planId, plan.id);
    assert.equal(oldRun.workflow.nodes.find((node) => node.id === 'plan_gate').requireComment, true);
    assert.deepEqual(oldRun.nodes, snapshot.nodes);

    await engine.approveGate(started.id, 'plan_gate', '旧计划仍按原模板审批通过');
    const completed = await waitForRun(
      engine, started.id,
      (run) => run.status === 'succeeded', { timeout: 8000 },
    );
    assert.equal(completed.nodes.plan_gate.status, 'succeeded');
    assert.equal(completed.nodes.build.status, 'succeeded');
    assert.ok(completed.finalReport, 'existing run should still finish after template deletion');
  });
});
