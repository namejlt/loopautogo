import test from 'node:test';
import assert from 'node:assert/strict';
import {
  extractConversation,
  generatePlanFromBrief,
  validateWorkflow,
  buildNodePrompt,
  topologicalLevels,
} from '../src/planner.js';
import { DEFAULT_SETTINGS } from '../src/settings.js';

function agentNode(id, extra = {}) {
  return {
    id,
    title: `节点 ${id}`,
    type: 'agent',
    role: 'builder',
    provider: 'mock',
    instructions: `完成 ${id} 的任务`,
    ...extra,
  };
}

function gateNode(id, dependsOn, extra = {}) {
  return {
    id,
    title: `关口 ${id}`,
    type: 'human_gate',
    role: 'human',
    instructions: '请审核',
    dependsOn,
    ...extra,
  };
}

function customWorkflow(overrides = {}) {
  return {
    title: '自定义编排',
    goal: '验证自定义工作流',
    workspace: '/tmp/loopautogo-workspace',
    template: 'custom',
    policy: { maxParallel: 2, maxAttempts: 2, allowScripts: false },
    nodes: [
      agentNode('a'),
      agentNode('b', { dependsOn: ['a'] }),
      gateNode('g', ['b'], { rejectTo: 'a' }),
    ],
    edges: [],
    ...overrides,
  };
}

function expectInvalid(raw, pattern, { settings = DEFAULT_SETTINGS, label } = {}) {
  assert.throws(
    () => validateWorkflow(raw, { settings }),
    (error) => {
      assert.equal(error.code, 'INVALID_WORKFLOW', `unexpected error: ${error.message}`);
      assert.match(error.message, pattern);
      return true;
    },
    label,
  );
}

test('extractConversation keeps only explicit user-sourced text and extracts text arrays', () => {
  const events = [
    {
      type: 'user/message',
      time: 10,
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '实现登录' },
          { type: 'image', source: 'ignored-image' },
          { type: 'text', text: '并补充测试' },
        ],
      },
    },
    { type: 'user/message', time: 11, data: { source: { kind: 'runtime-context' }, content: 'RUNTIME_ONLY' } },
    { type: 'user/message', time: 12, data: { source: { kind: 'approval' }, content: 'APPROVAL_ONLY' } },
    { type: 'user/message', time: 13, data: { source: { kind: 'system-reminder' }, content: '<system-reminder>reminder' } },
    {
      type: 'user/message',
      time: 14,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '<system-reminder>even user-sourced reminder</system-reminder>' }] },
    },
    { type: 'assistant/message', time: 15, data: { source: { kind: 'user' }, content: 'ASSISTANT_EVENT' } },
  ];

  assert.deepEqual(extractConversation(events), [
    { role: 'user', text: '实现登录\n并补充测试', at: 10 },
  ]);
});

test('extractConversation accepts delegated agent-message turns and strips the routing prefix', () => {
  const events = [
    {
      type: 'user/message',
      time: 20,
      data: {
        source: { kind: 'agent-message' },
        content: [{ type: 'text', text: 'Agent lead sent a message:\n\n请修复构建并补充测试' }],
      },
    },
    {
      type: 'user/message',
      time: 21,
      data: { source: { kind: 'agent-message' }, content: 'Agent lead sent a message: 第二条委派' },
    },
  ];

  assert.deepEqual(extractConversation(events), [
    { role: 'user', text: '请修复构建并补充测试', at: 20 },
    { role: 'user', text: '第二条委派', at: 21 },
  ]);
});

test('extractConversation ignores runtime, approval, skill-catalog, time-context, and untyped events', () => {
  const events = [
    { type: 'user/message', time: 1, data: { content: 'no source at all' } },
    { type: 'user/message', time: 2, data: { source: {}, content: 'missing kind' } },
    { type: 'user/message', time: 3, data: { source: { kind: 'tool' }, content: 'tool output' } },
    { type: 'user/message', time: 4, data: { source: { kind: 'runtime-context' }, content: 'runtime' } },
    { type: 'user/message', time: 5, data: { source: { kind: 'approval' }, content: 'approval' } },
    { type: 'user/message', time: 6, data: { source: { kind: 'skill-catalog' }, content: 'skills' } },
    { type: 'user/message', time: 7, data: { source: { kind: 'time-context' }, content: 'time' } },
  ];

  assert.deepEqual(extractConversation(events), []);
});

