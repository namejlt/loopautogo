import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * Small JSON persistence layer. Writes never expose a half-written JSON file:
 * the caller serializes first, we write a sibling temporary file and rename it.
 */
export class JsonStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.plansDir = path.join(this.root, 'plans');
    this.runsDir = path.join(this.root, 'runs');
    this.artifactsDir = path.join(this.root, 'artifacts');
    this.settingsFile = path.join(this.root, 'settings.json');
    this.templatesFile = path.join(this.root, 'templates.json');
    this.chain = Promise.resolve();
    this.lastError = null;
  }

  async init() {
    await Promise.all([
      fs.mkdir(this.root, { recursive: true }),
      fs.mkdir(this.plansDir, { recursive: true }),
      fs.mkdir(this.runsDir, { recursive: true }),
      fs.mkdir(this.artifactsDir, { recursive: true }),
    ]);
  }

  enqueue(task) {
    const job = this.chain.then(task, task);
    this.chain = job.catch((error) => {
      this.lastError = error;
    });
    return job;
  }

  async flush() {
    await this.chain;
  }

  async writeJson(file, value) {
    const payload = JSON.stringify(value, null, 2);
    return this.enqueue(() => writeAtomic(file, payload));
  }

  async writeText(file, text) {
    return this.enqueue(() => writeAtomic(file, text));
  }

  async readJson(file, fallback = undefined) {
    try {
      return JSON.parse(await fs.readFile(file, 'utf8'));
    } catch (error) {
      if (error && error.code === 'ENOENT') return fallback;
      throw error;
    }
  }

  async listJson(dir) {
    let names = [];
    try {
      names = (await fs.readdir(dir)).filter((name) => name.endsWith('.json'));
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const out = [];
    for (const name of names) {
      try {
        out.push(await this.readJson(path.join(dir, name)));
      } catch {
        // A corrupt single record must not prevent the other runs from loading.
        out.push({ __corrupt: name });
      }
    }
    return out;
  }
}

export async function writeAtomic(file, text, options = {}) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(temp, text, 'utf8');
  try {
    await renameWithRetry(temp, file, options);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function renameWithRetry(from, to, { renameImpl = fs.rename, retryDelays = [25, 50, 100, 200, 400] } = {}) {
  let last;
  for (let i = 0; i < retryDelays.length + 1; i += 1) {
    try {
      await renameImpl(from, to);
      return;
    } catch (error) {
      last = error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      if (i < retryDelays.length) await new Promise((resolve) => setTimeout(resolve, retryDelays[i]));
    }
  }
  // Never fall back to copyFile directly onto the live path: a crash or full
  // disk mid-copy would leave half a JSON document in place. Exhausting the
  // retries is a visible write failure; the old target stays untouched and the
  // sibling temp file is removed by writeAtomic.
  const wrapped = new Error(`原子写入失败：目标文件可能被其他进程占用（${last?.code ?? 'UNKNOWN'}）；未覆盖原文件，请重试：${to}`, { cause: last });
  wrapped.code = 'ATOMIC_WRITE_FAILED';
  throw wrapped;
}

export function safeJoin(root, relative) {
  const resolvedRoot = path.resolve(root);
  const candidate = path.resolve(resolvedRoot, relative);
  const rel = path.relative(resolvedRoot, candidate);
  if (!rel || rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    if (rel === '') return candidate;
    throw Object.assign(new Error('路径越出允许的目录'), { code: 'PATH_ESCAPE' });
  }
  return candidate;
}
