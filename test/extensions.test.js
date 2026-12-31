import test from 'node:test';
import assert from 'node:assert/strict';
import { ExtensionRegistry, EXTENSION_KINDS } from '../src/extensions.js';
import { assertError } from './helpers.js';

const capabilities = {
  models: { kind: 'freeform', values: [] },
  efforts: { values: [] },
  supportsModel: true,
  supportsEffort: false,
  resume: false,
  permissionOptions: [],
};

test('ExtensionRegistry registers provider/notifier/artifactCollector and lists them without implementations', () => {
  const registry = new ExtensionRegistry();
  assert.deepEqual([...EXTENSION_KINDS], ['provider', 'notifier', 'artifactCollector']);
  const run = async () => ({ text: 'ok' });
  const notify = () => {};
  const collect = async () => [];

  const provider = registry.registerProvider({ id: 'acme-llm', label: 'Acme LLM', description: '本地测试扩展', capabilities, run });
  const notifier = registry.registerNotifier({ id: 'webhook-relay', label: 'Webhook', notify });
  const collector = registry.registerArtifactCollector({ id: 'coverage-report', collect });

  assert.equal(provider.kind, 'provider');
  assert.equal(provider.id, 'acme-llm');
  assert.equal(notifier.label, 'Webhook');
  assert.equal(collector.kind, 'artifactCollector');
  assert.equal(registry.has('provider', 'acme-llm'), true);
  assert.equal(registry.has('notifier', 'webhook-relay'), true);
  assert.equal(registry.has('artifactCollector', 'coverage-report'), true);
  assert.equal(registry.has('notifier', 'acme-llm'), false);

  const record = registry.get('provider', 'acme-llm');
  assert.equal(record.run, run);
  assert.equal(record.capabilities.kind, undefined);
  assert.equal(record.capabilities.supportsModel, true);
  assert.equal(Object.isFrozen(record), true);
  assert.equal(Object.isFrozen(record.capabilities), true);
  assert.equal(registry.get('provider', 'missing'), null);

  // list() returns plain summaries; mutating them does not affect the registry.
  const all = registry.list();
  assert.deepEqual(all.map((item) => `${item.kind}:${item.id}`), ['provider:acme-llm', 'notifier:webhook-relay', 'artifactCollector:coverage-report']);
  for (const item of all) {
    assert.deepEqual(Object.keys(item).sort(), ['description', 'id', 'kind', 'label']);
    assert.equal('run' in item || 'notify' in item || 'collect' in item, false);
  }
  all[0].id = 'mutated';
  assert.deepEqual(registry.list('provider').map((item) => item.id), ['acme-llm']);
  assert.deepEqual(registry.list('artifactCollector').map((item) => item.id), ['coverage-report']);
  assert.equal(registry.list('notifier').length, 1);

  // Alternative call style: (id, descriptor).
  registry.registerNotifier('audit-bridge', { notify: async () => {} });
  assert.equal(registry.get('notifier', 'audit-bridge').label, 'audit-bridge');
  // Kind aliases normalize to the canonical kinds.
  assert.equal(registry.get('collector', 'coverage-report').id, 'coverage-report');
  assert.equal(registry.unregister('artifact-collector', 'coverage-report'), true);
  assert.equal(registry.get('artifactCollector', 'coverage-report'), null);
  assert.equal(registry.list('artifactCollector').length, 0);
});

test('ExtensionRegistry unregister/get and re-registration semantics', () => {
  const registry = new ExtensionRegistry();
  const notify = () => {};
  registry.registerNotifier({ id: 'my-notifier', notify });
  assert.equal(registry.unregister('notifier', 'my-notifier'), true);
  assert.equal(registry.unregister('notifier', 'my-notifier'), false);
  assert.equal(registry.unregister('notifier', ''), false);
  assert.equal(registry.unregister('notifier', 42), false);
  assert.equal(registry.get('notifier', 'my-notifier'), null);
  assert.deepEqual(registry.list(), []);

  registry.registerNotifier({ id: 'my-notifier', notify });
  assert.equal(registry.get('notifier', 'my-notifier').notify, notify);
  // Re-registering without unregistering is rejected.
  assert.throws(() => registry.registerNotifier({ id: 'my-notifier', notify }), (thrown) => thrown.code === 'EXTENSION_EXISTS');
});

