import { LoopAutoGoError, asLoopAutoGoError } from './errors.js';

const MAX_BODY_BYTES = 512 * 1024;

/**
 * Same-origin JSON bridge for the in-page management view. Host admission is
 * checked in addition to loopback/origin checks; approve/reject exist only
 * here, never in the model-facing tool.
 */
export function createRpcHandler({ engine, getConnection }) {
  return async function loopautogoRpc(req, res) {
    try {
      if (!authorize(req, res, getConnection?.())) return;
      if (req.method !== 'POST') {
        writeJson(res, 405, { ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: '仅支持 POST' } });
        return;
      }
      if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
        writeJson(res, 415, { ok: false, error: { code: 'CONTENT_TYPE', message: 'Content-Type 必须为 application/json' } });
        return;
      }
      if (req.headers['x-loopautogo'] !== '1') {
        writeJson(res, 403, { ok: false, error: { code: 'MISSING_CLIENT_HEADER', message: '缺少 loopautogo 客户端标识' } });
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        writeJson(res, error.status ?? 400, { ok: false, error: { code: error.code ?? 'BAD_REQUEST', message: error.message } });
        return;
      }
      const value = await dispatch(engine, body);
      writeJson(res, 200, { ok: true, value });
    } catch (error) {
      const normalized = asLoopAutoGoError(error);
      const payload = { ok: false, error: { code: normalized.code, message: normalized.message } };
      if (normalized.details !== undefined) payload.error.details = normalized.details;
      writeJson(res, normalized.status ?? 500, payload);
    }
  };
}

async function dispatch(engine, body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new LoopAutoGoError('请求体必须是 JSON 对象', { code: 'BAD_REQUEST' });
  }
  const action = body.action;
  switch (action) {
    case 'state':
      return engine.getState(typeof body.runId === 'string' ? body.runId : undefined);
    case 'getRun':
      return engine.getRun(requireString(body.runId, 'runId'));
    case 'getPlan':
      return engine.getPlan(requireString(body.planId, 'planId'));
    case 'getTemplate':
      return engine.getCustomTemplate(requireString(body.templateId, 'templateId'));
    case 'diagnostics':
      return engine.getDiagnostics(body.runId ? requireString(body.runId, 'runId') : undefined);
    case 'getMetrics':
      return engine.getMetrics();
    case 'saveTemplate':
      if (!body.workflow || typeof body.workflow !== 'object' || Array.isArray(body.workflow)) {
        throw new LoopAutoGoError('workflow 必须是对象', { code: 'BAD_REQUEST' });
      }
      return engine.saveCustomTemplate({
        ...(body.templateId ? { id: optionalString(body.templateId, 'templateId', 40) } : {}),
        title: optionalString(body.title, 'title', 80) ?? '',
        description: optionalString(body.description, 'description', 500) ?? '',
        ...(body.params !== undefined ? { params: body.params } : {}),
        workflow: body.workflow,
      });
    case 'deleteTemplate':
      return engine.deleteCustomTemplate(requireString(body.templateId, 'templateId'));
    case 'generatePlan':
      return engine.generatePlan({
        goal: optionalString(body.goal, 'goal', 12000),
        conversation: optionalString(body.conversation, 'conversation', 30000),
        title: optionalString(body.title, 'title', 120),
        workspace: optionalString(body.workspace, 'workspace', 1000),
        template: optionalString(body.template, 'template', 40),
        provider: optionalString(body.provider, 'provider', 40),
        includeApproval: body.includeApproval !== false,
        ...(body.variables && typeof body.variables === 'object' && !Array.isArray(body.variables) ? { variables: body.variables } : {}),
        maxParallel: body.maxParallel,
        source: body.source && typeof body.source === 'object'
          ? { kind: body.source.kind, sessionId: body.source.sessionId, excerpt: body.source.excerpt }
          : undefined,
      });
    case 'startRun':
      return engine.startRun(requireString(body.planId, 'planId'));
    case 'control':
      return engine.control(requireString(body.runId, 'runId'), requireString(body.op, 'op'));
    case 'approveGate':
      return engine.approveGate(requireString(body.runId, 'runId'), requireString(body.nodeId, 'nodeId'), optionalString(body.comment, 'comment', 4000),
        Array.isArray(body.checkedItems) ? { checkedItems: body.checkedItems.map(String) } : {});
    case 'rejectGate':
      return engine.rejectGate(requireString(body.runId, 'runId'), requireString(body.nodeId, 'nodeId'), {
        targetNodeId: optionalString(body.targetNodeId, 'targetNodeId', 80),
        comment: optionalString(body.comment, 'comment', 4000),
      });
    case 'readArtifact':
      return engine.readArtifact(requireString(body.runId, 'runId'), requireString(body.artifactId, 'artifactId'));
    case 'saveSettings':
      if (!body.settings || typeof body.settings !== 'object' || Array.isArray(body.settings)) {
        throw new LoopAutoGoError('settings 必须是对象', { code: 'BAD_REQUEST' });
      }
      return engine.saveSettings(body.settings);
    case 'detectProviders':
      return engine.detectProviders(true);
    case 'deletePlan':
      return engine.deletePlan(requireString(body.planId, 'planId'));
    case 'deleteRun':
      return engine.deleteRun(requireString(body.runId, 'runId'));
    default:
      throw new LoopAutoGoError(`未知 action：${String(action ?? '')}`, { code: 'UNKNOWN_ACTION', status: 400 });
  }
}

