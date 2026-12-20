import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Catalog } from '../src/catalog/service.js';
import { Store } from '../src/db.js';
import { ByeDpi } from '../src/network/byedpi.js';
import { ApkBridge } from '../src/sources/apk-bridge.js';
import { parseRepository } from '../src/sources/extensions/repository.js';
import { Sources } from '../src/sources/service.js';

// No binary, network, installed sources or device state.
class LocalProxy extends ByeDpi {
  active = false;
  portNumber = 41231;
  constructor() { super('', '127.0.0.1', 41231, ''); }
  get available() { return true; }
  get running() { return this.active; }
  get proxy() { return this.portNumber ? 'socks5://127.0.0.1:' + this.portNumber : super.proxy; }
  async start() { this.active = true; }
  async stop() { this.active = false; }
}

const repository = 'https://example.invalid/index.json';
const manual = 'socks5://127.0.0.1:21234';
function fixture(t: TestContext) {
  const db = new Store('.', new DatabaseSync(':memory:'));
  const proxy = new LocalProxy();
  const calls: [string, string | undefined][] = [];
  const apk = new ApkBridge();
  apk.registry = async (_, __, address) => { calls.push(['apk', address]); return []; };
  const sources = new Sources(db, new Catalog(db),
    async ({ action, outboundProxy }) => {
      calls.push([action, outboundProxy]);
      return { result: action === 'list' ? { list: [], hasNextPage: false } : [], changes: {} };
    },
    async (_, __, address) => {
      calls.push(['download', address]);
      return { source: 'offline', sha256: 'a'.repeat(64) };
    },
    async (_, __, address) => {
      calls.push(['js', address]);
      return parseRepository([{ id: 'demo', name: 'Demo', version: '1', itemType: 1, sourceCodeLanguage: 1,
        baseUrl: 'https://example.invalid/', sourceCodeUrl: 'https://example.invalid/demo.js',
        iconUrl: 'https://example.invalid/icon.png' }]);
    }, apk, undefined, proxy);
  t.after(async () => { await sources.close(); db.close(); });
  return { sources, proxy, calls };
}

test('ByeDPI covers JS downloads, validation and search, and preserves explicit proxy choices', async t => {
  const { sources, proxy, calls } = fixture(t);
  await sources.configureNetwork(manual, 0, true);
  const [row] = await sources.refresh(repository);
  await sources.install(row.id);
  await sources.browse(row.id, 'local', 'search', 1, 'demo');
  assert.deepEqual(calls, ['js', 'download', 'filters', 'list'].map(stage => [stage, proxy.proxy]));

  await proxy.stop();
  assert.throws(() => sources.proxy(row.id), /byedpi-unavailable/);
  await assert.rejects(sources.install(row.id), /byedpi-unavailable/);
  assert.equal(sources.list()[0].iconUrl, row.iconUrl);
  proxy.portNumber++;
  await sources.startNetwork();
  assert.equal(sources.proxy(row.id), proxy.proxy);
  assert.equal(sources.list()[0].iconUrl, row.iconUrl);

  const custom = 'socks5://127.0.0.1:31234';
  await sources.preferences(row.id, { __moa_proxy: custom });
  await sources.install(row.id);
  assert.deepEqual(calls.slice(-2), [['download', custom], ['filters', custom]]);
  await sources.configureNetwork(manual, 1, false);
  assert.equal(proxy.running, false);
  assert.equal(sources.proxy(), manual);
  assert.equal(sources.proxy(row.id), custom);
});

test('connection test uses the saved mode, skips empty catalogs and supports an APK-only catalog', async t => {
  const { sources, proxy, calls } = fixture(t);
  await sources.configureNetwork('', 0, true);
  assert.equal((await sources.testNetwork('', true)).skipped, true);
  assert.deepEqual(calls, []);
  await sources.refresh(repository, 'aniyomi-apk');
  await assert.rejects(sources.testNetwork('', false), /byedpi-save-required/);
  assert.equal((await sources.testNetwork('', true)).ok, true);
  assert.deepEqual(calls, [['apk', proxy.proxy], ['apk', proxy.proxy]]);
});
