import path from 'node:path';
import { LoopAutoGoError } from './errors.js';
import { DEFAULT_SETTINGS, PROVIDER_IDS } from './settings.js';
import {
  buildBuiltinTemplateNodes, builtinTemplateSummaries, resolveBuiltinTemplateId, stripApprovalGates,
} from './templates.js';
import { buildResultProtocolInstructions } from './result-protocol.js';

const NODE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const PROVIDERS = new Set(['auto', 'mock', ...PROVIDER_IDS]);
const NODE_TYPES = new Set(['agent', 'human_gate', 'script']);
const TEMPLATE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/**
 * Extract task-bearing turns from DSH session events: a human user message or
 * a delegated agent assignment ("agent-message"). Runtime reminders, skill
 * catalogs, approval notices, time context and tool results are ignored.
 */
export function extractConversation(events, { limit = 24, maxChars = 6000 } = {}) {
  if (!Array.isArray(events)) return [];
  const turns = [];
  for (const event of events) {
    if (event?.type !== 'user/message') continue;
    const data = event.data ?? {};
    const kind = data.source?.kind;
    if (kind !== 'user' && kind !== 'agent-message') continue;
    let text = contentToText(data.content ?? data.message?.content ?? data.text);
    if (kind === 'agent-message') text = text.replace(/^Agent .+? sent a message:\s*/i, '');
    const trimmed = text.trim();
    if (!trimmed || /^<system-reminder>/i.test(trimmed)) continue;
    turns.push({ role: 'user', text: trimmed, at: event.time });
  }
  const recent = turns.slice(-limit);
  let total = 0;
  const kept = [];
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    const remaining = maxChars - total;
    if (remaining <= 0) break;
    let text = recent[i].text;
    if (text.length > maxChars) text = text.slice(-maxChars);
    if (text.length > remaining) {
      if (kept.length === 0) {
        kept.unshift({ ...recent[i], text: text.slice(-remaining) });
        total += remaining;
      }
      break;
    }
    kept.unshift({ ...recent[i], text });
    total += text.length;
    if (text.length === maxChars) break;
  }
  return kept;
}

function contentToText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((part) => part && (part.type === 'text' || typeof part.text === 'string'))
    .map((part) => String(part.text ?? ''))
    .join('\n');
}

export function conversationToText(turns) {
  if (typeof turns === 'string') return turns.trim();
  if (!Array.isArray(turns)) return '';
  return turns
    .map((turn) => {
      const role = turn.role === 'assistant' ? '助手' : '用户';
      return `${role}：${String(turn.text ?? '').trim()}`;
    })
    .filter((line) => !line.endsWith('：'))
    .join('\n\n');
}

