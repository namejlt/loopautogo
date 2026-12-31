import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const readJson = async (relative) => JSON.parse(await fsp.readFile(path.join(root, relative), 'utf8'));

test('loopautogo package exposes DSH bundle, client, marketplace metadata and matching ids', async () => {
  const pkg = await readJson('package.json');
  assert.equal(pkg.name, 'dsh-loopautogo');
  assert.notEqual(pkg.private, true);
  assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
  assert.equal(pkg.dsh.bundle.patch, './cordis.patch.yml');
  assert.equal(pkg.dsh.client.platform, 'web');
  assert.equal(pkg.engines.dsh, '^0.3.0-rc.5 || ^0.4.0-rc.2');
  assert.equal(pkg.repository.url, 'git+https://github.com/namejlt/loopautogo.git');
  assert.equal(pkg.homepage, 'https://github.com/namejlt/loopautogo#readme');
  assert.ok(pkg.keywords.includes('dsh-plugin'));
  assert.ok(pkg.files.includes('index.json'));
  const patch = await fsp.readFile(path.join(root, 'cordis.patch.yml'), 'utf8');
  assert.match(patch, /id:\s*loopautogo/);
  assert.match(patch, /name:\s*dsh-loopautogo/);
  const client = await fsp.readFile(path.join(root, 'client.js'), 'utf8');
  assert.match(client, /id:\s*'dsh-loopautogo'/);
  assert.match(client, /name:\s*'main',\s*key:\s*'loopautogo'/);
  assert.match(client, /id:\s*'loopautogo',\s*order:/);
  assert.match(client, /api\/loopautogo\/rpc/);
  assert.match(client, /'x-loopautogo':\s*'1'/);
  for (const locale of ['zh', 'en']) {
    const meta = (await readJson(`locale/${locale}.json`)).meta;
    assert.equal(meta.title, 'loopautogo');
    assert.ok(meta.description.length > 40);
  }
});

test('build-market-index emits a DSH format-1 Git-pinned index with matching icon and version', async () => {
  const pkg = await readJson('package.json');
  const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'loopautogo-index-test-'));
  try {
    const out = path.join(tmp, 'index.json');
    const commit = 'a'.repeat(40);
    const result = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-market-index.mjs'), '--commit', commit, '--timestamp', '1700000000', '--out', out], { cwd: root, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr || result.stdout);
    const index = JSON.parse(await fsp.readFile(out, 'utf8'));
    assert.equal(index.format, 1);
    assert.equal(index.title.en, 'loopautogo');
    assert.ok(index.metadata.categories['developer-tools']);
    const plugin = index.plugins[0];
    assert.equal(plugin.name, 'dsh-loopautogo');
    assert.equal(plugin.author, 'namejlt');
    assert.equal(plugin.repository.url, 'https://github.com/namejlt/loopautogo');
    assert.match(plugin.icon, /^data:image\/svg\+xml;base64,/);
    const svg = Buffer.from(plugin.icon.split(',')[1], 'base64').toString('utf8');
    assert.match(svg, /^<svg\b/);
    const version = plugin.versions[0];
    assert.equal(version.version, pkg.version);
    assert.equal(version.publishTimestamp, 1700000000);
    assert.deepEqual(version.engines, { dsh: pkg.engines.dsh });
    assert.deepEqual(version.source, { type: 'git', url: 'https://github.com/namejlt/loopautogo', commit });
    const invalid = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-market-index.mjs'), '--commit', 'A'.repeat(40), '--out', path.join(tmp, 'bad.json')], { cwd: root, encoding: 'utf8' });
    assert.notEqual(invalid.status, 0, 'uppercase commit must be rejected');
  } finally {
    await fsp.rm(tmp, { recursive: true, force: true });
  }
});

test('published repository index pins an exact lowercase Git commit for the current version', async () => {
  const file = path.join(root, 'index.json');
  if (!fs.existsSync(file)) return; // generated after the first release commit
  const [pkg, index] = await Promise.all([readJson('package.json'), readJson('index.json')]);
  assert.equal(index.format, 1);
  const version = index.plugins.find((plugin) => plugin.name === 'dsh-loopautogo')?.versions.find((entry) => entry.version === pkg.version);
  assert.ok(version, 'index must list the current package version');
  assert.match(version.source.commit, /^[0-9a-f]{40}$/);
  assert.equal(version.source.url, 'https://github.com/namejlt/loopautogo');
  assert.equal(version.engines.dsh, pkg.engines.dsh);
});