test('extractConversation ignores whitespace-only user turns', () => {
  const events = [
    {
      type: 'user/message',
      time: 16,
      data: { source: { kind: 'user' }, content: [{ type: 'text', text: '   \n\t ' }] },
    },
  ];
  assert.deepEqual(extractConversation(events), []);
});

test('extractConversation keeps recent turns and respects limit and total character budget', () => {
  const events = Array.from({ length: 6 }, (_, index) => ({
    type: 'user/message',
    time: index,
    data: { source: { kind: 'user' }, content: `消息${index + 1}` },
  }));

  assert.deepEqual(
    extractConversation(events, { limit: 3 }).map((turn) => turn.text),
    ['消息4', '消息5', '消息6'],
  );

  const bounded = extractConversation(events, { limit: 10, maxChars: 9 });
  assert.deepEqual(bounded.map((turn) => turn.text), ['消息4', '消息5', '消息6']);
  assert.ok(bounded.reduce((sum, turn) => sum + turn.text.length, 0) <= 9);
  assert.deepEqual(extractConversation('not-an-array'), []);
});

test('extractConversation caps a single oversized newest turn at maxChars', () => {
  const oversized = '近'.repeat(200);
  const events = [
    {
      type: 'user/message',
      time: 1,
      data: { source: { kind: 'user' }, content: oversized },
    },
  ];
  const turns = extractConversation(events, { maxChars: 50 });

  assert.equal(turns.length, 1);
  assert.ok(
    turns[0].text.length <= 50,
    `maxChars=50 must bound the result, but the kept text has ${turns[0].text.length} characters`,
  );
});

test('standard template produces the canonical approval DAG', () => {
  const plan = generatePlanFromBrief(
    { goal: '为插件补齐验收测试', workspace: '/work/demo', provider: 'mock' },
    DEFAULT_SETTINGS,
  );

  assert.equal(plan.template, 'standard');
  assert.equal(plan.goal, '为插件补齐验收测试');
  assert.equal(plan.workspace, '/work/demo');
  assert.equal(plan.source.kind, 'brief');
  assert.equal(plan.policy.allowScripts, false);
  assert.deepEqual(plan.nodes.map((node) => node.id), [
    'architect', 'builder', 'tester', 'reviewer', 'reporter', 'approval',
  ]);

  const byId = Object.fromEntries(plan.nodes.map((node) => [node.id, node]));
  assert.deepEqual(byId.architect.dependsOn, []);
  assert.deepEqual(byId.builder.dependsOn, ['architect']);
  assert.deepEqual(byId.tester.dependsOn, ['builder']);
  assert.deepEqual(byId.reviewer.dependsOn, ['builder']);
  assert.deepEqual(byId.reporter.dependsOn, ['tester', 'reviewer']);
  assert.deepEqual(byId.approval.dependsOn, ['reporter']);

  for (const id of ['architect', 'builder', 'tester', 'reviewer', 'reporter']) {
    assert.equal(byId[id].type, 'agent');
    assert.equal(byId[id].provider, 'mock');
    assert.ok(byId[id].instructions.length > 0);
    assert.equal(byId[id].artifacts.length, 1);
    assert.ok(byId[id].artifacts[0].path.endsWith('.md'));
  }
  assert.equal(byId.approval.type, 'human_gate');
  assert.equal(byId.approval.rejectTo, 'builder');
  assert.deepEqual(byId.approval.artifacts, []);
  assert.equal(byId.builder.rejectTo, undefined);

  assert.deepEqual(plan.edges, [
    { from: 'architect', to: 'builder' },
    { from: 'builder', to: 'tester' },
    { from: 'builder', to: 'reviewer' },
    { from: 'tester', to: 'reporter' },
    { from: 'reviewer', to: 'reporter' },
    { from: 'reporter', to: 'approval' },
  ]);
  assert.deepEqual(Object.fromEntries(topologicalLevels(plan.nodes)), {
    architect: 0,
    builder: 1,
    tester: 2,
    reviewer: 2,
    reporter: 3,
    approval: 4,
  });
});