export function titleFromGoal(goal, fallback = '未命名编排') {
  const first = String(goal ?? '')
    .split(/\r?\n/)
    .map((line) => line.replace(/^[#>*\-\d.\s]+/, '').replace(/^(?:用户|助手|User|Assistant)：\s*/i, '').trim())
    .find(Boolean);
  if (!first) return fallback;
  const clean = first.replace(/[。.!！?？]+$/u, '');
  return clean.length > 48 ? `${clean.slice(0, 47)}…` : clean;
}

const ROLE_LABELS = {
  architect: '架构师',
  builder: '开发工程师',
  tester: '测试工程师',
  reviewer: '独立评审员',
  reporter: '交付汇总员',
  analyst: '需求分析师',
  investigator: '调查工程师',
  security: '安全工程师',
  documentarian: '文档工程师',
  release: '发布工程师',
  human: '人工审核员',
};

function defaultArtifacts(pathValue, name, mediaType = 'text/markdown', required = false) {
  return [{ id: 'report', name, path: pathValue, mediaType, required }];
}

/**
 * Deterministic planner: the same brief yields the same dependency graph.
 * The orchestrating DSH agent can also pass a custom workflow to
 * validateWorkflow(); both use the same graph validation and runtime snapshot.
 */
export function generatePlanFromBrief(input = {}, settingsInput = DEFAULT_SETTINGS) {
  const settings = { ...DEFAULT_SETTINGS, ...settingsInput };
  const goal = String(input.goal ?? '').trim();
  const conversation = conversationToText(input.conversation ?? input.messages ?? '');
  if (!goal && !conversation) {
    throw new LoopAutoGoError('请描述目标，或提供一段对话作为编排依据', { code: 'EMPTY_BRIEF' });
  }
  const effectiveGoal = goal || titleFromGoal(conversation, '完成对话中的开发任务');
  const title = String(input.title ?? '').trim().slice(0, 120) || titleFromGoal(effectiveGoal);
  const requested = input.template === undefined || input.template === null || input.template === ''
    ? 'standard' : String(input.template).trim().toLowerCase();
  const templateId = resolveBuiltinTemplateId(requested);
  if (!templateId) {
    throw new LoopAutoGoError(`未知内置工作流模板：${String(requested)}`, { code: 'INVALID_TEMPLATE' });
  }
  const provider = PROVIDERS.has(input.provider) ? input.provider : PROVIDERS.has(settings.defaultProvider) ? settings.defaultProvider : 'auto';
  const includeApproval = input.includeApproval !== false;
  const maxParallel = clampInt(input.maxParallel, 1, 8, settings.maxParallel ?? 2);
  const policy = {
    maxParallel,
    nodeTimeoutSec: clampInt(input.nodeTimeoutSec, 10, 7200, settings.nodeTimeoutSec ?? 1800),
    maxAttempts: clampInt(input.maxAttempts, 1, 5, settings.maxAttempts ?? 2),
    allowScripts: false,
    workspaceMode: normalizeWorkspaceMode(input.workspaceMode, settings.workspaceMode),
    idleTimeoutSec: clampInt(input.idleTimeoutSec, 30, 3600, settings.idleTimeoutSec ?? 300),
    autoReworkMax: clampInt(input.autoReworkMax, 0, 3, settings.autoReworkMax ?? 1),
    maxTokensPerRun: normalizeTokenBudget(input.maxTokensPerRun, settings.maxTokensPerRun ?? 0),
    joinRule: normalizeJoinRule(input.joinRule),
  };
  const source = makeSource(input, conversation);
  const nodes = buildBuiltinTemplateNodes(templateId, { provider, includeApproval });
  const executionInput = input.execution && typeof input.execution === 'object' && !Array.isArray(input.execution)
    ? { ...input.execution } : {};
  if (typeof input.model === 'string' && input.model.trim()) executionInput.model = input.model.trim();
  if (typeof input.effort === 'string' && input.effort.trim()) executionInput.effort = input.effort.trim();
  const execution = Object.keys(executionInput).length > 0 ? executionInput : undefined;
  return validateWorkflow({
    title,
    goal: effectiveGoal,
    template: templateId,
    workspace: typeof input.workspace === 'string' ? input.workspace.trim() : '',
    source,
    conversationContext: conversation,
    policy,
    nodes,
    edges: [],
    ...(execution ? { execution } : {}),
  }, { settings, partial: true });
}

/**
 * Validate a reusable custom template skeleton against the same workflow rules
 * as runtime plans. Placeholders {{goal}}, {{title}}, {{conversation}} are
 * resolved only when the template is instantiated.
 */
export function validateCustomTemplateWorkflow(rawWorkflow, settingsInput = DEFAULT_SETTINGS, paramsInput = []) {
  if (!rawWorkflow || typeof rawWorkflow !== 'object' || Array.isArray(rawWorkflow)) {
    throw invalid('自定义模板的 workflow 必须是对象');
  }
  let workflow;
  try {
    workflow = structuredClone({
      ...(Array.isArray(rawWorkflow.nodes) ? { nodes: rawWorkflow.nodes } : { nodes: rawWorkflow.nodes }),
      ...(rawWorkflow.edges !== undefined ? { edges: rawWorkflow.edges } : {}),
      ...(rawWorkflow.policy !== undefined ? { policy: rawWorkflow.policy } : {}),
    });
  } catch {
    throw invalid('自定义模板 workflow 必须是可序列化的 JSON 对象');
  }
  const bytes = Buffer.byteLength(JSON.stringify(workflow), 'utf8');
  if (bytes > 64 * 1024) {
    throw new LoopAutoGoError('自定义模板 workflow 过大（上限 64 KiB）', { code: 'TEMPLATE_TOO_LARGE' });
  }
  const params = normalizeTemplateParams(paramsInput);
  const sampleVariables = {};
  for (const param of params) sampleVariables[param.key] = param.default || `示例${param.key}`;
  const probe = instantiateCustomTemplate(
    { id: 'custom-preview', title: '示例流程', workflow, params },
    { goal: '示例研发目标', conversation: '示例对话上下文（保存时校验）', provider: 'auto', variables: sampleVariables },
    settingsInput,
  );
  return {
    workflow,
    params,
    summary: {
      nodeCount: probe.nodes.length,
      gateCount: probe.nodes.filter((node) => node.type === 'human_gate').length,
      agentCount: probe.nodes.filter((node) => node.type === 'agent').length,
    },
  };
}

/**
 * Fill a stored workflow skeleton with the actual conversation/task and freeze
 * it through validateWorkflow. Template authors may use {{goal}}, {{title}},
 * and {{conversation}} in any string field. Nodes left on provider "auto"
 * follow the selected provider; explicitly chosen providers are preserved.
 */
export function instantiateCustomTemplate(template, input = {}, settingsInput = DEFAULT_SETTINGS) {
  const settings = { ...DEFAULT_SETTINGS, ...settingsInput };
  if (!template || typeof template !== 'object' || typeof template.workflow !== 'object') {
    throw invalid('自定义模板记录无效');
  }
  const templateId = String(template.id ?? '');
  if (!TEMPLATE_ID.test(templateId)) throw invalid('自定义模板 ID 不合法');
  const goal = String(input.goal ?? '').trim();
  const conversation = conversationToText(input.conversation ?? input.messages ?? '');
  if (!goal && !conversation) {
    throw new LoopAutoGoError('请描述目标，或提供一段对话作为编排依据', { code: 'EMPTY_BRIEF' });
  }
  const effectiveGoal = goal || titleFromGoal(conversation, '完成对话中的开发任务');
  const title = String(input.title ?? '').trim().slice(0, 120) || titleFromGoal(effectiveGoal);
  const provider = PROVIDERS.has(input.provider) ? input.provider : PROVIDERS.has(settings.defaultProvider) ? settings.defaultProvider : 'auto';
  const params = normalizeTemplateParams(template.params);
  const supplied = normalizeTemplateVariables(input.variables, params);
  const variables = { goal: effectiveGoal, title, conversation, ...supplied };
  let raw;
  try {
    raw = substituteVariables(structuredClone(template.workflow), variables);
  } catch {
    throw invalid('自定义模板 workflow 必须是可序列化的 JSON 对象');
  }
  if (!raw || typeof raw !== 'object') throw invalid('自定义模板 workflow 必须是对象');
  if (Array.isArray(raw.nodes)) {
    for (const node of raw.nodes) {
      if (!node || typeof node !== 'object') continue;
      if (node.type === 'agent' && (node.provider === undefined || node.provider === null || node.provider === '' || node.provider === 'auto')) {
        node.provider = provider;
      }
    }
  }
  const policy = raw.policy && typeof raw.policy === 'object' && !Array.isArray(raw.policy) ? { ...raw.policy } : {};
  for (const key of ['maxParallel', 'nodeTimeoutSec', 'maxAttempts', 'workspaceMode', 'idleTimeoutSec', 'autoReworkMax', 'maxTokensPerRun', 'joinRule']) {
    if (input[key] !== undefined) policy[key] = input[key];
  }
  let base = validateWorkflow({
    ...raw,
    title,
    goal: effectiveGoal,
    template: templateId,
    workspace: typeof input.workspace === 'string' ? input.workspace.trim() : '',
    source: makeSource(input, conversation),
    conversationContext: conversation,
    policy,
  }, { settings, partial: true });
  if (input.includeApproval === false) {
    const stripped = stripApprovalGates(base.nodes);
    if (stripped.length === 0) {
      throw new LoopAutoGoError('移除人工关卡后工作流没有可执行节点', { code: 'INVALID_TEMPLATE' });
    }
    base = validateWorkflow({ ...base, nodes: stripped, edges: [] }, { settings, partial: true });
  }
  return base;
}

/**
 * Validate optional reusable template parameters. Values are strings supplied
 * by the planning request; goal/title/conversation are reserved built-ins.
 */
export function normalizeTemplateParams(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 12) throw invalid('模板 params 必须是最多 12 项的数组');
  const out = [];
  const seen = new Set();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw invalid('模板参数定义必须是对象');
    const key = typeof entry.key === 'string' ? entry.key.trim() : '';
    if (!/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key)) throw invalid(`模板参数 key 不合法：${key}`);
    if (['goal', 'title', 'conversation'].includes(key)) throw invalid(`模板参数 key 为保留字：${key}`);
    if (seen.has(key)) throw invalid(`模板参数 key 重复：${key}`);
    seen.add(key);
    const label = (typeof entry.label === 'string' ? entry.label.trim().slice(0, 80) : '') || key;
    const description = typeof entry.description === 'string' ? entry.description.trim().slice(0, 400) : '';
    const defaultValue = entry.default === undefined || entry.default === null ? '' : String(entry.default).slice(0, 4000);
    if (entry.required !== undefined && typeof entry.required !== 'boolean') throw invalid(`模板参数 ${key}.required 必须是布尔值`);
    out.push({ key, label, description, default: defaultValue, required: entry.required === true });
  }
  return out;
}

