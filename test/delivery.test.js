import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEFAULT_DELIVERY_SETTINGS,
  GitHubDelivery,
  deliveryBranchForRun,
  deliveryMarker,
  execFileDeliveryRunner,
  normalizeDeliverySettings,
  parseGitHubRemote,
  sanitizeDeliveryError,
  summarizeChecks,
} from '../src/delivery.js';

const REPO = '/repo';
const SHA = 'a'.repeat(40);
const SHA2 = 'b'.repeat(40);
const SHA_OTHER = 'c'.repeat(40);
const NOW = '2026-12-31T08:00:00.000Z';
const GITHUB_SETTINGS = {
  delivery: {
    mode: 'github',
    remote: 'origin',
    createDraftPr: true,
    createIssue: false,
    watchChecks: false,
  },
};

function commandError(message, { code = '', stderr = '', killed = false } = {}) {
  const error = new Error(message);
  error.code = code;
  if (stderr) error.stderr = stderr;
  if (killed) error.killed = true;
  return error;
}

function makeRun({ workspaceInfo = {}, delivery, ...top } = {}) {
  return {
    id: 'run-1',
    title: 'Implement feature',
    goal: 'Deliver a feature',
    status: 'succeeded',
    workspace: '/workspace',
    workspaceInfo: {
      available: true,
      repoRoot: REPO,
      originalBranch: 'main',
      integrationBranch: 'loopautogo/token/integration',
      integration: '/integration',
      integrationPath: '/integration',
      commits: [],
      ...workspaceInfo,
    },
    ...(delivery === undefined ? {} : { delivery }),
    ...top,
  };
}

function optionValue(args, name) {
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === name) return args[index + 1];
    if (args[index].startsWith(`${name}=`)) return args[index].slice(name.length + 1);
  }
  return undefined;
}

function gitSubcommand(args) {
  return args[0] === '-C' ? args[2] : args[0];
}

function readBodyFile(args) {
  const file = optionValue(args, '--body-file');
  assert.ok(file, `expected --body-file in ${args.join(' ')}`);
  return fsSync.readFileSync(file, 'utf8');
}

/**
 * Stateful fake command runner. It records argv/options snapshots but never
 * stores process.env values, so test failures cannot print a real token.
 */
function createFakeCommands({
  remoteSha = null,
  integrationSha = SHA,
  prs = [],
  issues = [],
  remoteUrl = 'git@github.com:acme/project.git',
  nextPrNumber = 12,
  nextIssueNumber = 31,
  overrides = {},
} = {}) {
  const state = {
    calls: [],
    remoteSha,
    remoteRef: null,
    integrationSha,
    remoteUrl,
    prs: [...prs],
    issues: [...issues],
    nextPrNumber,
    nextIssueNumber,
    pushedRefspecs: [],
    prCreateBodies: [],
    prEditBodies: [],
    issueCreateBodies: [],
    prCreateTitles: [],
    issueCreateTitles: [],
  };
  const runner = async (command, args, options) => {
    const call = {
      command,
      args: [...args],
      options: {
        cwd: options?.cwd,
        timeout: options?.timeout,
        maxBuffer: options?.maxBuffer,
        shell: options?.shell,
        env: {
          GIT_TERMINAL_PROMPT: options?.env?.GIT_TERMINAL_PROMPT,
          GH_PROMPT_DISABLED: options?.env?.GH_PROMPT_DISABLED,
          GH_NO_UPDATE_NOTIFIER: options?.env?.GH_NO_UPDATE_NOTIFIER,
        },
      },
    };
    state.calls.push(call);
    const sub = command === 'git' ? gitSubcommand(args) : args[1];
    const key = command === 'git' ? `git:${sub}` : `gh:${args[0]} ${sub}`;
    if (overrides[key]) {
      const result = await overrides[key]({ command, args, options, state });
      if (result !== undefined) return result;
    }
    if (command === 'git') {
      if (sub === 'remote' && args[3] === 'get-url') return `${state.remoteUrl}\n`;
      if (sub === 'rev-parse') {
        if (args.includes('--show-toplevel')) return `${REPO}\n`;
        return `${state.integrationSha}\n`;
      }
      if (sub === 'ls-remote') {
        const ref = args[args.length - 1];
        return state.remoteSha && (!state.remoteRef || state.remoteRef === ref)
          ? `${state.remoteSha}\t${ref}\n`
          : '';
      }
      if (sub === 'merge-base') return '';
      if (sub === 'push') {
        const refspec = args[args.length - 1];
        state.pushedRefspecs.push(refspec);
        state.remoteSha = state.integrationSha;
        state.remoteRef = refspec.slice(refspec.indexOf(':') + 1);
        return `To ${state.remoteUrl}\n`;
      }
    }
    if (command === 'gh') {
      if (args[0] === 'pr' && sub === 'list') {
        const head = optionValue(args, '--head');
        return JSON.stringify(state.prs.filter((pr) => pr.headRefName === head));
      }
      if (args[0] === 'pr' && sub === 'create') {
        const body = readBodyFile(args);
        const title = optionValue(args, '--title');
        state.prCreateBodies.push(body);
        state.prCreateTitles.push(title);
        const number = state.nextPrNumber;
        state.nextPrNumber += 1;
        const url = `https://github.com/acme/project/pull/${number}`;
        state.prs.push({
          number,
          url,
          state: 'OPEN',
          isDraft: args.includes('--draft'),
          title,
          body,
          headRefName: optionValue(args, '--head'),
          headRefOid: state.integrationSha,
          baseRefName: optionValue(args, '--base'),
          reviewDecision: null,
        });
        return `${url}\n`;
      }
      if (args[0] === 'pr' && sub === 'edit') {
        const body = readBodyFile(args);
        state.prEditBodies.push(body);
        const number = Number(args[2]);
        const pr = state.prs.find((item) => item.number === number);
        if (pr) pr.body = body;
        return '';
      }
      if (args[0] === 'pr' && sub === 'view') {
        const number = Number(args[2]);
        const pr = state.prs.find((item) => item.number === number);
        if (!pr) throw commandError(`GraphQL: Could not resolve to a PullRequest with the number of ${number}.`);
        return JSON.stringify(pr);
      }
      if (args[0] === 'issue' && sub === 'list') return JSON.stringify(state.issues);
      if (args[0] === 'issue' && sub === 'create') {
        const body = readBodyFile(args);
        const title = optionValue(args, '--title');
        state.issueCreateBodies.push(body);
        state.issueCreateTitles.push(title);
        const number = state.nextIssueNumber;
        state.nextIssueNumber += 1;
        const url = `https://github.com/acme/project/issues/${number}`;
        state.issues.push({ number, url, state: 'OPEN', title, body });
        return `${url}\n`;
      }
    }
    throw commandError(`unexpected command: ${command} ${args.join(' ')}`);
  };
  return { runner, state };
}

