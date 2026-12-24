import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { MiNASpeaker } from '../lib/speaker/mina.mjs';
import { speakerFailure } from '../index.mjs';

test('volume reads zero and 100 from string or object status without requiring playback details', async () => {
  for (const volume of [0, 35, 100]) {
    for (const info of [{ volume }, JSON.stringify({ volume })]) {
      const speaker = new MiNASpeaker({ call: async (scope, method) => {
        assert.equal(scope, 'mediaplayer'); assert.equal(method, 'player_get_play_status');
        return { code: 0, info };
      } });
      assert.deepEqual(await speaker.getVolume(), { volume });
    }
  }
});

test('volume reads reject absent, malformed, rejected and out-of-range state', async () => {
  for (const result of [{ code: 0 }, { code: 0, info: '{' }, { code: 1, info: { volume: 40 } },
    ...[null, '40', -1, 101, 1.5].map(volume => ({ code: 0, info: { volume } }))]) {
    const speaker = new MiNASpeaker({ call: async () => result });
    await assert.rejects(speaker.getVolume(), error => {
      assert.equal(speakerFailure(error).code, 'SPEAKER_VOLUME_UNREADABLE'); return true;
    });
  }
});

test('setting volume sends exactly one command and does not change playback ownership or stream', async () => {
  for (const volume of [0, 45, 100]) {
    const calls = [];
    const speaker = new MiNASpeaker({ call: async (...args) => {
      calls.push(args); return { code: 0, info: { volume } };
    } });
    const stream = {}; speaker.server = stream; speaker.ownsPlayback = true; speaker.canResume = true;
    assert.deepEqual(await speaker.setVolume(volume), { accepted: true, requestedVolume: volume, volume, volumeVerified: true });
    assert.deepEqual(calls, [['mediaplayer', 'player_set_volume', { volume }], ['mediaplayer', 'player_get_play_status']]);
    assert.equal(speaker.server, stream); assert.equal(speaker.ownsPlayback, true); assert.equal(speaker.canResume, true);
  }
});

test('invalid volume never sends a device request and rejected writes never read back', async () => {
  let calls = 0;
  const speaker = new MiNASpeaker({ call: async () => { calls++; return { code: 1 }; } });
  for (const volume of [undefined, null, '', '50', -1, 101, 2.5, NaN, Infinity]) {
    await assert.rejects(speaker.setVolume(volume), { code: 'SPEAKER_VOLUME_INVALID' });
  }
  assert.equal(calls, 0);
  await assert.rejects(speaker.setVolume(50), /未接受/);
  assert.equal(calls, 1);
});

test('accepted volume write distinguishes matching, delayed and unavailable readback without retrying', async () => {
  for (const volume of [20, null]) {
    const calls = [];
    const speaker = new MiNASpeaker({ call: async (_, method) => {
      calls.push(method);
      if (method === 'player_set_volume') return { code: 0 };
      if (volume === null) throw Error('synthetic transport failure');
      return { code: 0, info: { volume } };
    } });
    assert.deepEqual(await speaker.setVolume(50), { accepted: true, requestedVolume: 50, volume, volumeVerified: false });
    assert.equal(calls.length, 2);
  }
});

test('volume panel reads, edits without sending, submits zero, and reports unconfirmed writes', async () => {
  const slots = [], calls = []; let cursor = 0, nodes, response = { ok: true, volume: 37 };
  const React = { useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = initial;
    return [slots[i], value => { slots[i] = typeof value === 'function' ? value(slots[i]) : value; }]; },
    useEffect() {}, useRef() { return { current: null }; } };
  const h = (type, props, ...children) => ({ type, props: props || {}, children: children.flat(Infinity) });
  const call = async (path, body) => { calls.push({ path, body }); if (response instanceof Error) throw response; return response; };
  const Panel = new Function('React', 'h', 'ui', 'call', await readFile(new URL('../panel.js', import.meta.url), 'utf8'))(
    React, h, new Proxy({}, { get: (_, key) => key }), call);
  const render = () => { cursor = 0; nodes = []; const walk = node => {
    if (!node || typeof node !== 'object') return; nodes.push(node); node.children?.forEach(walk);
  }; walk(Panel()); };
  const button = label => nodes.find(n => n.type === 'Btn' && n.children.includes(label));
  const input = label => nodes.find(n => n.props['aria-label'] === label);
  const shows = text => nodes.some(n => n.children.includes(text));
  render(); assert.equal(calls.length, 0); assert.equal(button('设置音量').props.disabled, true);
  await button('读取音量').props.onClick(); render();
  assert.equal(input('小爱音箱音量百分比').props.value, '37'); assert.ok(shows('最近读取：37%'));
  input('小爱音箱音量滑块').props.onChange({ target: { value: '0' } }); render();
  assert.equal(calls.length, 1); assert.equal(button('设置音量').props.disabled, false);
  response = { ok: true, accepted: true, volume: null, volumeVerified: false, message: '音量指令已发送，暂时无法确认。' };
  await button('设置音量').props.onClick(); render();
  assert.deepEqual(calls.at(-1), { path: '/speaker/volume/set', body: { volume: 0 } });
  assert.ok(shows(response.message)); assert.ok(shows('当前音量未读取'));
  for (const value of ['', '-1', '101', '3.5']) {
    input('小爱音箱音量百分比').props.onChange({ target: { value } }); render();
    assert.equal(button('设置音量').props.disabled, true);
  }
  response = { ok: false, message: '请检查连接。' };
  await button('读取音量').props.onClick(); render(); assert.ok(shows(response.message));
  response = Error('synthetic'); await button('读取音量').props.onClick(); render();
  assert.ok(shows('音量操作结果未确认，请读取音量后再试。'));
});