function normalizeTemplateVariables(raw, params) {
  const out = {};
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw invalid('variables 必须是对象');
    const allowed = new Set(params.map((param) => param.key));
    for (const [key, value] of Object.entries(raw)) {
      if (!allowed.has(key)) throw invalid(`未知模板变量：${key}`);
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') {
        throw invalid(`模板变量 ${key} 必须是字符串、数字或布尔值`);
      }
      const valueText = String(value);
      if (valueText.length > 4000) throw invalid(`模板变量 ${key} 超过 4000 个字符`);
      out[key] = valueText;
    }
  }
  for (const param of params) {
    if (!Object.hasOwn(out, param.key) && param.default !== '') out[param.key] = param.default;
    if (param.required && !String(out[param.key] ?? '').trim()) {
      throw new LoopAutoGoError(`缺少必需模板变量：${param.label || param.key}（${param.key}）`, { code: 'TEMPLATE_VARIABLE_REQUIRED' });
    }
  }
  return out;
}

function makeSource(input, conversation) {
  return {
    kind: input.source?.kind === 'conversation' ? 'conversation' : 'brief',
    ...(input.source?.sessionId ? { sessionId: String(input.source.sessionId).slice(0, 200) } : {}),
    ...(conversation ? { excerpt: conversation.slice(0, 2400) } : {}),
  };
}

function substituteVariables(value, variables) {
  const keys = Object.keys(variables).filter((key) => /^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(key));
  const pattern = keys.length ? new RegExp(`\\{\\{\\s*(${keys.join('|')})\\s*\\}\\}`, 'g') : null;
  return walk(value);
  function walk(input) {
    if (typeof input === 'string') {
      return pattern ? input.replace(pattern, (_match, key) => variables[key] ?? '') : input;
    }
    if (Array.isArray(input)) return input.map(walk);
    if (input && typeof input === 'object') {
      const out = {};
      for (const [key, item] of Object.entries(input)) {
        if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
        out[key] = walk(item);
      }
      return out;
    }
    return input;
  }
}