function assertNoUnsafeCommand(calls) {
  for (const call of calls) {
    const { command, args } = call;
    for (const arg of args) {
      assert.ok(!/^--force($|-with-lease$|-if-includes$)/.test(arg), `force flag found: ${arg}`);
      assert.ok(!['-f', '--mirror', '--delete', '--all', '--tags', '--prune', '--admin', '--auto'].includes(arg), `unsafe arg: ${arg}`);
      assert.ok(!arg.includes('--force-with-lease'), `force-with-lease found: ${arg}`);
    }
    if (command === 'git') {
      const sub = gitSubcommand(args);
      assert.ok(['remote', 'rev-parse', 'ls-remote', 'push', 'merge-base'].includes(sub), `unexpected git subcommand: ${sub}`);
      if (sub === 'push') {
        const refspec = args[args.length - 1];
        assert.ok(!refspec.startsWith('+'), `force refspec found: ${refspec}`);
        assert.ok(!refspec.includes('*'), `wildcard refspec found: ${refspec}`);
        assert.ok(refspec.includes(':refs/heads/'), `push must target an explicit branch: ${refspec}`);
      }
    } else {
      assert.equal(command, 'gh');
      if (args[0] === 'pr') {
        assert.ok(['list', 'view', 'create', 'edit'].includes(args[1]), `unexpected gh pr action: ${args[1]}`);
        if (args[1] === 'create') {
          assert.ok(args.includes('--draft'), 'gh pr create must be a draft');
        }
      } else {
        assert.equal(args[0], 'issue');
        assert.ok(['list', 'create'].includes(args[1]), `unexpected gh issue action: ${args[1]}`);
      }
      for (const forbidden of ['merge', 'ready', 'admin', 'close', 'reopen', 'review']) {
        assert.ok(!args.includes(forbidden), `forbidden gh action: ${forbidden}`);
      }
    }
  }
}

function assertSafeCommandEnvironment(calls) {
  assert.ok(calls.length > 0, 'expected at least one command');
  for (const call of calls) {
    assert.equal(call.options.shell, false);
    assert.equal(call.options.env.GIT_TERMINAL_PROMPT, '0');
    assert.equal(call.options.env.GH_PROMPT_DISABLED, '1');
    assert.equal(call.options.env.GH_NO_UPDATE_NOTIFIER, '1');
    assert.ok(call.options.timeout > 0);
    assert.ok(call.options.maxBuffer > 0);
  }
}

