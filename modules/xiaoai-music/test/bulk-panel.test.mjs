import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { SongBatch } from '../lib/songs/batch.mjs';

const panelSource = await readFile(new URL('../panel.js', import.meta.url), 'utf8');
const entry = (id, title, sourceId, fields = {}) => ({
  id: id.repeat(64), title, sourceId, artists: '测试歌手', mode: 'cover', voice: '旧音色',
  duration: 120, pitch: 0, available: true, directoryIds: ['primary'], ...fields,
});
const first = entry('a', '童谣甲', '11', { pitch: 2 });
const second = entry('b', '童谣乙', '22', { pitch: -3 });
const other = entry('c', '另一首', '33', { artists: '另一位歌手', directoryIds: ['external'], readOnly: true });
const original = entry('d', first.title, first.sourceId, { mode: 'original', voice: '原曲' });
const initialLists = [
  { id: 'source', name: '妈妈流行歌曲', ids: [first.id, second.id, other.id] },
  { id: 'target', name: '目标歌单', ids: [first.id] },
];
const settle = () => new Promise(setImmediate);
function batchBackend(entries, options = {}) {
  const generated = [], waits = [];
  const batch = new SongBatch({ select: async () => {}, library: {
    status: () => ({ entries }),
    request: async (songId, settings) => {
      generated.push({ songId, ...settings });
      return options.request?.(generated.length) || { id: 'job-' + generated.length, state: 'queued' };
    },
    wait: () => new Promise(resolve => waits.push(resolve)),
  } });
  return { batch, generated, waits };
}

