export class LoopAutoGoError extends Error {
  constructor(message, { code = 'LOOPAUTOGO_ERROR', status = 400, details } = {}) {
    super(message);
    this.name = 'LoopAutoGoError';
    this.code = code;
    this.status = status;
    if (details !== undefined) this.details = details;
  }
}

export function asLoopAutoGoError(error) {
  if (error instanceof LoopAutoGoError) return error;
  if (error && typeof error === 'object' && typeof error.code === 'string') {
    return new LoopAutoGoError(String(error.message ?? error.code), {
      code: error.code,
      status: Number.isInteger(error.status) ? error.status : 500,
    });
  }
  return new LoopAutoGoError(error instanceof Error ? error.message : String(error), {
    code: 'INTERNAL_ERROR',
    status: 500,
  });
}

export function abortError(message = '任务已取消') {
  const error = new Error(message);
  error.name = 'AbortError';
  error.code = 'ABORTED';
  return error;
}

export function timeoutError(timeoutMs) {
  const error = new Error(`节点执行超时（${Math.round(timeoutMs / 1000)} 秒）`);
  error.name = 'TimeoutError';
  error.code = 'ETIMEDOUT';
  return error;
}