async function withReport(text, fn) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'loopautogo-delivery-test-'));
  const file = path.join(directory, 'FINAL_REPORT.md');
  await fs.writeFile(file, text, 'utf8');
  try {
    return await fn(file);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test('delivery defaults to local, invokes no command, and never mutates the run', async () => {
  assert.deepEqual(DEFAULT_DELIVERY_SETTINGS, {
    mode: 'local',
    remote: 'origin',
    createDraftPr: true,
    createIssue: false,
    watchChecks: false,
  });
  assert.equal(normalizeDeliverySettings().mode, 'local');
  assert.equal(normalizeDeliverySettings({ delivery: { mode: 'github' } }).remote, 'origin');
  assert.equal(normalizeDeliverySettings({ delivery: { mode: 'github', createDraftPr: false } }).createDraftPr, false);

  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun();
  const before = JSON.stringify(run);
  const localSettings = { delivery: { ...DEFAULT_DELIVERY_SETTINGS } };

  assert.deepEqual(await delivery.deliver(run, { settings: localSettings }), { mode: 'local', status: 'disabled' });
  assert.deepEqual(await delivery.refresh(run, { settings: localSettings }), { mode: 'local', status: 'disabled' });
  assert.deepEqual(await delivery.createIssue(run, { settings: localSettings, title: 'Issue' }), { mode: 'local', status: 'disabled' });
  assert.equal(state.calls.length, 0);
  assert.equal(JSON.stringify(run), before);
});

test('parseGitHubRemote accepts common GitHub remotes and rejects other or malformed URLs', () => {
  assert.deepEqual(parseGitHubRemote('https://github.com/Acme/Project.git'), {
    host: 'github.com',
    owner: 'Acme',
    repo: 'Project',
    slug: 'Acme/Project',
    webUrl: 'https://github.com/Acme/Project',
  });
  assert.deepEqual(parseGitHubRemote('git@github.com:acme/project.git'), {
    host: 'github.com',
    owner: 'acme',
    repo: 'project',
    slug: 'acme/project',
    webUrl: 'https://github.com/acme/project',
  });
  assert.equal(parseGitHubRemote('ssh://git@github.com/acme/project.git').slug, 'acme/project');
  assert.equal(parseGitHubRemote('https://github.com/acme/project/').slug, 'acme/project');
  assert.equal(parseGitHubRemote('https://user:secret-token@github.com/acme/project.git').slug, 'acme/project');
  assert.equal(parseGitHubRemote('https://gitlab.com/acme/project.git'), null);
  assert.equal(parseGitHubRemote('not a remote'), null);
  assert.equal(parseGitHubRemote(''), null);
  assert.equal(parseGitHubRemote(null), null);
  assert.equal(parseGitHubRemote('https://github.com/acme'), null);
});

test('delivery branch and marker are stable and safe for hostile run ids', () => {
  assert.equal(deliveryBranchForRun('run-1'), 'loopautogo/run-1');
  const hostile = deliveryBranchForRun('run/../../refs heads;$(rm -rf)');
  const again = deliveryBranchForRun('run/../../refs heads;$(rm -rf)');
  assert.equal(hostile, again);
  assert.match(hostile, /^loopautogo\/[a-z0-9-]+-[a-f0-9]{12}$/);
  assert.ok(!hostile.includes('..'));
  assert.ok(!hostile.includes(' '));
  assert.notEqual(hostile, deliveryBranchForRun('run/../../refs heads;$(rm -rf)!'));
  assert.equal(deliveryMarker('run-1'), '<!-- loopautogo:run:run-1 -->');
  assert.match(deliveryMarker('bad --> id'), /^<!-- loopautogo:run:[a-f0-9]{16} -->$/);
});

test('sanitizeDeliveryError removes headers, URL credentials, tokens, and explicit secrets', () => {
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const pat = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz';
  const text = [
    `remote: Authorization: Bearer supersecretvalue123`,
    `fatal: Authorization: token ${token}`,
    `bad url https://x-access-token:${pat}@github.com/acme/project.git`,
    `inline ${token} and ${pat}`,
    'password=hunter2hunter2 token=anothersecretvalue api_key="key-1234567890"',
    'explicit-secret-value',
  ].join('\n');
  const cleaned = sanitizeDeliveryError(text, ['explicit-secret-value']);
  assert.ok(!cleaned.includes(token));
  assert.ok(!cleaned.includes(pat));
  assert.ok(!cleaned.includes('supersecretvalue123'));
  assert.ok(!cleaned.includes('hunter2hunter2'));
  assert.ok(!cleaned.includes('anothersecretvalue'));
  assert.ok(!cleaned.includes('key-1234567890'));
  assert.ok(!cleaned.includes('explicit-secret-value'));
  assert.match(cleaned, /\[REDACTED\]/);

  const fromError = commandError('Command failed', {
    stderr: `fatal: could not read Authorization: basic dXNlcjpwYXNz ${token}`,
  });
  const cleanedError = sanitizeDeliveryError(fromError);
  assert.ok(!cleanedError.includes(token));
  assert.ok(!cleanedError.includes('dXNlcjpwYXNz'));
  assert.ok(cleanedError.length <= 500);
  assert.equal(sanitizeDeliveryError(''), '');
});

test('summarizeChecks classifies passing, failing, pending, and status contexts', () => {
  const summary = summarizeChecks([
    { __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://ci/unit' },
    { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://ci/lint' },
    { __typename: 'CheckRun', name: 'build', status: 'IN_PROGRESS', conclusion: '', detailsUrl: 'https://ci/build' },
    { __typename: 'CheckRun', name: 'skipped', status: 'COMPLETED', conclusion: 'SKIPPED' },
    { __typename: 'StatusContext', context: 'deploy', state: 'ERROR', targetUrl: 'https://ci/deploy' },
    { __typename: 'StatusContext', context: 'docs', state: 'PENDING' },
    { __typename: 'StatusContext', context: 'pages', state: 'SUCCESS' },
  ]);
  assert.equal(summary.total, 7);
  assert.equal(summary.passing, 3);
  assert.equal(summary.failing, 2);
  assert.equal(summary.pending, 2);
  assert.deepEqual(summary.failedChecks.map((item) => item.name), ['lint', 'deploy']);
  assert.equal(summary.failedChecks[0].url, 'https://ci/lint');
  assert.equal(summary.failedChecks[1].url, 'https://ci/deploy');
  assert.equal(summarizeChecks(null), null);
  assert.equal(summarizeChecks([]).total, 0);
});

test('deliver pushes the integration branch and creates only a draft PR with marker body', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun();
  const before = JSON.stringify(run);
  const settings = {
    delivery: { ...GITHUB_SETTINGS.delivery, createIssue: true },
  };
  await withReport('REPORT-CONTENT-MARKER-123', async (finalReportPath) => {
    const result = await delivery.deliver(run, { settings, finalReportPath });
    assert.equal(result.mode, 'github');
    assert.equal(result.status, 'succeeded');
    assert.equal(result.remote, 'origin');
    assert.equal(result.base, 'main');
    assert.equal(result.branch, 'loopautogo/run-1');
    assert.equal(result.commit, SHA);
    assert.equal(result.pushed, true);
    assert.equal(result.pushedNow, true);
    assert.equal(result.created, true);
    assert.equal(result.reused, false);
    assert.equal(result.reason, null);
    assert.equal(result.updatedAt, NOW);
    assert.equal(result.pr.number, 12);
    assert.equal(result.pr.url, 'https://github.com/acme/project/pull/12');
    assert.equal(result.pr.isDraft, true);
    assert.equal(result.pr.state, 'OPEN');
    assert.equal(result.issue, undefined, 'deliver must not create an issue even when the setting is true');
  });
  assert.equal(JSON.stringify(run), before, 'deliver must return a new delivery state, not mutate the run');

  assert.equal(state.pushedRefspecs.length, 1);
  assert.equal(state.pushedRefspecs[0], 'refs/heads/loopautogo/token/integration:refs/heads/loopautogo/run-1');
  const createCall = state.calls.find((call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create');
  assert.ok(createCall);
  assert.equal(optionValue(createCall.args, '--base'), 'main');
  assert.equal(optionValue(createCall.args, '--head'), 'loopautogo/run-1');
  assert.equal(optionValue(createCall.args, '--title'), 'Implement feature');
  assert.ok(createCall.args.includes('--draft'));
  const body = state.prCreateBodies[0];
  assert.ok(body.includes('<!-- loopautogo:run:run-1 -->'));
  assert.ok(body.includes('REPORT-CONTENT-MARKER-123'));
  assert.ok(!state.calls.some((call) => call.command === 'gh' && call.args[0] === 'issue'));
  assert.ok(!state.calls.some((call) => call.args.some((arg) => arg.includes('loopautogo-delivery-')) && fsSync.existsSync(optionValue(call.args, '--body-file') ?? '')));
  assertNoUnsafeCommand(state.calls);
  assertSafeCommandEnvironment(state.calls);
});

test('a hostile title is passed only as one argv item and never triggers merge or shell syntax', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const title = 'fix"; $(touch pwned) && gh pr merge --admin; `echo x` | cat';
  const run = makeRun({ title });
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  const createCall = state.calls.find((call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'create');
  assert.equal(optionValue(createCall.args, '--title'), title);
  assert.ok(createCall.args.some((arg) => arg === `--title=${title}`));
  assert.ok(!createCall.args.includes('--admin'));
  assertNoUnsafeCommand(state.calls);
  assertSafeCommandEnvironment(state.calls);
});

test('repeated deliver reconciles a recorded delivery without pushing, recreating, or editing a marker-bearing PR', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const firstRun = makeRun();
  const first = await delivery.deliver(firstRun, { settings: GITHUB_SETTINGS });
  assert.equal(first.status, 'succeeded');
  const pushCount = state.calls.filter((call) => call.command === 'git' && gitSubcommand(call.args) === 'push').length;
  assert.equal(pushCount, 1);

  state.calls.length = 0;
  const secondRun = makeRun({ delivery: first });
  const second = await delivery.deliver(secondRun, { settings: GITHUB_SETTINGS });
  assert.equal(second.status, 'succeeded');
  assert.equal(second.pushed, true);
  assert.equal(second.pushedNow, false);
  assert.equal(second.created, false);
  assert.equal(second.reused, true);
  assert.equal(second.pr.number, 12);
  assert.equal(second.pr.url, first.pr.url);
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'), 'no push on identical head');
  assert.ok(!state.calls.some((call) => call.command === 'gh' && call.args[1] === 'create'));
  assert.ok(!state.calls.some((call) => call.command === 'gh' && call.args[1] === 'edit'));
  assert.equal(secondRun.delivery, first, 'run.delivery reference was not replaced or mutated by the helper');
  assertNoUnsafeCommand(state.calls);
});

test('reusing an existing PR without the marker updates its body via gh pr edit instead of creating another PR', async () => {
  const existing = {
    number: 7,
    url: 'https://github.com/acme/project/pull/7',
    state: 'OPEN',
    isDraft: true,
    title: 'Existing PR',
    body: 'Original body without marker',
    headRefName: 'loopautogo/run-1',
    headRefOid: SHA,
    baseRefName: 'main',
    reviewDecision: 'REVIEW_REQUIRED',
  };
  const { runner, state } = createFakeCommands({ remoteSha: SHA, prs: [existing] });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const result = await delivery.deliver(makeRun(), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pushedNow, false);
  assert.equal(result.created, false);
  assert.equal(result.reused, true);
  assert.equal(result.pr.number, 7);
  assert.ok(!state.calls.some((call) => call.command === 'gh' && call.args[1] === 'create'));
  const editCall = state.calls.find((call) => call.command === 'gh' && call.args[0] === 'pr' && call.args[1] === 'edit');
  assert.ok(editCall);
  assert.equal(editCall.args[2], '7');
  assert.ok(state.prEditBodies[0].includes('<!-- loopautogo:run:run-1 -->'));
  assert.ok(state.prEditBodies[0].includes('Original body without marker'));
  assertNoUnsafeCommand(state.calls);
});

test('after a crash without run.delivery, a same-sha remote branch is reused instead of rejected', async () => {
  const pr = {
    number: 9,
    url: 'https://github.com/acme/project/pull/9',
    state: 'OPEN',
    isDraft: true,
    title: 'Recovered PR',
    body: '<!-- loopautogo:run:run-1 -->',
    headRefName: 'loopautogo/run-1',
    headRefOid: SHA,
    baseRefName: 'main',
  };
  const { runner, state } = createFakeCommands({ remoteSha: SHA, prs: [pr] });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun();
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pushedNow, false);
  assert.equal(result.reused, true);
  assert.equal(result.pr.number, 9);
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'));
  assert.ok(!state.calls.some((call) => call.command === 'gh' && call.args[1] === 'create'));
  assert.equal(run.delivery, undefined);
  assertNoUnsafeCommand(state.calls);
});

test('a remote branch at a known integration commit may be fast-forwarded without force', async () => {
  const { runner, state } = createFakeCommands({
    remoteSha: SHA2,
    integrationSha: SHA,
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun({
    workspaceInfo: {
      commits: [{ commit: SHA2, nodeId: 'writer' }],
    },
  });
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pushedNow, true);
  assert.equal(result.created, true);
  const mergeBase = state.calls.find((call) => call.command === 'git' && gitSubcommand(call.args) === 'merge-base');
  assert.ok(mergeBase, 'known non-head remote sha must be checked for fast-forward ancestry');
  assert.deepEqual(mergeBase.args.slice(-2), [SHA2, SHA]);
  assert.equal(state.pushedRefspecs.length, 1);
  assert.ok(!state.pushedRefspecs[0].startsWith('+'));
  assertNoUnsafeCommand(state.calls);
});

test('a recorded delivery older than the current integration head is followed and fast-forwarded', async () => {
  const { runner, state } = createFakeCommands({ remoteSha: SHA2, integrationSha: SHA });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    remote: 'origin',
    base: 'main',
    branch: 'loopautogo/run-1',
    commit: SHA2,
    pushedCommit: SHA2,
    pushed: true,
    pr: { number: 5, url: 'https://github.com/acme/project/pull/5', state: 'OPEN', isDraft: true },
    knownCommits: [SHA2],
  };
  const run = makeRun({ delivery: previous });
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pushedNow, true);
  assert.equal(result.commit, SHA);
  assert.ok(state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'merge-base'));
  assertNoUnsafeCommand(state.calls);
});