test('ExtensionRegistry rejects reserved, duplicate, illegal IDs and every form of code loading', () => {
  const registry = new ExtensionRegistry();
  registry.registerNotifier({ id: 'taken-id', notify: () => {} });

  // Duplicate
  assert.throws(() => registry.registerNotifier({ id: 'taken-id', notify: () => {} }), (error) => error.code === 'EXTENSION_EXISTS');
  // Reserved per kind
  for (const id of ['claude-code', 'codex', 'opencode', 'dsh', 'mock', 'auto']) {
    assert.throws(() => registry.registerProvider({ id, capabilities, run: () => {} }), (error) => error.code === 'EXTENSION_ID_RESERVED', `reserved provider id ${id}`);
  }
  for (const id of ['system', 'builtin', 'loopautogo', 'default']) {
    assert.throws(() => registry.registerNotifier({ id, notify: () => {} }), (error) => error.code === 'EXTENSION_ID_RESERVED', `reserved notifier id ${id}`);
    assert.throws(() => registry.registerArtifactCollector({ id, collect: () => [] }), (error) => error.code === 'EXTENSION_ID_RESERVED', `reserved collector id ${id}`);
  }
  // Illegal IDs
  for (const id of ['Bad ID', 'UPPER', '../evil', 'a', '', 'has space', 'x'.repeat(80), '9-leading-digit', 'a/b', 'dot.id']) {
    assert.throws(() => registry.registerNotifier({ id, notify: () => {} }), (error) => error.code === 'INVALID_EXTENSION_ID', `illegal id ${JSON.stringify(id)}`);
  }
  assert.throws(() => registry.registerNotifier({ notify: () => {} }), (error) => error.code === 'INVALID_EXTENSION_ID');

  // Unknown kinds
  assert.throws(() => registry.register('loader', { id: 'x-loader', run: () => {} }), (error) => error.code === 'INVALID_EXTENSION_KIND');
  assert.throws(() => registry.list('loader'), (error) => error.code === 'INVALID_EXTENSION_KIND');
  assert.throws(() => registry.get('loader', 'x'), (error) => error.code === 'INVALID_EXTENSION_KIND');

  // No non-object descriptors.
  for (const bad of [null, undefined, 'notifier-file.js', 'file:///evil.js', 42, () => {}, []]) {
    assert.throws(() => registry.registerNotifier(bad), (error) => error.code === 'INVALID_EXTENSION' || error.code === 'INVALID_EXTENSION_ID');
  }

  // No code loading via implementation strings or smuggled fields.
  const invalid = [
    ['notifier', { id: 'string-impl', notify: './evil-notifier.js' }],
    ['notifier', { id: 'url-impl', notify: 'file:///evil.js' }],
    ['notifier', { id: 'module-field', notify: () => {}, module: './evil.js' }],
    ['notifier', { id: 'source-field', notify: () => {}, source: 'process.exit(1)' }],
    ['notifier', { id: 'url-field', notify: () => {}, url: 'https://evil.example/plugin.js' }],
    ['notifier', { id: 'script-field', notify: () => {}, script: 'evil' }],
    ['artifactCollector', { id: 'string-collect', collect: 'require("./evil")' }],
    ['provider', { id: 'string-run', capabilities, run: 'node evil.js' }],
    ['provider', { id: 'provider-module', capabilities, run: () => {}, module: './evil.js' }],
    ['provider', { id: 'provider-load', capabilities, run: () => {}, load: 'evil' }],
    ['provider', { id: 'no-capabilities', run: () => {} }],
    ['provider', { id: 'bad-capabilities', capabilities: 'freeform', run: () => {} }],
  ];
  for (const [kind, descriptor] of invalid) {
    assert.throws(() => registry.register(kind, descriptor), (error) => error.code === 'INVALID_EXTENSION', `${kind}/${descriptor.id} must be rejected`);
  }
  assert.deepEqual(registry.list().map((item) => item.id), ['taken-id'], 'rejected extensions must not be stored');
});

