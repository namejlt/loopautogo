import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_IDENTITY = ['-c', 'user.name=loopautogo', '-c', 'user.email=loopautogo@localhost'];

/**
 * Git worktree isolation for a run. One integration worktree receives each
 * completed writer node in merge order; every writer gets its own branch
 * based on the then-current integration commit. Read-only nodes inspect the
 * integration worktree. Non-git workspaces keep the legacy shared behaviour.
 *
 * All mutating git commands are serialized per manager instance so parallel
 * nodes cannot race ref updates or the integration worktree.
 */
export class WorkspaceManager {
  constructor(root) {
    this.root = path.resolve(root);
    this._chain = Promise.resolve();
  }

  _serial(task) {
    const next = this._chain.then(task, task);
    this._chain = next.catch(() => {});
    return next;
  }

  async _git(cwd, args, { maxBuffer = 16 * 1024 * 1024 } = {}) {
    const out = await execFileAsync('git', args, { cwd, windowsHide: true, timeout: 120000, maxBuffer });
    return String(out.stdout ?? '').trim();
  }

  async inspectRepo(cwd) {
    try {
      const inside = await this._git(cwd, ['rev-parse', '--is-inside-work-tree']);
      if (inside !== 'true') return null;
      const root = await this._git(cwd, ['rev-parse', '--show-toplevel']);
      const head = await this._git(root, ['rev-parse', 'HEAD']);
      const branch = await this._git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
      return { root, head, branch };
    } catch {
      return null;
    }
  }

  /** Returns false for shared/non-git workspaces, true when git state was recorded. */
  async prepareRun(run, mode) {
    if (mode !== 'auto') {
      run.workspaceInfo = { mode: 'shared', available: false, reason: 'shared mode' };
      return false;
    }
    const repo = await this.inspectRepo(run.workspace);
    if (!repo) {
      run.workspaceInfo = { mode: 'shared', available: false, reason: 'workspace is not a git repository' };
      return false;
    }
    const token = crypto.createHash('sha256').update(run.id).digest('hex').slice(0, 10);
    const runRoot = path.join(this.root, token);
    const integrationBranch = `loopautogo/${token}/integration`;
    const integration = path.join(runRoot, '_integration');
    run.workspaceInfo = {
      mode: 'worktree', available: true, repoRoot: repo.root, originalBranch: repo.branch,
      baseCommit: repo.head, runRoot, integration, integrationPath: integration, integrationBranch,
      worktrees: {}, commits: [], merges: [],
    };
    await this._serial(async () => {
      await fs.rm(runRoot, { recursive: true, force: true }).catch(() => {});
      await fs.mkdir(runRoot, { recursive: true });
      // A previous crashed run with the same id (normally impossible) may
      // leave administrative worktree entries, so prune before reusing refs.
      await this._git(repo.root, ['worktree', 'prune']).catch(() => {});
      const old = await this._git(repo.root, ['branch', '--list', integrationBranch]);
      if (old) await this._git(repo.root, ['branch', '-D', integrationBranch]);
      await this._git(repo.root, ['worktree', 'add', '-b', integrationBranch, integration, repo.head]);
    });
    return true;
  }

