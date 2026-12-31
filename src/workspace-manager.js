import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_IDENTITY = ['-c', 'user.name=loopautogo', '-c', 'user.email=loopautogo@localhost'];

async function workspaceFingerprint(root) {
  const entries = [];
  const visit = async (relative = '') => {
    const directory = relative ? path.join(root, relative) : root;
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      const absolute = path.join(root, name);
      const stat = await fs.lstat(absolute);
      const kind = entry.isSymbolicLink() ? 'symlink' : entry.isDirectory() ? 'dir' : 'file';
      const value = kind === 'symlink'
        ? await fs.readlink(absolute)
        : kind === 'file' ? `${stat.size}:${stat.mtimeMs}` : '';
      entries.push([name, `${kind}:${value}`]);
      if (kind === 'dir') await visit(name);
    }
  };
  await visit();
  return entries.sort(([a], [b]) => a.localeCompare(b));
}

function fingerprintChanges(before = [], after = []) {
  const previous = new Map(before);
  const current = new Map(after);
  const changed = [];
  for (const key of new Set([...previous.keys(), ...current.keys()])) {
    if (previous.get(key) !== current.get(key)) changed.push(key);
  }
  return changed.slice(0, 50);
}

/**
 * Git worktree isolation for a run. One integration worktree receives each
 * completed writer node in merge order; every writer gets its own branch
 * based on the then-current integration commit. Read-only Git nodes inspect an
 * independent disposable clone (not a worktree sharing the source git-dir) and
 * non-git read nodes inspect a disposable snapshot. This catches ordinary
 * local tool writes; it is not an operating-system security boundary against
 * a hostile local script that explicitly targets the source repository.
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

  async _isAncestor(cwd, ancestor, descendant) {
    try {
      await this._git(cwd, ['merge-base', '--is-ancestor', ancestor, descendant]);
      return true;
    } catch {
      return false;
    }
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
    if (!info?.available) {
      if (def.workspaceAccess !== 'read') return run.workspace;
      // Shared/non-git mode has no native isolation. Give read-only nodes a
      // disposable snapshot so their writes cannot leak into the real tree.
      return this._serial(async () => {
        info.readSnapshots ??= {};
        const previous = info.readSnapshots[def.id];
        if (previous?.workspace) await fs.rm(previous.workspace, { recursive: true, force: true }).catch(() => {});
        const token = crypto.createHash('sha256').update(`${run.id}\0read\0${def.id}`).digest('hex').slice(0, 12);
        const snapshot = path.join(this.root, 'readonly', token);
        await fs.rm(snapshot, { recursive: true, force: true }).catch(() => {});
        await fs.mkdir(path.dirname(snapshot), { recursive: true });
        await fs.cp(run.workspace, snapshot, {
          recursive: true,
          force: true,
          filter: (source) => path.basename(source) !== '.git',
        });
        info.readSnapshots[def.id] = { workspace: snapshot, manifest: await workspaceFingerprint(snapshot) };
        return snapshot;
      });
    }
    return this._serial(async () => {
      const previous = info.worktrees[def.id];
      if (def.workspaceAccess === 'read') {
        // Never expose the live integration worktree or its shared git-dir.
        // An independent local clone has its own refs and object storage copy;
        // ordinary commits/update-ref calls in it cannot move source refs.
        if (previous?.workspace) {
          await fs.rm(previous.workspace, { recursive: true, force: true }).catch(() => {});
          delete info.worktrees[def.id];
        }
        const token = crypto.createHash('sha256').update(`${run.id}\0read\0${def.id}`).digest('hex').slice(0, 8);
        const workspace = path.join(info.runRoot, 'nodes', `read-${token}`);
        await fs.mkdir(path.dirname(workspace), { recursive: true });
        await fs.rm(workspace, { recursive: true, force: true }).catch(() => {});
        const startCommit = await this._git(info.integration, ['rev-parse', 'HEAD']);
        await this._git(info.repoRoot, [
          'clone', '--quiet', '--no-hardlinks', '--single-branch', '--branch',
          info.integrationBranch, info.repoRoot, workspace,
        ]);
        // Do not leave a push URL back to the source repository in the copy.
        await this._git(workspace, ['remote', 'remove', 'origin']).catch(() => {});
        const startRefs = await this._git(workspace, ['for-each-ref', '--format=%(refname) %(objectname)']);
        const startSymbolicRef = await this._git(workspace, ['symbolic-ref', '-q', 'HEAD']).catch(() => '');
        info.worktrees[def.id] = { workspace, access: 'read', startCommit, startSymbolicRef, startRefs, isolatedClone: true };
        return workspace;
      }
      if (previous?.workspace) {
        // A replay starts again from the latest integrated dependency state.
        previous.startCommit = await this._git(info.integration, ['rev-parse', 'HEAD']);
        await this._git(previous.workspace, ['reset', '--hard', info.integrationBranch]);
        await this._git(previous.workspace, ['clean', '-fd']);
        return previous.workspace;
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

  /**
   * Preserve a writer's old branch and worktree before an explicit rerun.
   * No reset, force checkout, branch deletion or source-branch mutation occurs.
   * The archived worktree keeps uncommitted work and the branch keeps commits.
   */
  async archiveNodeWorkspace(run, def, token = 'rerun') {
    const info = run.workspaceInfo;
    if (!info?.available) return null;
    return this._serial(async () => {
      const item = info.worktrees?.[def.id];
      if (!item || item.access !== 'write' || !item.workspace || !item.branch) return null;
      const safe = String(token).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 24) || 'rerun';
      const archiveBranch = `loopautogo/archive/${crypto.createHash('sha256').update(`${run.id}\0${def.id}\0${item.branch}\0${safe}`).digest('hex').slice(0, 12)}`;
      const archiveWorkspace = `${item.workspace}-archive-${safe}`;
      try {
        await fs.access(archiveWorkspace);
        throw new Error('归档工作区路径已存在，拒绝覆盖旧证据');
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
      }
      await this._git(info.repoRoot, ['branch', '-m', item.branch, archiveBranch]);
      try {
        await this._git(info.repoRoot, ['worktree', 'move', item.workspace, archiveWorkspace]);
      } catch (error) {
        // Keep the branch under its archive name even if the filesystem cannot
        // move the worktree. Never fall back to deleting or resetting it.
        throw new Error(`无法归档旧写者工作区，重跑已取消：${String(error?.message ?? error).slice(0, 300)}`);
      }
      const record = {
        nodeId: def.id, branch: archiveBranch, workspace: archiveWorkspace,
        previousBranch: item.branch, at: Date.now(), reason: 'node-rerun',
      };
      info.archivedWorktrees ??= [];
      info.archivedWorktrees.push(record);
      delete info.worktrees[def.id];
      return record;
    });
  }

  /** Commit a writer's files, then merge them into integration under the lock. */
  async finishNode(run, def, { failed = false } = {}) {
    const info = run.workspaceInfo;
    if (!info) return null;
    if (!info.available) {
      if (def.workspaceAccess !== 'read') return null;
      return this._serial(async () => {
        const record = info.readSnapshots?.[def.id];
        if (!record?.workspace) return null;
        let changed = [];
        if (!failed) {
          try {
            changed = fingerprintChanges(record.manifest, await workspaceFingerprint(record.workspace));
          } catch {
            changed = ['read-snapshot-inspection-failed'];
          }
        }
        await fs.rm(record.workspace, { recursive: true, force: true }).catch(() => {});
        delete info.readSnapshots[def.id];
        if (changed.length) return { readOnlyViolation: true, files: changed.slice(0, 50) };
        return null;
      });
    }
    if (def.workspaceAccess === 'read') {
      return this._serial(async () => {
        const item = info.worktrees[def.id];
        if (!item?.workspace) return null;
        let violation = null;
        try {
          const status = await this._git(item.workspace, ['status', '--porcelain=v1', '--untracked-files=all', '--ignored']);
          const head = await this._git(item.workspace, ['rev-parse', 'HEAD']);
          const symbolicHead = await this._git(item.workspace, ['symbolic-ref', '-q', 'HEAD']).catch(() => '');
          const refs = await this._git(item.workspace, ['for-each-ref', '--format=%(refname) %(objectname)']);
          const committed = head !== item.startCommit
            ? await this._git(item.workspace, ['diff', '--name-only', item.startCommit, head]).catch(() => '')
            : '';
          const headChanged = head !== item.startCommit || symbolicHead !== (item.startSymbolicRef ?? '');
          if (status || committed || headChanged) {
            const files = [
              ...status.split(/\r?\n/).filter(Boolean).map((line) => line.slice(3).trim()),
              ...committed.split(/\r?\n/).filter(Boolean),
              ...(headChanged ? ['.git HEAD changed'] : []),
            ];
            violation = { readOnlyViolation: true, files: [...new Set(files)].slice(0, 50) };
          } else if (refs !== (item.startRefs ?? '')) {
            violation = { readOnlyViolation: true, files: ['.git refs changed'] };
          }
        } catch (error) {
          violation = { readOnlyViolation: true, files: [`.git metadata changed or unreadable: ${String(error?.message ?? error).slice(0, 200)}`] };
        } finally {
          // The independent clone is disposable; always remove it so a
          // replay gets a fresh view and no staged Git state survives.
          await fs.rm(item.workspace, { recursive: true, force: true }).catch(() => {});
          delete info.worktrees[def.id];
        }
        return failed ? null : violation;
      });
    }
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

  /**
   * Rewind integration to the state just before the target writer started,
   * while replaying unrelated writers that merged afterwards. A blind reset
   * would silently discard their already reported successful work.
   */
  async rewindToNode(run, nodeId, resetIds = []) {
    const info = run.workspaceInfo;
    const item = info?.available ? info.worktrees?.[nodeId] : null;
    if (!item || item.access !== 'write') return false;
    const reverted = new Set(resetIds ?? []);
    reverted.add(nodeId);
    return this._serial(async () => {
      const originalHead = await this._git(info.integration, ['rev-parse', 'HEAD']);
      const records = Array.isArray(info.merges) ? [...info.merges] : [];
      // A writer replayed during an earlier rewind keeps its merged result but
      // has no live startCommit until it runs again. Its merge commit's first
      // parent is exactly the integration state before that writer merged.
      let base = item.startCommit;
      if (!base) {
        const merged = [...records].reverse().find((record) => record?.nodeId === nodeId && record?.commit);
        if (merged) base = await this._git(info.integration, ['rev-parse', `${merged.commit}^1`]).catch(() => '');
        if (!base) throw new Error(`找不到节点 ${nodeId} 的可回退基线，拒绝盲目重置集成树`);
      }
      const kept = [];
      const replay = [];
      for (const record of records) {
        if (!record?.commit) continue;
        if (await this._isAncestor(info.integration, record.commit, base)) {
          kept.push(record);
        } else if (!reverted.has(record.nodeId)) {
          replay.push(record);
        }
      }
      try {
        await this._git(info.integration, ['reset', '--hard', base]);
        await this._git(info.integration, ['clean', '-fd']);
        const replayed = [];
        for (const record of replay) {
          await this._git(info.integration, [...GIT_IDENTITY, 'cherry-pick', '-m', '1', record.commit]);
          const commit = await this._git(info.integration, ['rev-parse', 'HEAD']);
          replayed.push({ ...record, originalCommit: record.commit, commit });
        }
        info.merges = [...kept, ...replayed];
      } catch (error) {
        // Leave the previous integration state untouched when an unrelated
        // writer cannot be replayed. The caller must not reset task state.
        await this._git(info.integration, ['cherry-pick', '--abort']).catch(() => {});
        await this._git(info.integration, ['reset', '--hard', originalHead]).catch(() => {});
        await this._git(info.integration, ['clean', '-fd']).catch(() => {});
        throw new Error(`无法在回退时保留其它已合并节点：${String(error?.stderr || error?.message || error).trim().slice(0, 600)}`);
      }
      // Branches of replayed writers remain intact. Their worktrees and any
      // node replayed by the task reset are refreshed from integration when
      // acquireNode runs again.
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
  async disposeRun(run, { force = false } = {}) {
    const info = run.workspaceInfo;
    if (!info) return;
    await this._serial(async () => {
      const failures = [];
      const attempt = async (label, action) => {
        try { await action(); } catch (error) { failures.push(`${label}：${String(error?.message ?? error).trim().slice(0, 300)}`); }
      };
      for (const [id, snapshot] of Object.entries(info.readSnapshots ?? {})) {
        if (!snapshot?.workspace) { delete info.readSnapshots[id]; continue; }
        await attempt(`只读快照 ${id}`, async () => {
          await fs.rm(snapshot.workspace, { recursive: true, force: true });
          delete info.readSnapshots[id];
        });
      }
      if (!info.available) {
        if (failures.length) throw new Error(`临时工作区清理未完成：${failures.join('；')}`);
        return;
      }
      // Read-only detached views are always disposable, even when a successful
      // integration is retained for manual merge.
      for (const [id, item] of Object.entries(info.worktrees ?? {})) {
        if (item?.access !== 'read' || !item.workspace) continue;
        await attempt(`只读工作区 ${id}`, async () => {
          await this._removeWorktree(info, item.workspace);
          delete info.worktrees[id];
        });
      }
      await attempt('清理工作区索引', () => this._git(info.repoRoot, ['worktree', 'prune']));
      // A successful run whose integration could not fast-forward still needs
      // its branch/worktree as the deliverable for a manual merge.
      const preserveForManualMerge = !force && run.status === 'succeeded' && info.finalized && info.finalized.merged === false;
      if (preserveForManualMerge) {
        if (failures.length) throw new Error(`临时工作区清理未完成：${failures.join('；')}`);
        return;
      }
      for (const [id, item] of Object.entries(info.worktrees ?? {})) {
        if (item?.access !== 'write' || !item.workspace) continue;
        await attempt(`写入工作区 ${id}`, async () => {
          await this._removeWorktree(info, item.workspace);
          await this._deleteBranchIfPresent(info, item.branch);
          delete info.worktrees[id];
        });
      }
      await attempt('集成分支工作区', async () => {
        await this._removeWorktree(info, info.integration);
        await this._deleteBranchIfPresent(info, info.integrationBranch);
      });
      await attempt('清理工作区索引', () => this._git(info.repoRoot, ['worktree', 'prune']));
      await attempt('运行私有目录', () => fs.rm(info.runRoot, { recursive: true, force: true }));
      if (failures.length) throw new Error(`私有工作区清理未完成：${failures.join('；')}`);
    });
  }

  async _removeWorktree(info, workspace) {
    const metadata = await fs.stat(path.join(workspace, '.git')).catch(() => null);
    if (metadata?.isDirectory()) {
      // An independent clone, not an administrative git worktree.
      await fs.rm(workspace, { recursive: true, force: true });
      return;
    }
    try {
      await this._git(info.repoRoot, ['worktree', 'remove', '--force', workspace]);
    } catch (removeError) {
      // A missing directory can leave stale metadata; pruning below verifies
      // that cleanup really completed. If the directory survives, surface the
      // original git failure instead of pretending deletion succeeded.
      await fs.rm(workspace, { recursive: true, force: true });
      let stillExists = false;
      try { await fs.access(workspace); stillExists = true; } catch {}
      if (stillExists) throw removeError;
      await this._git(info.repoRoot, ['worktree', 'prune']);
    }
  }

  async _deleteBranchIfPresent(info, branch) {
    if (!branch) return;
    try {
      await this._git(info.repoRoot, ['branch', '-D', branch]);
    } catch (error) {
      let remains = true;
      try { await this._git(info.repoRoot, ['show-ref', '--verify', '--quiet', `refs/heads/${branch}`]); }
      catch { remains = false; }
      if (remains) throw error;
    }
  }
}
