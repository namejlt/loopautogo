import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { LoopAutoGoError } from './errors.js';

export const AUDIT_GENESIS_HASH = '0'.repeat(64);
const AUDIT_DIR_NAME = 'audit';
const FILE_RE = /^\d{4}-\d{2}-\d{2}\.jsonl$/;
const ACTION_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/;
const MAX_FIELD_LEN = 80;
const MAX_RUN_ID_LEN = 128;
const MAX_DETAILS_JSON = 4000;
const MAX_STRING = 500;
const MAX_ARRAY = 50;
const MAX_KEYS = 50;
const MAX_DEPTH = 5;
const MAX_ERRORS = 50;

// Credentials must never reach the log, under any common key spelling.
const SECRET_KEY_RE = /(pass(word|wd|phrase)?|secret|token|api[-_]?key|authorization|cookie|credential|private[-_]?key|access[-_]?key|bearer)/i;
// Large bodies (prompts, model output, diffs) are omitted rather than stored.
const BODY_KEY_RE = /^(prompt|prompts|messages?|content|body|text|stdout|stderr|instructions|output|raw|rawError|diff|patch|conversation|transcript|files?)$/i;

function resolveNow(now) {
  const value = typeof now === 'function' ? now() : now instanceof Date ? now.getTime() : typeof now === 'number' ? now : Date.now();
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function canonicalJson(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).filter((key) => value[key] !== undefined).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  return JSON.stringify(String(value));
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function recordHash(recordWithoutHash) {
  return sha256(`${recordWithoutHash.previousHash ?? ''}\n${canonicalJson(recordWithoutHash)}`);
}

function sanitizeValue(value, depth, key) {
  if (key !== undefined) {
    if (SECRET_KEY_RE.test(key)) return '[REDACTED]';
    if (BODY_KEY_RE.test(key)) return '[omitted]';
  }
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value.length > MAX_STRING ? `${value.slice(0, MAX_STRING)}…[truncated ${value.length} chars]` : value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'function' || typeof value === 'symbol') return undefined;
  if (depth >= MAX_DEPTH) return '[truncated: depth]';
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_ARRAY).map((item) => sanitizeValue(item, depth + 1, undefined));
    if (value.length > MAX_ARRAY) items.push(`…[${value.length - MAX_ARRAY} more items omitted]`);
    return items;
  }
  if (typeof value === 'object') {
    if (value instanceof Date) return value.toISOString();
    if (value instanceof Error) return sanitizeValue({ name: value.name, code: value.code, message: value.message }, depth + 1, undefined);
    const out = {};
    const keys = Object.keys(value).slice(0, MAX_KEYS);
    for (const key of keys) {
      const sanitized = sanitizeValue(value[key], depth + 1, key);
      if (sanitized !== undefined) out[key] = sanitized;
    }
    if (Object.keys(value).length > MAX_KEYS) out._omittedKeys = Object.keys(value).length - MAX_KEYS;
    return out;
  }
  return undefined;
}

function sanitizeDetails(details) {
  if (details === undefined || details === null) return undefined;
  if (typeof details !== 'object' || Array.isArray(details)) {
    throw new LoopAutoGoError('审计日志 details 必须是普通对象', { code: 'INVALID_AUDIT_ENTRY' });
  }
  const sanitized = sanitizeValue(details, 0, undefined);
  const serialized = canonicalJson(sanitized);
  if (serialized.length > MAX_DETAILS_JSON) {
    return { truncated: true, length: serialized.length, preview: serialized.slice(0, 1000) };
  }
  return sanitized;
}

function validateText(value, name, maxLength) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new LoopAutoGoError(`审计日志字段 ${name} 必须是非空字符串`, { code: 'INVALID_AUDIT_ENTRY' });
  }
  const trimmed = value.trim();
  if (trimmed.length > maxLength) {
    throw new LoopAutoGoError(`审计日志字段 ${name} 超过 ${maxLength} 字符`, { code: 'INVALID_AUDIT_ENTRY' });
  }
  return trimmed;
}

