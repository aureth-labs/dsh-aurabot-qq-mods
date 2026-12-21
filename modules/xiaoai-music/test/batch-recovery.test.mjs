import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { SongBatch } from '../lib/songs/batch.mjs';
import { FamilySongError } from '../lib/songs/library.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(setImmediate);
const entries = [1, 2, 3].map(n => ({ id: String(n).repeat(64), sourceId: String(n), title: '隔离曲' + n, pitch: n - 2, mode: 'cover', available: true }));
async function fixture(t, overrides = {}) {
  const root = await mkdtemp(join(tmpdir(), 'batch-recovery-'));
  t.after(async () => { assert.equal(dirname(resolve(root)), resolve(tmpdir())); await rm(root, { recursive: true, force: true }); });
  const file = join(root, 'batch.json'), calls = [], cached = new Set();
  const service = { select: overrides.select || (async () => {}), library: {
    status: () => ({ entries }),
    request: async (sourceId, options) => { calls.push({ sourceId, ...options });
      if (overrides.request) return overrides.request(sourceId, options);
      return { id: sourceId, reused: cached.has(sourceId), state: cached.has(sourceId) ? 'ready' : 'queued' }; },
    wait: async id => { await overrides.wait?.(id); cached.add(id); return {}; },
  } };
  const create = () => new SongBatch(service, { file });
  const batch = create(); await batch.open();
  return { root, file, batch, create, calls, cached };
}

test('reopen never auto-runs and resume retains selection while skipping completed and cached work', async t => {
  const second = deferred(), started = deferred();
  const h = await fixture(t, { wait: id => { if (id === '2') { started.resolve(); return second.promise; } } });
  await h.batch.start({ ids: entries.map(e => e.id), mode: 'cover', voice: 'frozen-voice' });
  await started.promise;
  await h.batch.close();
  const stoppedBytes = await readFile(h.file, 'utf8');
  second.resolve(); await h.batch.pending;
  assert.equal(await readFile(h.file, 'utf8'), stoppedBytes, 'Closed instance must not overwrite a replacement instance');
  const next = h.create(); await next.open();
  assert.equal(next.status().running, false); assert.equal(next.status().succeeded, 1); assert.equal(next.status().pendingCount, 2);
  assert.equal(h.calls.length, 2); await settle(); assert.equal(h.calls.length, 2);
  await next.resume(next.status().id); await next.pending;
  assert.deepEqual(h.calls.map(c => c.sourceId), ['1', '2', '2', '3']);
  assert.deepEqual(h.calls.slice(2).map(c => [c.voice, c.pitch]), [['frozen-voice', 0], ['frozen-voice', 1]]);
  assert.equal(next.status().succeeded, 2); assert.equal(next.status().skipped, 1); assert.equal(next.status().pendingCount, 0);
  await next.close();
});

test('individual and whole-failure retries preserve successes and survive reopening', async t => {
  const failed = new Set(['2', '3']);
  const h = await fixture(t, { wait: id => { if (failed.has(id)) throw new FamilySongError('FAMILY_SOURCE_UNAVAILABLE', '隔离失败'); } });
  await h.batch.start({ ids: entries.map(e => e.id), mode: 'original' }); await h.batch.pending;
  assert.equal(h.batch.status().failed, 2); await h.batch.close();
  const next = h.create(); await next.open(); const state = next.status();
  assert.throws(() => next.start({ ids: [entries[0].id], mode: 'original' }), { code: 'FAMILY_BATCH_UNFINISHED' });
  failed.delete('2'); await next.retryFailed(state.id, state.failedItems[0].itemId); await next.pending;
  assert.equal(next.status().failed, 1); assert.equal(next.status().succeeded, 2);
  failed.clear(); await next.retryFailed(state.id); await next.pending;
  assert.equal(next.status().succeeded, 3); assert.equal(next.status().failed, 0);
  assert.deepEqual(h.calls.map(c => c.sourceId), ['1', '2', '3', '2', '3']);
  await assert.rejects(next.dismiss('wrong-id'), { code: 'FAMILY_BATCH_CHANGED' });
  await next.close();
});