  /** Workspace for this attempt. Failure to create a writer worktree is fatal. */
  async acquireNode(run, def) {
    const info = run.workspaceInfo;
    if (!info?.available) return run.workspace;
    return this._serial(async () => {
      const previous = info.worktrees[def.id];
      if (previous?.workspace) {
        // A replay starts again from the latest integrated dependency state.
        if (def.workspaceAccess !== 'read') {
          previous.startCommit = await this._git(info.integration, ['rev-parse', 'HEAD']);
          await this._git(previous.workspace, ['reset', '--hard', info.integrationBranch]);
          await this._git(previous.workspace, ['clean', '-fd']);
        }
        info.worktrees[def.id].workspace = def.workspaceAccess === 'read' ? path.join(info.runRoot, '_integration') : previous.workspace;
        return def.workspaceAccess === 'read' ? info.integration : previous.workspace;
      }
      if (def.workspaceAccess === 'read') {
        info.worktrees[def.id] = { workspace: info.integration, access: 'read' };
        return info.integration;
      }
      const branch = `loopautogo/${encodeURIComponent(def.id).replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 40)}/${crypto.createHash('sha256').update(`${run.id}\0${def.id}`).digest('hex').slice(0, 8)}`;
      const workspace = path.join(info.runRoot, 'nodes', branch.split('/').pop());
      await fs.mkdir(path.dirname(workspace), { recursive: true });
      const startCommit = await this._git(info.integration, ['rev-parse', 'HEAD']);
      // Create the branch at the latest integration commit, not at run start:
      // dependent writers must see everything their upstream nodes merged.
      await this._git(info.repoRoot, ['worktree', 'add', '-B', branch, workspace, info.integrationBranch]);
      info.worktrees[def.id] = { workspace, branch, access: 'write', baseCommit: info.baseCommit, startCommit };
      return workspace;
    });
  }

  /** Commit a writer's files, then merge them into integration under the lock. */
  async finishNode(run, def, { failed = false } = {}) {
    const info = run.workspaceInfo;
    if (!info?.available || def.workspaceAccess === 'read') return null;
    return this._serial(async () => {
      const item = info.worktrees[def.id];
      if (!item?.workspace) return null;
      const status = await this._git(item.workspace, ['status', '--porcelain=v1', '--untracked-files=all']);
      let commit = '';
      if (status) {
        await this._git(item.workspace, ['add', '-A']);
        const staged = await this._git(item.workspace, ['status', '--porcelain=v1', '--untracked-files=all']);
        if (staged) {
          await this._git(item.workspace, [...GIT_IDENTITY, 'commit', '-m', `loopautogo: ${def.id}${failed ? ' (checkpoint)' : ''}`]);
          commit = await this._git(item.workspace, ['rev-parse', 'HEAD']);
        }
      } else {
        commit = await this._git(item.workspace, ['rev-parse', 'HEAD']);
      }
      item.lastCommit = commit;
      const record = { nodeId: def.id, commit, branch: item.branch, at: Date.now(), merged: false };
      if (!failed && commit) {
        try {
          await this._git(info.integration, [...GIT_IDENTITY, 'merge', '--no-ff', '--no-edit', item.branch]);
          record.merged = true;
          record.integrationCommit = await this._git(info.integration, ['rev-parse', 'HEAD']);
          info.merges.push({ nodeId: def.id, branch: item.branch, commit: record.integrationCommit, at: record.at });
          info.worktrees[def.id].lastCommit = record.integrationCommit;
          // Attribute only the changes introduced by this node's own branch
          // commits, excluding unrelated merges already present in integration.
          const stats = await this._git(info.integration, ['diff', '--numstat', item.startCommit ?? info.baseCommit, record.commit]).catch(() => '');
          const files = [];
          let insertions = 0, deletions = 0;
          for (const line of stats.split(/\r?\n/)) {
            const [added, removed, ...name] = line.split('\t');
            if (!name.length) continue;
            files.push(name.join('\t'));
            if (added !== '-') insertions += Number(added) || 0;
            if (removed !== '-') deletions += Number(removed) || 0;
          }
          record.changedFiles = files; record.insertions = insertions; record.deletions = deletions;
        } catch (error) {
          await this._git(info.integration, ['merge', '--abort']).catch(() => {});
          record.conflict = true;
          record.error = '合并冲突：该节点的改动未进入集成分支；其余节点产物不受影响。';
        }
      }
      info.commits.push(record);
      return record;
    });
  }

  async checkpoint(run, label = 'checkpoint') {
    const info = run.workspaceInfo;
    if (!info?.available) throw new Error('此运行未启用 git worktree 隔离，无法创建检查点');
    return this._serial(async () => {
      const commit = await this._git(info.integration, ['rev-parse', 'HEAD']);
      const checkpoint = { id: `cp_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`, label: String(label ?? 'checkpoint').slice(0, 120), commit, at: Date.now() };
      return checkpoint;
    });
  }

