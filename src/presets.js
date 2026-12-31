import { LoopAutoGoError } from './errors.js';

export const MAX_PRESETS = 50;
export const PRESET_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;

/** Keep only definition data; outputs, run ids and credentials never enter presets. */
export function presetDefinition(workflow) {
  const source = workflow && typeof workflow === 'object' ? workflow : {};
  return structuredClone({
    title: source.title,
    goal: source.goal,
    template: source.template,
    ...(source.templateName ? { templateName: source.templateName } : {}),
    workspace: source.workspace,
    source: source.source,
    conversationContext: source.conversationContext,
    policy: source.policy,
    ...(source.execution ? { execution: source.execution } : {}),
    nodes: source.nodes,
    edges: source.edges,
  });
}

export function normalizePresetFields(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new LoopAutoGoError('预设必须是对象', { code: 'INVALID_PRESET', status: 400 });
  }
  const title = typeof input.title === 'string' ? input.title.trim() : '';
  if (!title || title.length > 120) {
    throw new LoopAutoGoError('预设 title 必须为 1–120 个字符', { code: 'INVALID_PRESET', status: 400 });
  }
  if (input.description !== undefined && (typeof input.description !== 'string' || input.description.length > 500)) {
    throw new LoopAutoGoError('预设 description 必须是不超过 500 字符的字符串', { code: 'INVALID_PRESET', status: 400 });
  }
  if (input.id !== undefined && (typeof input.id !== 'string' || !PRESET_ID.test(input.id))) {
    throw new LoopAutoGoError('预设 id 无效', { code: 'INVALID_PRESET', status: 400 });
  }
  return { id: input.id, title, description: input.description?.trim() ?? '' };
}

export function loadPresetRecords(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.presets)) return [];
  const seen = new Set();
  const result = [];
  for (const item of raw.presets.slice(0, MAX_PRESETS)) {
    if (!item || typeof item.id !== 'string' || !PRESET_ID.test(item.id) || seen.has(item.id)) continue;
    if (typeof item.title !== 'string' || !item.title.trim() || !item.workflow || typeof item.workflow !== 'object') continue;
    seen.add(item.id);
    result.push(item);
  }
  return result;
}
