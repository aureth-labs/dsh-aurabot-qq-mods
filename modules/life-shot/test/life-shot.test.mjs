import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import lifeShotModule from '../index.mjs'
import { collectLifeSnapshot, describeGame } from '../lib/data.mjs'
import { buildPrompt, summarize } from '../lib/prompt.mjs'
import { imageExtension, saveShot } from '../lib/store.mjs'

// 1×1 PNG，只校验文件头，不解析像素。
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
const NOW = Date.now()

function fakeImagegen(overrides = {}) {
  const calls = []
  return {
    calls,
    enabled: () => true,
    generate: async (prompt) => {
      calls.push(prompt)
      return PNG
    },
    ...overrides,
  }
}

function virtualModules() {
  return {
    imagegen: fakeImagegen(),
    cabinworld: {
      status: async () => ({
        body: {
          connected: true,
          name: '大肥鱼',
          wallet: 45,
          bag: [{ name: '防晒霜', count: 1, kind: 'use' }],
          bagSlots: 12,
          hunger: '不饿',
          feeling: { satiety: 60, joy: 77, energy: 96 },
          doing: null,
          position: { place: '小屋旁的公园', zoneName: '秋千' },
          weather: { name: '阴天', temp: 10.2 },
          mood: { word: '满足' },
        },
      }),
    },
    'real-life': {
      snapshot: async () => ({
        hunger: 49,
        mealsToday: { ymd: '2026-12-19', usedCount: 1, lunch: '照烧鸡腿饭配味增汤' },
        cravings: ['寿司'],
      }),
    },
    minigame: {
      stats: async () => ({
        last: { id: '2048', score: 14692, won: true, maxTile: 1024, at: NOW },
      }),
    },
  }
}

