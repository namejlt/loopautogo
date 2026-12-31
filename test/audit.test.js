import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createAuditLog } from '../src/audit.js';
import { assertError } from './helpers.js';

const DAY1 = Date.UTC(2026, 11, 30, 10, 0, 0);
const DAY2 = Date.UTC(2026, 11, 31, 10, 0, 0);
const DAY3 = Date.UTC(2027, 0, 1, 10, 0, 0);

function clock(start, stepMs = 1000) {
  let current = start;
  const now = () => {
    const value = current;
    current += stepMs;
    return value;
  };
  return now;
}

async function readJsonl(file) {
  const text = await fs.readFile(file, 'utf8');
  return text.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

test('createAuditLog appends hash-chained records to audit/YYYY-MM-DD.jsonl and creates missing directories', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-audit-'));
  try {
    const dataDir = path.join(temp, 'nested', 'data');
    const log = createAuditLog({ dataDir, now: clock(DAY1), idFactory: () => 'unused' });
    assert.equal(log.dir, path.join(dataDir, 'audit'));
    assert.equal(log.filePathFor('2026-12-30'), path.join(dataDir, 'audit', '2026-12-30.jsonl'));

    // verify() on a log that does not exist yet is trivially ok.
    assert.deepEqual(await log.verify(), { ok: true, entries: 0, files: [], errors: [] });

    const first = await log.append({ action: 'run.created', actor: 'user', source: 'web', runId: 'run-1', details: { template: 'default', nodes: 3 } });
    const second = await log.append({ action: 'run.started', actor: 'engine', source: 'scheduler', runId: 'run-1' });
    const third = await log.append({ action: 'settings.updated', actor: 'user', source: 'api', details: { changed: ['defaultProvider'] } });

    assert.equal(first.seq, 1);
    assert.equal(second.seq, 2);
    assert.equal(third.seq, 3);
    assert.equal(first.at, new Date(DAY1).toISOString());
    assert.equal(first.previousHash, '0'.repeat(64));
    assert.equal(second.previousHash, first.hash);
    assert.equal(third.previousHash, second.hash);
    for (const record of [first, second, third]) {
      assert.match(record.hash, /^[0-9a-f]{64}$/);
      assert.deepEqual(Object.keys(record), [
        'seq', 'at', 'action', 'actor', 'source', ...(record.runId !== undefined ? ['runId'] : []),
        ...(record.details !== undefined ? ['details'] : []), 'previousHash', 'hash',
      ]);
    }
    assert.deepEqual(first.details, { nodes: 3, template: 'default' });
    assert.equal(second.runId, 'run-1');
    assert.equal(second.details, undefined);

    const file = path.join(dataDir, 'audit', '2026-12-30.jsonl');
    const onDisk = await readJsonl(file);
    assert.equal(onDisk.length, 3);
    assert.deepEqual(onDisk, [first, second, third]);
    const verified = await log.verify();
    assert.equal(verified.ok, true);
    assert.equal(verified.entries, 3);
    assert.deepEqual(verified.files, ['2026-12-30.jsonl']);
    assert.deepEqual(verified.errors, []);
    assert.equal((await log.read({ date: '2026-12-30' })).length, 3);
    assert.deepEqual(await log.read({ date: '2026-12-29' }), []);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('audit log is independent from run data: deleting run records does not affect it, and tampering is detected', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-audit-tamper-'));
  try {
    const dataDir = path.join(temp, 'data');
    const runsDir = path.join(dataDir, 'runs');
    await fs.mkdir(runsDir, { recursive: true });
    await fs.writeFile(path.join(runsDir, 'run-1.json'), JSON.stringify({ id: 'run-1', status: 'failed' }), 'utf8');
    const log = createAuditLog({ dataDir, now: clock(DAY1) });
    await log.append({ action: 'run.created', actor: 'user', source: 'web', runId: 'run-1' });
    await log.append({ action: 'run.failed', actor: 'engine', source: 'scheduler', runId: 'run-1', details: { code: 'CLI_FAILED' } });
    await log.append({ action: 'run.deleted', actor: 'user', source: 'web', runId: 'run-1' });

    // Deleting the run does not (and must not) remove audit records.
    await fs.rm(runsDir, { recursive: true, force: true });
    assert.equal((await log.verify()).ok, true);
    assert.equal((await log.read({ date: '2026-12-30' })).length, 3);

    const file = log.filePathFor('2026-12-30');
    const original = await fs.readFile(file, 'utf8');
    const records = await readJsonl(file);

    // 1) Tamper with a field: hash mismatch is detected.
    const tampered = records.map((record, index) => (index === 1 ? { ...record, actor: 'attacker' } : record));
    await fs.writeFile(file, `${tampered.map((record) => JSON.stringify(record)).join('\n')}\n`, 'utf8');
    const tamperResult = await log.verify();
    assert.equal(tamperResult.ok, false);
    assert.ok(tamperResult.errors.some((item) => item.code === 'AUDIT_HASH_MISMATCH' && item.line === 2));
    assert.ok(tamperResult.errors.every((item) => item.file === '2026-12-30.jsonl'));

    // 2) Delete a middle record: the chain breaks at the following record.
    await fs.writeFile(file, `${[records[0], records[2]].map((record) => JSON.stringify(record)).join('\n')}\n`, 'utf8');
    const deleted = await log.verify();
    assert.equal(deleted.ok, false);
    assert.ok(deleted.errors.some((item) => item.code === 'AUDIT_CHAIN_BROKEN'));
    assert.ok(deleted.errors.some((item) => item.code === 'AUDIT_SEQ_BROKEN'));

    // 3) Corrupt line: malformed JSON is reported, not thrown.
    await fs.writeFile(file, `${JSON.stringify(records[0])}\n{not json}\n`, 'utf8');
    const corrupt = await log.verify();
    assert.equal(corrupt.ok, false);
    assert.ok(corrupt.errors.some((item) => item.code === 'AUDIT_MALFORMED' && item.line === 2));

    // 4) Restoring the original content verifies again.
    await fs.writeFile(file, original, 'utf8');
    assert.equal((await log.verify()).ok, true);

    // 5) Appending on top of a corrupt tail refuses to extend the chain.
    await fs.writeFile(file, `${original}this is not json\n`, 'utf8');
    await assertError(() => log.append({ action: 'run.created', actor: 'user', source: 'web' }), 'AUDIT_INTEGRITY');
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('audit chain continues across day files and detects missing days', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-audit-days-'));
  try {
    const dataDir = path.join(temp, 'data');
    let now = clock(DAY1);
    const log = createAuditLog({ dataDir, now: () => now() });
    const a = await log.append({ action: 'run.created', actor: 'user', source: 'web', runId: 'r1' });
    const b = await log.append({ action: 'run.started', actor: 'engine', source: 'scheduler', runId: 'r1' });
    now = clock(DAY2);
    const c = await log.append({ action: 'run.completed', actor: 'engine', source: 'scheduler', runId: 'r1' });
    now = clock(DAY3);
    const d = await log.append({ action: 'run.cleaned', actor: 'system', source: 'maintenance' });

    assert.equal(c.seq, 3);
    assert.equal(c.previousHash, b.hash);
    assert.equal(c.at.slice(0, 10), '2026-12-31');
    assert.equal(d.seq, 4);
    assert.equal(d.previousHash, c.hash);
    assert.equal(d.at.slice(0, 10), '2027-01-01');
    assert.equal((await readJsonl(log.filePathFor('2026-12-30'))).length, 2);

    const verified = await log.verify();
    assert.equal(verified.ok, true);
    assert.equal(verified.entries, 4);
    assert.deepEqual(verified.files, ['2026-12-30.jsonl', '2026-12-31.jsonl', '2027-01-01.jsonl']);

    // Per-day verify filters errors to that day's file.
    assert.equal((await log.verify({ date: '2026-12-31' })).ok, true);

    // Removing an entire middle day file is detected from the surviving chain.
    await fs.rm(log.filePathFor('2026-12-31'));
    const afterDelete = await log.verify();
    assert.equal(afterDelete.ok, false);
    assert.ok(afterDelete.errors.some((item) => item.file === '2027-01-01.jsonl' && item.code === 'AUDIT_CHAIN_BROKEN'));
    assert.equal((await log.verify({ date: '2026-12-30' })).ok, true);
    assert.equal((await log.verify({ date: '2027-01-01' })).ok, false);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('audit log redacts credentials, omits large bodies and bounds details size', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-audit-redact-'));
  try {
    const log = createAuditLog({ dataDir: path.join(temp, 'data'), now: clock(DAY1) });
    const record = await log.append({
      action: 'settings.updated',
      actor: 'user',
      source: 'api',
      details: {
        token: 'sk-super-secret-token',
        apiKey: 'sk-ant-api-key-value',
        password: 'hunter2',
        nested: { authorization: 'Bearer abc.def.ghi', cookie: 'sid=xyz', safe: 'visible-value' },
        prompt: 'THIS PROMPT MUST NEVER BE STORED '.repeat(20),
        command: 'npm run build',
        big: 'x'.repeat(5000),
        list: Array.from({ length: 80 }, (_, index) => index),
        deep: { a: { b: { c: { d: { e: { f: { g: 'too deep' } } } } } } },
        count: 3,
        ok: true,
      },
    });
    const file = log.filePathFor('2026-12-30');
    const text = await fs.readFile(file, 'utf8');
    for (const secret of ['sk-super-secret-token', 'sk-ant-api-key-value', 'hunter2', 'Bearer abc.def.ghi', 'sid=xyz', 'THIS PROMPT MUST NEVER BE STORED']) {
      assert.ok(!text.includes(secret), `audit log must not contain ${secret}`);
    }
    assert.equal(record.details.token, '[REDACTED]');
    assert.equal(record.details.apiKey, '[REDACTED]');
    assert.equal(record.details.password, '[REDACTED]');
    assert.deepEqual(record.details.nested, { authorization: '[REDACTED]', cookie: '[REDACTED]', safe: 'visible-value' });
    assert.equal(record.details.prompt, '[omitted]');
    assert.equal(record.details.big.length <= 600, true);
    assert.match(record.details.big, /truncated 5000 chars/);
    assert.equal(record.details.list.length, 51);
    assert.match(record.details.list[50], /30 more items omitted/);
    assert.match(JSON.stringify(record.details.deep), /depth/);
    assert.equal(record.details.count, 3);
    assert.equal(record.details.ok, true);
    assert.equal(record.details.command, 'npm run build');
    assert.ok(JSON.stringify(record.details).length < 4000);
    assert.equal((await log.verify()).ok, true);

    // Oversized details are replaced by a bounded marker, never stored raw.
    const huge = {};
    for (let index = 0; index < 30; index += 1) huge[`field${index}`] = 'y'.repeat(400);
    const bounded = await log.append({ action: 'run.created', actor: 'user', source: 'web', details: huge });
    assert.equal(bounded.details.truncated, true);
    assert.ok(JSON.stringify(bounded.details).length < 1200);
    assert.equal((await log.verify()).ok, true);
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});

test('audit log validates entries, serializes concurrent appends and self-checks after write', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-audit-concurrent-'));
  try {
    const log = createAuditLog({ dataDir: path.join(temp, 'data'), now: clock(DAY1, 5) });
    await assertError(() => log.append({ actor: 'user', source: 'web' }), 'INVALID_AUDIT_ENTRY');
    await assertError(() => log.append({ action: 'run.created', source: 'web' }), 'INVALID_AUDIT_ENTRY');
    await assertError(() => log.append({ action: 'run.created', actor: 'user' }), 'INVALID_AUDIT_ENTRY');
    await assertError(() => log.append({ action: 'run created!', actor: 'user', source: 'web' }), 'INVALID_AUDIT_ENTRY');
    await assertError(() => log.append({ action: 'run.created', actor: 'user', source: 'web', runId: 42 }), 'INVALID_AUDIT_ENTRY');
    await assertError(() => log.append({ action: 'run.created', actor: 'user', source: 'web', details: ['not', 'object'] }), 'INVALID_AUDIT_ENTRY');
    await assertError(() => log.append('not an object'), 'INVALID_AUDIT_ENTRY');
    assert.equal((await log.read({ date: '2026-12-30' })).length, 0, 'invalid entries are not written');

    const records = await Promise.all(Array.from({ length: 25 }, (_, index) => log.append({
      action: 'node.attempt', actor: 'engine', source: 'scheduler', runId: 'run-concurrent', details: { index },
    })));
    assert.deepEqual(records.map((record) => record.seq), Array.from({ length: 25 }, (_, index) => index + 1));
    assert.equal(new Set(records.map((record) => record.hash)).size, 25);
    const verified = await log.verify();
    assert.equal(verified.ok, true);
    assert.equal(verified.entries, 25);
    const onDisk = await readJsonl(log.filePathFor('2026-12-30'));
    assert.deepEqual(onDisk.map((record) => record.seq), Array.from({ length: 25 }, (_, index) => index + 1));
    for (let index = 1; index < onDisk.length; index += 1) {
      assert.equal(onDisk[index].previousHash, onDisk[index - 1].hash);
    }
  } finally {
    await fs.rm(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 40 });
  }
});
