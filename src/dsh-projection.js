/**
 * Read-only projection of a run for display inside the DSH host.
 *
 * `projectRunForDsh(run)` is a pure function: it reads the run object, never
 * mutates it, never touches the filesystem, env, clock or engine services, and
 * returns a deeply frozen DTO containing only what a host UI may show:
 * identity, status, progress, node summaries, safe relative artifact links and
 * the already-built failureSummary (if the run has one).
 *
 * Deliberately NOT included: prompts, conversation context, goals, node
 * instructions, LLM output, events, diagnostics, rework feedback, workspace
 * paths (absolute), environment, credentials, job/controller handles.
 *
 * Why no double-write into the DSH Session: the LoopAutoGo run store is the
 * single source of truth for run state and events. Pushing the same state into
 * DSH jobs or Session events would create two writable copies that drift, and
 * would hand DSH a cancellation path outside LoopAutoGo's own controller. The
 * host therefore only projects; control actions stay in LoopAutoGo.
 */

export const DSH_PROJECTION_SCHEMA_VERSION = 1;
export const DEFAULT_ARTIFACT_BASE = 'artifacts';
const MAX_ARTIFACTS = 500;
const MAX_NODES = 500;
const MAX_TEXT = 200;
const CONTROL_RE = /[\u0000-\u001f\u007f]/g;
const SK_RE = /sk-[A-Za-z0-9_-]{8,}/g;
const GH_RE = /gh[pousr]_[A-Za-z0-9]{10,}/g;
const BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]+/gi;
const KV_RE = /((?:api[_-]?key|access[_-]?token|refresh[_-]?token|token|password|passwd|secret|authorization)\s*[:=]\s*)(?:Bearer\s+[^\s,;]+|"[^"]*"|'[^']*'|[^\s,;]+)/gi;

function redactSecrets(text) {
  return text
    .replace(KV_RE, '$1[REDACTED]')
    .replace(BEARER_RE, 'Bearer [REDACTED]')
    .replace(SK_RE, '[REDACTED]')
    .replace(GH_RE, '[REDACTED]')
    ;
}

function cleanText(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return undefined;
  const cleaned = redactSecrets(value.replace(CONTROL_RE, ' ')).trim();
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}

function cleanNumber(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function cleanTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) return cleanText(value, 40);
  return undefined;
}

function withValue(target, key, value) {
  if (value !== undefined) target[key] = value;
  return target;
}

/** Normalize an artifact-store relative path; returns null for anything unsafe. */
function safeRelativePath(value) {
  if (typeof value !== 'string' || !value || value.length > 400) return null;
  if (value.includes('\\') || value.includes('\0') || value.startsWith('/')) return null;
  if (/^[A-Za-z]:/.test(value) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value)) return null;
  const segments = value.split('/');
  if (!segments.length) return null;
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') return null;
    if (/[<>:"|?*\u0000-\u001f\u007f]/.test(segment)) return null;
  }
  return segments.join('/');
}

function normalizeBase(base) {
  if (base === undefined) return DEFAULT_ARTIFACT_BASE;
  if (typeof base !== 'string') throw new TypeError('artifactBase 必须是相对路径字符串');
  const trimmed = base.trim().replace(/^\/+|\/+$/g, '');
  if (!trimmed) return '';
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed) || trimmed.startsWith('//') || trimmed.split('/').some((segment) => segment === '..' || segment === '.')) {
    throw new TypeError('artifactBase 必须是相对路径，不能包含协议、主机或 ..');
  }
  return trimmed.split('/').map((segment) => encodeURIComponent(segment)).join('/');
}

/**
 * Build a relative, URL-encoded artifact link (no scheme, no host, no absolute
 * path): `<artifactBase>/<runId>/<relativePath segments>`. The host resolves
 * it against its own artifact origin.
 */
export function artifactHref(runId, relativePath, base = DEFAULT_ARTIFACT_BASE) {
  const safe = safeRelativePath(relativePath);
  if (!safe) return null;
  const prefix = normalizeBase(base);
  const encodedRun = encodeURIComponent(String(runId ?? ''));
  const encodedPath = safe.split('/').map((segment) => encodeURIComponent(segment)).join('/');
  return [prefix, encodedRun, encodedPath].filter((part) => part !== '').join('/');
}

