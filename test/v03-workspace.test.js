import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { withSandbox, waitForRun } from './helpers.js';

const execFileAsync = promisify(execFile);

async function git(cwd, ...args) {
  const { stdout } = await execFileAsync('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
    cwd, timeout: 15000, windowsHide: true, maxBuffer: 4 * 1024 * 1024,
  });
  return stdout;
}

async function initRepo(workspace) {
  await git(workspace, 'init', '--quiet', '-b', 'main');
  await git(workspace, 'config', 'core.autocrlf', 'false');
  await fs.writeFile(path.join(workspace, 'shared.txt'), 'base\n', 'utf8');
  await git(workspace, 'add', 'shared.txt');
  await git(workspace, 'commit', '--quiet', '--no-verify', '-m', 'fixture baseline');
}

async function scriptHelper(sandbox, name, source) {
  const file = path.join(sandbox.root, name);
  await fs.writeFile(file, source, 'utf8');
  return file;
}

test('git worktree isolation: parallel writers merge under a lock, checkpoints attribute own changes, approval fast-forwards original branch and delete cleans worktrees', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const helper = await scriptHelper(sandbox, 'write-own.cjs', [
      "const fs = require('node:fs'); const name = process.argv[2];",
      "setTimeout(() => { fs.writeFileSync(name + '.txt', 'created by ' + name + '\\n'); process.stdout.write('wrote ' + name + '\\n'); }, 35);",
    ].join('\n'));
    const command = (name) => `node ${JSON.stringify(helper)} ${name}`;
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '并行隔离交付', goal: '两个写者各自产生文件', workspace: sandbox.workspace, template: 'custom',
      policy: { allowScripts: true, maxParallel: 2, maxAttempts: 1, workspaceMode: 'auto' },
      nodes: [
        { id: 'alpha', title: 'Alpha', type: 'script', role: 'builder', command: command('alpha'), workspaceAccess: 'write', artifacts: [] },
        { id: 'beta', title: 'Beta', type: 'script', role: 'builder', command: command('beta'), workspaceAccess: 'write', artifacts: [] },
        { id: 'approval', title: '人工验收', type: 'human_gate', role: 'human', dependsOn: ['alpha', 'beta'], rejectTo: 'alpha', instructions: '验收', checklist: ['两个文件都存在'], requireChecklist: true },
      ], edges: [],
    });
    let run = await sandbox.engine.startRun(plan.id);
    run = await waitForRun(sandbox.engine, run.id, (value) => value.status === 'waiting_approval' ? value : null, { timeout: 20000 });
    assert.equal(run.workspaceInfo.mode, 'worktree');
    assert.equal(run.workspaceInfo.available, true);
    assert.equal(run.workspaceInfo.integrationBranch, run.workspaceInfo.integrationBranch.toLowerCase());
    assert.ok(run.workspaceInfo.integrationPath);
    assert.ok(run.workspaceInfo.baseCommit);
    assert.notEqual(path.resolve(run.nodes.alpha.workspacePath), path.resolve(sandbox.workspace));
    assert.notEqual(path.resolve(run.nodes.beta.workspacePath), path.resolve(run.nodes.alpha.workspacePath));
    for (const id of ['alpha', 'beta']) {
      const node = run.nodes[id];
      assert.equal(node.status, 'succeeded', `${id}: ${node.error ?? ''}`);
      assert.equal(node.checkpoint.merged, true);
      assert.match(node.checkpoint.commit, /^[0-9a-f]{40}$/);
      assert.ok(node.checkpoint.branch.includes('loopautogo/'));
      assert.equal(node.checkpoint.changedFiles.length, 1, `${id} checkpoint should attribute only own tree change: ${JSON.stringify(node.checkpoint.changedFiles)}`);
      assert.deepEqual(node.checkpoint.changedFiles, [`${id}.txt`]);
      assert.equal(node.checkpoint.insertions, 1);
      assert.equal(node.checkpoint.deletions, 0);
      assert.ok(node.tokenUsage.estimated === true);
    }
    // While awaiting human approval the original checkout is untouched; both writes exist on the integration branch.
    assert.deepEqual((await fs.readdir(sandbox.workspace)).sort(), ['.git', 'shared.txt']);
    assert.equal((await fs.readFile(path.join(run.workspaceInfo.integrationPath, 'alpha.txt'), 'utf8')).trim(), 'created by alpha');
    assert.equal((await fs.readFile(path.join(run.workspaceInfo.integrationPath, 'beta.txt'), 'utf8')).trim(), 'created by beta');
    assert.equal((await git(sandbox.workspace, 'log', '--oneline', run.workspaceInfo.integrationBranch)).split(/\r?\n/).filter((line) => line.includes('loopautogo:')).length, 2);
    run = await sandbox.engine.approveGate(run.id, 'approval', '已查看两个文件', { checkedItems: ['两个文件都存在'] });
    run = await waitForRun(sandbox.engine, run.id, (value) => ['succeeded', 'failed'].includes(value.status) ? value : null, { timeout: 15000 });
    assert.equal(run.status, 'succeeded');
    assert.equal(run.workspaceInfo.finalized.merged, true);
    assert.equal((await fs.readFile(path.join(sandbox.workspace, 'alpha.txt'), 'utf8')).trim(), 'created by alpha');
    assert.equal((await fs.readFile(path.join(sandbox.workspace, 'beta.txt'), 'utf8')).trim(), 'created by beta');
    assert.equal((await git(sandbox.workspace, 'status', '--porcelain=v1')).trim(), '');
    assert.ok(run.checkpoints.length >= 2);
    assert.equal((await sandbox.engine.getMetrics()).succeeded, 1);
    const report = await sandbox.engine.readArtifact(run.id, 'art_final_report');
    assert.match(report.text, /工作区隔离：Git worktree/);
    assert.match(report.text, /已确认清单：两个文件都存在/);
    assert.match(report.text, /检查点/);
    const integration = run.workspaceInfo.integrationPath;
    await sandbox.engine.deleteRun(run.id);
    await assert.rejects(fs.access(integration));
    assert.equal((await git(sandbox.workspace, 'branch', '--list', 'loopautogo/*')).trim(), '');
    assert.equal((await git(sandbox.workspace, 'worktree', 'list', '--porcelain')).match(/^worktree /gm).length, 1);
  });
});