function authorize(req, res, connection) {
  const rejection = connectionAdmission(req, connection);
  if (rejection !== undefined) {
    writeJson(res, typeof rejection === 'number' ? rejection : 403, {
      ok: false, error: { code: 'UNAUTHORIZED', message: 'DSH Host 未允许该请求' },
    });
    return false;
  }
  if (!isSameOriginLoopback(req)) {
    writeJson(res, 403, { ok: false, error: { code: 'FORBIDDEN_ORIGIN', message: '仅接受本机同源的 loopautogo 管理请求' } });
    return false;
  }
  return true;
}

function connectionAdmission(request, connection) {
  if (connection === undefined || connection === null) return 503;
  try {
    if (typeof connection.admit === 'function') {
      const admission = connection.admit(request);
      if (admission && typeof admission === 'object') {
        if ('rejection' in admission) return admission.rejection ?? 403;
        if ('peer' in admission) return undefined;
      }
      return 503;
    }
    if (typeof connection.requestRejection === 'function') {
      return connection.requestRejection(request) ?? undefined;
    }
  } catch {
    return 503;
  }
  return 503;
}

export function isSameOriginLoopback(request) {
  const host = request.headers?.host;
  if (typeof host !== 'string') return false;
  let hostUrl;
  try { hostUrl = new URL(`http://${host}`); } catch { return false; }
  if (!isLoopbackHost(hostUrl.hostname)) return false;
  if (request.headers['sec-fetch-site'] === 'cross-site') return false;
  const origin = request.headers.origin;
  if (origin !== undefined) {
    try {
      if (new URL(origin).host !== hostUrl.host) return false;
    } catch {
      return false;
    }
  }
  const remote = request.socket?.remoteAddress;
  return typeof remote === 'string' && isLoopbackAddress(remote);
}

function isLoopbackHost(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1' || hostname === '[::1]' || hostname === '0:0:0:0:0:0:0:1';
}

function isLoopbackAddress(address) {
  return address === '::1' || address === '0:0:0:0:0:0:0:1' || address.startsWith('127.') || address.startsWith('::ffff:127.');
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (chunk) => {
      if (failed) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        failed = true;
        const error = new Error('请求体超过 512 KiB 上限');
        error.status = 413;
        error.code = 'BODY_TOO_LARGE';
        reject(error);
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (failed) return;
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        resolve(parsed);
      } catch {
        const error = new Error('请求体不是合法 JSON');
        error.status = 400;
        error.code = 'INVALID_JSON';
        reject(error);
      }
    });
    req.on('error', (error) => {
      if (!failed) reject(error);
    });
  });
}

function writeJson(res, status, body) {
  if (res.headersSent || res.writableEnded) return;
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-content-type-options': 'nosniff',
  });
  res.end(payload);
}

function requireString(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new LoopAutoGoError(`${field} 必须是非空字符串`, { code: 'BAD_REQUEST' });
  }
  return value.trim();
}

function optionalString(value, field, max) {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new LoopAutoGoError(`${field} 必须是字符串`, { code: 'BAD_REQUEST' });
  if (value.length > max) throw new LoopAutoGoError(`${field} 超过 ${max} 个字符`, { code: 'BAD_REQUEST' });
  return value;
}
