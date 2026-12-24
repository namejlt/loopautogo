import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { OrchestratorEngine } from '../src/engine.js';

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Every top-level test gets its own dataDir and workspace. The cleanup helper
 * disposes every engine that was created for the test before removing files.
 */
export async function withSandbox({ settings = {}, engineOptions = {} } = {}, fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-test-'));
  const dataDir = path.join(root, 'data');
  const workspace = path.join(root, 'workspace');
  await fs.mkdir(workspace, { recursive: true });
  const engines = [];

  const sandbox = {
    root,
    dataDir,
    workspace,
    async newEngine(settingsPatch = {}) {
      const engine = new OrchestratorEngine({ dataDir, ...engineOptions });
      engines.push(engine);
      await engine.ready;
      if (Object.keys(settingsPatch).length) await engine.saveSettings(settingsPatch);
      return engine;
    },
    async cleanup() {
      for (const engine of [...engines].reverse()) {
        try {
          await engine.dispose();
        } catch {
          // Keep cleaning the remaining engines and the temporary directory.
        }
      }
      await fs.rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 });
    },
  };
  sandbox.engine = await sandbox.newEngine(settings);

  try {
    return await fn(sandbox);
  } finally {
    await sandbox.cleanup();
  }
}

export function describeRun(run) {
  if (!run) return 'run=<missing>';
  const nodes = Object.entries(run.nodes ?? {})
    .map(([id, node]) => {
      const extra = node.error ? ` error=${String(node.error).replace(/\s+/g, ' ').slice(0, 140)}` : '';
      return `${id}:${node.status}#${node.attempt}${extra}`;
    })
    .join(', ');
  return `run=${run.id ?? '?'} status=${run.status} nodes=[${nodes}]`;
}

export async function waitFor(check, { timeout = 7000, interval = 20, label = 'condition', details } = {}) {
  const started = Date.now();
  let lastError;
  for (;;) {
    try {
      const value = await check();
      if (value) return value;
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    if (Date.now() - started >= timeout) {
      let extra = '';
      if (details) {
        try {
          extra = await details();
        } catch {
          // The primary failure below is more useful than a second diagnostics error.
        }
      }
      assert.fail(
        `${label} was not satisfied within ${timeout}ms`
        + `${extra ? `; ${extra}` : ''}`
        + `${lastError ? `; last error: ${lastError.message}` : ''}`,
      );
    }
    await sleep(interval);
  }
}

export async function waitForRun(engine, runId, predicate, options = {}) {
  return waitFor(async () => {
    const run = await engine.getRun(runId);
    return predicate(run) ? run : null;
  }, {
    ...options,
    label: options.label ?? `run ${runId} reaches expected state`,
    details: options.details ?? (async () => describeRun(await engine.getRun(runId))),
  });
}

/** Await a promise or synchronous throw and return the error for precise assertions. */
export async function captureError(action) {
  try {
    await (typeof action === 'function' ? action() : action);
  } catch (error) {
    return error;
  }
  assert.fail('Expected the operation to fail, but it completed successfully');
}

export async function assertError(action, code, { status, message } = {}) {
  const error = await captureError(action);
  assert.equal(error.code, code, `expected error code ${code}, got ${error.code}: ${error.message}`);
  if (status !== undefined) assert.equal(error.status, status, `expected HTTP status ${status}: ${error.message}`);
  if (message !== undefined) {
    if (message instanceof RegExp) assert.match(error.message, message);
    else assert.ok(error.message.includes(message), `expected "${message}" in: ${error.message}`);
  }
  return error;
}