function projectArtifact(artifact, runId, base) {
  if (!artifact || typeof artifact !== 'object' || Array.isArray(artifact)) return null;
  const id = cleanText(artifact.id, 160);
  const relativePath = safeRelativePath(artifact.relativePath);
  if (!id || !relativePath) return null;
  const out = { id, relativePath };
  withValue(out, 'href', artifactHref(runId, relativePath, base));
  withValue(out, 'nodeId', cleanText(artifact.nodeId, 120));
  withValue(out, 'attempt', cleanNumber(artifact.attempt));
  withValue(out, 'name', cleanText(artifact.name, 160));
  withValue(out, 'kind', cleanText(artifact.kind, 40));
  withValue(out, 'mediaType', cleanText(artifact.mediaType, 80));
  withValue(out, 'size', cleanNumber(artifact.size));
  withValue(out, 'createdAt', cleanTimestamp(artifact.createdAt));
  return out;
}

function projectEvidence(evidence) {
  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) return undefined;
  const out = {};
  withValue(out, 'nodeId', cleanText(evidence.nodeId, 120));
  withValue(out, 'nodeTitle', cleanText(evidence.nodeTitle, 160));
  withValue(out, 'attempt', cleanNumber(evidence.attempt));
  withValue(out, 'provider', cleanText(evidence.provider, 60));
  withValue(out, 'model', cleanText(evidence.model, 120));
  withValue(out, 'effort', cleanText(evidence.effort, 60));
  withValue(out, 'exitCode', cleanNumber(evidence.exitCode));
  withValue(out, 'durationMs', cleanNumber(evidence.durationMs));
  if (Array.isArray(evidence.artifactIds)) {
    out.artifactIds = evidence.artifactIds.filter((item) => typeof item === 'string').slice(0, 50).map((item) => cleanText(item, 160));
  }
  return out;
}

