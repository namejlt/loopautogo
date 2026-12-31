import { LoopAutoGoError } from './errors.js';

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled']);

export function encodeCursor(value) {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

export function decodeCursor(cursor) {
  if (cursor === undefined || cursor === null || cursor === '') return null;
  if (typeof cursor !== 'string' || cursor.length > 512) throw invalidCursor();
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (!value || typeof value !== 'object' || !Number.isFinite(value.updatedAt) || typeof value.id !== 'string') throw invalidCursor();
    return value;
  } catch {
    throw invalidCursor();
  }
}

function invalidCursor() {
  return new LoopAutoGoError('分页游标无效', { code: 'INVALID_CURSOR', status: 400 });
}

/**
 * Keyset pagination over an immutable snapshot sorted by (updatedAt desc,id desc).
 * Keyset avoids skipping rows when another run is updated between page requests.
 */
export function queryRunPage(runs, options, summarize, now) {
  const opts = options && typeof options === 'object' ? options : {};
  const limit = opts.limit === undefined ? 20 : Number(opts.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    throw new LoopAutoGoError('limit 必须是 1–100 的整数', { code: 'INVALID_QUERY', status: 400 });
  }
  const status = typeof opts.status === 'string' && opts.status.trim() ? opts.status.trim() : '';
  if (status && !['running', 'paused', 'succeeded', 'failed', 'cancelled'].includes(status)) {
    throw new LoopAutoGoError('status 无效', { code: 'INVALID_QUERY', status: 400 });
  }
  if (opts.archived !== undefined && typeof opts.archived !== 'boolean') {
    throw new LoopAutoGoError('archived 必须是布尔值', { code: 'INVALID_QUERY', status: 400 });
  }
  const q = typeof opts.q === 'string' ? opts.q.trim().toLocaleLowerCase().slice(0, 200) : '';
  const cursor = decodeCursor(opts.cursor);
  const matched = [...runs]
    .filter((run) => !status || run.status === status)
    .filter((run) => opts.archived === undefined || Boolean(run.archivedAt) === opts.archived)
    .filter((run) => !q || [run.id, run.title, run.goal].some((text) => String(text ?? '').toLocaleLowerCase().includes(q)))
    .sort(compareRuns)
    .filter((run) => !cursor || compareRuns(run, cursor) > 0);
  const page = matched.slice(0, limit);
  const hasMore = matched.length > limit;
  return {
    items: page.map((run) => ({ ...summarize(run), archivedAt: run.archivedAt ?? null, pinned: run.pinned === true })),
    nextCursor: hasMore ? encodeCursor({ updatedAt: page.at(-1).updatedAt, id: page.at(-1).id }) : null,
    hasMore,
    total: matched.length,
    serverTime: now,
  };
}

function compareRuns(a, b) {
  return (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0) || String(b.id).localeCompare(String(a.id));
}

export function cleanupEligibility(run, { now, olderThanDays, keepPinned = true, hasController = false }) {
  if (!TERMINAL.has(run.status) || hasController) return 'not-terminal';
  if (collectPending(run).length) return 'pending-gate';
  if (keepPinned && run.pinned === true) return 'pinned';
  const cutoff = now - olderThanDays * 86400000;
  if ((Number(run.endedAt ?? run.updatedAt) || 0) > cutoff) return 'too-recent';
  return null;
}

export function collectPending(run) {
  return Object.entries(run.nodes ?? {})
    .filter(([, node]) => node?.status === 'waiting_approval' && node.gate?.status === 'pending')
    .map(([nodeId, node]) => ({ runId: run.id, nodeId, attempt: node.attempt, gate: node.gate }));
}

export function normalizeCleanupOptions(input, now) {
  const value = input && typeof input === 'object' ? input : {};
  const olderThanDays = value.olderThanDays === undefined ? 30 : Number(value.olderThanDays);
  if (!Number.isInteger(olderThanDays) || olderThanDays < 0 || olderThanDays > 3650) {
    throw new LoopAutoGoError('olderThanDays 必须是 0–3650 的整数', { code: 'INVALID_CLEANUP', status: 400 });
  }
  if (value.keepPinned !== undefined && typeof value.keepPinned !== 'boolean') {
    throw new LoopAutoGoError('keepPinned 必须是布尔值', { code: 'INVALID_CLEANUP', status: 400 });
  }
  return { olderThanDays, keepPinned: value.keepPinned !== false, now };
}
