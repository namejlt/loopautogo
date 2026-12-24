#!/usr/bin/env node
/**
 * Build the DSH Plugin Market format-1 index for this repository.
 * Run after committing the release you want the index to pin:
 *   npm run market:index
 * The resulting index.json is self-contained and can be served from the
 * repository root as a Git index source.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const zh = JSON.parse(fs.readFileSync(path.join(root, 'locale', 'zh.json'), 'utf8'));
const en = JSON.parse(fs.readFileSync(path.join(root, 'locale', 'en.json'), 'utf8'));
const commit = (option('--commit') ?? execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' })).trim().toLowerCase();
if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`Not a 40-hex Git commit: ${commit}`);
const timestamp = option('--timestamp') ?? execFileSync('git', ['show', '-s', '--format=%ct', commit], { cwd: root, encoding: 'utf8' });
const publishTimestamp = Number(String(timestamp).trim());
if (!Number.isInteger(publishTimestamp) || publishTimestamp < 0) throw new Error(`Invalid publish timestamp: ${timestamp}`);
if (pkg.repository?.url !== 'git+https://github.com/namejlt/loopautogo.git') {
  throw new Error('package.json repository.url must name the canonical GitHub repository');
}
const repoUrl = 'https://github.com/namejlt/loopautogo';
const iconBase64 = fs.readFileSync(path.join(root, 'icon.svg')).toString('base64');
const dshEngine = pkg.engines?.dsh;
if (!dshEngine) throw new Error('package.json engines.dsh is required');

const index = {
  format: 1,
  title: { en: 'loopautogo', zh: 'loopautogo' },
  description: {
    en: 'Official DSH plugin index for loopautogo: multi-agent orchestration with human approval gates.',
    zh: 'loopautogo 的 DSH 插件官方索引：带人工审核的多 Agent 编排。',
  },
  metadata: {
    categories: {
      'developer-tools': { title: { en: 'Developer tools', zh: '开发者工具' } },
    },
    labels: {
      'human-in-the-loop': { title: { en: 'Human in the loop', zh: '人工审核' } },
      'multi-agent': { title: { en: 'Multi-agent', zh: '多 Agent' } },
    },
    sortKeys: {},
  },
  plugins: [
    {
      name: pkg.name,
      title: { en: 'loopautogo', zh: 'loopautogo' },
      description: {
        en: en.meta.description,
        zh: zh.meta.description,
      },
      icon: `data:image/svg+xml;base64,${iconBase64}`,
      author: pkg.author,
      homepage: pkg.homepage,
      repository: { url: repoUrl },
      metadata: {
        category: 'developer-tools',
        keywords: pkg.keywords,
        labels: ['human-in-the-loop', 'multi-agent'],
        sortKeys: {},
      },
      versions: [
        {
          version: pkg.version,
          publishTimestamp,
          source: { type: 'git', url: repoUrl, commit },
          engines: { dsh: dshEngine },
        },
      ],
    },
  ],
};

const out = option('--out') ? path.resolve(option('--out')) : path.join(root, 'index.json');
fs.writeFileSync(out, `${JSON.stringify(index, null, 2)}\n`, 'utf8');
console.log(`Wrote ${out}`);
console.log(`name=${pkg.name} version=${pkg.version} commit=${commit} dsh=${dshEngine}`);