test('quick template and includeApproval:false omit the expected phases', () => {
  const quick = generatePlanFromBrief(
    { goal: '快速修复', template: 'quick', provider: 'mock' },
    DEFAULT_SETTINGS,
  );
  assert.equal(quick.template, 'quick');
  assert.deepEqual(quick.nodes.map((node) => node.id), ['builder', 'reporter', 'approval']);
  assert.deepEqual(quick.edges, [
    { from: 'builder', to: 'reporter' },
    { from: 'reporter', to: 'approval' },
  ]);
  assert.equal(quick.nodes.find((node) => node.id === 'approval').rejectTo, 'builder');
  assert.equal(quick.nodes.some((node) => node.id === 'architect'), false);

  const automatic = generatePlanFromBrief(
    { goal: '自动完成', provider: 'mock', includeApproval: false },
    DEFAULT_SETTINGS,
  );
  assert.deepEqual(automatic.nodes.map((node) => node.id), [
    'architect', 'builder', 'tester', 'reviewer', 'reporter',
  ]);
  assert.equal(automatic.nodes.some((node) => node.type === 'human_gate'), false);
  assert.equal(automatic.nodes.some((node) => 'rejectTo' in node), false);
  assert.equal(automatic.edges.length, 5);
});

test('validateWorkflow canonicalizes dependsOn/edges and removes duplicates', () => {
  const raw = customWorkflow({
    nodes: [
      agentNode('a'),
      agentNode('b', { dependsOn: ['a', 'a'] }),
      gateNode('review', ['b'], { rejectTo: 'b' }),
    ],
    edges: [{ from: 'a', to: 'b' }, { from: 'a', to: 'b' }],
  });
  const plan = validateWorkflow(raw);
  const byId = Object.fromEntries(plan.nodes.map((node) => [node.id, node]));

  assert.equal(plan.template, 'custom');
  assert.deepEqual(byId.a.dependsOn, []);
  assert.deepEqual(byId.b.dependsOn, ['a']);
  assert.deepEqual(byId.review.dependsOn, ['b']);
  assert.equal(byId.review.rejectTo, 'b');
  assert.deepEqual(plan.edges, [
    { from: 'a', to: 'b' },
    { from: 'b', to: 'review' },
  ]);
});

test('validateWorkflow rejects malformed node graphs and bad IDs', () => {
  expectInvalid(customWorkflow({ nodes: [] }), /至少需要一个节点/, { label: 'empty workflow' });
  expectInvalid(
    customWorkflow({ nodes: [agentNode('a'), agentNode('a')] }),
    /重复/,
    { label: 'duplicate id' },
  );
  for (const badId of ['', '1st', '../escape', 'has space', 'x'.repeat(49)]) {
    expectInvalid(
      customWorkflow({ nodes: [agentNode('a'), agentNode(badId)] }),
      /ID 不合法/,
      { label: `bad id: ${badId}` },
    );
  }
  expectInvalid(
    customWorkflow({ nodes: [{ ...agentNode('a'), type: 'magic' }] }),
    /类型无效/,
  );
  expectInvalid(
    customWorkflow({ nodes: [agentNode('a', { provider: 'unknown-cli' })] }),
    /执行器无效/,
  );
  expectInvalid(
    customWorkflow({ nodes: [agentNode('a', { instructions: '   ' })] }),
    /缺少任务说明/,
  );
  expectInvalid(customWorkflow({ nodes: [agentNode('a')], edges: [{ from: 'a', to: 'a' }] }), /不能依赖自身/);
  expectInvalid(customWorkflow({ nodes: [agentNode('a', { dependsOn: ['a'] })] }), /不能依赖自身/);
  expectInvalid(
    customWorkflow({ nodes: [agentNode('a'), agentNode('b', { dependsOn: ['ghost'] })] }),
    /不存在的节点：ghost/,
  );
  expectInvalid(
    customWorkflow({ nodes: [agentNode('a')], edges: [{ from: 'ghost', to: 'a' }] }),
    /不存在的节点：ghost/,
  );
  expectInvalid(
    customWorkflow({ nodes: [agentNode('a'), agentNode('b')], edges: [{ from: 'a', to: 'ghost' }] }),
    /不存在的节点：ghost/,
  );
});

