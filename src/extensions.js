import { LoopAutoGoError } from './errors.js';
import { PROVIDER_IDS } from './settings.js';

export const EXTENSION_KINDS = Object.freeze(['provider', 'notifier', 'artifactCollector']);

const KIND_ALIASES = {
  provider: 'provider',
  providers: 'provider',
  notifier: 'notifier',
  notifiers: 'notifier',
  artifactcollector: 'artifactCollector',
  'artifact-collector': 'artifactCollector',
  artifactcollectors: 'artifactCollector',
  collector: 'artifactCollector',
};

// Descriptor fields that may appear. Anything else (module/source/url/path/
// script/code/...) is rejected: extensions are in-process objects only, there
// is no RPC/string/module loading path.
const ALLOWED_KEYS = {
  provider: ['id', 'label', 'description', 'capabilities', 'run'],
  notifier: ['id', 'label', 'description', 'notify'],
  artifactCollector: ['id', 'label', 'description', 'collect'],
};
const IMPLEMENTATION_KEY = { provider: 'run', notifier: 'notify', artifactCollector: 'collect' };
const ID_RE = /^[a-z][a-z0-9][a-z0-9_-]{1,47}$/;
const RESERVED_BY_KIND = {
  provider: new Set(['auto', 'mock', ...PROVIDER_IDS]),
  notifier: new Set(['system', 'builtin', 'loopautogo', 'default']),
  artifactCollector: new Set(['system', 'builtin', 'loopautogo', 'default']),
};
const MAX_LABEL = 80;
const MAX_DESCRIPTION = 280;

function invalidKind(kind) {
  return new LoopAutoGoError(`未知扩展类型：${String(kind)}（支持 provider/notifier/artifactCollector）`, { code: 'INVALID_EXTENSION_KIND' });
}

function normalizeKind(kind) {
  const canonical = typeof kind === 'string' ? KIND_ALIASES[kind.toLowerCase()] : undefined;
  if (!canonical) throw invalidKind(kind);
  return canonical;
}

function errorInfo(error) {
  if (error && typeof error === 'object') {
    return {
      message: typeof error.message === 'string' && error.message ? error.message.slice(0, 500) : String(error).slice(0, 500),
      ...(typeof error.code === 'string' ? { code: error.code } : {}),
    };
  }
  return { message: String(error).slice(0, 500) };
}

/**
 * In-process registry for optional extension points. Each descriptor is a
 * plain object whose implementation is a function supplied by the embedding
 * process — ExtensionRegistry never loads code from strings, URLs or modules
 * and offers no RPC surface. Provider descriptors can be forwarded to
 * AdapterRegistry.registerProvider by the caller.
 */
export class ExtensionRegistry {
  constructor() {
    this.entries = new Map(); // kind -> Map(id -> frozen record)
    for (const kind of EXTENSION_KINDS) this.entries.set(kind, new Map());
  }

