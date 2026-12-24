import path from 'node:path';
import {
  extractConversation, conversationToText,
} from './planner.js';
import { LoopAutoGoError } from './errors.js';

const ACTIONS = ['plan_from_conversation', 'plan_from_workflow', 'start', 'status', 'list', 'control', 'artifacts', 'read_artifact'];

/**
 * The model-facing tool. Deliberately has no approve/reject action: human gate
 * decisions are user-only and live exclusively in the UI bridge.
 */
export function createLoopAutoGoTool({ engine, ctx }) {
  return {
    name: 'loopautogo',
    description: [
      'Turn the current conversation or a supplied brief into a durable multi-agent workflow and run it.',
      'Use action "plan_from_conversation" to read the real user turns from this DSH session, generate a loopautogo DAG (design → implement → parallel test/review → summary → human gate), and start it when requested.',
      'Use "status"/"artifacts"/"read_artifact" to inspect progress and retrieve deliverables. "control" can pause, resume, cancel or retry.',
      'Human approval gates NEVER auto-approve here. At a gate, tell the user to review in the loopautogo panel (left sidebar). The agent cannot approve or reject gates.',
    ].join(' '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ACTIONS, description: 'Operation to perform.' },
        goal: { type: 'string', description: 'Optional explicit goal. For plan_from_conversation, omit to derive it from this conversation.' },
        conversation: { type: 'string', description: 'Optional supplied conversation text. If omitted, plan_from_conversation reads this DSH session user turns.' },
        workspace: { type: 'string', description: 'Absolute project working directory. Defaults to this session working directory.' },
        template: { type: 'string', enum: ['standard', 'quick'], description: 'standard: design, implement, parallel test+review, summary, gate. quick: implement, summary, gate.' },
        provider: { type: 'string', description: 'Executor id: auto, mock, claude-code, codex, opencode, dsh. Defaults to settings.' },
        includeApproval: { type: 'boolean', description: 'Include a human approval gate. Defaults to true.' },
        start: { type: 'boolean', description: 'For plan actions: start immediately. Defaults to settings.autoStartPlans.' },
        workflow: { type: 'object', additionalProperties: true, description: 'For plan_from_workflow: a validated custom DAG {title, goal, workspace, nodes, edges, policy}.' },
        planId: { type: 'string', description: 'Plan id for start.' },
        runId: { type: 'string', description: 'Run id for status, control, artifacts or read_artifact.' },
        op: { type: 'string', enum: ['pause', 'resume', 'cancel', 'retry'], description: 'Control operation. retry is for failed/cancelled runs.' },
        artifactId: { type: 'string', description: 'Artifact id for read_artifact.' },
        limit: { type: 'integer', description: 'Maximum runs/plans returned by list (1-50, default 20).' },
      },
      required: ['action'],
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render(_args, value) {
        return [{ type: 'text', text: JSON.stringify(value, null, 2) }];
      },
    },
    isConcurrencySafe(args) {
      return ['status', 'list', 'artifacts', 'read_artifact'].includes(args?.action);
    },
    async execute(args, exec) {
      await engine.ready;
      const action = args?.action;
      if (!ACTIONS.includes(action)) throw new LoopAutoGoError('未知 loopautogo action', { code: 'BAD_REQUEST' });
      try {
        if (action === 'plan_from_conversation') return await planFromConversation(args, exec, engine, ctx);
        if (action === 'plan_from_workflow') return await planFromWorkflow(args, exec, engine, ctx);
        if (action === 'start') {
          const run = await engine.startRun(requireString(args.planId, 'planId'));
          return { run: compactRun(run) };
        }
        if (action === 'status') {
          if (!args.runId) return await listView(engine, args.limit);
          const run = await engine.getRun(requireString(args.runId, 'runId'));
          return { run: compactRun(run, true) };
        }
        if (action === 'list') return await listView(engine, args.limit);
        if (action === 'control') {
          const run = await engine.control(requireString(args.runId, 'runId'), requireString(args.op, 'op'));
          return { run: compactRun(run) };
        }
        if (action === 'artifacts') {
          const run = await engine.getRun(requireString(args.runId, 'runId'));
          return { runId: run.id, status: run.status, artifacts: artifactList(engine, run) };
        }
        if (action === 'read_artifact') {
          const artifact = await engine.readArtifact(requireString(args.runId, 'runId'), requireString(args.artifactId, 'artifactId'));
          const text = artifact.text ?? '';
          const limited = text.length > 20000 ? `${text.slice(0, 20000)}\n…（已截断，完整文件：${artifact.path}）` : text;
          return cleanJson({
            id: artifact.id, name: artifact.name, mediaType: artifact.mediaType, size: artifact.size,
            path: artifact.path, textual: artifact.textual,
            text: artifact.textual ? limited : undefined,
            binaryOmitted: artifact.textual ? undefined : true,
            truncated: text.length > 20000,
          });
        }
      } catch (error) {
        if (error instanceof LoopAutoGoError) throw error;
        throw new LoopAutoGoError(error?.message ?? String(error), { code: error?.code ?? 'LOOPAUTOGO_TOOL_ERROR' });
      }
      throw new LoopAutoGoError('未知 loopautogo action', { code: 'BAD_REQUEST' });
    },
  };
}