test('parallel write merge conflict keeps failed checkpoint/branch and leaves user checkout at baseline, then delete cleans kept worktrees', async () => {
  await withSandbox({ settings: { allowScriptNodes: true, mockDelayMs: 5 } }, async (sandbox) => {
    await initRepo(sandbox.workspace);
    const helper = await scriptHelper(sandbox, 'write-shared.cjs', [
      "const fs = require('node:fs'); const value = process.argv[2];",
      "setTimeout(() => { fs.writeFileSync('shared.txt', value + '\\n'); process.stdout.write('changed shared.txt to ' + value + '\\n'); }, value === 'A' ? 20 : 45);",
    ].join('\n'));
    const command = (value) => `node ${JSON.stringify(helper)} ${value}`;
    const plan = await sandbox.engine.createPlanFromWorkflow({
      title: '写入冲突隔离', goal: '同一文件并行写入必须冲突而非覆盖', workspace: sandbox.workspace, template: 'custom',
      policy: { allowScripts: true, maxParallel: 2, maxAttempts: 1, workspaceMode: 'auto' },
      nodes: [
        { id: 'writerA', title: 'Writer A', type: 'script', role: 'builder', command: command('A'), workspaceAccess: 'write', artifacts: [] },
        { id: 'writerB', title: 'Writer B', type: 'script', role: 'builder', command: command('B'), workspaceAccess: 'write', artifacts: [] },
      ], edges: [],
    });
    const started = await sandbox.engine.startRun(plan.id);
    const failed = await waitForRun(sandbox.engine, started.id, (value) => ['failed', 'succeeded'].includes(value.status) ? value : null, { timeout: 20000 });
    assert.equal(failed.status, 'failed');
    const nodes = Object.values(failed.nodes);
    const succeeded = nodes.find((node) => node.status === 'succeeded');
    const conflicter = nodes.find((node) => node.status === 'failed');
    assert.ok(succeeded && conflicter, JSON.stringify(failed.nodes));
    assert.equal(conflicter.checkpoint.conflict, true);
    assert.equal(conflicter.checkpoint.merged, false);
    assert.match(conflicter.error, /MERGE_CONFLICT|合并冲突/);
    assert.ok((await git(sandbox.workspace, 'branch', '--list')).includes(conflicter.checkpoint.branch));
    assert.ok((await git(sandbox.workspace, 'worktree', 'list')).includes('loopautogo'));
    assert.ok((await git(sandbox.workspace, 'worktree', 'list')).includes('nodes'));
    assert.equal(await fs.readFile(path.join(sandbox.workspace, 'shared.txt'), 'utf8'), 'base\n');
    assert.match(await fs.readFile(path.join(succeeded.workspacePath, 'shared.txt'), 'utf8'), /^[AB]\n$/);
    assert.ok(failed.checkpoints.some((checkpoint) => checkpoint.conflict === true));
    assert.ok(failed.events.some((event) => event.type === 'node/merge_failed'));
    const diag = await sandbox.engine.getDiagnostics(failed.id);
    assert.ok(diag.nodes.some((node) => node.id === conflicter.nodeId || node.id === 'writerA' || node.id === 'writerB'));
    await sandbox.engine.deleteRun(failed.id);
    assert.equal((await git(sandbox.workspace, 'branch', '--list', 'loopautogo/*')).trim(), '');
    assert.equal((await git(sandbox.workspace, 'worktree', 'list', '--porcelain')).match(/^worktree /gm).length, 1);
  });
});

test('non-git workspace keeps shared mode with explicit fallback reason and no checkpoint', async () => {
  await withSandbox({}, async (sandbox) => {
    const engine = await sandbox.newEngine({ defaultProvider: 'mock', mockDelayMs: 5, workspaceMode: 'auto', autoReworkMax: 0 });
    const plan = await engine.generatePlan({ goal: '非 git 工作区回退', workspace: sandbox.workspace, provider: 'mock', template: 'quick', includeApproval: false });
    const started = await engine.startRun(plan.id);
    const done = await waitForRun(engine, started.id, (value) => ['succeeded', 'failed'].includes(value.status) ? value : null);
    assert.equal(done.status, 'succeeded');
    assert.equal(done.workspaceInfo.mode, 'shared');
    assert.equal(done.workspaceInfo.available, false);
    assert.match(done.workspaceInfo.reason, /not a git repository/i);
    assert.equal(done.nodes.builder.checkpoint, undefined);
    assert.equal(done.nodes.builder.workspaceAccess, 'write');
  });
});
