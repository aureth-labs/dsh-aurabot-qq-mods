import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { SpeakerProbe } from '../lib/speaker/probe.mjs';
import { MiNASpeaker, connectSpeaker } from '../lib/speaker/mina.mjs';
import { speakerAddress } from '../lib/speaker/windows.mjs';
import { FamilyPlayback } from '../lib/songs/playback.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(setImmediate);
function fixture(options = {}) {
  let now = 1000;
  const cursor = { state: { since: 0 }, begin: async value => { cursor.state.since = value; }, claim: async () => true, advance: async () => {} };
  const speaker = { conversations: async () => [], conversationsSince: async () => [], ...options.speaker };
  const probe = new SpeakerProbe({ speaker, cursor, now: () => now, sessionRouting: true,
    ask: async () => '隔离回答', ...options.probe });
  return { probe, speaker, addTime: ms => { now += ms; } };
}

test('the cloud connection survives adapter loss and only uses the selected adapter after an address change', async () => {
  const ipv4 = address => ({ family: 'IPv4', address, internal: false });
  const interfaces = { other: [ipv4('192.0.2.2')] };
  const device = await connectSpeaker({ userId: '1', passToken: 'fixture', deviceId: 'fixture',
    getLocalAddress: () => speakerAddress('Selected', interfaces) }, '', null, {
    session: { credentials: {} }, devices: [{ hardware: 'L05C', deviceID: 'fixture', presence: 'online' }],
  });
  const calls = [];
  device.call = async (...args) => { calls.push(args); throw Error('unexpected transport'); };
  device.history = async () => ({ records: [] });
  assert.deepEqual(await device.conversations(), []);
  assert.equal(device.audioReady(), false);
  await assert.rejects(device.playAudio(Buffer.alloc(0), '.wav', 'audio/wav', 1), { code: 'FAMILY_AUDIO_OFFLINE' });
  assert.equal(device.server, null); assert.deepEqual(calls, []);
  interfaces.Selected = [ipv4('169.254.1.1')]; assert.equal(device.audioReady(), false);
  interfaces.Selected = [ipv4('192.0.2.5')]; assert.equal(device.audioAddress(), '192.0.2.5');
  interfaces.Selected.push(ipv4('192.0.2.6')); assert.equal(device.audioReady(), false);
  interfaces.Selected.shift(); assert.equal(device.audioAddress(), '192.0.2.6');
  delete interfaces.Selected; assert.equal(device.audioReady(), false);
});

test('stale history does not report healthy listening and recovers on a new successful poll', async () => {
  const h = fixture(); await h.probe.arm({ persistent: true });
  assert.equal(h.probe.listening(), true);
  h.addTime(20001); assert.equal(h.probe.listening(), false);
  await h.probe.poll(); assert.equal(h.probe.listening(), true);
});

test('recent cloud health recovers independently from historical failures and stores no transcript', async () => {
  const h = fixture(); await h.probe.arm({ persistent: true });
  h.speaker.conversationsSince = async () => { h.addTime(20); throw Object.assign(Error('private upstream detail'), { code: 'HISTORY_SERVICE', serviceCode: 999 }); };
  await h.probe.poll();
  assert.equal(h.probe.status().historyHealth.consecutiveFailures, 1);
  assert.equal(h.probe.status().historyHealth.lastReadMs, 20);
  h.speaker.conversationsSince = async () => { h.addTime(30); return [{ time: 1020, query: 'private transcript', requestId: 'private id' }]; };
  await h.probe.poll();
  const state = h.probe.status();
  assert.equal(state.historyFailures, 1); assert.equal(state.lastError, '');
  assert.equal(state.historyHealth.consecutiveFailures, 0);
  assert.equal(state.historyHealth.recentSuccesses, 2); assert.equal(state.historyHealth.recentFailures, 1);
  assert.equal(state.historyHealth.lastSuccessAt, 1050); assert.equal(state.historyHealth.lastRecordAt, 1020);
  assert.doesNotMatch(JSON.stringify(state), /private/);
  h.addTime(300001);
  assert.equal(h.probe.status().historyHealth.recentFailures, 0);
  assert.equal(h.probe.status().historyFailures, 1);
  await h.probe.close({ keepPlayback: true });
});