function projectFailureSummary(summary) {
  if (!summary || typeof summary !== 'object' || Array.isArray(summary)) return undefined;
  const out = {};
  withValue(out, 'schemaVersion', cleanNumber(summary.schemaVersion));
  withValue(out, 'code', cleanText(summary.code, 80));
  withValue(out, 'title', cleanText(summary.title, 160));
  withValue(out, 'category', cleanText(summary.category, 40));
  withValue(out, 'kind', cleanText(summary.kind, 40));
  withValue(out, 'reason', cleanText(summary.reason, 500));
  if (summary.retry && typeof summary.retry === 'object') {
    out.retry = {};
    withValue(out.retry, 'scope', cleanText(summary.retry.scope, 20));
    withValue(out.retry, 'retryable', typeof summary.retry.retryable === 'boolean' ? summary.retry.retryable : undefined);
  }
  if (Array.isArray(summary.suggestions)) {
    out.suggestions = summary.suggestions
      .filter((item) => item && typeof item === 'object')
      .slice(0, 10)
      .map((item) => {
        const suggestion = {};
        withValue(suggestion, 'code', cleanText(item.code, 80));
        withValue(suggestion, 'label', cleanText(item.label, 160));
        return suggestion;
      });
  }
  const evidence = projectEvidence(summary.evidence);
  if (evidence) out.evidence = evidence;
  if (summary.rawError && typeof summary.rawError === 'object' && !Array.isArray(summary.rawError)) {
    const raw = {};
    withValue(raw, 'name', cleanText(summary.rawError.name, 80));
    withValue(raw, 'code', cleanText(summary.rawError.code, 80));
    withValue(raw, 'message', cleanText(summary.rawError.message, 800));
    withValue(raw, 'stderr', cleanText(summary.rawError.stderr, 1000));
    withValue(raw, 'exitCode', cleanNumber(summary.rawError.exitCode));
    out.rawError = raw;
  }
  return out;
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/**
 * @param {object} run Run state (must have `id`, `status`, optional
 *   `workflow.nodes`, `nodes`, `artifacts`, `failureSummary`).
 * @param {{artifactBase?: string}} [options] Relative base for artifact hrefs.
 * @returns {Readonly<object>} Frozen, JSON-safe DTO.
 */
export function projectRunForDsh(run, options = {}) {
  if (!run || typeof run !== 'object' || Array.isArray(run)) {
    throw new TypeError('projectRunForDsh 需要 run 对象');
  }
  const base = normalizeBase(options?.artifactBase);
  const id = cleanText(run.id, 128) ?? '';
  const dto = {
    schemaVersion: DSH_PROJECTION_SCHEMA_VERSION,
    readOnly: true,
    id,
    title: cleanText(run.title, 200) ?? '',
    status: cleanText(run.status, 40) ?? 'unknown',
  };
  for (const key of ['createdAt', 'updatedAt', 'startedAt', 'endedAt']) withValue(dto, key, cleanTimestamp(run[key]));

  const defs = Array.isArray(run.workflow?.nodes) ? run.workflow.nodes : [];
  const runtime = run.nodes && typeof run.nodes === 'object' && !Array.isArray(run.nodes) ? run.nodes : {};
  const seen = new Set();
  const nodes = [];
  for (const def of [...defs, ...Object.keys(runtime).map((nodeId) => ({ id: nodeId, title: runtime[nodeId]?.title, type: runtime[nodeId]?.type }))]) {
    if (!def || typeof def !== 'object' || nodes.length >= MAX_NODES) continue;
    const nodeId = cleanText(def.id, 120);
    if (!nodeId || seen.has(nodeId)) continue;
    seen.add(nodeId);
    const state = runtime[def.id] && typeof runtime[def.id] === 'object' ? runtime[def.id] : {};
    const summary = {
      id: nodeId,
      title: cleanText(def.title, 160) ?? nodeId,
      type: cleanText(def.type, 40) ?? 'unknown',
      status: cleanText(state.status, 40) ?? 'pending',
      attempt: cleanNumber(state.attempt) ?? 0,
    };
    withValue(summary, 'startedAt', cleanTimestamp(state.startedAt));
    withValue(summary, 'endedAt', cleanTimestamp(state.endedAt));
    withValue(summary, 'durationMs', cleanNumber(state.durationMs));
    withValue(summary, 'errorCode', cleanText(state.errorCode ?? state.error?.code, 80));
    summary.waitingForApproval = state.status === 'waiting_approval';
    nodes.push(summary);
  }

  const artifacts = [];
  let omittedArtifacts = 0;
  for (const artifact of Array.isArray(run.artifacts) ? run.artifacts : []) {
    if (artifact && artifact.active === false) continue;
    if (artifacts.length >= MAX_ARTIFACTS) {
      omittedArtifacts += 1;
      continue;
    }
    const projected = projectArtifact(artifact, id, base);
    if (projected) artifacts.push(projected);
    else omittedArtifacts += 1;
  }
  for (const node of nodes) {
    node.artifactCount = artifacts.filter((artifact) => artifact.nodeId === node.id && artifact.attempt === node.attempt).length;
  }

  const counts = { succeeded: 0, failed: 0, cancelled: 0, skipped: 0 };
  for (const node of nodes) {
    if (Object.hasOwn(counts, node.status)) counts[node.status] += 1;
  }
  const done = counts.succeeded + counts.failed + counts.cancelled + counts.skipped;
  dto.progress = {
    total: nodes.length,
    done,
    succeeded: counts.succeeded,
    failed: counts.failed,
    cancelled: counts.cancelled,
    skipped: counts.skipped,
    running: nodes.filter((node) => node.status === 'running').length,
    pending: nodes.filter((node) => node.status === 'pending').length,
    waitingApproval: nodes.filter((node) => node.status === 'waiting_approval').length,
    percent: nodes.length ? Math.round((done / nodes.length) * 100) : 0,
  };
  dto.nodes = nodes;
  dto.pendingGates = nodes.filter((node) => node.type === 'human_gate' && node.status === 'waiting_approval').map((node) => ({ nodeId: node.id, title: node.title }));
  dto.artifacts = artifacts;
  dto.artifactCount = artifacts.length;
  dto.omitted = { artifacts: omittedArtifacts };
  const failureSummary = projectFailureSummary(run.failureSummary);
  if (failureSummary) dto.failureSummary = failureSummary;
  return deepFreeze(dto);
}