async function planFromConversation(args, exec, engine, ctx) {
  const session = exec?.agent?.session;
  const agentId = exec?.agent?.id ?? session?.id ?? session?.header?.id;
  let turns = '';
  let extracted = [];
  if (typeof args.conversation === 'string' && args.conversation.trim()) {
    turns = args.conversation.trim();
  } else {
    extracted = extractConversation(await readSessionEvents(session));
    turns = conversationToText(extracted);
  }
  if (!turns && !(typeof args.goal === 'string' && args.goal.trim())) {
    throw new LoopAutoGoError('当前会话没有可用的用户消息，请提供 goal 或 conversation', { code: 'EMPTY_CONVERSATION' });
  }
  const workspace = await resolveWorkspace(args.workspace, exec, ctx, engine);
  const settings = await engine.getSettings();
  const derivedGoal = typeof args.goal === 'string' && args.goal.trim()
    ? args.goal
    : extracted.length
      ? extracted.at(-1).text
      : turns.replace(/^(?:用户|助手|User|Assistant)：\s*/gim, '').trim();
  const plan = await engine.generatePlan({
    goal: derivedGoal,
    conversation: turns,
    workspace,
    template: args.template,
    provider: args.provider,
    includeApproval: args.includeApproval !== false,
    source: { kind: 'conversation', sessionId: agentId, excerpt: turns.slice(0, 2400) },
  });
  const shouldStart = args.start === undefined ? settings.autoStartPlans : args.start === true;
  let run = null;
  if (shouldStart) run = await engine.startRun(plan.id);
  return cleanJson({
    planId: plan.id, title: plan.title, workspace: plan.workspace,
    source: plan.source, nodeCount: plan.nodes.length,
    nodes: plan.nodes.map((node) => ({
      id: node.id, title: node.title, type: node.type, role: node.role,
      ...(node.provider ? { provider: node.provider } : {}), dependsOn: node.dependsOn,
      ...(node.rejectTo ? { rejectTo: node.rejectTo } : {}),
    })),
    plan: compactPlan(plan),
    run: run ? compactRun(run) : undefined,
    next: run
      ? `已自动开始运行 ${run.id}。使用 loopautogo status runId=${run.id} 查看进度；到人工关口时必须由用户在 loopautogo 面板审核。`
      : '计划已创建但未启动。使用 loopautogo action=start planId=... 启动。',
  });
}

async function planFromWorkflow(args, exec, engine, ctx) {
  if (!args.workflow || typeof args.workflow !== 'object') {
    throw new LoopAutoGoError('workflow 必须是对象', { code: 'INVALID_WORKFLOW' });
  }
  const session = exec?.agent?.session;
  const agentId = exec?.agent?.id ?? session?.id;
  const workspace = await resolveWorkspace(args.workspace, exec, ctx, engine);
  const plan = await engine.createPlanFromWorkflow(
    { ...args.workflow, workspace: args.workflow.workspace || workspace },
    { source: { kind: 'conversation', sessionId: agentId } },
  );
  const settings = await engine.getSettings();
  const shouldStart = args.start === undefined ? settings.autoStartPlans : args.start === true;
  const run = shouldStart ? await engine.startRun(plan.id) : null;
  return cleanJson({ planId: plan.id, plan: compactPlan(plan), run: run ? compactRun(run) : undefined });
}

async function resolveWorkspace(explicit, exec, ctx, engine) {
  if (typeof explicit === 'string' && explicit.trim()) {
    if (!path.isAbsolute(explicit.trim())) throw new LoopAutoGoError('workspace 必须是绝对路径', { code: 'INVALID_WORKSPACE' });
    return explicit.trim();
  }
  const session = exec?.agent?.session;
  let cwd = session?.header?.cwd;
  try {
    const wd = ctx?.get?.('workingDirectory');
    if (wd?.get) cwd = wd.get(session) ?? cwd;
  } catch {}
  if (typeof cwd === 'string' && cwd && path.isAbsolute(cwd)) return cwd;
  const settings = await engine.getSettings();
  if (settings.defaultWorkspace) return settings.defaultWorkspace;
  throw new LoopAutoGoError('无法确定工作目录，请传入 workspace 绝对路径', { code: 'WORKSPACE_REQUIRED' });
}