async function harness(override = {}) {
  const calls = [], timers = [], slots = [], effects = [], cleanups = [], notices = [];
  const storage = override.storage || { values: new Map(), getItem(key) { return this.values.get(key) ?? null; }, setItem(key, value) { this.values.set(key, value); } };
  const intervals = new Map(); let intervalId = 0;
  let entries = override.entries || [first, second, other, original];
  let playlists = structuredClone(override.playlists || initialLists);
  let jobs = [];
  let nodes, cursor;
  const status = () => ({ ok: true, playlists, playback: override.playback || { phase: 'idle' }, listener: override.listener, dailyPlaylist: override.dailyPlaylist, batchGeneration: override.batch?.status() || null,
    songs: { entries, jobs, directories: [{ id: 'primary', path: '主目录' }, { id: 'external', path: '外部目录' }] } });
  const React = {
    Fragment: 'Fragment',
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = initial;
      return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }];
    },
    useRef(initial) {
      const i = cursor++;
      return slots[i] ??= { current: initial };
    },
    useEffect(effect, deps) {
      const i = cursor++;
      const old = slots[i];
      if (old?.deps?.length === deps.length && deps.every((value, j) => Object.is(old.deps[j], value))) return;
      const record = { deps, cleanup: null }; slots[i] = record;
      effects.push(() => { old?.cleanup?.(); if (old) old.cleanup = null;
        record.cleanup = effect(); return () => { record.cleanup?.(); record.cleanup = null; }; });
    },
  };
  const call = async (path, body) => {
    calls.push({ path, body });
    if (override[path]) return override[path](body, status, value => { jobs = value; });
    if (path === '/status' || path === '/songs/check') return status();
    if (path === '/songs/batch/start') { await override.batch.start(body); return status(); }
    if (path === '/songs/batch/stop') { override.batch.stop(body.id); return status(); }
    if (path === '/songs/batch/resume') { await override.batch.resume(body.id); return status(); }
    if (path === '/songs/batch/retry') { await override.batch.retryFailed(body.id, body.itemId); return status(); }
    if (path === '/songs/batch/dismiss') { await override.batch.dismiss(body.id); return status(); }
    if (path === '/settings/options') return { ok: true, voices: { singing: { id: '长音色名称测试', label: '长音色名称测试', configured: true }, options: [
      { id: '长音色名称测试', label: '长音色名称测试' },
      { id: 'local:example-voice', label: '示例音色（本地整曲）' },
    ] } };
    if (path === '/reminders') return { ok: true, reminders: [] };
    if (path === '/songs/delete') {
      entries = entries.filter(song => song.id !== body.id);
      playlists = playlists.map(list => ({ ...list, ids: list.ids.filter(id => id !== body.id) }));
      return status();
    }
    if (path === '/songs/playlist/add' || path === '/songs/playlist/update') {
      const previous = playlists.find(list => list.id === body.id);
      const playlist = { ...previous, ids: path.endsWith('/add') ? [...new Set([...previous.ids, ...body.ids])] : body.ids };
      playlists = playlists.map(list => list.id === body.id ? playlist : list);
      override.onPlaylists?.(playlists);
      return { playlist, ...status() };
    }
    return { ok: false };
  };
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) });
  const ui = { Btn: 'Btn', Card: 'Card', Row: 'Row', Switch: 'Switch' };
  const Panel = new Function('React', 'h', 'ui', 'call', 'setTimeout', 'setInterval', 'clearInterval', 'localStorage', 'document', panelSource)(
    React, h, ui, call, run => { timers.push(run); }, run => { intervals.set(++intervalId, run); return intervalId; }, id => intervals.delete(id), storage, override.document || {});
  const render = () => {
    cursor = 0;
    nodes = [];
    const visit = node => { if (node?.children) { nodes.push(node); node.children.forEach(visit); } };
    visit(Panel({ toast: text => notices.push(text) }));
    effects.splice(0).forEach(effect => { const cleanup = effect(); if (cleanup) cleanups.push(cleanup); });
  };
  const find = predicate => {
    const node = nodes.find(predicate);
    assert.ok(node, 'Expected panel element');
    return node;
  };
  const label = value => find(node => node.props['aria-label'] === value);
  const button = text => find(node => (node.type === 'Btn' || node.type === 'button') && node.children.includes(text));
  const click = text => { const node = button(text); assert.ok(!node.props.disabled, text); const work = node.props.onClick(); render(); return work; };
  const change = (name, value) => { label(name).props.onChange({ target: { value } }); render(); render(); };
  const rowCheckbox = row => row.children.find(node => node?.type === 'label').children.find(node => node?.props?.type === 'checkbox');
  const selectOnly = row => { rowCheckbox(row).props.onChange({ target: { checked: true } }); render(); };
  const selectAll = (checked = true) => { label('全选当前结果').props.onChange({ target: { checked } }); render(); };
  const row = id => find(node => node.props['data-song-id'] === id);
  const open = name => {
    find(node => node.type === 'button' && node.children.some(child => child?.children?.includes(name))).props.onClick();
    render(); render();
  };
  render();
  await settle();
  render();
  const requests = path => calls.filter(call => call.path === path).map(call => call.body);
  const rowOrder = () => nodes.flatMap(node => node.props['data-song-id'] || []);
  return { render, label, button, click, change, selectOnly, selectAll, rowCheckbox, row, rowOrder, open, requests, timers, find, storage, notices,
    poll: async () => { render(); for (const run of [...intervals.values()]) await run(); await settle(); render(); },
    close: () => cleanups.splice(0).forEach(cleanup => cleanup()) };
}

test('refreshing the panel must not drop the remaining batch songs', async () => {
  const backend = batchBackend([first, second]);
  const h = await harness({ entries: [first, second], batch: backend.batch });
  h.open('妈妈流行歌曲'); h.change('搜索已保存歌曲', '童谣');
  await h.click('全部本地生成'); await settle();
  h.close();
  const fresh = await harness({ entries: [first, second], batch: backend.batch });
  assert.equal(fresh.button('全部本地生成').props.disabled, true);
  fresh.button('停止后续任务');
  assert.match(fresh.find(node => node.props.role === 'status' && node.children[0]?.startsWith('全部本地生成')).children[0], /0\/2/);
  backend.waits.shift()(); await settle();
  assert.equal(backend.generated.length, 2);
  await fresh.poll();
  assert.match(fresh.find(node => node.props.role === 'status' && node.children[0]?.startsWith('全部本地生成')).children[0], /1\/2/);
  backend.waits.shift()(); await backend.batch.pending; await fresh.poll();
  assert.match(fresh.find(node => node.props.role === 'status' && node.children[0]?.startsWith('全部本地生成')).children[0], /2\/2 · 成功 2/);
  assert.deepEqual(fresh.requests('/songs/batch/start'), []);
  assert.equal(backend.generated.length, 2);
  fresh.close();
});