test('a foreign remote branch with the same name is refused before any push or gh call', async () => {
  const { runner, state } = createFakeCommands({ remoteSha: SHA_OTHER, integrationSha: SHA });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun();
  const before = JSON.stringify(run);
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'REMOTE_BRANCH_CONFLICT');
  assert.equal(result.pushed, false);
  assert.equal(JSON.stringify(run), before);
  assert.equal(run.status, 'succeeded');
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'));
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
  assert.ok(state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'ls-remote'));
  assertNoUnsafeCommand(state.calls);
});

test('a recorded delivery does not overwrite a remote branch hijacked by an unknown commit', async () => {
  const { runner, state } = createFakeCommands({ remoteSha: SHA_OTHER, integrationSha: SHA });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    remote: 'origin',
    branch: 'loopautogo/run-1',
    commit: SHA,
    pushedCommit: SHA,
    pushed: true,
    pr: { number: 12, url: 'https://github.com/acme/project/pull/12', state: 'OPEN', isDraft: true },
  };
  const result = await delivery.deliver(makeRun({ delivery: previous }), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'REMOTE_BRANCH_CONFLICT');
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'));
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
});

test('push failure is structured and sanitized without changing a successful run or calling gh', async () => {
  const token = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';
  const { runner, state } = createFakeCommands({
    overrides: {
      'git:push': async () => {
        throw commandError(`Command failed: git push origin`, {
          stderr: `remote: Authorization: token ${token} rejected\nfatal: unable to access https://x-access-token:${token}@github.com/acme/project.git`,
        });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun();
  const before = JSON.stringify(run);
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'PUSH_FAILED');
  assert.equal(result.reason.stage, 'push');
  assert.equal(result.pushed, false);
  assert.ok(!JSON.stringify(result).includes(token));
  assert.ok(!result.reason.message.includes('ghp_'));
  assert.match(result.reason.message, /\[REDACTED\]/);
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
  assert.equal(JSON.stringify(run), before);
  assert.equal(run.status, 'succeeded');
});

test('missing remote fails clearly without contacting the remote or gh', async () => {
  const { runner, state } = createFakeCommands({
    overrides: {
      'git:remote': async () => {
        throw commandError('fatal: No such remote \'origin\'', { stderr: "fatal: No such remote 'origin'" });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const result = await delivery.deliver(makeRun(), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'REMOTE_NOT_FOUND');
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'ls-remote'));
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'));
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
});

test('missing git is structured as GIT_NOT_FOUND', async () => {
  const { runner, state } = createFakeCommands({
    overrides: {
      'git:rev-parse': async () => {
        throw commandError('spawn git ENOENT', { code: 'ENOENT' });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const result = await delivery.deliver(makeRun(), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'GIT_NOT_FOUND');
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
});

test('missing gh degrades after the branch was pushed and preserves the local delivery result', async () => {
  const { runner, state } = createFakeCommands({
    overrides: {
      'gh:pr list': async () => {
        throw commandError('spawn gh ENOENT', { code: 'ENOENT' });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun();
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'degraded');
  assert.equal(result.reason.code, 'GH_NOT_FOUND');
  assert.equal(result.pushed, true);
  assert.equal(result.commit, SHA);
  assert.equal(result.pr, null);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.delivery, undefined);
  assert.ok(state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'));
});

test('unauthenticated gh degrades with a sanitized reason and no token', async () => {
  const token = 'github_pat_11ABCDEFG0123456789_abcdefghijklmnopqrstuvwxyz';
  const { runner } = createFakeCommands({
    overrides: {
      'gh:pr list': async () => {
        throw commandError('gh auth failed', {
          stderr: `To get started with GitHub CLI, please run: gh auth login\nAuthorization: token ${token}`,
        });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const result = await delivery.deliver(makeRun(), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'degraded');
  assert.equal(result.reason.code, 'GH_AUTH_REQUIRED');
  assert.ok(!JSON.stringify(result).includes(token));
  assert.match(result.reason.message, /\[REDACTED\]/);
  assert.equal(result.pushed, true);
});

test('a command timeout becomes a structured failure and does not hang the delivery', async () => {
  const { runner, state } = createFakeCommands({
    overrides: {
      'git:push': async () => new Promise(() => {}),
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW, commandTimeoutMs: 25 });
  const started = Date.now();
  const result = await delivery.deliver(makeRun(), { settings: GITHUB_SETTINGS });
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 1000, `timeout took too long: ${elapsed}ms`);
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'COMMAND_TIMEOUT');
  assert.equal(result.reason.stage, 'push');
  assert.equal(result.pushed, false);
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
});

test('an oversized command result becomes a structured output-limit degradation after push', async () => {
  const { runner } = createFakeCommands({
    overrides: {
      'gh:pr list': async () => `[${'x'.repeat(500)}]`,
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW, maxOutputBytes: 64 });
  const result = await delivery.deliver(makeRun(), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'degraded');
  assert.equal(result.reason.code, 'OUTPUT_LIMIT');
  assert.equal(result.reason.stage, 'pr-list');
  assert.equal(result.pushed, true);
});

test('refresh reads PR state and failing checks without changing run success', async () => {
  const view = {
    number: 12,
    url: 'https://github.com/acme/project/pull/12',
    state: 'OPEN',
    isDraft: true,
    title: 'Implement feature',
    headRefName: 'loopautogo/run-1',
    headRefOid: SHA,
    baseRefName: 'main',
    reviewDecision: 'CHANGES_REQUESTED',
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'unit', status: 'COMPLETED', conclusion: 'SUCCESS' },
      { __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE', detailsUrl: 'https://ci/lint' },
    ],
  };
  const { runner, state } = createFakeCommands({
    overrides: {
      'gh:pr view': async () => JSON.stringify(view),
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    branch: 'loopautogo/run-1',
    pr: { number: 12, url: view.url, state: 'OPEN', isDraft: true },
  };
  const run = makeRun({ delivery: previous });
  const before = JSON.stringify(run);
  const result = await delivery.refresh(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.mode, 'github');
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pr.number, 12);
  assert.equal(result.pr.isDraft, true);
  assert.equal(result.pr.state, 'OPEN');
  assert.equal(result.pr.reviewDecision, 'CHANGES_REQUESTED');
  assert.equal(result.pr.checks.total, 2);
  assert.equal(result.pr.checks.failing, 1);
  assert.equal(result.pr.checks.passing, 1);
  assert.equal(result.pr.checks.failedChecks[0].name, 'lint');
  assert.equal(result.pr.checks.failedChecks[0].url, 'https://ci/lint');
  assert.equal(result.refresh.ok, true);
  assert.equal(result.updatedAt, NOW);
  assert.equal(run.status, 'succeeded');
  assert.equal(JSON.stringify(run), before);
  assert.equal(state.calls.length, 1);
  assert.equal(state.calls[0].command, 'gh');
  assert.deepEqual(state.calls[0].args.slice(0, 2), ['pr', 'view']);
  assertNoUnsafeCommand(state.calls);
});

test('refresh gracefully retries without fields the installed gh does not support', async () => {
  const { runner, state } = createFakeCommands({
    overrides: {
      'gh:pr view': async ({ args }) => {
        const fields = optionValue(args, '--json');
        if (fields.includes('statusCheckRollup') || fields.includes('reviewDecision')) {
          throw commandError(
            "GraphQL: Could not resolve to a field named 'statusCheckRollup' on type 'PullRequest'",
            { stderr: "unknown JSON field: statusCheckRollup" },
          );
        }
        return JSON.stringify({
          number: 12,
          url: 'https://github.com/acme/project/pull/12',
          state: 'OPEN',
          isDraft: false,
          title: 'Implement feature',
          headRefName: 'loopautogo/run-1',
          headRefOid: SHA,
          baseRefName: 'main',
        });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    pr: { number: 12, url: 'https://github.com/acme/project/pull/12', state: 'OPEN', isDraft: true },
  };
  const result = await delivery.refresh(makeRun({ delivery: previous }), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pr.state, 'OPEN');
  assert.equal(result.pr.isDraft, false);
  assert.equal(result.refresh.ok, true);
  assert.equal(result.refresh.degraded, true);
  assert.ok(result.refresh.omitted.includes('reviewDecision'));
  assert.ok(result.refresh.omitted.includes('statusCheckRollup'));
  assert.equal(state.calls.length, 2);
  assert.ok(optionValue(state.calls[0].args, '--json').includes('statusCheckRollup'));
  assert.ok(!optionValue(state.calls[1].args, '--json').includes('statusCheckRollup'));
  assertNoUnsafeCommand(state.calls);
});

test('a hard refresh failure degrades only the delivery record and keeps the PR summary', async () => {
  const { runner } = createFakeCommands({
    overrides: {
      'gh:pr view': async () => {
        throw commandError('network unreachable', { stderr: 'dial tcp: i/o timeout' });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    pr: { number: 12, url: 'https://github.com/acme/project/pull/12', state: 'OPEN', isDraft: true },
  };
  const run = makeRun({ delivery: previous });
  const result = await delivery.refresh(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'degraded');
  assert.equal(result.reason.code, 'REFRESH_FAILED');
  assert.deepEqual(result.pr, previous.pr);
  assert.equal(run.status, 'succeeded');
  assert.equal(run.delivery, previous);
});

test('refresh without a recorded delivery fails without invoking gh', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const result = await delivery.refresh(makeRun(), { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'DELIVERY_NOT_FOUND');
  assert.equal(state.calls.length, 0);
});

test('createIssue searches the marker and reuses an existing issue without creating another', async () => {
  const existingIssue = {
    number: 31,
    url: 'https://github.com/acme/project/issues/31',
    state: 'OPEN',
    title: 'Existing issue',
    body: 'Details\n<!-- loopautogo:run:run-1 -->\n',
  };
  const { runner, state } = createFakeCommands({ issues: [existingIssue] });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    pr: { number: 12, url: 'https://github.com/acme/project/pull/12', state: 'OPEN', isDraft: true },
  };
  const result = await delivery.createIssue(makeRun({ delivery: previous }), {
    settings: GITHUB_SETTINGS,
    title: 'Track follow-up',
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.issue.number, 31);
  assert.equal(result.issueReused, true);
  assert.equal(result.issueCreated, false);
  assert.deepEqual(result.pr, previous.pr);
  const listCall = state.calls.find((call) => call.command === 'gh' && call.args[0] === 'issue' && call.args[1] === 'list');
  assert.ok(listCall);
  assert.match(optionValue(listCall.args, '--search'), /loopautogo:run:run-1/);
  assert.ok(!state.calls.some((call) => call.command === 'gh' && call.args[1] === 'create'));
  assertNoUnsafeCommand(state.calls);
});

test('createIssue creates a marker-bearing issue with an argv title and body file', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    pr: { number: 12, url: 'https://github.com/acme/project/pull/12', state: 'OPEN', isDraft: true },
  };
  const title = 'Follow-up"; gh pr merge --admin; $(echo pwned)';
  const run = makeRun({ delivery: previous });
  await withReport('ISSUE-REPORT-CONTENT', async (finalReportPath) => {
    const result = await delivery.createIssue(run, {
      settings: GITHUB_SETTINGS,
      title,
      finalReportPath,
    });
    assert.equal(result.status, 'succeeded');
    assert.equal(result.issue.number, 31);
    assert.equal(result.issueReused, false);
    assert.equal(result.issueCreated, true);
    assert.ok(result.issue.url.endsWith('/issues/31'));
    assert.deepEqual(result.pr, previous.pr);
  });
  const createCall = state.calls.find((call) => call.command === 'gh' && call.args[0] === 'issue' && call.args[1] === 'create');
  assert.ok(createCall);
  assert.ok(createCall.args.includes(`--title=${title}`));
  assert.ok(optionValue(createCall.args, '--title') === title);
  assert.ok(state.issueCreateBodies[0].includes('<!-- loopautogo:run:run-1 -->'));
  assert.ok(state.issueCreateBodies[0].includes('ISSUE-REPORT-CONTENT'));
  assertNoUnsafeCommand(state.calls);
  assertSafeCommandEnvironment(state.calls);
  assert.equal(run.delivery, previous);
});

test('createIssue failure degrades the delivery record without touching a successful run', async () => {
  const { runner } = createFakeCommands({
    overrides: {
      'gh:issue list': async () => {
        throw commandError('gh auth failed', { stderr: 'not logged into any GitHub hosts' });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const previous = {
    mode: 'github',
    status: 'succeeded',
    pr: { number: 12, url: 'https://github.com/acme/project/pull/12', state: 'OPEN', isDraft: true },
  };
  const run = makeRun({ delivery: previous });
  const before = JSON.stringify(run);
  const result = await delivery.createIssue(run, { settings: GITHUB_SETTINGS, title: 'Track' });
  assert.equal(result.status, 'degraded');
  assert.equal(result.reason.code, 'GH_AUTH_REQUIRED');
  assert.deepEqual(result.pr, previous.pr);
  assert.equal(result.issue, undefined);
  assert.equal(JSON.stringify(run), before);
  assert.equal(run.status, 'succeeded');
});

test('deliver refuses invalid run states before invoking any command', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const cases = [
    [makeRun({ status: 'running' }), 'RUN_NOT_SUCCEEDED'],
    [makeRun({ status: 'failed' }), 'RUN_NOT_SUCCEEDED'],
    [makeRun({ workspaceInfo: { available: false } }), 'WORKSPACE_UNAVAILABLE'],
    [makeRun({ workspaceInfo: { originalBranch: '' } }), 'BASE_BRANCH_UNKNOWN'],
    [makeRun({ workspaceInfo: { integrationBranch: '', integration: '', integrationPath: '' } }), 'INTEGRATION_UNAVAILABLE'],
    [makeRun({ id: '' }), 'RUN_NOT_SUCCEEDED'],
  ];
  for (const [run, code] of cases) {
    const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
    assert.equal(result.status, 'failed', code);
    assert.equal(result.reason.code, code);
    assert.equal(result.pushed, false);
  }
  assert.equal(state.calls.length, 0);
});

test('deliver can resolve the integration HEAD from an integration path when no branch ref is recorded', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun({
    workspaceInfo: {
      integrationBranch: '',
      integration: '/integration',
      integrationPath: '/integration',
    },
  });
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.commit, SHA);
  const pushCall = state.calls.find((call) => call.command === 'git' && gitSubcommand(call.args) === 'push');
  assert.ok(pushCall);
  assert.equal(optionValue(pushCall.args, '--force'), undefined);
  assertNoUnsafeCommand(state.calls);
});

test('missing integration branch and path fails without gh or push', async () => {
  const { runner, state } = createFakeCommands({
    overrides: {
      'git:rev-parse': async () => {
        throw commandError('fatal: needed a single revision', { stderr: 'fatal: needed a single revision' });
      },
    },
  });
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const run = makeRun({ workspaceInfo: { integrationBranch: 'loopautogo/missing/integration', integration: '', integrationPath: '' } });
  const result = await delivery.deliver(run, { settings: GITHUB_SETTINGS });
  assert.equal(result.status, 'failed');
  assert.equal(result.reason.code, 'INTEGRATION_UNAVAILABLE');
  assert.ok(!state.calls.some((call) => call.command === 'git' && gitSubcommand(call.args) === 'push'));
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
});

test('createDraftPr false pushes only and never invokes gh', async () => {
  const { runner, state } = createFakeCommands();
  const delivery = new GitHubDelivery({ runner, now: () => NOW });
  const result = await delivery.deliver(makeRun(), {
    settings: { delivery: { ...GITHUB_SETTINGS.delivery, createDraftPr: false } },
  });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.pushed, true);
  assert.equal(result.pr, null);
  assert.ok(!state.calls.some((call) => call.command === 'gh'));
  assertNoUnsafeCommand(state.calls);
});

test('GitHubDelivery defaults to the execFile runner without a shell and exposes its pure helpers', () => {
  assert.equal(typeof execFileDeliveryRunner, 'function');
  const delivery = new GitHubDelivery();
  assert.equal(typeof delivery.deliver, 'function');
  assert.equal(typeof delivery.refresh, 'function');
  assert.equal(typeof delivery.createIssue, 'function');
  assert.equal(delivery.timeoutMs > 0, true);
  assert.equal(delivery.maxOutputBytes > 0, true);
});