test('no generation starts before the plan is durable and a checkpoint failure stops later submissions', async t => {
  const h = await fixture(t); const persist = h.batch.persist.bind(h.batch);
  h.batch.persist = async () => { throw Error('synthetic private storage path'); };
  await assert.rejects(h.batch.start({ ids: entries.map(e => e.id), mode: 'original' }), { code: 'FAMILY_BATCH_STORAGE' });
  assert.deepEqual(h.calls, []); assert.doesNotMatch(JSON.stringify(h.batch.status()), /private/);
  let writes = 0;
  h.batch.persist = doc => { if (++writes === 3) throw Error('synthetic checkpoint failure'); return persist(doc); };
  await h.batch.start({ ids: entries.map(e => e.id), mode: 'original' }); await h.batch.pending;
  assert.deepEqual(h.calls.map(c => c.sourceId), ['1']);
  assert.match(h.batch.status().error, /保存失败/); await h.batch.close();
  const next = h.create(); await next.open(); await next.resume(next.status().id); await next.pending;
  assert.deepEqual(h.calls.map(c => c.sourceId), ['1', '1', '2', '3']);
  assert.equal(next.status().skipped, 1); assert.equal(next.status().succeeded, 2); await next.close();
});

test('corrupt task records remain intact and cannot be replaced by a new request', async t => {
  const h = await fixture(t); await writeFile(h.file, '{broken');
  const next = h.create(); await next.open();
  assert.equal(next.status().blocked, true);
  assert.throws(() => next.start({ ids: [entries[0].id], mode: 'original' }), { code: 'FAMILY_BATCH_INVALID_FILE' });
  assert.equal(await readFile(h.file, 'utf8'), '{broken'); assert.deepEqual(h.calls, []);
  await next.close();
});

test('unfinished work requires an explicit decision and dismissing it does not generate anything', async t => {
  const selected = deferred(), entered = deferred();
  const h = await fixture(t, { select: () => { entered.resolve(); return selected.promise; } });
  await h.batch.start({ ids: entries.map(e => e.id), mode: 'original' }); await entered.promise;
  h.batch.stop(h.batch.status().id); selected.resolve(); await h.batch.pending;
  assert.throws(() => h.batch.resume(undefined), { code: 'FAMILY_BATCH_CHANGED' });
  const id = h.batch.status().id; await h.batch.dismiss(id);
  assert.equal(h.batch.status().cancelled, 3); assert.equal(h.batch.status().canResume, false); assert.deepEqual(h.calls, []);
  const next = h.create(); await next.open(); assert.equal(next.status().needsDecision, false);
  await next.close(); await h.batch.close();
});

test('a fresh Node process loads a stopped plan and runs it only after explicit resume', async t => {
  const selected = deferred(), entered = deferred();
  const h = await fixture(t, { select: () => { entered.resolve(); return selected.promise; } });
  await h.batch.start({ ids: entries.map(e => e.id), mode: 'cover', voice: 'persisted-voice' }); await entered.promise; await h.batch.close();
  const script = `const {SongBatch}=await import(process.argv[1]);const calls=[];
    const b=new SongBatch({select:async()=>{},library:{status:()=>({entries:[]}),request:async(id,o)=>{calls.push({id,...o});return{id,state:'queued'};},wait:async()=>({})}},{file:process.argv[2]});
    await b.open();const before={running:b.status().running,pending:b.status().pendingCount,calls:calls.length};
    await b.resume(b.status().id);await b.pending;await b.close();console.log(JSON.stringify({before,calls,succeeded:b.status().succeeded}));`;
  const result = await promisify(execFile)(process.execPath, ['--input-type=module', '-e', script, new URL('../lib/songs/batch.mjs', import.meta.url).href, h.file], { windowsHide: true });
  const report = JSON.parse(result.stdout);
  assert.deepEqual(report.before, { running: false, pending: 3, calls: 0 }); assert.equal(report.succeeded, 3);
  assert.ok(report.calls.every(call => call.voice === 'persisted-voice'));
  const saved = await readFile(h.file, 'utf8'); selected.resolve(); await h.batch.pending;
  assert.equal(await readFile(h.file, 'utf8'), saved);
});