test('bulk voice switching matches saved voice identity, and only changes the saved playlist draft', async () => {
  const good = entry('e', first.title, first.sourceId, { voiceId: 'local:example-voice', voiceLabel: '示例音色（本地整曲）' });
  const sameName = entry('f', second.title, second.sourceId, { voiceId: 'local:other', voiceLabel: good.voiceLabel });
  const h = await harness({ entries: [first, second, other, original, good, sameName] });
  h.open('妈妈流行歌曲');
  h.change('搜索已保存歌曲', '童谣');
  h.change('可选音色', good.voiceId);
  await h.click('全部版本切换音色');
  assert.deepEqual(h.rowOrder(), [good.id, second.id]);
  assert.deepEqual(h.requests('/songs/generate'), []);
  assert.deepEqual(h.requests('/songs/playlist/update'), []);
  await h.click('保存修改');
  assert.deepEqual(h.requests('/songs/playlist/update').at(-1).ids, [good.id, second.id, other.id]);
});

test('bulk switching collapses duplicate playback rows in all songs and the version menu uses three columns', async () => {
  const match = entry('e', first.title, first.sourceId, { voiceId: 'local:example-voice', voiceLabel: '示例音色（本地整曲）' });
  const h = await harness({ entries: [first, original, match, other] });
  await h.click('切换版本');
  const menu = h.find(node => node.props.role === 'group' && node.props['aria-label'] === '选择歌曲版本');
  assert.equal(menu.children[0].props.style.gridTemplateColumns, 'repeat(3, minmax(0, 1fr))');
  h.change('可选音色', match.voiceId);
  await h.click('全部版本切换音色');
  assert.deepEqual(h.rowOrder(), [match.id, other.id]);
  await h.click('小爱播放');
  assert.deepEqual(h.requests('/songs/play'), [{ id: match.id }]);
});

test('time, title and voice ordering are display-only and daily playlist has its own speaker action', async () => {
  const alpha = { ...first, title: 'Apple', voice: 'Z', createdAt: '2026-11-18T00:00:00Z' };
  const beta = { ...second, title: 'Banana', voice: 'A', createdAt: '2026-11-20T00:00:00Z' };
  const daily = { id: '__daily_random__', name: '每日随机歌单', ids: [beta.id, alpha.id] };
  const h = await harness({ entries: [beta, alpha, other], dailyPlaylist: daily });
  h.change('搜索已保存歌曲', '测试歌手');
  h.change('歌曲排序', 'title');
  assert.deepEqual(h.rowOrder(), [alpha.id, beta.id]);
  h.change('歌曲排序', 'time');
  assert.deepEqual(h.rowOrder(), [beta.id, alpha.id]);
  h.change('歌曲排序', 'voice');
  assert.deepEqual(h.rowOrder(), [beta.id, alpha.id]);
  h.open('每日随机歌单');
  assert.deepEqual(h.rowOrder(), daily.ids);
  await h.click('小爱播放今日歌单');
  assert.deepEqual(h.requests('/songs/playlist/play'), [{ id: daily.id, mode: 'sequential' }]);
  assert.deepEqual(h.requests('/songs/playlist/update'), []);
  assert.throws(() => h.button('删除'));
});

test('a legacy playback error identifier is replaced with direct guidance in the panel', async () => {
  const h = await harness({ '/songs/check': (_body, status) => ({
    ...status(), playback: { phase: 'failed', error: { message: 'FAMILY_PLAYBACK_FAILED' } },
  }) });
  const notice = h.find(node => node.props.role === 'alert' && node.children.includes('未能播放歌曲，请检查音箱是否在线以及电脑与音箱的网络连接。'));
  assert.doesNotMatch(notice.children.join(' '), /FAMILY_/);
});

test('the panel starts in all songs and search finds titles, artists, cover voices and version kinds within the current list', async () => {
  const h = await harness();
  h.label('全部歌曲内容');
  h.row(original.id);
  h.change('搜索已保存歌曲', '童谣甲');
  h.row(first.id);
  h.row(original.id);
  assert.throws(() => h.row(second.id));

  h.change('搜索已保存歌曲', '另一位歌手');
  h.row(other.id);
  assert.throws(() => h.row(first.id));

  h.change('搜索已保存歌曲', '测试歌手 翻唱 童谣甲 旧音色');
  h.row(first.id);
  assert.throws(() => h.row(original.id));
  assert.throws(() => h.row(second.id));

  h.change('搜索已保存歌曲', '童谣甲 原曲');
  h.row(original.id);
  assert.throws(() => h.row(first.id));
  h.open('妈妈流行歌曲');
  h.change('搜索已保存歌曲', '童谣甲 原曲');
  assert.throws(() => h.row(original.id));
});