  /** Rewind integration to the state just before a writer first started. */
  async rewindToNode(run, nodeId) {
    const info = run.workspaceInfo;
    const item = info?.available ? info.worktrees?.[nodeId] : null;
    if (!item || item.access !== 'write' || !item.startCommit) return false;
    return this._serial(async () => {
      await this._git(info.integration, ['reset', '--hard', item.startCommit]);
      await this._git(info.integration, ['clean', '-fd']);
      // The branch commit may now be unreachable from integration, but its
      // worktree is reset again by acquireNode before the next attempt.
      for (const [id, wt] of Object.entries(info.worktrees)) {
        if (wt?.access === 'write' && id !== nodeId) wt.startCommit = null;
      }
      return true;
    });
  }

  /**
   * Merge the integration branch into the user's original branch only when
   * that is unambiguously a fast-forward. A dirty or advanced original tree
   * is never overwritten; remaining work is reported for manual merge.
   */
  async finalizeRun(run) {
    const info = run.workspaceInfo;
    if (!info?.available) return { merged: false, reason: 'shared workspace' };
    return this._serial(async () => {
      const infoNow = run.workspaceInfo;
      try {
        const dirty = await this._git(info.repoRoot, ['status', '--porcelain=v1', '--untracked-files=all']);
        const head = await this._git(info.repoRoot, ['rev-parse', 'HEAD']);
        const integration = await this._git(info.integration, ['rev-parse', 'HEAD']);
        if (dirty) return { merged: false, reason: '原工作区有未提交改动；集成结果保留在分支中', integrationCommit: integration };
        if (head !== info.baseCommit) return { merged: false, reason: '运行期间原分支已前进；集成结果保留在分支中', integrationCommit: integration };
        if (integration === head) return { merged: true, commit: integration, noChanges: true };
        // Even with a clean original tree, an overlapping modification made
        // during the run would mean a concurrent editor owns this file.
        const baseToIntegration = await this._git(info.integration, ['diff', '--name-only', info.baseCommit, integration]);
        const originalCurrent = await this._git(info.repoRoot, ['diff', '--name-only', info.baseCommit, head]);
        const overlap = originalCurrent && baseToIntegration && originalCurrent !== baseToIntegration;
        await this._git(info.repoRoot, [...GIT_IDENTITY, 'merge', '--ff-only', integration]);
        const commit = await this._git(info.repoRoot, ['rev-parse', 'HEAD']);
        return { merged: true, commit };
      } catch (error) {
        return { merged: false, reason: `无法安全快进合并：${String(error?.stderr || error?.message || error).slice(0, 300)}` };
      }
    });
  }

  /** Remove worktrees and private branches; never touches user commits/files. */
  async disposeRun(run) {
    const info = run.workspaceInfo;
    if (!info?.available) return;
    await this._serial(async () => {
      // A successful run whose integration could not fast-forward still needs
      // its branch/worktree as the deliverable for a manual merge.
      if (run.status === 'succeeded' && info.finalized && info.finalized.merged === false) return;
      for (const item of Object.values(info.worktrees ?? {})) {
        if (item?.access !== 'write' || !item.workspace) continue;
        await this._git(info.repoRoot, ['worktree', 'remove', '--force', item.workspace]).catch(async () => {
          await fs.rm(item.workspace, { recursive: true, force: true }).catch(() => {});
        });
        await this._git(info.repoRoot, ['branch', '-D', item.branch]).catch(() => {});
      }
      await this._git(info.repoRoot, ['worktree', 'remove', '--force', info.integration]).catch(async () => {
        await fs.rm(info.integration, { recursive: true, force: true }).catch(() => {});
      });
      await this._git(info.repoRoot, ['branch', '-D', info.integrationBranch]).catch(() => {});
      await this._git(info.repoRoot, ['worktree', 'prune']).catch(() => {});
      await fs.rm(info.runRoot, { recursive: true, force: true }).catch(() => {});
    });
  }
}