/**
 * Append-only audit log: one JSONL file per UTC day under `<dataDir>/audit/`.
 * Each record is chained to the previous one (across day files as well):
 *   hash = sha256(previousHash + '\n' + canonicalJSON(record without hash))
 * The first record of the log chains to AUDIT_GENESIS_HASH. `idFactory` is
 * accepted for call-site compatibility; records are identified by `(date,seq)`.
 */
export function createAuditLog({ dataDir, now, idFactory } = {}) {
  void idFactory;
  if (typeof dataDir !== 'string' || !dataDir.trim()) {
    throw new LoopAutoGoError('createAuditLog 需要 dataDir', { code: 'INVALID_AUDIT_ENTRY' });
  }
  const dir = path.join(path.resolve(dataDir), AUDIT_DIR_NAME);
  let state = { date: '', seq: 0, hash: AUDIT_GENESIS_HASH };
  let queue = Promise.resolve();

  const filePathFor = (date) => path.join(dir, `${date}.jsonl`);

  async function listFiles() {
    try {
      const names = await fs.readdir(dir);
      return names.filter((name) => FILE_RE.test(name)).sort();
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async function readLines(file) {
    const text = await fs.readFile(file, 'utf8');
    return text.split(/\r?\n/).filter((line) => line.trim().length > 0);
  }

  async function tailOf(file) {
    const lines = await readLines(file);
    if (!lines.length) return null;
    try {
      const parsed = JSON.parse(lines[lines.length - 1]);
      if (typeof parsed?.seq !== 'number' || typeof parsed?.hash !== 'string') throw new Error('missing seq/hash');
      return { seq: parsed.seq, hash: parsed.hash };
    } catch {
      throw new LoopAutoGoError(`审计日志尾部损坏，拒绝继续追加：${file}`, { code: 'AUDIT_INTEGRITY' });
    }
  }

  async function ensureState(date) {
    // Always re-read the tail: the file is the source of truth. This also
    // detects external corruption/tampering before extending the chain.
    const file = filePathFor(date);
    let tail = null;
    try {
      tail = await tailOf(file);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (!tail) {
      // New day file: continue the chain from the latest earlier day file.
      const earlier = (await listFiles()).filter((name) => name < `${date}.jsonl`);
      for (let index = earlier.length - 1; index >= 0 && !tail; index -= 1) {
        try {
          tail = await tailOf(path.join(dir, earlier[index]));
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error;
        }
      }
    }
    state = tail ? { date, seq: tail.seq, hash: tail.hash } : { date, seq: 0, hash: AUDIT_GENESIS_HASH };
  }

  async function appendEntry(entry) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new LoopAutoGoError('审计日志条目必须是对象', { code: 'INVALID_AUDIT_ENTRY' });
    }
    const action = validateText(entry.action, 'action', MAX_FIELD_LEN);
    if (!ACTION_RE.test(action)) {
      throw new LoopAutoGoError('审计日志字段 action 格式不合法', { code: 'INVALID_AUDIT_ENTRY' });
    }
    const actor = validateText(entry.actor, 'actor', MAX_FIELD_LEN);
    const source = validateText(entry.source, 'source', MAX_FIELD_LEN);
    let runId;
    if (entry.runId !== undefined && entry.runId !== null) runId = validateText(entry.runId, 'runId', MAX_RUN_ID_LEN);
    const details = sanitizeDetails(entry.details);

    await fs.mkdir(dir, { recursive: true });
    const at = resolveNow(now).toISOString();
    const date = at.slice(0, 10);
    await ensureState(date);
    const record = {
      seq: state.seq + 1,
      at,
      action,
      actor,
      source,
      ...(runId !== undefined ? { runId } : {}),
      ...(details !== undefined ? { details } : {}),
      previousHash: state.hash,
    };
    const hash = recordHash(record);
    const full = { ...record, hash };
    const line = JSON.stringify(full);
    const file = filePathFor(date);

    await fs.appendFile(file, `${line}\n`, 'utf8');

    // Self-check after write: the tail must round-trip and its hash must match
    // the chain. If not, refuse to advance in-memory state and surface it.
    const lines = await readLines(file);
    const tail = lines[lines.length - 1];
    let intact = false;
    if (tail === line) {
      try {
        const parsed = JSON.parse(tail);
        const { hash: stored, ...rest } = parsed;
        intact = stored === hash && recordHash(rest) === hash;
      } catch {
        intact = false;
      }
    }
    if (!intact) {
      throw new LoopAutoGoError(`审计日志写后校验失败：${file}`, { code: 'AUDIT_INTEGRITY' });
    }
    state = { date, seq: record.seq, hash };
    return full;
  }

  async function verifyAll() {
    const files = await listFiles();
    const errors = [];
    let entries = 0;
    let expectedPrev = AUDIT_GENESIS_HASH;
    let expectedSeq = 1;
    const pushError = (file, line, code, message) => {
      if (errors.length < MAX_ERRORS) errors.push({ file: path.basename(file), line, code, message });
    };
    for (const name of files) {
      const file = path.join(dir, name);
      let lines;
      try {
        lines = await readLines(file);
      } catch (error) {
        pushError(file, 0, 'AUDIT_READ_FAILED', `无法读取审计日志：${error?.message ?? error}`);
        continue;
      }
      for (let index = 0; index < lines.length; index += 1) {
        entries += 1;
        let parsed;
        try {
          parsed = JSON.parse(lines[index]);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
        } catch {
          pushError(file, index + 1, 'AUDIT_MALFORMED', '审计记录不是合法 JSON 对象');
          expectedPrev = null; // chain can no longer be anchored
          continue;
        }
        const stored = parsed.hash;
        const { hash: _ignored, ...rest } = parsed;
        if (typeof stored !== 'string' || stored !== recordHash(rest)) {
          pushError(file, index + 1, 'AUDIT_HASH_MISMATCH', '审计记录哈希不匹配（内容被篡改）');
        }
        if (expectedPrev !== null && parsed.previousHash !== expectedPrev) {
          pushError(file, index + 1, 'AUDIT_CHAIN_BROKEN', '审计记录 previousHash 与前一条记录不一致（记录缺失或被替换）');
        }
        if (parsed.seq !== expectedSeq) {
          pushError(file, index + 1, 'AUDIT_SEQ_BROKEN', `审计记录 seq 不连续：期望 ${expectedSeq}，实际 ${String(parsed.seq)}`);
        }
        expectedPrev = typeof stored === 'string' ? stored : null;
        expectedSeq = typeof parsed.seq === 'number' ? parsed.seq + 1 : expectedSeq + 1;
      }
    }
    return { ok: errors.length === 0, entries, files, errors };
  }

  async function verify({ date } = {}) {
    const result = await verifyAll();
    if (date) {
      const filtered = result.errors.filter((item) => item.file === `${date}.jsonl`);
      return { ...result, ok: filtered.length === 0, errors: filtered };
    }
    return result;
  }

  async function read({ date } = {}) {
    const targetDate = date ?? resolveNow(now).toISOString().slice(0, 10);
    const file = filePathFor(targetDate);
    let lines;
    try {
      lines = await readLines(file);
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
    return lines.map((line, index) => {
      try {
        return JSON.parse(line);
      } catch {
        throw new LoopAutoGoError(`审计日志第 ${index + 1} 行不是合法 JSON：${file}`, { code: 'AUDIT_INTEGRITY' });
      }
    });
  }

  function append(entry) {
    // Serialize appends so concurrent callers cannot reuse a seq/hash.
    const task = queue.then(() => appendEntry(entry));
    queue = task.then(() => undefined, () => undefined);
    return task;
  }

  return { dir, filePathFor, append, verify, read };
}
