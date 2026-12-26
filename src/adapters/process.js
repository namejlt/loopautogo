import { spawn } from 'node:child_process';
import { abortError } from '../errors.js';

const MAX_STDOUT = 8 * 1024 * 1024;
const MAX_STDERR = 96 * 1024;

/**
 * Spawn a native executable without a shell and capture bounded, independently
 * drained stdout/stderr. Cancellation terminates the owned process tree.
 */
export function runProcess({ file, args = [], cwd, env, stdinText, signal, wrapper = false, comspec, windowsVerbatimArguments = false, onStdout, onStderr, onActivity, onSpawn }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? abortError());
      return;
    }
    let finalFile = file;
    let finalArgs = args;
    let spawnEnv = { ...process.env, ...(env ?? {}) };
    let verbatim = windowsVerbatimArguments;
    if (wrapper) {
      if (process.platform !== 'win32') {
        reject(new Error('wrapper is only used on Windows'));
        return;
      }
      finalFile = comspec || process.env.ComSpec || 'cmd.exe';
      const quoted = [file, ...args].map(quoteCmdArg).join(' ');
      finalArgs = ['/d', '/s', '/c', `"${quoted}"`];
      verbatim = true;
    }
    let child;
    try {
      child = spawn(finalFile, finalArgs, {
        cwd,
        env: spawnEnv,
        shell: false,
        windowsHide: true,
        windowsVerbatimArguments: verbatim,
        detached: process.platform !== 'win32',
        stdio: ['pipe', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }
    let stdout = '';
    let stderr = '';
    let stdoutOverflow = false;
    let stderrOverflow = false;
    let aborted = false;
    let settled = false;
    let graceTimer = null;
    let killFallbackTimer = null;
    let ownedPid = child.pid;
    try { onSpawn?.({ pid: ownedPid }); } catch {}

    const killOwnedTree = () => {
      if (!ownedPid) return;
      if (process.platform === 'win32') {
        // Kill the whole tree while the root cmd.exe is still alive. Killing
        // the root first can orphan grandchildren that keep stdout open, so
        // the close event (and this Promise) would never settle.
        const taskkill = process.env.SystemRoot
          ? `${process.env.SystemRoot}\\System32\\taskkill.exe`
          : 'taskkill.exe';
        try {
          const killer = spawn(taskkill, ['/PID', String(Number(ownedPid)), '/T', '/F'], {
            shell: false,
            windowsHide: true,
            stdio: 'ignore',
          });
          killer.on('error', () => {
            if (!settled) { try { child.kill(); } catch {} }
          });
          killer.on('exit', (code) => {
            if (settled) return;
            if (code === 0) {
              // Usually `close` follows immediately. If a driver still holds
              // a pipe after the tree was reported killed, terminate the root.
              killFallbackTimer = setTimeout(() => {
                if (!settled) { try { child.kill(); } catch {} }
              }, 800);
              killFallbackTimer.unref?.();
            } else {
              try { child.kill(); } catch {}
            }
          });
        } catch {
          try { child.kill(); } catch {}
        }
        // Do not race taskkill with an early kill of cmd.exe. On a loaded
        // machine taskkill can take several seconds to walk the tree; killing
        // the root first would orphan the hanging grandchild and strand its
        // inherited stdio pipes (so `close` would never arrive).
      } else {
        try { process.kill(-ownedPid, 'SIGTERM'); } catch {}
        graceTimer = setTimeout(() => {
          try { process.kill(-ownedPid, 'SIGKILL'); } catch {}
        }, 2500);
        graceTimer.unref?.();
      }
    };

    const onAbort = () => {
      if (aborted || settled) return;
      aborted = true;
      killOwnedTree();
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      if (stdout.length + chunk.length > MAX_STDOUT) {
        stdoutOverflow = true;
        const room = Math.max(0, MAX_STDOUT - stdout.length);
        if (room > 0) stdout += chunk.slice(0, room);
      } else {
        stdout += chunk;
      }
      try { onActivity?.('stdout'); } catch {}
      try { onStdout?.(chunk); } catch {}
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
      if (stderr.length > MAX_STDERR) {
        stderrOverflow = true;
        // Keep the tail: diagnostics are usually emitted last.
        stderr = stderr.slice(-MAX_STDERR);
      }
      try { onActivity?.('stderr'); } catch {}
      try { onStderr?.(chunk); } catch {}
    });
    child.on('error', (error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    });
    child.on('close', (code, exitSignal) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        code: typeof code === 'number' ? code : null,
        signal: exitSignal ?? null,
        stdout,
        stderr,
        stdoutOverflow,
        stderrOverflow,
        aborted,
        pid: ownedPid,
      });
    });

    function cleanup() {
      if (graceTimer) clearTimeout(graceTimer);
      if (killFallbackTimer) clearTimeout(killFallbackTimer);
      signal?.removeEventListener('abort', onAbort);
      ownedPid = null;
    }

    child.stdin.on('error', () => {});
    if (stdinText !== undefined && stdinText !== null) child.stdin.end(stdinText, 'utf8');
    else child.stdin.end();
  });
}

function quoteCmdArg(value) {
  const text = String(value);
  if (/[\r\n\0]/.test(text)) throw new Error('cmd wrapper argument contains a control character');
  return `"${text.replace(/"/g, '""')}"`;
}