test('validateWorkflow rejects pure forward cycles while accepting exactly 32 nodes', () => {
  expectInvalid(
    customWorkflow({
      nodes: [agentNode('a', { dependsOn: ['b'] }), agentNode('b', { dependsOn: ['a'] })],
    }),
    /存在环/,
    { label: 'two-node cycle' },
  );
  expectInvalid(
    customWorkflow({
      nodes: [agentNode('a'), agentNode('b', { dependsOn: ['a'] }), gateNode('g', ['b'], { rejectTo: 'b' })],
      edges: [{ from: 'g', to: 'a' }],
    }),
    /存在环/,
    { label: 'cycle containing a human gate forward edge' },
  );

  const chain = Array.from({ length: 32 }, (_, index) => (
    agentNode(`n${index}`, index ? { dependsOn: [`n${index - 1}`] } : {})
  ));
  const accepted = validateWorkflow(customWorkflow({ nodes: chain }));
  assert.equal(accepted.nodes.length, 32);

  const tooMany = [...chain, agentNode('n32', { dependsOn: ['n31'] })];
  expectInvalid(customWorkflow({ nodes: tooMany }), /最多支持 32 个节点/);
});

test('validateWorkflow only accepts rejectTo pointing at a non-human ancestor', () => {
  expectInvalid(
    { ...customWorkflow(), nodes: [agentNode('a'), gateNode('g', ['a'], { rejectTo: 'ghost' })] },
    /rejectTo 不存在/,
  );
  expectInvalid(
    { ...customWorkflow(), nodes: [agentNode('a'), gateNode('g', ['a'], { rejectTo: 'g' })] },
    /不能退回自身/,
  );
  expectInvalid(
    {
      ...customWorkflow(),
      nodes: [agentNode('a'), agentNode('b', { dependsOn: ['a'] }), gateNode('g', ['a'], { rejectTo: 'b' })],
    },
    /只能退回到它的上游/,
  );
  expectInvalid(
    { ...customWorkflow(), nodes: [gateNode('g', [])] },
    /必须依赖至少一个上游节点/,
  );
  expectInvalid(
    { ...customWorkflow(), nodes: [agentNode('a'), gateNode('g', [], { rejectTo: 'a' })] },
    /只能退回到它的上游/,
  );

  const twoGates = [
    agentNode('a'),
    agentNode('b', { dependsOn: ['a'] }),
    gateNode('g1', ['b'], { rejectTo: 'b' }),
    gateNode('g2', ['g1'], { rejectTo: 'g1' }),
  ];
  expectInvalid(customWorkflow({ nodes: twoGates }), /退回目标不能是人工关口/);

  const valid = validateWorkflow(customWorkflow({ nodes: twoGates.slice(0, 3) }));
  assert.equal(valid.nodes.find((node) => node.id === 'g1').rejectTo, 'b');
});

