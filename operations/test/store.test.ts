import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Store} from '../src/store.js';
import {analyze} from '../src/analyze.js';

test('saved evidence persists across store instances and uses validated identifiers', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aiops-store-test-'));
  try {
    const store = new Store(directory);await store.initialize();
    const now = Date.now();
    const item = analyze('Checkout failures?', 15, now - 900000, now, {evidence: [], traces: [], logs: [], errorSeries: [], toolCalls: 6, gaps: []});
    const saved = await store.save(item);
    assert(saved.savedAt);
    assert.equal(item.savedAt, undefined);
    const reopened = new Store(directory);
    assert.deepEqual(await reopened.load(saved.id), saved);
    assert.equal((await reopened.list()).length, 1);
    assert.equal(await reopened.load('../password'), undefined);
    await assert.rejects(store.save({...item, id: '../password'}));
    assert.deepEqual(await store.save(item), saved, 'saving twice is idempotent');
  } finally {await rm(directory, {recursive: true, force: true});}
});
