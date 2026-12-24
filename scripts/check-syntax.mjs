import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = [];
const walk = (dir) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules' && entry.name !== '.tmp') walk(full);
    } else if (entry.name.endsWith('.js') || entry.name.endsWith('.mjs')) {
      files.push(full);
    }
  }
};
for (const target of ['client.js', 'index.js', 'src', 'scripts']) {
  const full = path.join(root, target);
  if (!fs.existsSync(full)) continue;
  if (fs.statSync(full).isDirectory()) walk(full);
  else if (full.endsWith('.js')) files.push(full);
}
let failed = 0;
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  if (result.status === 0) {
    console.log(`OK   ${path.relative(root, file)}`);
  } else {
    failed += 1;
    console.error(`FAIL ${path.relative(root, file)}\n${result.stderr}`);
  }
}
const manifests = ['package.json', 'locale/zh.json', 'locale/en.json'];
if (fs.existsSync(path.join(root, 'index.json'))) manifests.push('index.json');
for (const manifest of manifests) {
  try {
    JSON.parse(fs.readFileSync(path.join(root, manifest), 'utf8'));
    console.log(`OK   ${manifest}`);
  } catch (error) {
    failed += 1;
    console.error(`FAIL ${manifest}: ${error.message}`);
  }
}
process.exitCode = failed ? 1 : 0;
