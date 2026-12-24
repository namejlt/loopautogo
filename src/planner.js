import path from 'node:path';
import { LoopAutoGoError } from './errors.js';
import { DEFAULT_SETTINGS, PROVIDER_IDS } from './settings.js';

const NODE_ID = /^[A-Za-z][A-Za-z0-9_-]{0,47}$/;
const ARTIFACT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/;
const PROVIDERS = new Set(['auto', 'mock', ...PROVIDER_IDS]);
const NODE_TYPES = new Set(['agent', 'human_gate', 'script']);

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
  const template = ['standard', 'quick'].includes(input.template) ? input.template : 'standard';
  const provider = PROVIDERS.has(input.provider) ? input.provider : PROVIDERS.has(settings.defaultProvider) ? settings.defaultProvider : 'auto';
  const includeApproval = input.includeApproval !== false;
  const maxParallel = clampInt(input.maxParallel, 1, 8, settings.maxParallel ?? 2);
  const policy = {
    maxParallel,
    nodeTimeoutSec: clampInt(input.nodeTimeoutSec, 10, 7200, settings.nodeTimeoutSec ?? 900),
    maxAttempts: clampInt(input.maxAttempts, 1, 5, settings.maxAttempts ?? 2),
    allowScripts: false,
  };
  const source = {
    kind: input.source?.kind === 'conversation' ? 'conversation' : 'brief',
    ...(input.source?.sessionId ? { sessionId: String(input.source.sessionId).slice(0, 200) } : {}),
    ...(conversation ? { excerpt: conversation.slice(0, 2400) } : {}),
  };
  const nodes = [];
  const add = (node) => {
    nodes.push({
      id: node.id,
      title: node.title,
      type: node.type,
      role: node.role,
      provider: node.type === 'agent' ? node.provider ?? provider : undefined,
      instructions: node.instructions,
      dependsOn: node.dependsOn ?? [],
      artifacts: node.artifacts ?? [],
      ...(node.rejectTo ? { rejectTo: node.rejectTo } : {}),
    });
  };

  if (template === 'quick') {
    add({
      id: 'builder',
      title: '实现与验证',
      type: 'agent',
      role: 'builder',
      instructions: [
        '直接完成用户目标所需的最小完整改动，并在本地执行与改动风险相称的验证。',
        '记录改动文件、关键设计决定、实际运行的检查与结果；不得把未运行的检查写成通过。',
        '如果信息不足，自主做出合理假设并将其显式记录。',
      ].join('\n'),
      artifacts: defaultArtifacts('implementation.md', '实现报告'),
    });
    add({
      id: 'reporter',
      title: '交付汇总',
      type: 'agent',
      role: 'reporter',
      dependsOn: ['builder'],
      instructions: [
        '把实现结果整理成面向验收人的交付说明：完成了什么、如何验证、产物在哪里、仍有哪些限制。',
        '只陈述实际有证据的结果，保留重要风险与未验证项。',
      ].join('\n'),
      artifacts: defaultArtifacts('delivery.md', '交付说明'),
    });
  } else {
    add({
      id: 'architect',
      title: '方案设计',
      type: 'agent',
      role: 'architect',
      instructions: [
        '先理解用户目标与约束，形成可直接执行的技术方案，不要停留在泛泛建议。',
        '方案至少包含：范围与非目标、关键接口/数据结构、实施步骤、验证方式、风险与权衡。',
        '优先沿用现有技术栈和约定；如需求有歧义，明确记录你采用的假设。',
      ].join('\n'),
      artifacts: defaultArtifacts('01-design.md', '方案设计'),
    });
    add({
      id: 'builder',
      title: '开发实现',
      type: 'agent',
      role: 'builder',
      dependsOn: ['architect'],
      instructions: [
        '按照上游方案完成用户目标所需的最小完整实现，补齐必要的测试与错误处理。',
        '自行运行与改动风险相称的构建或测试，并如实记录命令、退出状态与结果。',
        '记录修改的文件、关键决定、现实限制；不要声称没有运行过的验证已通过。',
      ].join('\n'),
      artifacts: defaultArtifacts('02-implementation.md', '实现报告'),
    });
    add({
      id: 'tester',
      title: '并行 · 测试验证',
      type: 'agent',
      role: 'tester',
      dependsOn: ['builder'],
      instructions: [
        '独立验证实现是否满足目标：检查并运行相关测试，补充关键边界/回归验证。',
        '不要修改实现代码；如发现问题，给出可复现步骤、证据和严重级别。',
        '报告必须列出执行的检查、实际结果、未覆盖项与结论（通过 / 有风险 / 不通过）。',
      ].join('\n'),
      artifacts: defaultArtifacts('03-test-report.md', '测试验证报告'),
    });
    add({
      id: 'reviewer',
      title: '并行 · 独立评审',
      type: 'agent',
      role: 'reviewer',
      dependsOn: ['builder'],
      instructions: [
        '以独立代码评审视角检查实现：正确性、回归风险、安全边界、可维护性与需求符合度。',
        '不要修改实现代码。每个问题给出证据（文件/位置/行为）、影响、严重级别与建议。',
        '结论必须明确；如果没有阻塞问题，也要写明剩余风险与未验证项。',
      ].join('\n'),
      artifacts: defaultArtifacts('04-review-report.md', '独立评审报告'),
    });
    add({
      id: 'reporter',
      title: '交付汇总',
      type: 'agent',
      role: 'reporter',
      dependsOn: ['tester', 'reviewer'],
      instructions: [
        '综合实现、测试与评审结果，形成给验收人的最终交付说明。',
        '包含：目标完成情况、关键改动、验证证据、评审发现及处理状态、产物清单、限制与后续风险。',
        '如果测试或评审发现阻塞问题，必须如实列为未通过，不能用模糊措辞掩盖。',
      ].join('\n'),
      artifacts: defaultArtifacts('05-delivery.md', '交付说明'),
    });
  }

  if (includeApproval) {
    add({
      id: 'approval',
      title: '人工验收',
      type: 'human_gate',
      role: 'human',
      dependsOn: ['reporter'],
      rejectTo: 'builder',
      instructions: '请检查交付说明、测试证据、评审结论与最终产物。通过后流程才会标记为成功；如需修改，请填写返工意见退回开发实现。',
      artifacts: [],
    });
  }

  return validateWorkflow(
    {
      title,
      goal: effectiveGoal,
      template,
      workspace: typeof input.workspace === 'string' ? input.workspace.trim() : '',
      source,
      conversationContext: conversation,
      policy,
      nodes,
      edges: [],
    },
    { settings, partial: true },
  );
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
  const template = ['standard', 'quick', 'custom'].includes(input.template) ? input.template : 'custom';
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
      rawEdges.push({ from: dep, to: id });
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
    };
    if (isAgent) normalized.provider = provider;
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
    }
    nodesById.set(id, normalized);
  }
  for (const edge of Array.isArray(input.edges) ? input.edges : []) {
    if (!edge || typeof edge !== 'object') throw invalid('边定义无效');
    rawEdges.push({ from: String(edge.from ?? ''), to: String(edge.to ?? '') });
  }
  const edges = [];
  const edgeSeen = new Set();
  for (const edge of rawEdges) {
    if (!nodesById.has(edge.from)) throw invalid(`边引用了不存在的节点：${edge.from}`);
    if (!nodesById.has(edge.to)) throw invalid(`边引用了不存在的节点：${edge.to}`);
    if (edge.from === edge.to) throw invalid(`节点 ${edge.from} 不能依赖自身`);
    const key = `${edge.from}->${edge.to}`;
    if (edgeSeen.has(key)) continue;
    edgeSeen.add(key);
    edges.push(edge);
    const target = nodesById.get(edge.to);
    if (!target.dependsOn.includes(edge.from)) target.dependsOn.push(edge.from);
  }
  detectCycle(nodesById, edges);
  for (const node of nodesById.values()) {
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
    nodeTimeoutSec: clampInt(rawPolicy.nodeTimeoutSec, 10, 7200, settings.nodeTimeoutSec ?? 900),
    maxAttempts: clampInt(rawPolicy.maxAttempts, 1, 5, settings.maxAttempts ?? 2),
    allowScripts: rawPolicy.allowScripts === true && settings.allowScriptNodes === true,
  };
  if (!policy.allowScripts && [...nodesById.values()].some((node) => node.type === 'script')) {
    throw invalid('工作流包含脚本节点，但全局设置未允许脚本执行（allowScriptNodes=false）');
  }
  const source = {
    kind: ['conversation', 'brief', 'manual'].includes(input.source?.kind) ? input.source.kind : 'manual',
    ...(input.source?.sessionId ? { sessionId: String(input.source.sessionId).slice(0, 200) } : {}),
    ...(input.source?.excerpt ? { excerpt: String(input.source.excerpt).slice(0, 2400) } : {}),
  };
  return {
    title,
    goal,
    template,
    workspace,
    source,
    conversationContext: typeof input.conversationContext === 'string' ? input.conversationContext.slice(0, 8000) : '',
    policy,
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

function invalid(message) {
  return new LoopAutoGoError(message, { code: 'INVALID_WORKFLOW' });
}