test('batch cover includes all filtered rows and uses the version and voice chosen at click time', async () => {
  const backend = batchBackend([first, second, other, original], { request: index =>
    index === 2 ? { id: 'job-2', state: 'ready', reused: true } : null });
  const h = await harness({ batch: backend.batch });
  h.open('妈妈流行歌曲');
  h.change('搜索已保存歌曲', '童谣');
  h.selectOnly(h.row(first.id));
  h.row(first.id).children.find(child => child?.children?.some(btn => btn?.children?.includes('切换版本')))
    .children.find(child => child?.children?.includes('切换版本')).props.onClick();
  h.render(); h.click('原曲');
  h.change('可选音色', '长音色名称测试');
  await h.click('全部音色生成'); await settle();
  assert.deepEqual(h.requests('/songs/batch/start'), [{ ids: [original.id, second.id], mode: 'cover', voice: '长音色名称测试' }]);
  assert.deepEqual(backend.generated, [{ songId: '11', pitch: 0, mode: 'cover', voice: '长音色名称测试' }]);
  backend.waits.shift()(); await backend.batch.pending; await h.poll();
  assert.deepEqual(backend.generated.map(job => [job.songId, job.pitch]), [['11', 0], ['22', -3]]);
  assert.match(h.find(node => node.props.role === 'status' && node.children[0]?.startsWith('全部音色生成')).children[0],
    /2\/2 · 成功 1 · 失败 0 · 跳过 1/);
  h.close();
});

test('stop from a refreshed panel waits for the active original and sends no more songs', async () => {
  const backend = batchBackend([first, second]);
  const h = await harness({ entries: [first, second], batch: backend.batch });
  await h.click('全部本地生成'); await settle(); h.close();
  const fresh = await harness({ entries: [first, second], batch: backend.batch });
  await fresh.click('停止后续任务');
  assert.equal(backend.batch.status().running, true);
  assert.equal(backend.batch.status().stopping, true);
  backend.waits.shift()(); await backend.batch.pending; await fresh.poll();
  assert.deepEqual(backend.generated, [{ songId: '11', pitch: 0, mode: 'original', voice: '' }]);
  assert.match(fresh.find(node => node.props.role === 'status' && node.children[0]?.startsWith('全部本地生成')).children[0],
    /1\/2.*已停止后续任务/);
  fresh.close();
});

test('batch local cover submits the registered voice for the original key and skips transposed versions', async () => {
  const backend = batchBackend([first, second, original]);
  const h = await harness({ batch: backend.batch });
  h.open('妈妈流行歌曲'); h.change('搜索已保存歌曲', '童谣');
  h.row(first.id).children.find(child => child?.children?.some(btn => btn?.children?.includes('切换版本')))
    .children.find(child => child?.children?.includes('切换版本')).props.onClick();
  h.render(); h.click('原曲'); h.change('可选音色', 'local:example-voice');
  await h.click('全部音色生成'); await settle();
  backend.waits.shift()(); await backend.batch.pending; await h.poll();
  assert.deepEqual(backend.generated, [{ songId: '11', pitch: 0, mode: 'cover', voice: 'local:example-voice' }]);
  assert.match(h.find(node => node.props.role === 'status' && node.children[0]?.startsWith('全部音色生成')).children[0],
    /2\/2 · 成功 1 · 失败 0 · 跳过 1/);
  assert.ok(h.find(node => node.type === 'li' && node.children[0] === '童谣乙：本地整曲音色仅支持原调，请先切换到原调版本'));
  h.close();
});

test('each list remembers its sort selection across panel remounts', async () => {
  const h = await harness();
  h.change('歌曲排序', 'time');
  h.open('妈妈流行歌曲'); h.change('歌曲排序', 'voice');
  h.open('目标歌单'); h.change('歌曲排序', 'title');
  h.open('妈妈流行歌曲'); assert.equal(h.label('歌曲排序').props.value, 'voice');
  h.close();
  const fresh = await harness({ storage: h.storage });
  assert.equal(fresh.label('歌曲排序').props.value, 'time');
  fresh.open('妈妈流行歌曲'); assert.equal(fresh.label('歌曲排序').props.value, 'voice');
  fresh.open('目标歌单'); assert.equal(fresh.label('歌曲排序').props.value, 'title');
  fresh.change('歌曲排序', ''); fresh.close();
  const again = await harness({ storage: h.storage });
  again.open('目标歌单'); assert.equal(again.label('歌曲排序').props.value, ''); again.close();
});