/**
 * Validate and canonicalize a workflow definition. Forward edges are a DAG;
 * a gate's rejectTo is an explicit back-reference and is validated separately.
 */
export function validateWorkflow(input, { settings = DEFAULT_SETTINGS, partial = false } = {}) {
  if (!input || typeof input !== 'object') throw invalid('工作流必须是对象');
  const rawNodes = input.nodes;
  if (!Array.isArray(rawNodes) || rawNodes.length < 1) throw invalid('工作流至少需要一个节点');
  if (rawNodes.length > 32) throw invalid('单个工作流最多支持 32 个节点');
  const title = clean(input.title, 'title', 120) || '未命名编排';
  const goal = clean(input.goal, 'goal', 12000);
  if (!goal) throw invalid('工作流缺少 goal');
  const workspace = clean(input.workspace ?? '', 'workspace', 1000);
  const template = typeof input.template === 'string' && TEMPLATE_ID.test(input.template) ? input.template : 'custom';
  const seen = new Set();
  const nodesById = new Map();
  const rawEdges = [];
  const artifactIds = new Set();
  for (let i = 0; i < rawNodes.length; i += 1) {
    const raw = rawNodes[i];
    if (!raw || typeof raw !== 'object') throw invalid(`第 ${i + 1} 个节点无效`);
    const id = String(raw.id ?? '').trim();
    if (!NODE_ID.test(id)) throw invalid(`节点 ID 不合法：${id || '(空)'}`);
    if (seen.has(id)) throw invalid(`节点 ID 重复：${id}`);
    seen.add(id);
    if (!NODE_TYPES.has(raw.type)) throw invalid(`节点 ${id} 的类型无效`);
    const dependencies = [];
    for (const dep of Array.isArray(raw.dependsOn) ? raw.dependsOn : []) {
      if (typeof dep !== 'string' || !dep) throw invalid(`节点 ${id} 的依赖无效`);
      if (dep === id) throw invalid(`节点 ${id} 不能依赖自身`);
      if (!dependencies.includes(dep)) dependencies.push(dep);
    }
    const isAgent = raw.type === 'agent';
    const provider = isAgent ? raw.provider ?? 'auto' : undefined;
    if (isAgent && !PROVIDERS.has(provider)) throw invalid(`节点 ${id} 的执行器无效：${provider}`);
    let instructions = '';
    let command = '';
    if (raw.type === 'agent') {
      instructions = clean(raw.instructions ?? '', `节点 ${id} 的 instructions`, 30000);
      if (!instructions) throw invalid(`节点 ${id} 缺少任务说明`);
    } else if (raw.type === 'script') {
      command = clean(raw.command ?? raw.instructions ?? '', `节点 ${id} 的命令`, 20000);
      if (!command) throw invalid(`节点 ${id} 缺少 command`);
      instructions = clean(raw.instructions ?? '', `节点 ${id} 的 instructions`, 4000);
    } else {
      instructions = clean(raw.instructions ?? '', `节点 ${id} 的审核说明`, 4000) || '请审核上游产物并决定通过或退回返工。';
    }
    const artifacts = [];
    const rawArtifacts = Array.isArray(raw.artifacts) ? raw.artifacts : [];
    if (rawArtifacts.length > 16) throw invalid(`节点 ${id} 的产物契约过多`);
    for (let a = 0; a < rawArtifacts.length; a += 1) {
      const art = rawArtifacts[a] ?? {};
      const artPath = normalizeArtifactPath(art.path);
      const artId = String(art.id ?? `a${a + 1}`).trim();
      if (!ARTIFACT_ID.test(artId)) throw invalid(`节点 ${id} 的产物 ID 无效：${artId}`);
      const unique = `${id}:${artId}`;
      if (artifactIds.has(unique)) throw invalid(`节点 ${id} 的产物 ID 重复：${artId}`);
      artifactIds.add(unique);
      artifacts.push({
        id: artId,
        name: clean(art.name ?? path.basename(artPath), `节点 ${id} 的产物名称`, 160) || path.basename(artPath),
        path: artPath,
        mediaType: (clean(art.mediaType ?? guessMediaType(artPath), `节点 ${id} 的 mediaType`, 100) || 'application/octet-stream'),
        required: art.required === true,
      });
    }
    const normalized = {
      id,
      title: clean(raw.title, `节点 ${id} 的标题`, 120) || ROLE_LABELS[raw.role] || id,
      type: raw.type,
      role: clean(raw.role ?? '', `节点 ${id} 的 role`, 40) || (raw.type === 'human_gate' ? 'human' : 'custom'),
      instructions,
      dependsOn: dependencies,
      artifacts,
      workspaceAccess: (() => {
        const access = raw.workspaceAccess ?? (raw.type === 'human_gate' ? 'read' : 'write');
        if (!['read', 'write'].includes(access)) throw invalid(`节点 ${id} 的 workspaceAccess 必须是 read 或 write`);
        if (raw.type === 'human_gate' && access !== 'read') throw invalid(`人工关口 ${id} 的 workspaceAccess 只能是 read`);
        return access;
      })(),
    };
    if (isAgent) normalized.provider = provider;
    if (isAgent && raw.model !== undefined && raw.model !== null && raw.model !== '') {
      normalized.model = clean(raw.model, `节点 ${id} 的 model`, 160);
      if (!normalized.model) throw invalid(`节点 ${id} 的 model 不能为空`);
    }
    if (isAgent && raw.effort !== undefined && raw.effort !== null && raw.effort !== '') {
      normalized.effort = clean(raw.effort, `节点 ${id} 的 effort`, 40);
      if (!normalized.effort) throw invalid(`节点 ${id} 的 effort 不能为空`);
    }
    if (raw.type === 'script') normalized.command = command;
    if (Number.isInteger(raw.maxAttempts)) {
      if (raw.maxAttempts < 1 || raw.maxAttempts > 5) throw invalid(`节点 ${id} 的 maxAttempts 必须在 1–5 之间`);
      normalized.maxAttempts = raw.maxAttempts;
    }
    if (Number.isInteger(raw.timeoutSec)) {
      if (raw.timeoutSec < 10 || raw.timeoutSec > 7200) throw invalid(`节点 ${id} 的 timeoutSec 必须在 10–7200 之间`);
      normalized.timeoutSec = raw.timeoutSec;
    }
    if (raw.type === 'human_gate') {
      const rejectTo = raw.rejectTo == null ? '' : String(raw.rejectTo).trim();
      if (rejectTo) normalized.rejectTo = rejectTo;
      if (raw.checklist !== undefined) {
        if (!Array.isArray(raw.checklist)) throw invalid(`人工关口 ${id} 的 checklist 必须是字符串数组`);
        if (raw.checklist.length > 12) throw invalid(`人工关口 ${id} 的 checklist 最多 12 项`);
        const checklist = [];
        for (const item of raw.checklist) {
          if (typeof item !== 'string') throw invalid(`人工关口 ${id} 的 checklist 只能包含字符串`);
          const text = item.trim();
          if (!text || text.length > 300) throw invalid(`人工关口 ${id} 的 checklist 项必须为 1–300 个字符`);
          if (checklist.includes(text)) throw invalid(`人工关口 ${id} 的 checklist 不能包含重复项`);
          checklist.push(text);
        }
        if (checklist.length) normalized.checklist = checklist;
      }
      if (raw.requireComment !== undefined) {
        if (typeof raw.requireComment !== 'boolean') throw invalid(`人工关口 ${id} 的 requireComment 必须是布尔值`);
        if (raw.requireComment) normalized.requireComment = true;
      }
      if (raw.requireChecklist !== undefined) {
        if (typeof raw.requireChecklist !== 'boolean') throw invalid(`人工关口 ${id} 的 requireChecklist 必须是布尔值`);
        if (raw.requireChecklist) {
          if (!normalized.checklist?.length) throw invalid(`人工关口 ${id} 启用 requireChecklist 时必须提供 checklist`);
          normalized.requireChecklist = true;
        }
      }
    } else {
      // The field name itself is gate-only: even [] / "x" / null on an
      // agent or script node is a malformed declaration, not "no checklist".
      if (raw.checklist !== undefined) throw invalid('checklist 只能定义在人工关口节点');
      // requireComment is a gate-only boolean; false is the normalized no-op
      // and remains tolerated on legacy/custom non-gate nodes.
      if (raw.requireComment !== undefined && raw.requireComment !== false) {
        throw invalid('requireComment 只能定义在人工关口节点');
      }
      if (raw.requireChecklist !== undefined) throw invalid('requireChecklist 只能定义在人工关口节点');
      if (raw.feedbackTo !== undefined) {
        if (raw.type !== 'agent') throw invalid('feedbackTo 只能定义在 agent 节点');
        const feedbackTo = clean(raw.feedbackTo, `节点 ${id} 的 feedbackTo`, 64);
        if (!feedbackTo) throw invalid(`节点 ${id} 的 feedbackTo 不能为空`);
        normalized.feedbackTo = feedbackTo;
      }
    }
    nodesById.set(id, normalized);
  }
  const edges = [];
  const explicitPairs = new Set();
  const explicitSignatures = new Map();
  const conditionalSources = new Set();
  for (const rawEdge of Array.isArray(input.edges) ? input.edges : []) {
    if (!rawEdge || typeof rawEdge !== 'object') throw invalid('边定义无效');
    const from = String(rawEdge.from ?? '');
    const to = String(rawEdge.to ?? '');
    if (!nodesById.has(from)) throw invalid(`边引用了不存在的节点：${from}`);
    if (!nodesById.has(to)) throw invalid(`边引用了不存在的节点：${to}`);
    if (from === to) throw invalid(`节点 ${from} 不能依赖自身`);
    const key = `${from}->${to}`;
    if (nodesById.get(from).type === 'human_gate' && (rawEdge.when !== undefined || rawEdge.default !== undefined)) {
      throw invalid(`人工关口 ${from} 的出边不能声明条件路由`);
    }
    let when;
    let isDefault = false;
    if (rawEdge.when !== undefined) {
      if (!rawEdge.when || typeof rawEdge.when !== 'object' || Array.isArray(rawEdge.when)) throw invalid(`边 ${key} 的 when 必须是对象`);
      const route = normalizeRouteLabels(rawEdge.when.route);
      if (!route.length) throw invalid(`边 ${key} 的 when.route 必须包含至少一个非空标签`);
      when = { route };
      conditionalSources.add(from);
    }
    if (rawEdge.default !== undefined) {
      if (typeof rawEdge.default !== 'boolean') throw invalid(`边 ${key} 的 default 必须是布尔值`);
      isDefault = rawEdge.default;
    }
    if (isDefault && when) throw invalid(`边 ${key} 不能同时声明 when 与 default`);
    const normalizedEdge = { from, to, ...(when ? { when } : {}), ...(isDefault ? { default: true } : {}) };
    const signature = JSON.stringify([normalizedEdge.when ?? null, normalizedEdge.default === true]);
    if (explicitSignatures.has(key)) {
      if (explicitSignatures.get(key) !== signature) throw invalid(`边重复且条件冲突：${key}`);
      continue;
    }
    explicitSignatures.set(key, signature);
    explicitPairs.add(key);
    edges.push(normalizedEdge);
    const target = nodesById.get(to);
    if (!target.dependsOn.includes(from)) target.dependsOn.push(from);
  }
  const defaultCounts = new Map();
  for (const edge of edges) {
    if (!edge.default) continue;
    if (!conditionalSources.has(edge.from)) throw invalid(`节点 ${edge.from} 的 default 边需要该节点至少有一条 when 条件边`);
    const count = (defaultCounts.get(edge.from) ?? 0) + 1;
    if (count > 1) throw invalid(`节点 ${edge.from} 最多只能有一条 default 边`);
    defaultCounts.set(edge.from, count);
  }
  // Lightweight templates (and old custom workflows) declare dependencies on
  // nodes only. Add those as unconditional edges unless an explicit edge for
  // the same pair already supplied a condition/default.
  for (const node of nodesById.values()) {
    for (const dep of [...node.dependsOn]) {
      if (!nodesById.has(dep)) throw invalid(`依赖引用了不存在的节点：${dep}`);
      if (!explicitPairs.has(`${dep}->${node.id}`)) edges.push({ from: dep, to: node.id });
    }
  }
  detectCycle(nodesById, edges);
  for (const node of nodesById.values()) {
    if (node.feedbackTo) {
      if (!nodesById.has(node.feedbackTo)) throw invalid(`节点 ${node.id} 的 feedbackTo 不存在：${node.feedbackTo}`);
      if (node.feedbackTo === node.id) throw invalid(`节点 ${node.id} 的 feedbackTo 不能指向自身`);
      if (!ancestorsOf(node.id, nodesById).has(node.feedbackTo)) {
        throw invalid(`节点 ${node.id} 的 feedbackTo 必须是它的上游节点：${node.feedbackTo}`);
      }
      if (nodesById.get(node.feedbackTo).type === 'human_gate') throw invalid(`节点 ${node.id} 的 feedbackTo 不能指向人工关口`);
    }
    if (node.type !== 'human_gate') continue;
    if (node.rejectTo) {
      if (!nodesById.has(node.rejectTo)) throw invalid(`人工关口 ${node.id} 的 rejectTo 不存在：${node.rejectTo}`);
      if (node.rejectTo === node.id) throw invalid(`人工关口 ${node.id} 不能退回自身`);
      if (!ancestorsOf(node.id, nodesById).has(node.rejectTo)) {
        throw invalid(`人工关口 ${node.id} 只能退回到它的上游节点：${node.rejectTo}`);
      }
      if (nodesById.get(node.rejectTo).type === 'human_gate') throw invalid('退回目标不能是人工关口');
    }
    if (node.dependsOn.length === 0) throw invalid(`人工关口 ${node.id} 必须依赖至少一个上游节点，否则无法审核`);
  }
  const rawPolicy = input.policy && typeof input.policy === 'object' ? input.policy : {};
  const policy = {
    maxParallel: clampInt(rawPolicy.maxParallel, 1, 8, settings.maxParallel ?? 2),
    nodeTimeoutSec: clampInt(rawPolicy.nodeTimeoutSec, 10, 7200, settings.nodeTimeoutSec ?? 1800),
    maxAttempts: clampInt(rawPolicy.maxAttempts, 1, 5, settings.maxAttempts ?? 2),
    allowScripts: rawPolicy.allowScripts === true && settings.allowScriptNodes === true,
    workspaceMode: normalizeWorkspaceMode(rawPolicy.workspaceMode, settings.workspaceMode),
    idleTimeoutSec: clampInt(rawPolicy.idleTimeoutSec, 30, 3600, settings.idleTimeoutSec ?? 300),
    autoReworkMax: clampInt(rawPolicy.autoReworkMax, 0, 3, settings.autoReworkMax ?? 1),
    maxTokensPerRun: normalizeTokenBudget(rawPolicy.maxTokensPerRun, settings.maxTokensPerRun ?? 0),
    joinRule: normalizeJoinRule(rawPolicy.joinRule),
  };
  if (!policy.allowScripts && [...nodesById.values()].some((node) => node.type === 'script')) {
    throw invalid('工作流包含脚本节点，但全局设置未允许脚本执行（allowScriptNodes=false）');
  }
  const source = {
    kind: ['conversation', 'brief', 'manual'].includes(input.source?.kind) ? input.source.kind : 'manual',
    ...(input.source?.sessionId ? { sessionId: String(input.source.sessionId).slice(0, 200) } : {}),
    ...(input.source?.excerpt ? { excerpt: String(input.source.excerpt).slice(0, 2400) } : {}),
  };
  let execution;
  if (input.execution !== undefined) {
    if (!input.execution || typeof input.execution !== 'object' || Array.isArray(input.execution)) {
      throw invalid('execution 必须是对象');
    }
    execution = {};
    if (input.execution.provider !== undefined) {
      if (!PROVIDERS.has(input.execution.provider)) throw invalid('execution.provider 无效');
      execution.provider = input.execution.provider;
    }
    if (input.execution.model !== undefined) {
      execution.model = clean(input.execution.model, 'execution.model', 160);
      if (!execution.model) throw invalid('execution.model 不能为空');
    }
    if (input.execution.effort !== undefined) {
      execution.effort = clean(input.execution.effort, 'execution.effort', 40);
      if (!execution.effort) throw invalid('execution.effort 不能为空');
    }
  }
  return {
    title,
    goal,
    template,
    workspace,
    source,
    conversationContext: typeof input.conversationContext === 'string' ? input.conversationContext.slice(0, 8000) : '',
    policy,
    ...(execution ? { execution } : {}),
    nodes: [...nodesById.values()],
    edges,
  };
}

