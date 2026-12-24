import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { defaultWorkspace, publicSettings, DEFAULT_SETTINGS, cloneSettings } from '../src/settings.js';
import { OrchestratorEngine } from '../src/engine.js';

test('an unset default workspace is never silently replaced by the Host process cwd', async () => {
  assert.equal(defaultWorkspace(cloneSettings(DEFAULT_SETTINGS)), '');
  assert.equal(publicSettings(cloneSettings(DEFAULT_SETTINGS)).suggestedWorkspace, '');
  const base = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-workspace-safety-'));
  const dataDir = path.join(base, 'data');
  const workspace = path.join(base, 'project');
  await fs.mkdir(workspace, { recursive: true });
  assert.notEqual(path.resolve(process.cwd()), path.resolve(workspace));
  const engine = new OrchestratorEngine({ dataDir });
  try {
    await engine.ready;
    const initial = await engine.getState();
    assert.equal(initial.suggestedWorkspace, '');
    assert.equal(initial.settings.suggestedWorkspace, '');
    // Explicit project input remains supported, and becomes a saved suggestion only when chosen.
    const saved = await engine.saveSettings({ defaultWorkspace: workspace });
    assert.equal(saved.defaultWorkspace, workspace);
    assert.equal(saved.suggestedWorkspace, workspace);
    const after = await engine.getState();
    assert.equal(after.suggestedWorkspace, workspace);
    const plan = await engine.generatePlan({ goal: '显式目录', provider: 'mock', template: 'quick' });
    assert.equal(plan.workspace, workspace);
  } finally {
    await engine.dispose().catch(() => {});
    await fs.rm(base, { recursive: true, force: true });
  }
});