test('ExtensionRegistry.notifyAll isolates synchronous throws and async rejections', async () => {
  const registry = new ExtensionRegistry();
  const seen = [];
  registry.registerNotifier({ id: 'good-one', notify: async (event) => { seen.push(['good-one', event.type]); return { delivered: true }; } });
  registry.registerNotifier({ id: 'sync-throw', notify: (event) => { seen.push(['sync-throw', event.type]); throw new Error('sync boom'); } });
  registry.registerNotifier({ id: 'async-reject', notify: async (event) => { seen.push(['async-reject', event.type]); throw Object.assign(new Error('async boom'), { code: 'WEBHOOK_DOWN' }); } });
  registry.registerNotifier({ id: 'string-throw', notify: async () => { throw 'plain string failure'; } });
  registry.registerNotifier({ id: 'good-two', notify: async () => {} });

  const event = { type: 'run.failed', runId: 'run-1' };
  const result = await registry.notifyAll(event);
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.map((item) => [item.id, item.ok]), [
    ['good-one', true], ['sync-throw', false], ['async-reject', false], ['string-throw', false], ['good-two', true],
  ]);
  assert.deepEqual(result.results[0].value, { delivered: true });
  assert.deepEqual(result.results[1].error, { message: 'sync boom' });
  assert.deepEqual(result.results[2].error, { message: 'async boom', code: 'WEBHOOK_DOWN' });
  assert.deepEqual(result.results[3].error, { message: 'plain string failure' });
  assert.deepEqual(seen.map((item) => item[0]), ['good-one', 'sync-throw', 'async-reject']);
  assert.ok(seen.every((item) => item[1] === 'run.failed'), 'every notifier receives the same event');

  // All-good invocation reports ok.
  const healthy = new ExtensionRegistry();
  healthy.registerNotifier({ id: 'only-one', notify: async () => {} });
  assert.deepEqual(await healthy.notifyAll({ type: 'run.completed' }), { ok: true, results: [{ kind: 'notifier', id: 'only-one', ok: true }] });
  // No notifiers: trivially ok and empty.
  assert.deepEqual(await new ExtensionRegistry().notifyAll({}), { ok: true, results: [] });
});

test('ExtensionRegistry.collectAll isolates failures and preserves each collector value', async () => {
  const registry = new ExtensionRegistry();
  const contexts = [];
  registry.registerArtifactCollector({ id: 'coverage-collector', collect: async (context) => { contexts.push(context); return [{ id: 'coverage', path: 'coverage/index.html' }]; } });
  registry.registerArtifactCollector({ id: 'broken-collector', collect: async () => { throw new Error('collector exploded'); } });
  registry.registerArtifactCollector({ id: 'sync-broken', collect: () => { throw new TypeError('sync explode'); } });
  registry.registerArtifactCollector({ id: 'empty-collector', collect: () => [] });

  const context = { runId: 'run-1', workspace: 'C:/work', artifactDir: 'C:/artifacts' };
  const result = await registry.collectAll(context);
  assert.equal(result.ok, false);
  assert.deepEqual(result.results.map((item) => [item.kind, item.id, item.ok]), [
    ['artifactCollector', 'coverage-collector', true],
    ['artifactCollector', 'broken-collector', false],
    ['artifactCollector', 'sync-broken', false],
    ['artifactCollector', 'empty-collector', true],
  ]);
  assert.deepEqual(result.results[0].value, [{ id: 'coverage', path: 'coverage/index.html' }]);
  assert.equal(result.results[1].error.message, 'collector exploded');
  assert.equal(result.results[2].error.message, 'sync explode');
  assert.deepEqual(result.results[3].value, []);
  assert.equal(contexts.length, 1);
  assert.equal(contexts[0], context, 'collectors receive the caller context unchanged');

  // Removing an extension stops it from being invoked.
  registry.unregister('artifactCollector', 'broken-collector');
  registry.unregister('artifactCollector', 'sync-broken');
  const after = await registry.collectAll(context);
  assert.equal(after.ok, true);
  assert.deepEqual(after.results.map((item) => item.id), ['coverage-collector', 'empty-collector']);
});