export function ancestorsOf(nodeId, nodesById) {
  const result = new Set();
  const stack = [...(nodesById.get(nodeId)?.dependsOn ?? [])];
  while (stack.length) {
    const current = stack.pop();
    if (result.has(current)) continue;
    result.add(current);
    stack.push(...(nodesById.get(current)?.dependsOn ?? []));
  }
  return result;
}

export function descendantsOf(nodeId, nodesById) {
  const result = new Set();
  const stack = [nodeId];
  while (stack.length) {
    const current = stack.pop();
    for (const candidate of nodesById.values()) {
      if (candidate.dependsOn.includes(current) && !result.has(candidate.id)) {
        result.add(candidate.id);
        stack.push(candidate.id);
      }
    }
  }
  return result;
}

export function topologicalLevels(nodes) {
  const depth = new Map();
  const visit = (node, trail = new Set()) => {
    if (depth.has(node.id)) return depth.get(node.id);
    if (trail.has(node.id)) throw invalid('工作流存在循环依赖');
    trail.add(node.id);
    let value = 0;
    for (const dep of node.dependsOn ?? []) {
      const parent = nodes.find((n) => n.id === dep);
      if (parent) value = Math.max(value, visit(parent, trail) + 1);
    }
    trail.delete(node.id);
    depth.set(node.id, value);
    return value;
  };
  for (const node of nodes) visit(node);
  return depth;
}

