import test from 'node:test';
import assert from 'node:assert/strict';
import { SongBatch } from '../lib/songs/batch.mjs';
import { FamilySongError } from '../lib/songs/library.mjs';

const entry = (key, fields = {}) => ({ id: key.toString(16).padStart(64, '0'), sourceId: String(key),
  title: '隔离歌曲' + key, mode: 'cover', available: true, pitch: 0, ...fields });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(setImmediate);

function fixture(entries, overrides = {}) {
  const requests = [];
  const service = { select: overrides.select || (async () => {}), library: {
    status: () => ({ entries }),
    request: async (sourceId, options) => {
      requests.push({ sourceId, ...options });
      return overrides.request?.(sourceId, options) || { id: sourceId, state: 'queued' };
    },
    wait: overrides.wait || (async () => ({})),
  } };
  return { batch: new SongBatch(service), requests };
}

test('a batch freezes selected versions, runs sequentially, and rejects duplicate starts', async () => {
  const entries = [entry(1, { pitch: 2 }), entry(2, { pitch: -3 })], first = deferred();
  const { batch, requests } = fixture(entries, { wait: id => id === '1' ? first.promise : Promise.resolve() });
  await batch.start({ ids: entries.map(e => e.id), mode: 'cover', voice: 'synthetic-voice' });
  await settle();
  assert.equal(requests.length, 1);
  assert.throws(() => batch.start({ ids: [entries[1].id], mode: 'original' }), { code: 'FAMILY_BATCH_RUNNING' });
  entries[1].pitch = 8;
  const view = batch.status(); view.details.push('must not modify backend'); view.running = false;
  assert.equal(batch.status().running, true); assert.deepEqual(batch.status().details, []);
  first.resolve(); await batch.pending;
  assert.deepEqual(requests.map(r => [r.sourceId, r.pitch, r.voice]), [['1', 2, 'synthetic-voice'], ['2', -3, 'synthetic-voice']]);
  assert.equal(batch.status().succeeded, 2); assert.equal(batch.status().running, false);
});

test('batch keeps cached, duplicate, missing and local-source skips without generating them again', async () => {
  const entries = [entry(1), entry(2, { sourceId: '1' }), entry(3, { available: false }),
    entry(4, { mode: 'local', sourceId: 'local:synthetic' }), entry(5, { sourceId: '' })];
  const { batch, requests } = fixture(entries, { request: () => ({ id: 'cached', reused: true, state: 'ready' }),
    wait: () => { throw Error('Cached songs must not wait'); } });
  await batch.start({ ids: [...entries.map(e => e.id), entry(6).id], mode: 'original' });
  await batch.pending;
  assert.equal(requests.length, 1); assert.equal(batch.status().skipped, 6); assert.equal(batch.status().failed, 0);
});

test('per-song failures are counted and the next song still runs', async () => {
  const entries = [entry(1), entry(2), entry(3)];
  const { batch, requests } = fixture(entries, {
    request: id => { if (id === '1') throw new FamilySongError('FAMILY_SOURCE_UNAVAILABLE', '隔离来源不可用'); },
    wait: async id => { if (id === '2') throw Error('synthetic-private-error'); },
  });
  await batch.start({ ids: entries.map(e => e.id), mode: 'cover', voice: 'synthetic-voice' }); await batch.pending;
  assert.equal(requests.length, 3); assert.equal(batch.status().failed, 2); assert.equal(batch.status().succeeded, 1);
  assert.doesNotMatch(JSON.stringify(batch.status()), /synthetic-private-error/);
});

test('stop or unload during source preparation cannot submit another song', async () => {
  for (const close of [false, true]) {
    const selected = deferred(), entries = [entry(1), entry(2)];
    const { batch, requests } = fixture(entries, { select: () => selected.promise });
    const started = await batch.start({ ids: entries.map(e => e.id), mode: 'original' });
    if (close) batch.close(); else batch.stop(started.id);
    selected.resolve(); await batch.pending;
    assert.deepEqual(requests, []); assert.equal(batch.status().running, false);
    if (close) assert.throws(() => batch.start({ ids: [entries[0].id], mode: 'original' }), { code: 'FAMILY_BATCH_CLOSED' });
  }
});

test('unload during generation lets the submitted song finish but never starts the next', async () => {
  const current = deferred(), entries = [entry(1), entry(2)];
  const { batch, requests } = fixture(entries, { wait: () => current.promise });
  await batch.start({ ids: entries.map(e => e.id), mode: 'original' }); await settle(); batch.close();
  current.resolve(); await batch.pending;
  assert.equal(requests.length, 1); assert.equal(batch.status().pendingCount, 2); assert.equal(batch.status().stopping, true);
});

test('invalid input and a stale stop do not alter the active batch', async () => {
  const current = deferred(), entries = [entry(1)];
  const { batch, requests } = fixture(entries, { wait: () => current.promise });
  for (const input of [undefined, {}, { ids: [], mode: 'original' }, { ids: ['bad'], mode: 'cover' },
    { ids: [entries[0].id], mode: 'invalid' }, { ids: [entries[0].id], mode: 'cover', voice: 42 }]) {
    assert.throws(() => batch.start(input), { code: 'FAMILY_BATCH_INVALID' });
  }
  assert.equal(requests.length, 0);
  await batch.start({ ids: [entries[0].id], mode: 'original' });
  assert.throws(() => batch.stop('stale-batch'), { code: 'FAMILY_BATCH_CHANGED' });
  assert.equal(batch.status().stopping, false);
  current.resolve(); await batch.pending;
});
