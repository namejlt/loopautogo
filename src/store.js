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

async function writeAtomic(file, text) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true });
  const temp = path.join(dir, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`);
  await fs.writeFile(temp, text, 'utf8');
  try {
    await renameWithRetry(temp, file);
  } catch (error) {
    await fs.rm(temp, { force: true }).catch(() => {});
    throw error;
  }
}

async function renameWithRetry(from, to) {
  let last;
  for (let i = 0; i < 5; i += 1) {
    try {
      await fs.rename(from, to);
      return;
    } catch (error) {
      last = error;
      if (!['EPERM', 'EACCES', 'EBUSY'].includes(error?.code)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 25 * (i + 1)));
    }
  }
  // On Windows some antivirus/indexer locks cause rename to fail briefly.
  await fs.copyFile(from, to);
  await fs.rm(from, { force: true });
  if (!last) throw new Error('atomic rename failed');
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