export function buildNodePrompt({ workflow, node, workspace, artifactDir, dependencyOutputs = [], reworkFeedback = [], attempt = 1 }) {
  const role = ROLE_LABELS[node.role] ?? node.role ?? '执行者';
  const lines = [];
  lines.push(`你是 loopautogo 编排任务中的「${role}」。请自主完成当前节点，不要等待人工澄清。`);
  lines.push('');
  lines.push('# 总体目标');
  lines.push(workflow.goal);
  if (workflow.conversationContext && workflow.conversationContext.trim() !== workflow.goal.trim()) {
    lines.push('');
    lines.push('# 对话上下文与约束（原文）');
    lines.push(workflow.conversationContext.trim());
  }
  lines.push('');
  lines.push('# 当前节点');
  lines.push(`标题：${node.title}`);
  lines.push(`节点 ID：${node.id} · 第 ${attempt} 次尝试`);
  lines.push(node.instructions);
  lines.push('');
  lines.push('# 工作目录与产物目录');
  lines.push(`- 项目工作目录（cwd）：${workspace}`);
  lines.push(`- 本次尝试的产物目录：${artifactDir}`);
  lines.push('- 产物目录与项目目录是两个位置；声明为契约的文件必须写到产物目录下。');
  if (dependencyOutputs.length) {
    lines.push('');
    lines.push('# 上游节点输出');
    for (const dep of dependencyOutputs) {
      lines.push(`## ${dep.title}（${dep.id}）`);
      const text = String(dep.output ?? '').trim();
      const clipped = text.length > 3000 ? `${text.slice(0, 3000)}\n…（摘要已截断）` : text;
      lines.push(clipped || '（上游没有文本输出）');
      if (dep.artifacts?.length) lines.push(`上游产物：${dep.artifacts.join('、')}`);
      lines.push('');
    }
  }
  if (reworkFeedback.length) {
    lines.push('');
    lines.push('# 人工返工要求（高优先级）');
    for (const item of reworkFeedback) lines.push(`- 来自「${item.fromTitle ?? item.from}」：${item.comment}`);
    lines.push('请优先修正上述问题，并在报告中逐项回应。');
  }
  const contracts = node.artifacts ?? [];
  lines.push('');
  lines.push('# 交付要求');
  if (contracts.length) {
    lines.push('请将以下产物写到本次尝试的产物目录（相对路径）：');
    for (const contract of contracts) {
      lines.push(`- \`${contract.path}\` — ${contract.name}（${contract.mediaType}${contract.required ? '，必需' : '，可选'}）`);
    }
  } else {
    lines.push('本节点没有单独的产物文件契约；请在标准输出给出完整、可交付的结果。');
  }
  lines.push('- 最终回复本身也是交付物：用简洁 Markdown 总结已完成工作、实际验证及任何未解决问题。');
  lines.push('- 只做当前节点职责内的工作；独立测试/评审节点不得修改实现代码；不得修改与本任务无关的文件。');
  lines.push('- 不得输出、读取或索取任何密钥、令牌、凭据内容；不得把未运行的验证写成通过。');
  lines.push('- 本节点在无人值守环境运行：不要提问等待回复，信息不足时做出合理假设并记录。');
  if (workflow.template === 'custom') lines.push('- 这是用户自定义编排；只遵守以上目标、依赖与职责边界。');
  if (node.type === 'agent') {
    const routes = [];
    for (const edge of workflow.edges ?? []) {
      if (edge.from !== node.id || !edge.when) continue;
      const values = Array.isArray(edge.when.route) ? edge.when.route : [edge.when.route];
      for (const value of values) if (typeof value === 'string' && value && !routes.includes(value)) routes.push(value);
    }
    lines.push('', buildResultProtocolInstructions({ feedbackTo: node.feedbackTo ?? null, routes }));
  }
  return lines.join('\n');
}

