#!/usr/bin/env node
/**
 * Explicit, opt-in acceptance smoke test against the locally installed Codex.
 * It never runs as part of `npm test` and only operates in a fresh temporary
 * git repository. The real run id and temp root are printed for evidence.
 * The gate is approved programmatically by this script: this checks the human-gate
 * API path, does not wait for an operator and is not evidence of human approval.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { OrchestratorEngine } from '../src/engine.js';

const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-real-codex-'));
const dataDir = path.join(root, 'data');
const workspace = path.join(root, 'workspace');
await fs.mkdir(workspace, { recursive: true });
const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true }).trim();
git(workspace, ['init', '--quiet', '-b', 'main']);
git(workspace, ['config', 'user.name', 'LoopAutoGo Acceptance']);
git(workspace, ['config', 'user.email', 'acceptance@example.invalid']);
await fs.writeFile(path.join(workspace, 'README.md'), '# Real Codex acceptance fixture\n', 'utf8');
git(workspace, ['add', 'README.md']);
git(workspace, ['commit', '--quiet', '--no-verify', '-m', 'acceptance fixture baseline']);
const baseline = git(workspace, ['rev-parse', 'HEAD']);

const engine = new OrchestratorEngine({ dataDir });
try {
  await engine.ready;
  await engine.saveSettings({
    defaultProvider: 'codex', maxParallel: 1, nodeTimeoutSec: 300, maxAttempts: 1,
    autoReworkMax: 0, allowScriptNodes: false, workspaceMode: 'auto',
    providers: { codex: { enabled: true, executable: '', model: '', permission: 'workspace-write' } },
  });
  const plan = await engine.createPlanFromWorkflow({
    title: `真实 Codex 端到端验收 ${stamp}`,
    goal: '在隔离的临时 Git 仓库中完成真实 Codex 写入、只读验收和引擎关口 API 自动审批 smoke（非真人闭环）。',
    workspace,
    policy: { maxParallel: 1, nodeTimeoutSec: 300, maxAttempts: 1, autoReworkMax: 0, allowScripts: false, workspaceMode: 'auto', joinRule: 'all_success' },
    nodes: [
      {
        id: 'builder', title: '真实 Codex 实现', type: 'agent', role: 'builder', provider: 'codex', workspaceAccess: 'write',
        instructions: '只完成最小改动：在当前项目工作目录根创建 CODEX_ACCEPTANCE.md，文件内容必须且仅为一行 `verified by real local Codex`（末尾保留一个换行）。不要修改其他文件，不要安装依赖、联网或启动服务。验证文件内容，然后写一份简短实现报告到本次尝试产物目录下的 implementation.md（相对路径），说明实际创建的文件、实际运行的验证和结果。严格按输出协议结束。',
        artifacts: [{ id: 'report', name: '实现报告', path: 'implementation.md', mediaType: 'text/markdown', required: true }],
      },
      {
        id: 'reviewer', title: '真实 Codex 只读验收', type: 'agent', role: 'reviewer', provider: 'codex', workspaceAccess: 'read', dependsOn: ['builder'],
        instructions: '只读验收：不要修改项目里的任何文件。读取项目工作目录根的 CODEX_ACCEPTANCE.md，确认它只有一行 `verified by real local Codex`；把验收结论写到本次尝试产物目录下的 review.md（相对路径）。若内容正确，结构化 verdict 为 pass；否则 fail。严格按输出协议结束。',
        artifacts: [{ id: 'report', name: '验收报告', path: 'review.md', mediaType: 'text/markdown', required: true }],
      },
      {
        id: 'approval', title: '引擎关口（脚本自动审批）', type: 'human_gate', role: 'human', workspaceAccess: 'read', dependsOn: ['reviewer'], rejectTo: 'builder',
        instructions: '本验收脚本会在 waiting_approval 时自动调用 approveGate；此节点只验证关口挂起与推进结构，不等待真人输入。',
      },
    ],
    edges: [{ from: 'builder', to: 'reviewer' }, { from: 'reviewer', to: 'approval' }],
  });
  let run = await engine.startRun(plan.id);
  const startedAt = Date.now();
  let nextLog = 0;
  while (Date.now() - startedAt < 240000) {
    run = await engine.getRun(run.id);
    if (Date.now() >= nextLog) {
      process.stderr.write(`[real-codex] ${new Date().toISOString()} run=${run.status} nodes=${Object.entries(run.nodes).map(([id, node]) => `${id}:${node.status}#${node.attempt}`).join(',')}\n`);
      nextLog = Date.now() + 5000;
    }
    if (run.nodes.approval?.status === 'waiting_approval') {
      run = await engine.approveGate(run.id, 'approval', '真实 Codex 实现及只读验收均已通过；脚本自动调用 approveGate（非真人）');
    }
    if (['succeeded', 'failed', 'cancelled'].includes(run.status)) break;
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (run.nodes.approval?.status === 'waiting_approval') await engine.approveGate(run.id, 'approval', '真实 Codex 验收通过；脚本自动调用 approveGate（非真人）');
  const deadline = Date.now() + 30000;
  while (!['succeeded', 'failed', 'cancelled'].includes(run.status) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    run = await engine.getRun(run.id);
  }
  const expected = 'verified by real local Codex\n';
  const content = await fs.readFile(path.join(workspace, 'CODEX_ACCEPTANCE.md'), 'utf8').catch(() => '');
  const normalizedContent = content.replace(/\r\n/g, '\n');
  const activeArtifacts = (run.artifacts ?? []).filter((item) => item.active !== false).map((item) => ({ kind: item.kind, name: item.name, nodeId: item.nodeId, relativePath: item.relativePath }));
  const nodeSummary = Object.fromEntries(Object.entries(run.nodes).map(([id, node]) => [id, {
    status: node.status, attempt: node.attempt, provider: node.provider, model: node.model ?? '', verdict: node.structuredResult?.verdict ?? null,
    usage: node.usage ?? null, error: node.error ?? null, durationMs: node.durationMs ?? null,
  }]));
  const summary = {
    runId: run.id, planId: plan.id, tempRoot: root, dataDir, workspace, status: run.status,
    startedAt: new Date(startedAt).toISOString(), durationMs: Date.now() - startedAt,
    baseline, mainHead: git(workspace, ['rev-parse', 'HEAD']), statusPorcelain: git(workspace, ['status', '--porcelain=v1']),
    fileExactAfterLineEndingNormalization: normalizedContent === expected, fileContent: content, nodes: nodeSummary,
    workspaceMode: run.workspaceInfo?.mode, finalized: run.workspaceInfo?.finalized ?? null,
    activeArtifacts, autoReworks: run.autoReworkCount ?? 0, diagnosticsTail: (run.diagnostics ?? []).slice(-4),
  };
  console.log(JSON.stringify(summary, null, 2));
  const reviewerContract = activeArtifacts.some((item) => item.kind === 'contract' && item.relativePath?.includes('review.md'));
  const reportContract = activeArtifacts.some((item) => item.kind === 'contract' && item.relativePath?.includes('implementation.md'));
  if (run.status !== 'succeeded' || normalizedContent !== expected || run.workspaceInfo?.finalized?.merged !== true
    || !reportContract || !reviewerContract || run.nodes.builder?.attempt !== 1 || run.nodes.reviewer?.attempt !== 1) {
    process.exitCode = 2;
  }
} catch (error) {
  console.error(JSON.stringify({ error: String(error?.message ?? error).slice(0, 2000), tempRoot: root, dataDir, workspace }));
  process.exitCode = 1;
} finally {
  await engine.dispose().catch(() => {});
}
