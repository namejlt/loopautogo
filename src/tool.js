import path from 'node:path';
import {
  extractConversation, conversationToText,
} from './planner.js';
import { LoopAutoGoError } from './errors.js';
import { BUILTIN_TEMPLATE_IDS } from './templates.js';

const ACTIONS = [
  'plan_from_conversation', 'plan_from_workflow', 'templates', 'save_template', 'delete_template',
  'start', 'status', 'list', 'control', 'artifacts', 'read_artifact', 'diagnostics',
];

/**
 * The model-facing tool. Deliberately has no approve/reject action: human gate
 * decisions are user-only and live exclusively in the UI bridge.
 */
export function createLoopAutoGoTool({ engine, ctx }) {
  return {
    name: 'loopautogo',
    description: [
      'Turn the current conversation or a supplied brief into a durable multi-agent workflow and run it.',
      'Use action "plan_from_conversation" to read the real user turns from this DSH session, choose a built-in or saved custom template, generate its DAG, and start it when requested.',
      `Built-in templates: ${BUILTIN_TEMPLATE_IDS.join(', ')}. Use "templates" to inspect them and any saved custom templates; "save_template" validates and saves a reusable workflow skeleton with {{goal}}, {{title}}, {{conversation}} placeholders.`,
      'Use "status"/"artifacts"/"read_artifact" to inspect progress and retrieve deliverables. "control" can pause, resume, cancel or retry.',
      'Use "diagnostics" for redacted failure records, checkpoints and workspace state. Agent output may include a ```loopautogo-result JSON fence for structured verdicts, findings, checks and routing labels.',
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
        template: { type: 'string', description: `Built-in template id (${BUILTIN_TEMPLATE_IDS.join(', ')}) or a saved custom template id. Defaults to standard.` },
        provider: { type: 'string', description: 'Executor id: auto, mock, claude-code, codex, opencode, dsh. Defaults to settings.' },
        includeApproval: { type: 'boolean', description: 'Include a human approval gate. Defaults to true.' },
        start: { type: 'boolean', description: 'For plan actions: start immediately. Defaults to settings.autoStartPlans.' },
        workflow: { type: 'object', additionalProperties: true, description: 'For plan_from_workflow: a validated DAG {nodes, edges, policy, ...}; for save_template: a reusable skeleton whose strings may contain {{goal}}, {{title}}, {{conversation}}.' },
        templateId: { type: 'string', description: 'For save_template: optional existing custom template id to update (omit to create). For delete_template: required custom template id.' },
        title: { type: 'string', description: 'For save_template: display name (1-80 chars).' },
        description: { type: 'string', description: 'For save_template: short explanation of when to use the template.' },
        params: { type: 'array', items: { type: 'object', additionalProperties: true }, description: 'For save_template: optional reusable parameter schema [{key,label,description,default,required}]; use {{key}} in workflow strings.' },
        variables: { type: 'object', additionalProperties: true, description: 'For plan_from_conversation with a custom template: string parameter values keyed by params.key.' },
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
      return ['status', 'list', 'artifacts', 'read_artifact', 'templates', 'diagnostics'].includes(args?.action);
    },
    async execute(args, exec) {
      await engine.ready;
      const action = args?.action;
      if (!ACTIONS.includes(action)) throw new LoopAutoGoError('未知 loopautogo action', { code: 'BAD_REQUEST' });
      try {
        if (action === 'plan_from_conversation') return await planFromConversation(args, exec, engine, ctx);
        if (action === 'plan_from_workflow') return await planFromWorkflow(args, exec, engine, ctx);
        if (action === 'templates') {
          return cleanJson({ templates: await engine.listTemplates() });
        }
        if (action === 'save_template') {
          if (!args.workflow || typeof args.workflow !== 'object' || Array.isArray(args.workflow)) {
            throw new LoopAutoGoError('save_template 需要 workflow 对象', { code: 'BAD_REQUEST' });
          }
          const saved = await engine.saveCustomTemplate({
            ...(typeof args.templateId === 'string' && args.templateId.trim() ? { id: args.templateId } : {}),
            title: typeof args.title === 'string' ? args.title : '',
            description: typeof args.description === 'string' ? args.description : '',
            ...(Array.isArray(args.params) ? { params: args.params } : {}),
            workflow: args.workflow,
          });
          return cleanJson({
            template: { id: saved.id, title: saved.title, description: saved.description, version: saved.version, params: saved.params ?? [], nodeCount: saved.nodeCount, gateCount: saved.gateCount },
            next: `已保存自定义模板 ${saved.id}。使用 loopautogo action=plan_from_conversation template=${saved.id} 生成计划。`,
          });
        }
        if (action === 'delete_template') {
          return cleanJson({ deleted: await engine.deleteCustomTemplate(requireString(args.templateId, 'templateId')) });
        }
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
        if (action === 'diagnostics') {
          if (args.runId) return cleanJson(await engine.getDiagnostics(requireString(args.runId, 'runId')));
          return cleanJson({ metrics: engine.getMetrics(), runs: (await engine.listRuns()).slice(0, 20) });
        }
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
    ...(args.variables && typeof args.variables === 'object' && !Array.isArray(args.variables) ? { variables: args.variables } : {}),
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
    ...(plan.templateName ? { templateName: plan.templateName } : {}),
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
      ...(node.workspaceAccess ? { workspaceAccess: node.workspaceAccess } : {}),
      ...(node.checkpoint ? { checkpoint: { commit: node.checkpoint.commit, branch: node.checkpoint.branch, changedFiles: node.checkpoint.changedFiles?.length ?? undefined, insertions: node.checkpoint.insertions, deletions: node.checkpoint.deletions } } : {}),
      ...(node.structuredResult ? { result: { verdict: node.structuredResult.verdict, summary: node.structuredResult.summary, route: node.structuredResult.route, findings: node.structuredResult.findings, checks: node.structuredResult.checks } } : {}),
      artifacts: (node.artifacts ?? []).length,
      ...(detailed && node.output ? { outputExcerpt: stringTail(node.output, 700) } : {}),
    };
    nodes.push(item);
  }
  return cleanJson({
    id: run.id, planId: run.planId, title: run.title, goal: run.goal, status: run.status,
    template: run.template, ...(run.templateName ? { templateName: run.templateName } : {}), workspace: run.workspace,
    createdAt: run.createdAt, updatedAt: run.updatedAt, startedAt: run.startedAt, endedAt: run.endedAt,
    progress: {
      done: Object.values(run.nodes).filter((node) => ['succeeded', 'failed', 'cancelled', 'skipped'].includes(node.status)).length,
      total: Object.keys(run.nodes).length,
    },
    nodes,
    pendingGates: Object.entries(run.nodes)
      .filter(([, node]) => node.status === 'waiting_approval' && node.gate?.status === 'pending')
      .map(([id]) => {
        const def = run.workflow.nodes.find((item) => item.id === id);
        return {
          nodeId: id, title: def?.title ?? id, instructions: def?.instructions ?? '', rejectTo: def?.rejectTo,
          checklist: Array.isArray(def?.checklist) ? def.checklist : [],
          requireComment: def?.requireComment === true,
          requireChecklist: def?.requireChecklist === true,
        };
      }),
    artifacts: artifactList(null, run),
    workspaceInfo: run.workspaceInfo ?? undefined,
    autoReworkCount: run.autoReworks?.length ?? 0,
    budgetExceeded: run.budgetExceeded === true,
    tokenUsage: run.metrics?.tokens ?? undefined,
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
  const [runs, plans, providers, templates] = await Promise.all([
    engine.listRuns(), engine.listPlans(), engine.detectProviders(false), engine.listTemplates(),
  ]);
  return cleanJson({
    metrics: engine.getMetrics(),
    runs: runs.slice(0, limit),
    plans: plans.slice(0, limit),
    templates: templates.map((item) => ({
      id: item.id, builtin: item.builtin, name: item.name?.zh ?? item.name?.en ?? item.id, version: item.version ?? 1,
      params: item.params ?? [], nodeCount: item.nodeCount, gateCount: item.gateCount,
    })),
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
