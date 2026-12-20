import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { Catalog } from '../src/catalog/service.js';
import { Store } from '../src/db.js';
import { parseRepository } from '../src/sources/extensions/repository.js';
import { Sources } from '../src/sources/service.js';

test('a failed shared runtime read does not poison another source or a retry', async t => {
  const db = new Store('.', new DatabaseSync(':memory:'));
  const readFile = fs.readFile;
  let reads = 0;
  const mock = t.mock.method(fs, 'readFile', async (file: string, options: 'utf8') => {
    if (/[\\/]linkedom[\\/]worker\.js$/.test(String(file)) && ++reads === 1)
      throw Object.assign(new Error('test-only missing file'), { code: 'ENOENT' });
    return readFile(file, options);
  });
  syncBuiltinESMExports();
  t.after(() => { mock.mock.restore(); syncBuiltinESMExports(); });

  const root = 'https://example.invalid/';
  const good = 'class DefaultExtension extends MProvider { getFilterList(){ return [] } }';
  let script = good, version = '1';
  const sources = new Sources(db, new Catalog(db), undefined,
    async () => ({ source: script, sha256: '1'.repeat(64) }),
    async () => parseRepository(['A', 'B'].map(id => ({
      id, name: id, lang: 'ko', baseUrl: root, sourceCodeUrl: root + id + '.js',
      itemType: 1, sourceCodeLanguage: 1, version,
    }))));
  t.after(async () => { await sources.close(); db.close(); });
  const [first, second] = await sources.refresh(root + 'index.json');
  await assert.rejects(sources.install(first.id), { error: 'extension-runtime-unavailable' });
  assert.equal((await sources.install(second.id)).installed, true);
  assert.equal((await sources.install(first.id)).installedVersion, '1');
  assert.equal(reads, 2);

  version = '2';
  await sources.refresh(root + 'index.json');
  script = 'class DefaultExtension extends MProvider { getFilterList(){ throw Error("failed") } }';
  await assert.rejects(sources.install(first.id), { error: 'extension-validation-failed' });
  assert.equal(sources.row(first.id).code, good);
  assert.equal(JSON.parse(sources.row(first.id).installed_entry).version, '1');
  script = good;
  assert.equal((await sources.install(first.id)).installedVersion, '2');
});
