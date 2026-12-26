import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import { OrchestratorEngine } from './src/engine.js';
import { createRpcHandler } from './src/bridge.js';
import { createLoopAutoGoTool } from './src/tool.js';

export const name = 'dsh-loopautogo';

/**
 * Host entry. All services are optional-injected so the plugin remains
 * loadable in headless profiles; the tool and the bridge appear wherever DSH
 * provides `tools` and `webServer`.
 */
export function apply(ctx, config = {}) {
  const dataDir = resolveDataDir(config);
  const engine = new OrchestratorEngine({ dataDir });
  engine.ready.catch((error) => {
    recordDiagnostic(dataDir, 'engine initialization failed', error);
    try { ctx.logger?.error?.('loopautogo: engine initialization failed', error); } catch {}
  });
  ctx.effect(() => () => engine.dispose(), 'loopautogo: engine lifecycle');

  let connectionContext = ctx;
  if (typeof ctx.inject === 'function') {
    try {
      ctx.inject(['connection.authentication'], (actx) => {
        connectionContext = actx;
        actx.effect(() => () => {
          if (connectionContext === actx) connectionContext = ctx;
        }, 'loopautogo: authenticated connection context');
      });
    } catch {}
  }

  ctx.inject(['webServer'], (sctx) => {
    sctx.effect(() => {
      const route = {
        kind: 'exact',
        path: '/api/loopautogo/rpc',
        handler: createRpcHandler({
          engine,
          getConnection: () => {
            try { return connectionContext.get('connection'); } catch { return undefined; }
          },
        }),
      };
      return sctx.get('webServer').register(route);
    }, 'loopautogo: management RPC');
  });

  ctx.inject(['tools'], (sctx) => {
    sctx.effect(() => {
      try {
        const dispose = sctx.tools.register(createLoopAutoGoTool({ engine, ctx }));
        return dispose;
      } catch (error) {
        recordDiagnostic(dataDir, 'tool registration failed', error);
        throw error;
      }
    }, 'loopautogo: model tool');
  });
}

function recordDiagnostic(dataDir, label, error) {
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    const detail = error instanceof Error ? (error.stack || error.message) : String(error ?? '');
    fs.appendFileSync(path.join(dataDir, 'diagnostics.log'), `${new Date().toISOString()} ${label}${detail ? `: ${detail}` : ''}\n`, 'utf8');
  } catch {}
}

function resolveDataDir(config) {
  if (typeof config?.dataDir === 'string' && config.dataDir.trim()) return path.resolve(config.dataDir.trim());
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh');
  return path.join(home, 'loopautogo');
}