function compactPlan(plan) {
  return {
    id: plan.id, title: plan.title, goal: plan.goal, template: plan.template,
    workspace: plan.workspace, policy: plan.policy,
    nodes: plan.nodes.map((node) => ({
      id: node.id, title: node.title, type: node.type, role: node.role,
      ...(node.provider ? { provider: node.provider } : {}),
      dependsOn: node.dependsOn, artifacts: node.artifacts,
      ...(node.rejectTo ? { rejectTo: node.rejectTo } : {}),
    })),
    edges: plan.edges,
  };
}

export function compactRun(run, detailed = false) {
  const nodes = [];
  for (const def of run.workflow?.nodes ?? []) {
    const node = run.nodes[def.id];
    if (!node) continue;
    const item = {
      id: def.id, title: def.title, type: def.type, role: def.role,
      status: node.status, attempt: node.attempt,
      ...(node.provider ? { provider: node.provider } : {}),
      ...(node.error ? { error: stringTail(node.error, 900) } : {}),
      ...(node.lastError && node.status === 'pending' ? { lastError: stringTail(node.lastError, 600) } : {}),
      ...(node.gate ? { gate: { status: node.gate.status, comment: node.gate.comment, createdAt: node.gate.createdAt, decidedAt: node.gate.decidedAt } } : {}),
      artifacts: (node.artifacts ?? []).length,
      ...(detailed && node.output ? { outputExcerpt: stringTail(node.output, 700) } : {}),
    };
    nodes.push(item);
  }
  return cleanJson({
    id: run.id, planId: run.planId, title: run.title, goal: run.goal, status: run.status,
    template: run.template, workspace: run.workspace,
    createdAt: run.createdAt, updatedAt: run.updatedAt, startedAt: run.startedAt, endedAt: run.endedAt,
    progress: {
      done: Object.values(run.nodes).filter((node) => ['succeeded', 'failed', 'cancelled'].includes(node.status)).length,
      total: Object.keys(run.nodes).length,
    },
    nodes,
    pendingGates: Object.entries(run.nodes)
      .filter(([, node]) => node.status === 'waiting_approval' && node.gate?.status === 'pending')
      .map(([id]) => {
        const def = run.workflow.nodes.find((item) => item.id === id);
        return { nodeId: id, title: def?.title ?? id, instructions: def?.instructions ?? '', rejectTo: def?.rejectTo };
      }),
    artifacts: artifactList(null, run),
    eventsTail: (run.events ?? []).slice(-10).map((event) => ({ seq: event.seq, type: event.type, nodeId: event.nodeId, message: event.message })),
    ...(detailed ? {
      gateHistory: run.gateHistory ?? [],
      finalReport: run.finalReport ? { id: run.finalReport.id, name: run.finalReport.name } : undefined,
    } : {}),
  });
}

function artifactList(engine, run) {
  return (run.artifacts ?? []).filter((artifact) => artifact.active !== false).map((artifact) => ({
    id: artifact.id, name: artifact.name, nodeId: artifact.nodeId, attempt: artifact.attempt,
    kind: artifact.kind, mediaType: artifact.mediaType, size: artifact.size,
    relativePath: artifact.relativePath,
  }));
}

async function listView(engine, limitInput) {
  const limit = Number.isInteger(limitInput) ? Math.max(1, Math.min(50, limitInput)) : 20;
  const [runs, plans, providers] = await Promise.all([engine.listRuns(), engine.listPlans(), engine.detectProviders(false)]);
  return cleanJson({
    runs: runs.slice(0, limit),
    plans: plans.slice(0, limit),
    providers: providers.map((item) => ({ id: item.id, available: item.available, enabled: item.enabled, installed: item.installed, version: item.version, reason: item.reason })),
  });
}

function requireString(value, field) {
  if (typeof value !== 'string' || !value.trim()) throw new LoopAutoGoError(`${field} 必须是非空字符串`, { code: 'BAD_REQUEST' });
  return value.trim();
}

function stringTail(text, max) {
  const value = String(text ?? '');
  return value.length > max ? `…${value.slice(-max)}` : value;
}

function cleanJson(value) {
  return JSON.parse(JSON.stringify(value));
}

/**
 * DSH Session exposes async `readEvents()` (and legacy sync snapshots), not an
 * `events` array. Read without mutating or subscribing to the session log.
 */
async function readSessionEvents(session) {
  if (!session) return [];
  try {
    if (typeof session.readEvents === 'function') return (await session.readEvents()) ?? [];
  } catch {}
  try {
    if (typeof session.snapshotEvents === 'function') return session.snapshotEvents() ?? [];
  } catch {}
  try {
    if (typeof session.ownEvents === 'function') return session.ownEvents() ?? [];
  } catch {}
  return Array.isArray(session.events) ? session.events : [];
}