test('dragging a playlist row saves its order automatically and a fresh panel restores it', async () => {
  let savedLists;
  const target = { getAttribute: () => second.id };
  const h = await harness({ onPlaylists: value => { savedLists = value; }, document: {
    elementFromPoint: () => ({ closest: selector => selector === '[data-song-id]' ? target : null }),
  } });
  h.open('妈妈流行歌曲');
  h.find(node => node.props.className === 'ab-grid xiaoai-panel').props.ref.current = { contains: () => true };
  const handle = h.label('拖动排序：' + first.title);
  const event = { button: 0, pointerId: 1, clientX: 0, clientY: 0, preventDefault() {},
    currentTarget: { setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {} } };
  handle.props.onPointerDown(event);
  handle.props.onPointerMove({ ...event, clientY: 30 });
  handle.props.onPointerUp(event); await settle(); h.render();
  assert.deepEqual(h.requests('/songs/playlist/update'), [{ id: 'source', ids: [second.id, first.id, other.id],
    expectedIds: [first.id, second.id, other.id] }]);
  assert.equal(h.button('保存修改').props.disabled, true);
  assert.ok(h.notices.includes('歌单顺序已保存。')); h.close();
  const fresh = await harness({ playlists: savedLists }); fresh.open('妈妈流行歌曲');
  assert.deepEqual(fresh.rowOrder(), [second.id, first.id, other.id]); fresh.close();
});

test('a late status poll cannot undo an acknowledged automatic reorder', async () => {
  let defer = false, release, began;
  const pending = new Promise(resolve => { began = resolve; });
  const h = await harness({ listener: { enabled: true }, '/status': (_body, status) => {
    const snapshot = status();
    if (!defer) return snapshot;
    began(); return new Promise(resolve => { release = () => resolve(snapshot); });
  } });
  h.open('妈妈流行歌曲'); defer = true;
  const polling = h.poll(); await pending;
  h.label('拖动排序：' + first.title).props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  h.render(); await settle(); h.render();
  assert.equal(h.button('保存修改').props.disabled, true);
  release(); await polling;
  assert.deepEqual(h.rowOrder(), [second.id, first.id, other.id]);
  assert.equal(h.button('保存修改').props.disabled, true);
  h.close();
});

test('failed automatic ordering restores the visible order and never claims it was saved', async () => {
  const h = await harness({ '/songs/playlist/update': () => ({ ok: false, message: '隔离保存失败' }) });
  h.open('妈妈流行歌曲');
  h.label('拖动排序：' + first.title).props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  await settle(); h.render();
  assert.deepEqual(h.rowOrder(), [first.id, second.id, other.id]);
  assert.ok(h.notices.includes('隔离保存失败')); assert.ok(!h.notices.includes('歌单顺序已保存。')); h.close();
});

test('unavailable preference storage reports that sorting could not be remembered', async () => {
  const h = await harness({ storage: { getItem() { throw Error('denied'); }, setItem() { throw Error('denied'); } } });
  h.change('歌曲排序', 'title');
  assert.equal(h.label('歌曲排序').props.value, 'title');
  assert.ok(h.notices.some(text => text.includes('未能记住排序设置'))); h.close();
});