test('answer diagnostics measure session, model, preparation and device delivery without storing content', async () => {
  const model = deferred(), audio = deferred(), delivery = deferred();
  const h = fixture({ probe: {
    ask: async (_text, options) => { h.addTime(20); options.onProgress('thinking'); await model.promise; return 'private answer'; },
    prepareAnswer: async () => { await audio.promise; return { file: 'private-path.wav', cleanup: async () => {} }; },
    playAnswer: async (_prepared, options) => {
      h.addTime(10); options.onProgress('sending'); h.addTime(20); options.onProgress('waiting-audio');
      await delivery.promise; options.onProgress('audio-read'); return { accepted: true };
    },
  } });
  await h.probe.arm({ persistent: true });
  const work = h.probe.act('ask-test', 'private question', 900);
  assert.equal(h.probe.status().response.stage, 'thinking');
  h.addTime(80); model.resolve(); await settle();
  assert.equal(h.probe.status().response.stage, 'preparing');
  h.addTime(30); audio.resolve(); await settle();
  assert.equal(h.probe.status().response.stage, 'waiting-audio');
  h.addTime(40); delivery.resolve(); await work;
  const response = h.probe.status().response;
  assert.equal(response.stage, 'delivered'); assert.equal(response.totalMs, 200); assert.equal(response.recordAgeMs, 100);
  assert.deepEqual(response.timings, { session: 20, thinking: 80, preparing: 30, queued: 0, connecting: 10, sending: 20, 'waiting-audio': 40, 'audio-read': 0 });
  assert.doesNotMatch(JSON.stringify(h.probe.status()), /private/);
  response.timings.session = 999;
  assert.equal(h.probe.status().response.timings.session, 20);
  await h.probe.close({ keepPlayback: true });
});

test('cached acknowledgement skips the model and a device failure is counted once at its actual stage', async () => {
  let asks = 0;
  const h = fixture({ probe: { ask: async () => { asks++; throw Error('Must not call a model for wake'); },
    prepareAnswer: async () => ({ cleanup: async () => {} }),
    playAnswer: async (_, options) => { options.onProgress('waiting-audio'); throw Object.assign(Error('private'), { code: 'FAMILY_AUDIO_TRANSFER_TIMEOUT' }); },
    answerFailure: () => '音箱未读取音频',
  } });
  await h.probe.arm({ persistent: true });
  await assert.rejects(h.probe.act('wake-ack', '我在'));
  const state = h.probe.status();
  assert.equal(asks, 0); assert.equal(state.failures, 1);
  assert.equal(state.response.kind, 'wake'); assert.equal(state.response.stage, 'failed');
  assert.equal(state.response.failedStage, 'waiting-audio'); assert.equal(state.response.code, 'FAMILY_AUDIO_TRANSFER_TIMEOUT');
  assert.equal(state.response.timings.session, undefined);
  assert.doesNotMatch(JSON.stringify(state), /private/);
  await h.probe.close({ keepPlayback: true });
});

test('superseded audio callbacks cannot overwrite diagnostics for the new request', async () => {
  const delivery = deferred(); let progress;
  const h = fixture({ probe: {
    ask: async () => ({ suppressSpeech: true }),
    prepareAnswer: async () => ({ cleanup: async () => {} }),
    playAnswer: async (_, options) => { progress = options.onProgress; await delivery.promise; return { cancelled: !options.isCurrent() }; },
  } });
  await h.probe.arm({ persistent: true });
  const old = h.probe.act('wake-ack', '我在'); await settle();
  await h.probe.act('ask-test', '隔离问题');
  progress('waiting-audio'); delivery.resolve(); await old;
  assert.equal(h.probe.status().response.kind, 'answer'); assert.equal(h.probe.status().response.stage, 'handled');
  await h.probe.close({ keepPlayback: true });
});

test('audio-only playback uses no library and reports actual loopback audio reads', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wake-delivery-isolated-'));
  t.after(async () => { assert.equal(dirname(resolve(root)), resolve(tmpdir())); await rm(root, { recursive: true, force: true }); });
  const file = join(root, 'reply.wav'); await writeFile(file, 'synthetic-only');
  const waiting = deferred(); const phases = []; let url;
  const speaker = new MiNASpeaker({ localAddress: '127.0.0.1', call: async (_scope, method, payload) => {
    if (method === 'player_play_music') url = JSON.parse(JSON.parse(payload).music).payload.audio_items[0].stream.url;
    return { code: 0, info: { status: 1, loop_type: 2 } };
  } });
  const player = new FamilyPlayback({ library: new Proxy({}, { get() { throw Error('Audio acknowledgement must not access the song library'); } }),
    getSpeaker: async () => speaker, schedule: () => null });
  t.after(() => player.close());
  await player.audio({ id: 'isolated-ack', absoluteFile: file, duration: 1 }, { onProgress: phase => {
    phases.push(phase); if (phase === 'waiting-audio') waiting.resolve();
  } });
  await waiting.promise;
  assert.deepEqual(phases, ['connecting', 'sending', 'waiting-audio']);
  assert.equal(new URL(url).hostname, '127.0.0.1');
  const response = await fetch(url); await response.arrayBuffer(); await player.task;
  assert.deepEqual(phases, ['connecting', 'sending', 'waiting-audio', 'audio-read']);
  assert.equal(player.status().phase, 'playing');
});
