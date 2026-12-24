// Read-only helper for the packaged Desktop installation.
// Run with ELECTRON_RUN_AS_NODE=1 and the DeepSeek Harness executable.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

const [command, target, ...rest] = process.argv.slice(2);

if (command === 'resolve') {
  for (const name of [target, ...rest]) {
    try {
      console.log(`${name} => ${path.dirname(require.resolve(`${name}/package.json`, { paths: [process.env.DSH_INSTALL_DIR] }))}`);
    } catch (error) {
      console.log(`${name} => NOT FOUND (${error.code ?? error.message})`);
    }
  }
} else if (command === 'list') {
  const entries = fs.readdirSync(target, { withFileTypes: true }).slice(0, 300);
  for (const entry of entries) console.log(`${entry.isDirectory() ? 'd' : '-'} ${entry.name}`);
} else if (command === 'read') {
  const offset = Number(rest[0] ?? 0);
  const limit = Number(rest[1] ?? 240);
  const lines = fs.readFileSync(target, 'utf8').split(/\r?\n/);
  for (let i = offset; i < Math.min(lines.length, offset + limit); i += 1) {
    console.log(`${i + 1}: ${lines[i]}`);
  }
  console.log(`-- ${lines.length} lines total --`);
} else if (command === 'search') {
  const maxBytes = Number(rest[0] ?? 1_048_576);
  const pattern = new RegExp(rest[1] ?? '.', 'i');
  const maxHits = Number(rest[2] ?? 60);
  let hits = 0;
  const walk = (dir) => {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git') continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { walk(full); continue; }
      if (!/\.(?:js|mjs|cjs|ts|tsx|md|json|yml|yaml)$/.test(entry.name)) continue;
      let stat;
      try { stat = fs.statSync(full); } catch { continue; }
      if (stat.size > maxBytes) continue;
      let text;
      try { text = fs.readFileSync(full, 'utf8'); } catch { continue; }
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i += 1) {
        if (pattern.test(lines[i])) {
          console.log(`${full}:${i + 1}: ${lines[i].slice(0, 300)}`);
          hits += 1;
          if (hits >= maxHits) return true;
        }
      }
    }
    return false;
  };
  walk(target);
  if (hits >= maxHits) console.log(`-- stopped at ${maxHits} hits --`);
} else {
  console.error('usage: asar-inspect.mjs resolve <packages...> | list <dir> | read <file> [offset] [limit] | search <dir> [maxBytes] [regex] [maxHits]');
  process.exitCode = 2;
}