test('wake health panel separates recent cloud recovery from response delivery and allows model-free listening', async () => {
  const now = Date.now();
  let response = { kind: 'wake', stage: 'waiting-audio', startedAt: now - 1000, updatedAt: now - 500,
    recordAgeMs: 300, timings: { preparing: 10, sending: 20 } };
  const health = { lastSuccessAt: now, lastFailureAt: now - 60000, lastRecordAt: now - 10000,
    lastReadMs: 40, recentSuccesses: 20, recentFailures: 2, consecutiveFailures: 0 };
  const snapshot = status => ({ ...status, onboarding: { complete: true, storageReady: true, resourceRoot: '', features: { dialogue: false } },
    probe: { historyHealth: health, response, lastHistoryFailure: { serviceCode: 999 } } });
  const h = await harness({ listener: { enabled: true, active: true },
    '/status': (_body, status) => snapshot(status()), '/songs/check': (_body, status) => snapshot(status()),
    '/settings/options': () => ({ ok: true, voices: { options: [], dialogue: { configured: true }, singing: {} } }),
  });
  assert.equal(h.find(node => node.type === 'Card' && node.props.title === '小爱音箱').props.right.props.disabled, false);
  h.find(node => node.props['aria-label'] === '唤醒与应答状态');
  h.find(node => node.children.some(value => typeof value === 'string' && value.includes('读取成功 20 次，失败 2 次；连续失败 0 次')));
  h.find(node => node.children.some(value => typeof value === 'string' && value.includes('服务返回 999')));
  h.find(node => node.props.role === 'status' && node.children.some(value => typeof value === 'string' && value.includes('等待音箱取音频')));
  response = { ...response, stage: 'failed', failedStage: 'waiting-audio', totalMs: 1200 };
  await h.poll();
  h.find(node => node.props.role === 'status' && node.children.some(value => typeof value === 'string' && value.includes('处理失败（等待音箱取音频）')));
  assert.deepEqual(h.requests('/speaker/action'), []);
  assert.deepEqual(h.requests('/speaker/listener/start'), []);
  h.close();
});

test('a pending search does not lock pause, stop or volume and cannot restore stale playback', async () => {
  let finishSearch;
  const h = await harness({ playback: { phase: 'playing' },
    '/songs/search': (_body, status) => { const stale = status(); return new Promise(resolve => { finishSearch = () => resolve({ ...stale, candidates: [] }); }); },
    '/songs/pause': (_body, status) => ({ ...status(), playback: { phase: 'paused' } }),
    '/songs/stop': (_body, status) => ({ ...status(), playback: { phase: 'stopped' } }),
    '/speaker/volume/get': () => ({ ok: true, volume: 25 }),
  });
  h.change('搜索新歌曲', '隔离搜索'); const searching = h.click('搜索版本'); await settle(); h.render();
  assert.equal(h.button('暂停播放').props.disabled, false); assert.equal(h.button('停止播放').props.disabled, false);
  assert.equal(h.button('读取音量').props.disabled, false);
  await h.click('暂停播放'); h.render();
  await h.click('读取音量'); h.render();
  assert.equal(h.label('小爱音箱音量百分比').props.value, '25');
  assert.equal(h.button('搜索版本').props.disabled, true, 'Volume operation must not release the search lock');
  await h.click('停止播放'); h.render();
  finishSearch(); await searching; h.render();
  h.find(node => node.props.role === 'status' && node.children.some(text => typeof text === 'string' && text.startsWith('已停止')));
  assert.deepEqual(h.requests('/songs/pause'), [{}]); assert.deepEqual(h.requests('/songs/stop'), [{}]);
  assert.deepEqual(h.requests('/songs/play'), []); h.close();
});

test('a late automatic order save does not overwrite an independent stop response', async () => {
  let finishSave;
  const h = await harness({ playback: { phase: 'playing' },
    '/songs/playlist/update': (body, status) => { const stale = status(); return new Promise(resolve => {
      finishSave = () => { const playlist = { ...stale.playlists.find(list => list.id === body.id), ids: body.ids };
        resolve({ ...stale, playlist, playlists: stale.playlists.map(list => list.id === body.id ? playlist : list) }); };
    }); },
    '/songs/stop': (_body, status) => ({ ...status(), playback: { phase: 'stopped' } }),
  });
  h.open('妈妈流行歌曲'); h.label('拖动排序：' + first.title).props.onKeyDown({ key: 'ArrowDown', preventDefault() {} });
  h.render(); await h.click('停止播放'); h.render(); finishSave(); await settle(); h.render();
  h.find(node => node.props.role === 'status' && node.children.some(text => typeof text === 'string' && text.startsWith('已停止')));
  assert.equal(h.button('保存修改').props.disabled, true); h.close();
});

