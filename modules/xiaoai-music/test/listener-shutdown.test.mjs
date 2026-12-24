import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { SpeakerProbe, matchSavedSongSources, WAKE_ACK_LEAD_IN_MS } from '../lib/speaker/probe.mjs';
import { recognitionRows } from '../lib/speaker/recognition.mjs';
import { DAILY_PLAYLIST_ID, makeDailyPlaylist } from '../lib/songs/playlists.mjs';
import { SongBatch } from '../lib/songs/batch.mjs';

const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const settle = () => new Promise(resolve => setImmediate(resolve));

// Run the real index and Probe with only its external services substituted.
// VM modules need a Node flag; the normal test command stays unchanged.
async function fixture() {
  const routes = new Map(), disposers = [], questions = [];
  const preferenceWait = deferred(), preferenceStarted = deferred();
  const cancelWait = deferred(), cancelStarted = deferred();
  const sessionWait = deferred(), sessionStarted = deferred();
  const connectionWait = deferred(), connectionStarted = deferred();
  const syncWait = deferred(), syncStarted = deferred();
  const reminderWait = deferred(), reminderStarted = deferred(), reminderStatusWait = deferred(), reminderStatusStarted = deferred();
  const hold = { preference: false, cancel: false, session: false, sync: false, reminder: false, reminderStatus: false };
  let connections = 0, arms = 0, sessions = 0, pauses = 0, songInits = 0, companionInits = 0, ackAcquires = 0, tick, ownPlayback = { phase: 'idle' };
  let reminderCallbacks, reminderCleanups = 0, loginPhase = 'idle';
  const reminderAudio = [];
  const acknowledgementTexts = [];
  let records = [];
  const speaker = { conversations: async () => {
      arms++;
      if (hold.armFailure) throw Object.assign(new Error('Synthetic expired session'), { code: 'HISTORY_SERVICE' });
      return [];
    }, conversationsSince: async () => {
      if (hold.history) throw new Error('Synthetic cloud error');
      return records;
    }, audioReady: () => !hold.offline,
    close: async () => {}, operate: async action => { if (action === 'pause') pauses++; }, releasePlayback() {},
    status: async () => { if (hold.reminderStatus) { reminderStatusStarted.resolve(); await reminderStatusWait.promise; } return { playback: 'paused' }; } };
  let sessionError = null;
  const service = { status: () => ({ session: { error: sessionError } }),
    ensureSession: async () => {
      sessions++;
      if (hold.sessionUnavailable) throw new Error('Synthetic model session unavailable');
      if (hold.session) { sessionStarted.resolve(); await sessionWait.promise; }
      sessionError = hold.damagedMapping ? { code: 'FAMILY_SESSION_STORAGE', message: 'synthetic damaged mapping' } : null;
      if (sessionError) throw Object.assign(new Error(sessionError.message), sessionError);
      return {};
    },
    cancel: () => { if (hold.cancel) { cancelStarted.resolve(); return cancelWait.promise; } }, close: async () => {},
    converse: async (text, options) => { await service.ensureSession();
      if (options?.isCurrent && !options.isCurrent()) return { suppressSpeech: true };
      questions.push(text); return { text: '隔离无声回复', suppressSpeech: true }; },
    prepare: async () => ({ file: 'synthetic-reminder.wav', duration: 1, cleanup: async () => { reminderCleanups++; } }) };
  class Cursor {
    constructor() { this.state = { since: 0, claimed: [] }; }
    async open() {} async begin(now) { this.state.since = now; } async claim() { return true; } async advance() {}
  }
  class Preference {
    constructor() { this.enabled = false; }
    async open() {}
    async setEnabled(value) {
      if (!value && hold.preference) { preferenceStarted.resolve(); await preferenceWait.promise; }
      this.enabled = value;
    }
  }
  class Login { close() {} status() { return { phase: loginPhase }; } async start() { loginPhase = 'waiting'; return this.status(); } }
  class Playback {
    constructor() { this.selected = null; }
    status() { return ownPlayback; }
    async close() {}
    async audio(entry, options) {
      if (!options.isCurrent()) return;
      if (options.beforeSubmit && !await options.beforeSubmit()) return;
      reminderAudio.push(entry.id); this.task = Promise.resolve(); ownPlayback = { phase: 'playing' };
    }
    async syncNativePlayback() { if (hold.sync) { syncStarted.resolve(); await syncWait.promise; } }
  }
  class Lists { async open() {} status() { return []; } }
  class Reminders { constructor(options) { reminderCallbacks = options; } async open() {} list() { return []; } async tick() {} async close() {} }
  const library = { status: () => ({ entries: [], jobs: [] }) };
  const root = join(tmpdir(), 'family-listener-shutdown-synthetic');
  const exports = {
    './lib/companion/onboarding.mjs': { setupOnboarding: (api, runtime) => runtime(api) },
    './lib/speaker/cursor.mjs': { VoiceCursor: Cursor },
    './lib/speaker/windows.mjs': { loadWindowsCredentials: async (_, options) => {
      if (hold.offline && !options?.cloudOnly) throw new Error('Synthetic adapter offline');
      return {};
    }, saveWindowsCredentials: async () => {} },
    './lib/speaker/mina.mjs': { connectSpeaker: async () => { connections++;
      if (hold.connection) { connectionStarted.resolve(); await connectionWait.promise; } return speaker; }, verifySpeakerLogin: async () => {}, historyFailure: () => ({}) },
    './lib/speaker/probe.mjs': { SpeakerProbe, matchSavedSongSources, WAKE_ACK_LEAD_IN_MS },
    './lib/speaker/recognition.mjs': { recognitionRows },
    './lib/speaker/model.mjs': { askProbeModel: async () => '', MODEL_TOKEN_BUDGET: 120, MODEL_TEST_QUESTION: '隔离' },
    './lib/speaker/login.mjs': { SpeakerLogin: Login },
    './lib/speaker/transport.mjs': { authObservation: () => ({}), completeServiceLogin: async () => {} },
    'node:fs/promises': { readFile, mkdir: async () => {} }, 'node:path': { join, dirname },
    './lib/songs/library.mjs': { FamilySongError: class extends Error {}, songFailure: () => ({}) },
    './lib/songs/playback.mjs': { FamilyPlayback: Playback },
    './lib/songs/batch.mjs': { SongBatch },
    './lib/songs/playlists.mjs': { DAILY_PLAYLIST_ID, SongPlaylists: Lists, makeDailyPlaylist },
    './lib/songs/runtime.mjs': { createFamilySongs: async () => { songInits++;
      if (hold.songsUnavailable) throw Error('Synthetic library unavailable'); return { library }; } },
    './lib/songs/storage.mjs': { resourcePaths: () => ({ cursorFile: join(root, 'cursor.json'), listenerFile: join(root, 'listener.json') }) },
    './lib/companion/speech.mjs': { createDialogueSpeech: () => ({}) },
    './lib/companion/wake-audio.mjs': { createWakeAudio: () => ({ close: async () => {}, acquire: async text => {
      ackAcquires++; acknowledgementTexts.push(text); return { file: 'synthetic-ack.wav', duration: 1, isCurrent: () => true, cleanup: async () => {} };
    } }) },
    './lib/companion/runtime.mjs': { companionFailure: () => ({}), createFamilyCompanion: async () => {
      companionInits++; if (hold.companionUnavailable) throw Error('Synthetic companion unavailable'); return service;
    } },
    './lib/speaker/wake-ai.mjs': { suggestWakeNames: async () => ({ ok: true }) },
    './lib/speaker/wake.mjs': { validateWakeConfig: value => value, wakeReadings: () => [],
      WakePreference: class { async open() {} get() { return { names: ['小伴'], greetingNames: [], acknowledgement: '隔离固定应答' }; } } },
    './lib/songs/local-audio.mjs': { createLocalAudioHandler: () => () => {} },
    './lib/songs/resource-check.mjs': { checkResourceCopy: async () => ({ ok: true }) },
    './lib/speaker/listener.mjs': { ListenerPreference: Preference },
    './lib/companion/actions.mjs': { createFamilyActions: () => async () => ({}) },
    './lib/companion/settings.mjs': { getVoiceOptions: () => ({ options: [] }) },
    './lib/companion/reminders.mjs': { FamilyReminders: Reminders },
    './lib/companion/reminder-dialogue.mjs': { createReminderDialogue: () => ({
      status: () => ({ busy: false }), close: async () => {},
      generate: async () => { if (hold.reminder) { reminderStarted.resolve(); await reminderWait.promise; } return '隔离提醒'; },
    }) },
    './lib/companion/aurabot-tools.mjs': { registerFamilyTools() {}, PLAYBACK_ACTIONS: ['catalog', 'status', 'play-song', 'play-playlist', 'shuffle-playlist', 'next', 'pause', 'resume', 'stop'], PLAYBACK_PROPERTIES: {}, REMINDER_PROPERTIES: {} },
  };
  const context = vm.createContext({ Promise, Date });
  const loaded = new Map();
  async function dependency(name) {
    if (loaded.has(name)) return loaded.get(name);
    const values = exports[name];
    assert.ok(values, 'Unexpected dependency in the isolated listener fixture');
    const module = new vm.SyntheticModule(Object.keys(values), function () {
      for (const [key, value] of Object.entries(values)) this.setExport(key, value);
    }, { context });
    loaded.set(name, module);
    await module.link(() => {}); await module.evaluate();
    return module;
  }
  const module = new vm.SourceTextModule(await readFile(new URL('../index.mjs', import.meta.url), 'utf8'),
    { context, importModuleDynamically: dependency });
  await module.link(dependency); await module.evaluate();
  await module.namespace.default.setup({ id: 'xiaoai-music', settings: () => ({ resourceRoot: root }),
    route: (path, handler) => routes.set(path, handler), every: (_, callback) => { tick = callback; }, on() {},
    onDispose: callback => disposers.push(callback), core: { http: { body: async request => request.body } } });
  const request = { method: 'POST', socket: { remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:3080', 'content-type': 'application/json' }, body: {} };
  return { hold, questions, preferenceWait, preferenceStarted, cancelWait, cancelStarted,
    sessionWait, sessionStarted, connectionWait, connectionStarted, syncWait, syncStarted, reminderWait, reminderStarted, reminderStatusWait, reminderStatusStarted,
    reminderAudio, acknowledgementTexts, reminderCleanups: () => reminderCleanups,
    loginPhase: value => { loginPhase = value; },
    deliverReminder: beforeSubmit => reminderCallbacks.deliver({ id: 'synthetic-reminder', text: 'Synthetic prompt' },
      { isCurrent: () => true, beforeSubmit }),
    canDeliverReminder: () => reminderCallbacks.canDeliver(),
    post: (path, body = {}) => routes.get(path)({ ...request, body }), tick: () => tick(), unload: () => disposers[0](),
    records: (query = '小伴，关闭期间的问题') => { records = [{ time: Date.now() + 1, requestId: 'synthetic-request', query }]; },
    ownPlayback: value => { ownPlayback = value; },
    counts: () => ({ connections, arms, sessions, pauses, songInits, companionInits, ackAcquires }), status: () => routes.get('/status')(),
  };
}

async function verifyShutdowns() {
  {
    const h = await fixture(); h.hold.armFailure = true;
    assert.equal((await h.post('/speaker/listener/start')).ok, false);
    assert.equal((await h.status()).listener.active, false);
    h.hold.armFailure = false;
    assert.equal((await h.post('/speaker/listener/start')).listener.active, true);
    assert.equal(h.counts().connections, 2, 'a failed first cloud read must get a fresh connection on retry');
    await h.unload();
  }
  {
    const h = await fixture(); h.hold.offline = true;
    const connected = await h.post('/speaker/listener/start');
    assert.equal(connected.listener?.active, true, 'cloud history must not depend on the audio adapter');
    assert.equal(connected.listener.audioReady, false);
    assert.equal((await h.post('/speaker/check')).ok, false, 'first setup cannot verify an offline audio adapter');
    h.records('小伴，播放测试歌曲'); await h.tick(); await settle();
    assert.deepEqual(h.questions, []); assert.equal(h.counts().pauses, 0);
    assert.match((await h.status()).probe.lastError, /网卡/);
    h.hold.offline = false;
    h.records('普通内容'); await h.tick();
    h.records('小伴，恢复后的新问题'); await h.tick(); await settle();
    assert.deepEqual(h.questions, ['恢复后的新问题']);
    assert.equal((await h.status()).listener.audioReady, true);
    assert.equal((await h.post('/speaker/check')).ok, true);
    h.hold.history = true;
    await h.tick(); await h.tick(); await h.tick();
    assert.equal((await h.status()).listener.active, false);
    await h.unload();
  }
  {
    const h = await fixture(); await h.post('/speaker/listener/start');
    const result = await h.post('/speaker/action', { action: 'wake-ack', text: '不得使用请求中的替代文字' });
    assert.equal(result.ok, true, 'Manual acknowledgement must use the saved reply');
    assert.deepEqual(h.acknowledgementTexts, ['隔离固定应答']);
    assert.deepEqual(h.reminderAudio, ['sister-dialogue']);
    assert.equal(h.counts().sessions, 0); assert.equal(h.counts().songInits, 0);
    await h.unload();
  }
  {
    const h = await fixture(); h.hold.sessionUnavailable = true; h.hold.songsUnavailable = true; h.hold.companionUnavailable = true;
    assert.equal((await h.post('/speaker/listener/start')).listener.active, true);
    h.records('小伴'); await h.tick(); await settle(); await settle();
    assert.equal(h.counts().sessions, 0, 'Bare wake must not initialize a model session');
    assert.equal(h.counts().companionInits, 0, 'Bare wake must not create the companion service');
    assert.equal(h.counts().songInits, 0, 'Bare wake must not initialize the song library');
    assert.equal(h.counts().ackAcquires, 1);
    assert.deepEqual(h.reminderAudio, ['sister-dialogue']);
    assert.equal((await h.status()).probe.lastAction, 'wake-ack');
    assert.equal((await h.post('/songs/check')).ok, false);
    h.records('小伴，隔离问题'); await h.tick(); await settle();
    assert.equal((await h.status()).probe.response.failedStage, 'session');
    h.records('小伴'); await h.tick(); await settle(); await settle();
    assert.equal(h.counts().ackAcquires, 2, 'A broken library must not disable cached acknowledgement');
    await h.unload();
  }
  {
    const h = await fixture();
    h.hold.damagedMapping = true;
    assert.equal((await h.post('/speaker/listener/start')).listener.active, true);
    assert.equal(h.counts().sessions, 0);
    h.records('小伴，能聊天吗'); await h.tick(); await settle();
    h.records('小伴，暂停播放'); await h.tick(); await settle();
    assert.equal(h.counts().pauses, 2);
    h.records('小伴，继续播放'); await h.tick(); await settle();
    assert.equal((await h.status()).probe.lastAction, 'resume');
    h.records('小伴，能聊天吗'); await h.tick(); await settle();
    assert.deepEqual(h.questions, []);
    assert.equal(h.counts().pauses, 3);
    assert.equal((await h.status()).listener.active, true);
    h.hold.damagedMapping = false;
    h.records('小伴，恢复后聊天'); await h.tick(); await settle();
    assert.deepEqual(h.questions, ['恢复后聊天']);
    await h.unload();
  }
  for (const phase of ['preparing', 'waiting', 'verifying']) {
    const h = await fixture();
    await h.post('/speaker/listener/start');
    await h.post('/speaker/login/start');
    h.loginPhase(phase);
    const before = h.counts();
    await h.tick(); await settle();
    assert.deepEqual(h.counts(), before, 'Login must not reconnect using old credentials during ' + phase);
    assert.equal(await h.canDeliverReminder(), false, 'Login must defer reminders during ' + phase);
    await h.unload();
  }
  for (const phase of ['preference', 'cancel']) {
    const h = await fixture();
    await h.post('/speaker/listener/start');
    await h.post('/companion/voice/check');
    h.hold[phase] = true;
    const closing = h.post('/speaker/end');
    await h[phase + 'Started'].promise;
    h.records(); await h.tick(); await settle();
    assert.equal(h.questions.length, 0, phase + ' wait must not accept a new request');
    assert.equal((await h.status()).listener.active, false);
    h[phase + 'Wait'].resolve();
    const stopped = await closing;
    assert.equal(stopped.listener.enabled, false);
    assert.equal(stopped.listener.active, false);
    await h.unload();
  }
  {
    const h = await fixture();
    await h.post('/speaker/listener/start'); await h.post('/songs/check');
    h.hold.sync = true;
    const oldTick = h.tick(); await h.syncStarted.promise;
    await h.unload();
    h.syncWait.resolve(); await oldTick;
    assert.equal(h.counts().connections, 1, 'A tick resumed after unload cannot reconnect');
    assert.equal((await h.status()).listener.active, false);
    assert.equal((await h.status()).connected, false);
  }
  {
    const h = await fixture(); h.hold.connection = true;
    const starting = h.post('/speaker/listener/start'); await h.connectionStarted.promise;
    const closing = h.post('/speaker/end');
    h.connectionWait.resolve(); await starting; await closing;
    assert.equal(h.counts().arms, 0, 'A late connection cannot rearm a closed entry');
    assert.equal((await h.status()).listener.active, false);
    await h.unload();
  }
  for (const hasPlaylist of [false, true]) {
    const h = await fixture();
    await h.post('/speaker/listener/start'); await h.post('/songs/check');
    if (hasPlaylist) h.ownPlayback({ phase: 'playing', selected: 'synthetic-song', playlist: { total: 2, index: 0 } });
    h.records(hasPlaylist ? '小伴，下一首' : '小伴，陪我聊两句');
    await h.tick(); await settle();
    assert.equal(h.questions.length, 1, 'A prefixed question reaches the same family session once');
    assert.equal(h.counts().pauses, hasPlaylist ? 0 : 1, 'Suppressing native speech must preserve an existing family playlist');
    await h.unload();
  }
  {
    const h = await fixture();
    let marked = 0;
    assert.equal((await h.deliverReminder(async () => { marked++; return true; })).accepted, true);
    assert.equal(marked, 1);
    assert.deepEqual(h.reminderAudio, ['family-reminder:synthetic-reminder']);
    assert.equal(h.reminderCleanups(), 1);
    await h.unload();
  }
  for (const phase of ['reminder', 'reminderStatus']) {
    const h = await fixture();
    h.hold[phase] = true;
    const delivery = h.deliverReminder();
    await h[phase + 'Started'].promise;
    await h.post('/speaker/end');
    h[phase + 'Wait'].resolve();
    await assert.rejects(delivery, phase + ' cannot revive a reminder after close');
    assert.deepEqual(h.reminderAudio, []);
    assert.equal(h.reminderCleanups(), phase === 'reminderStatus' ? 1 : 0);
    await h.unload();
  }
  {
    const h = await fixture();
    const preview = await h.post('/reminders/preview', { text: 'Synthetic preview' });
    assert.equal(preview.ok, true); assert.equal(preview.preview, '隔离提醒');
    assert.deepEqual(h.reminderAudio, []); assert.equal(h.reminderCleanups(), 0);
    await h.unload();
  }
  {
    const h = await fixture(); h.hold.reminderStatus = true;
    const readiness = h.canDeliverReminder(); await h.reminderStatusStarted.promise;
    h.hold.reminder = true;
    const preview = h.post('/reminders/preview', { text: 'Synthetic preview' }); await h.reminderStarted.promise;
    h.reminderStatusWait.resolve();
    assert.equal(await readiness, false, 'A preview cannot overlap a scheduled reminder admitted after a status wait');
    h.reminderWait.resolve(); assert.equal((await preview).ok, true);
    assert.deepEqual(h.reminderAudio, []); await h.unload();
  }
  return { cases: 19, noVoice: true, noAccounts: true };
}

if (process.env.FAMILY_LISTENER_SHUTDOWN_CHILD === '1') {
  const result = await verifyShutdowns();
  process.stdout.write(JSON.stringify(result));
} else {
  test('closing and unloading the actual listener cannot admit new requests or resume stale startup work', async () => {
    const result = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--no-warnings', '--experimental-vm-modules', fileURLToPath(import.meta.url)],
        { windowsHide: true, env: { ...process.env, FAMILY_LISTENER_SHUTDOWN_CHILD: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
      let output = '', errors = '';
      const timeout = setTimeout(() => { child.kill(); reject(new Error('Isolated listener shutdown check timed out')); }, 15000);
      child.stdout.on('data', data => { output += data; });
      child.stderr.on('data', data => { errors += data; });
      child.once('error', error => { clearTimeout(timeout); reject(error); });
      child.once('close', code => {
        clearTimeout(timeout);
        if (code !== 0) reject(new Error('Isolated listener shutdown check failed: ' + errors));
        else { try { resolve(JSON.parse(output)); } catch { reject(new Error('Invalid isolated shutdown result')); } }
      });
    });
    assert.deepEqual(result, { cases: 19, noVoice: true, noAccounts: true });
  });
}