function detectCycle(nodesById, edges) {
  const indegree = new Map([...nodesById.keys()].map((id) => [id, 0]));
  const out = new Map([...nodesById.keys()].map((id) => [id, []]));
  for (const edge of edges) {
    indegree.set(edge.to, indegree.get(edge.to) + 1);
    out.get(edge.from).push(edge.to);
  }
  const queue = [...indegree.entries()].filter(([, n]) => n === 0).map(([id]) => id);
  let visited = 0;
  while (queue.length) {
    const id = queue.shift();
    visited += 1;
    for (const next of out.get(id)) {
      indegree.set(next, indegree.get(next) - 1);
      if (indegree.get(next) === 0) queue.push(next);
    }
  }
  if (visited !== nodesById.size) throw invalid('工作流的前向依赖存在环（只有人工关口的 rejectTo 允许回退）');
}

function normalizeArtifactPath(value) {
  const raw = String(value ?? '').trim().replace(/\\/g, '/');
  if (!raw || raw.length > 300) throw invalid('产物路径不能为空或过长');
  if (raw.startsWith('/') || /^[A-Za-z]:/.test(raw) || raw.includes('\0')) throw invalid(`产物路径必须是相对路径：${raw}`);
  const parts = raw.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) throw invalid(`产物路径不能包含 . 或 ..：${raw}`);
  return parts.join('/');
}