test('failed tasks can be retried individually and remaining work can resume from the panel', async () => {
  let fail = true;
  const backend = batchBackend([first, second], { request: () => { if (fail) throw Error('Synthetic failure'); } });
  await backend.batch.start({ ids: [first.id, second.id], mode: 'original' }); await backend.batch.pending;
  const h = await harness({ entries: [first, second], batch: backend.batch });
  assert.equal(h.button('全部本地生成').props.disabled, true);
  h.button('重试全部失败项'); fail = false;
  await h.click('仅重试《' + first.title + '》'); await settle(); backend.waits.shift()(); await backend.batch.pending; await h.poll();
  assert.equal(backend.batch.status().succeeded, 1); assert.equal(backend.batch.status().failed, 1);
  await h.click('重试全部失败项'); await settle(); backend.waits.shift()(); await backend.batch.pending; await h.poll();
  assert.equal(backend.batch.status().succeeded, 2); h.close();
  const next = batchBackend([first, second]);
  await next.batch.start({ ids: [first.id, second.id], mode: 'original' }); await settle(); next.batch.stop(next.batch.status().id);
  next.waits.shift()(); await next.batch.pending;
  const fresh = await harness({ entries: [first, second], batch: next.batch });
  fresh.button('继续剩余任务'); fresh.button('结束本批');
  await fresh.click('继续剩余任务'); await settle(); next.waits.shift()(); await next.batch.pending; await fresh.poll();
  assert.equal(next.batch.status().succeeded, 2); assert.equal(next.generated.length, 2); fresh.close();
});

test('single and batch selectors show the real default and report why a local voice is unavailable', async () => {
  const h = await harness({
    '/songs/local-voice/check': () => ({ ok: false, message: '渲染版本不匹配，请更新音色登记。' }),
  });
  for (const label of ['本次生成音色', '可选音色']) {
    assert.match(h.label(label).children.find(option => option.props.value === '').children[0], /默认翻唱音色 · 长音色名称测试/);
  }
  assert.deepEqual(h.requests('/songs/local-voice/check'), []);
  h.change('本次生成音色', 'local:example-voice');
  await settle();
  h.render();
  assert.deepEqual(h.requests('/songs/local-voice/check'), [{ voice: 'local:example-voice' }]);
  assert.equal(h.find(node => node.props.role === 'alert' && node.children[0]?.startsWith('暂不可生成')).children[0],
    '暂不可生成。渲染版本不匹配，请更新音色登记。');
  assert.deepEqual(h.requests('/songs/generate'), []);
});

test('selection follows list and search scope, and playlist removal saves references only', async () => {
  const h = await harness();
  h.open('妈妈流行歌曲');
  h.change('搜索已保存歌曲', '童谣');
  const all = () => h.label('全选当前结果');
  const checkbox = id => h.rowCheckbox(h.row(id));
  h.selectOnly(h.row(first.id));
  const control = {};
  all().props.ref(control);
  assert.equal(control.indeterminate, true);
  h.selectAll();
  assert.equal(all().props.checked, true);
  assert.equal(checkbox(second.id).props.checked, true);
  h.selectAll(false);
  assert.equal(all().props.checked, false);
  assert.equal(checkbox(first.id).props.checked, false);
  h.selectAll();
  assert.throws(() => h.row(other.id));
  h.change('加入目标歌单', 'target');
  await h.click('批量加入歌单');
  h.render();
  assert.deepEqual(h.requests('/songs/playlist/add'), [{ id: 'target', ids: [first.id, second.id] }]);
  h.selectAll();
  h.change('搜索已保存歌曲', '童谣乙');
  assert.equal(checkbox(second.id).props.checked, false);
  h.selectAll();
  h.click('批量移出');
  h.click('确认移出歌单');
  assert.deepEqual(h.requests('/songs/delete'), []);
  assert.deepEqual(h.requests('/songs/playlist/update'), []);
  await h.click('保存修改');
  h.render();
  assert.deepEqual(h.requests('/songs/playlist/update'), [{ id: 'source', name: '妈妈流行歌曲', ids: [first.id, other.id] }]);
  h.open('♫ 全部歌曲');
  assert.equal(checkbox(second.id).props.checked, false);
  h.selectOnly(h.row(second.id));
  h.selectOnly(h.row(other.id));
  h.click('批量删除');
  h.label('删除歌曲确认');
  await h.click('确认删除歌曲');
  assert.deepEqual(h.requests('/songs/delete'), [{ id: second.id, directoryId: '' }]);
});