  register(kind, descriptorOrId, maybeDescriptor) {
    const canonical = normalizeKind(kind);
    let descriptor;
    let id;
    if (typeof descriptorOrId === 'string') {
      id = descriptorOrId;
      descriptor = maybeDescriptor;
    } else {
      descriptor = descriptorOrId;
      id = descriptor?.id;
    }
    if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
      throw new LoopAutoGoError('扩展描述必须是对象（不支持字符串/函数/模块路径）', { code: 'INVALID_EXTENSION' });
    }
    if (typeof id !== 'string' || !ID_RE.test(id)) {
      throw new LoopAutoGoError(`扩展 ID 不合法：${String(id)}（需匹配 ${ID_RE}）`, { code: 'INVALID_EXTENSION_ID' });
    }
    if (RESERVED_BY_KIND[canonical].has(id)) {
      throw new LoopAutoGoError(`扩展 ID 为保留 ID：${id}`, { code: 'EXTENSION_ID_RESERVED' });
    }
    const allowed = ALLOWED_KEYS[canonical];
    for (const key of Object.keys(descriptor)) {
      if (!allowed.includes(key)) {
        throw new LoopAutoGoError(`扩展 ${id} 含不支持的字段 ${key}：扩展只能以进程内对象注册，不得通过字段加载代码`, { code: 'INVALID_EXTENSION' });
      }
    }
    const implementationKey = IMPLEMENTATION_KEY[canonical];
    if (typeof descriptor[implementationKey] !== 'function') {
      throw new LoopAutoGoError(`扩展 ${id} 的 ${implementationKey} 必须是函数（不支持字符串/模块路径/URL）`, { code: 'INVALID_EXTENSION' });
    }
    if (canonical === 'provider') {
      const capabilities = descriptor.capabilities;
      if (!capabilities || (typeof capabilities !== 'object' && typeof capabilities !== 'function')) {
        throw new LoopAutoGoError(`扩展 ${id} 的 capabilities 必须是对象或返回对象的函数`, { code: 'INVALID_EXTENSION' });
      }
    }
    const bucket = this.entries.get(canonical);
    if (bucket.has(id)) {
      throw new LoopAutoGoError(`扩展已注册：${canonical}/${id}`, { code: 'EXTENSION_EXISTS' });
    }
    const label = typeof descriptor.label === 'string' && descriptor.label.trim() ? descriptor.label.trim().slice(0, MAX_LABEL) : id;
    const description = typeof descriptor.description === 'string' ? descriptor.description.trim().slice(0, MAX_DESCRIPTION) : '';
    const record = { kind: canonical, id, label, description };
    if (canonical === 'provider') {
      const caps = descriptor.capabilities;
      record.capabilities = typeof caps === 'function' ? caps : Object.freeze({ ...caps });
    }
    record[implementationKey] = descriptor[implementationKey];
    const frozen = Object.freeze(record);
    bucket.set(id, frozen);
    return frozen;
  }

  registerProvider(descriptorOrId, maybeDescriptor) {
    return this.register('provider', descriptorOrId, maybeDescriptor);
  }

  registerNotifier(descriptorOrId, maybeDescriptor) {
    return this.register('notifier', descriptorOrId, maybeDescriptor);
  }

  registerArtifactCollector(descriptorOrId, maybeDescriptor) {
    return this.register('artifactCollector', descriptorOrId, maybeDescriptor);
  }

  unregister(kind, id) {
    const canonical = normalizeKind(kind);
    if (typeof id !== 'string' || !id) return false;
    return this.entries.get(canonical).delete(id);
  }

  get(kind, id) {
    const canonical = normalizeKind(kind);
    if (typeof id !== 'string') return null;
    return this.entries.get(canonical).get(id) ?? null;
  }

  has(kind, id) {
    const canonical = normalizeKind(kind);
    return typeof id === 'string' && this.entries.get(canonical).has(id);
  }

  /** List registered extensions (without implementations). */
  list(kind) {
    const kinds = kind === undefined ? EXTENSION_KINDS : [normalizeKind(kind)];
    const out = [];
    for (const canonical of kinds) {
      for (const record of this.entries.get(canonical).values()) {
        out.push({ kind: record.kind, id: record.id, label: record.label, description: record.description });
      }
    }
    return out;
  }

  /**
   * Invoke every notifier. Each notifier is isolated: a synchronous throw or
   * async rejection is captured in that notifier's result and never prevents
   * the remaining notifiers from running.
   */
  async notifyAll(event) {
    const snapshot = [...this.entries.get('notifier').values()];
    const results = await Promise.all(snapshot.map(async (record) => {
      try {
        const value = await record.notify(event);
        return { kind: 'notifier', id: record.id, ok: true, ...(value !== undefined ? { value } : {}) };
      } catch (error) {
        return { kind: 'notifier', id: record.id, ok: false, error: errorInfo(error) };
      }
    }));
    return { ok: results.every((item) => item.ok), results };
  }

  /**
   * Invoke every artifact collector with the same context, isolating failures
   * and returning each collector's value in registration order.
   */
  async collectAll(context) {
    const snapshot = [...this.entries.get('artifactCollector').values()];
    const results = await Promise.all(snapshot.map(async (record) => {
      try {
        const value = await record.collect(context);
        return { kind: 'artifactCollector', id: record.id, ok: true, value };
      } catch (error) {
        return { kind: 'artifactCollector', id: record.id, ok: false, error: errorInfo(error) };
      }
    }));
    return { ok: results.every((item) => item.ok), results };
  }
}