function guessMediaType(file) {
  const ext = path.extname(file).toLowerCase();
  return {
    '.md': 'text/markdown',
    '.txt': 'text/plain',
    '.json': 'application/json',
    '.jsonl': 'application/x-ndjson',
    '.patch': 'text/x-diff',
    '.diff': 'text/x-diff',
    '.html': 'text/html',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.zip': 'application/zip',
  }[ext] ?? 'application/octet-stream';
}

function clean(value, field, max) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw invalid(`${field} 必须是字符串`);
  const trimmed = value.trim();
  if (trimmed.length > max) throw invalid(`${field} 超过 ${max} 字符`);
  return trimmed;
}

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, Math.round(number)));
}

function normalizeRouteLabels(value) {
  const list = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  if (value !== undefined && value !== null && !Array.isArray(value) && typeof value !== 'string') {
    throw invalid('路由标签必须是字符串或字符串数组');
  }
  const labels = [];
  for (const item of list) {
    if (typeof item !== 'string') throw invalid('路由标签只能包含字符串');
    const label = item.trim();
    if (!label || label.length > 40) throw invalid('路由标签必须为 1–40 个字符');
    if (!labels.includes(label)) labels.push(label);
    if (labels.length > 20) throw invalid('路由标签数组最多 20 项');
  }
  return labels;
}

function normalizeWorkspaceMode(value, fallback = 'auto') {
  return value === 'shared' || value === 'auto' ? value : fallback === 'shared' ? 'shared' : 'auto';
}

function normalizeJoinRule(value) {
  return ['all_success', 'none_failed_min_one_success'].includes(value) ? value : 'all_success';
}

function normalizeTokenBudget(value, fallback = 0) {
  if (value === undefined || value === null || value === '') return Math.max(0, Number(fallback) || 0);
  const number = Number(value);
  if (!Number.isFinite(number)) return Math.max(0, Number(fallback) || 0);
  if (number <= 0) return 0;
  return Math.max(1000, Math.min(100000000, Math.round(number)));
}

function invalid(message) {
  return new LoopAutoGoError(message, { code: 'INVALID_WORKFLOW' });
}