test('validateWorkflow rejects artifact path escapes and normalizes safe nested paths', () => {
  const invalidPaths = [
    '../escape.md',
    'sub/../../escape.md',
    '/etc/passwd',
    'C:\\secret.txt',
    'C:/secret.txt',
    'sub/./file.md',
    'a//b.md',
    '',
    'null\0byte.md',
  ];
  for (const badPath of invalidPaths) {
    expectInvalid(
      customWorkflow({
        nodes: [agentNode('a', { artifacts: [{ id: 'report', name: '报告', path: badPath }] })],
      }),
      /产物路径|产物 ID|产物名称/,
      { label: `artifact path: ${JSON.stringify(badPath)}` },
    );
  }

  const valid = validateWorkflow(customWorkflow({
    nodes: [agentNode('a', { artifacts: [{ id: 'report', name: '报告', path: 'reports\\nested\\result.md' }] })],
  }));
  assert.equal(valid.nodes[0].artifacts[0].path, 'reports/nested/result.md');
  assert.equal(valid.nodes[0].artifacts[0].required, false);
  assert.equal(valid.nodes[0].artifacts[0].mediaType, 'text/markdown');
});

test('script nodes require both global allowScriptNodes and workflow policy.allowScripts', () => {
  function scriptWorkflow(policy) {
    return customWorkflow({
      policy,
      nodes: [{
        id: 'hello',
        title: '运行脚本',
        type: 'script',
        role: 'custom',
        command: 'node -e "console.log(1)"',
        instructions: '输出一行',
        artifacts: [],
      }],
    });
  }
  const globallyAllowed = { ...DEFAULT_SETTINGS, allowScriptNodes: true };

  expectInvalid(scriptWorkflow({ allowScripts: true }), /allowScriptNodes=false/, {
    settings: DEFAULT_SETTINGS,
    label: 'global setting off',
  });
  expectInvalid(scriptWorkflow({ allowScripts: false }), /脚本节点|allowScriptNodes/, {
    settings: globallyAllowed,
    label: 'workflow policy off',
  });
  expectInvalid(scriptWorkflow({}), /脚本节点|allowScriptNodes/, {
    settings: globallyAllowed,
    label: 'workflow policy omitted',
  });

  const accepted = validateWorkflow(scriptWorkflow({ allowScripts: true }), { settings: globallyAllowed });
  assert.equal(accepted.policy.allowScripts, true);
  assert.equal(accepted.nodes[0].type, 'script');
  assert.equal(accepted.nodes[0].command, 'node -e "console.log(1)"');
  assert.equal(accepted.nodes[0].provider, undefined);
});

test('buildNodePrompt carries goal, dependency evidence, rework feedback, contracts, and secret guidance', () => {
  const workflow = {
    goal: '实现可恢复的导出功能',
    template: 'standard',
    conversationContext: '原始约束：必须支持中文文件名',
  };
  const node = {
    id: 'builder',
    title: '开发实现',
    role: 'builder',
    instructions: '完成导出逻辑并补充测试',
    artifacts: [
      { id: 'report', name: '实现报告', path: 'reports/implementation.md', mediaType: 'text/markdown', required: true },
    ],
  };
  const prompt = buildNodePrompt({
    workflow,
    node,
    workspace: '/projects/exporter',
    artifactDir: '/data/artifacts/run_1/builder/attempt-2',
    dependencyOutputs: [
      { id: 'architect', title: '方案设计', output: '采用流式写入，保留旧接口', artifacts: ['方案设计.md'] },
    ],
    reworkFeedback: [
      { from: 'approval', fromTitle: '人工验收', comment: '补充中断恢复测试与失败提示' },
    ],
    attempt: 2,
  });

  assert.match(prompt, /实现可恢复的导出功能/);
  assert.match(prompt, /原始约束：必须支持中文文件名/);
  assert.match(prompt, /开发实现/);
  assert.match(prompt, /第 2 次尝试/);
  assert.match(prompt, /\/projects\/exporter/);
  assert.match(prompt, /\/data\/artifacts\/run_1\/builder\/attempt-2/);
  assert.match(prompt, /方案设计/);
  assert.match(prompt, /采用流式写入，保留旧接口/);
  assert.match(prompt, /人工返工要求/);
  assert.match(prompt, /补充中断恢复测试与失败提示/);
  assert.match(prompt, /reports\/implementation\.md/);
  assert.match(prompt, /实现报告/);
  assert.match(prompt, /必需/);
  assert.match(prompt, /不得输出、读取或索取任何密钥/);
});