function makeApi(modules = virtualModules(), settings = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'life-shot-test-'))
  const state = {
    settings: { enabled: true, includeDataOnImage: true, keepShots: 12, style: '', ...settings },
    commands: [],
    rules: [],
    sent: [],
    logs: [],
    toolFactory: null,
  }
  const api = {
    settings: () => state.settings,
    saveSettings: (patch) => Object.assign(state.settings, patch),
    use: (id) => modules[id] || null,
    defineTool: (def) => def,
    command: (def) => state.commands.push(def),
    tool: (factory) => { state.toolFactory = factory },
    rule: (fn) => state.rules.push(fn),
    sendImage: async (chatId, file) => state.sent.push({ chatId, file }),
    dataDir: (...parts) => join(dir, ...parts),
    log: {
      info: (...args) => state.logs.push(args.join(' ')),
      warn: (...args) => state.logs.push(args.join(' ')),
      error: (...args) => state.logs.push(args.join(' ')),
      debug: () => {},
    },
  }
  return { api, state, dir, modules, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

function useTool(state, where = { chat: { kind: 'private', chatId: 'private:10001' }, level: 'full' }) {
  const tools = state.toolFactory(where)
  return Array.isArray(tools) ? tools : tools ? [tools] : []
}

test('从公开来源读出余额、食物、游戏和场景', async (t) => {
  const h = makeApi()
  t.after(h.cleanup)

  const life = await collectLifeSnapshot(h.api, { focus: '  寿司\n也给我看看  ' })
  assert.equal(life.focus, '寿司 也给我看看')
  assert.equal(life.hasData, true)
  assert.equal(life.character, '大肥鱼')
  assert.equal(life.location, '小屋旁的公园 · 秋千')
  assert.equal(life.weather, '阴天 10.2°C')
  assert.equal(life.mood, '满足')
  assert.equal(life.balances[0].label, '零花钱')
  assert.equal(life.balances[0].value, '45 元')
  assert.equal(life.bag[0], '防晒霜')
  assert.equal(life.bagSlots, 12)
  assert.equal(life.foods[0].label, '今天午餐')
  assert.equal(life.foods[0].value, '照烧鸡腿饭配味增汤')
  assert.deepEqual(life.cravings, ['寿司'])
  assert.equal(life.game.title, '2048')
  assert.equal(life.game.score, 14692)
  assert.equal(life.game.won, true)
  assert.equal(life.game.maxTile, 1024)
  assert.ok(life.feelings.some((f) => f.label === '饱食' && f.value === '60/100'))
  assert.ok(life.feelings.some((f) => f.label === '饥饿' && f.value === '49/100'))

  const prompt = buildPrompt(life, { includeDataOnImage: true, style: '' })
  assert.match(prompt, /大肥鱼/)
  assert.match(prompt, /小屋旁的公园 · 秋千/)
  assert.match(prompt, /零花钱：45 元/)
  assert.match(prompt, /今天午餐：照烧鸡腿饭配味增汤/)
  assert.match(prompt, /最近玩的游戏：2048，14692 分，赢了，最大块 1024/)
  assert.match(prompt, /【游戏画面】.*4×4 的数字方块棋盘/)
  assert.match(prompt, /「寿司 也给我看看」/)
  assert.match(prompt, /便签、卡片或字幕/)

  const noText = buildPrompt(life, { includeDataOnImage: false, style: '' })
  assert.doesNotMatch(noText, /小卡片或字幕/)
  assert.match(noText, /只用场景和物品/)

  assert.match(summarize(life), /零花钱 45 元/)
  assert.match(summarize(life), /最近玩了2048/)
  assert.equal(describeGame({ title: '贪吃蛇', score: 150, won: false }), '贪吃蛇，150 分，没赢')
})

test('小屋和喂食也能作为可选来源，数据按优先级合并', async (t) => {
  const modules = {
    imagegen: fakeImagegen(),
    room: {
      state: async () => ({
        ok: true, coins: 420, coinName: '鱼币', mood: { label: '平静' },
        items: [{ name: '木桌' }, { name: '鲸鱼台灯' }],
      }),
    },
    feed: {
      state: async () => ({
        hunger: 55,
        log: [{ food: '苹果', at: 100 }, { food: '寿司', at: 200 }],
        cravings: [{ food: '奶茶' }],
      }),
    },
    minigame: {
      stats: async () => ({ last: { id: 'snake', score: 150, won: true, at: 300 } }),
    },
  }
  const h = makeApi(modules)
  t.after(h.cleanup)

  const life = await collectLifeSnapshot(h.api)
  assert.equal(life.balances[0].label, '余额')
  assert.equal(life.balances[0].value, '420 鱼币')
  assert.equal(life.mood, '平静')
  assert.deepEqual(life.roomItems, ['木桌', '鲸鱼台灯'])
  assert.equal(life.foods[0].value, '寿司')
  assert.equal(life.foods[0].label, '最近吃的')
  assert.deepEqual(life.cravings, ['奶茶'])
  assert.equal(life.game.title, '贪吃蛇')
  assert.equal(life.hasData, true)
})

test('setup 只给主人私聊挂 life_shot，工具会直接发图并回执真实数据', async (t) => {
  const h = makeApi()
  t.after(h.cleanup)
  lifeShotModule.setup(h.api)

  assert.equal(h.state.commands.length, 1)
  assert.equal(h.state.commands[0].name, '生活画面')
  const tools = useTool(h.state)
  assert.equal(tools.length, 1)
  assert.equal(tools[0].name, 'life_shot')
  assert.ok(tools[0].properties.focus)

  const result = await tools[0].execute({ focus: '寿司' })
  assert.equal(result.ok, true)
  assert.match(result.message, /画好了，发出来了/)
  assert.match(result.message, /寿司/)
  assert.equal(h.state.sent.length, 1)
  assert.equal(h.state.sent[0].chatId, 'private:10001')
  assert.equal(h.state.sent[0].file, result.path)
  assert.ok(existsSync(result.path))
  assert.equal(readFileSync(result.path)[0], 0x89)
  assert.equal(h.modules.imagegen.calls.length, 1)
  assert.match(h.modules.imagegen.calls[0], /零花钱：45 元/)
  assert.match(h.modules.imagegen.calls[0], /「寿司」/)

  assert.deepEqual(useTool(h.state, { chat: { kind: 'group', chatId: 'group:1' }, level: 'social' }), [])
  assert.deepEqual(useTool(h.state, { chat: { kind: 'system', chatId: 'system:x' }, level: 'full' }), [])
  assert.deepEqual(useTool(h.state, { chat: { kind: 'private', chatId: 'private:1' }, level: 'chat' }), [])
})

test('命令会发图；开关、生图未启用、生图失败、没有数据时都如实拒绝', async (t) => {
  const h = makeApi()
  t.after(h.cleanup)
  lifeShotModule.setup(h.api)

  const command = h.state.commands[0]
  const commandText = await command.run('寿司', { chatId: 'private:10001' })
  assert.match(commandText, /画好了，发出来了/)
  assert.equal(h.state.sent.length, 1)

  h.state.settings.enabled = false
  const off = await command.run('', { chatId: 'private:10001' })
  assert.match(off, /生活画面功能现在关着/)
  assert.equal(h.state.sent.length, 1)

  h.state.settings.enabled = true
  h.modules.imagegen.enabled = () => false
  const notReady = await useTool(h.state)[0].execute({})
  assert.equal(notReady.ok, false)
  assert.match(notReady.message, /生图还没配置好/)
  assert.equal(h.state.sent.length, 1)

  h.modules.imagegen.enabled = () => true
  h.modules.imagegen.generate = async () => { throw new Error('接口超时') }
  const failed = await useTool(h.state)[0].execute({})
  assert.equal(failed.ok, false)
  assert.match(failed.message, /生图失败了：接口超时/)
  assert.equal(h.state.sent.length, 1)

  h.modules.imagegen.generate = async () => Buffer.alloc(0)
  const empty = await useTool(h.state)[0].execute({})
  assert.equal(empty.ok, false)
  assert.match(empty.message, /没有返回图片/)

  const noData = makeApi({ imagegen: fakeImagegen() })
  t.after(noData.cleanup)
  lifeShotModule.setup(noData.api)
  const none = await noData.state.commands[0].run('', { chatId: 'private:1' })
  assert.match(none, /没读到虚拟生活数据/)
  assert.equal(noData.state.sent.length, 0)
})

test('图片类型识别与旧图清理', async (t) => {
  const h = makeApi()
  t.after(h.cleanup)

  assert.equal(imageExtension(PNG), 'png')
  assert.equal(imageExtension(Buffer.from([0xff, 0xd8, 0xff, 0x00])), 'jpg')
  assert.equal(imageExtension(Buffer.from('RIFF0000WEBP', 'ascii')), 'webp')
  assert.equal(imageExtension(Buffer.from('GIF89a', 'ascii')), 'gif')
  assert.equal(imageExtension(Buffer.from('not an image')), 'png')

  const shots = join(h.dir, 'shots')
  mkdirSync(shots, { recursive: true })
  for (let i = 1; i <= 3; i++) {
    const name = `life-old-${i}.png`
    const file = join(shots, name)
    writeFileSync(file, PNG)
    const old = new Date(Date.now() - i * 60_000)
    utimesSync(file, old, old)
  }
  const saved = saveShot(h.api, PNG, 2)
  const left = readdirSync(shots).filter((name) => name.startsWith('life-'))
  assert.equal(left.length, 2)
  assert.ok(left.includes(basename(saved)))
  assert.ok(existsSync(saved))
})
