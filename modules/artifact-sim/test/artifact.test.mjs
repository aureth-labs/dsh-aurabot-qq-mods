import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { Assets } from '../lib/assets.mjs'
import { Game, PRIVATE_GROUP, parseCommand } from '../lib/game.mjs'
import { Store } from '../lib/store.mjs'
import { SLOTS, draw, enhance, show, toItem } from '../lib/rules.mjs'

const BUNDLE = fileURLToPath(new URL('..', import.meta.url))
const NOW = 1700000000
const DAY = Math.floor((NOW + 8 * 3600) / 86400) + 719163

function withGame(fn) {
  const root = mkdtempSync(join(tmpdir(), 'artifact-sim-test-'))
  try {
    const store = new Store(join(root, 'players.json'))
    const game = new Game({ store, bundleDir: BUNDLE, dataDir: root })
    return fn({ game, store, root })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

function fixedItem(suit, slot, rarity, level, rates) {
  const base = rates.map(([key, value]) => [key, value])
  return {
    suit,
    slot,
    main: '攻击力%',
    rarity,
    initial: 4,
    base,
    hits: level > 0 ? [[0, 0], [1, 0], [2, 0], [3, 0]] : [],
  }
}

test('parseCommand 支持斜杠省略、别名和丢弃连写', () => {
  assert.equal(parseCommand('刷 魔女'), '刷 魔女')
  assert.equal(parseCommand('/强化 2'), '强化 2')
  assert.equal(parseCommand('重塑 2 14'), '重塑 2 14')
  assert.equal(parseCommand('丢弃15 17 23'), '丢弃 15 17 23')
  assert.equal(parseCommand('/丢弃15 17'), '丢弃 15 17')
  assert.equal(parseCommand('刷屏'), '')
  assert.equal(parseCommand('升级了电脑'), '')
  assert.equal(parseCommand('仓库1'), '')
  assert.equal(parseCommand('卡片做得很漂亮'), '')
})

test('数值显示、双爆分和别名解析与插件一致', () => {
  assert.equal(show('暴击率', 272), '2.7%')
  assert.equal(show('暴击率', 275), '2.8%')
  assert.equal(show('生命值', 20913), '209')
  const res = new Assets(BUNDLE)
  assert.equal(res.resolve('岩套'), '悠古的磐岩')
  assert.equal(res.resolve('魔女'), '炽烈的炎之魔女')
  assert.equal(res.image('炽烈的炎之魔女', 0)[0], '魔女的炎之花')
  assert.equal(res.image('祭火之人', 4)[0], '祭火礼冠')
  const item = toItem(
    '1',
    {
      suit: '炽烈的炎之魔女',
      slot: 0,
      main: '攻击力%',
      rarity: 5,
      initial: 4,
      base: [
        ['暴击率', 272],
        ['暴击伤害', 544],
        ['生命值', 20913],
        ['防御力', 1620],
      ],
      hits: [[0, 10], [0, 10], [1, 10]],
    },
    res,
  )
  assert.equal(item.level, 20)
  assert.equal(item.value, '46.6%')
  assert.deepEqual(
    item.rows,
    [
      ['暴击率', '2.9%', 2],
      ['暴击伤害', '5.5%', 1],
      ['生命值', '209', 0],
      ['防御力', '16', 0],
    ],
  )
  assert.equal(item.cv(), 2.9 * 2 + 5.5)
})

test('抽卡和强化保持原规则的概率形状', () => {
  const slots = [0, 0, 0, 0, 0]
  let fourHits = 0
  for (let i = 0; i < 4000; i++) {
    const a = draw('魔女')
    slots[a.slot] += 1
    const b = enhance(a, [], 0)
    assert.equal(b.hits.length, a.initial + a.rarity - 4)
    if (a.initial === 4) fourHits += 1
    const c = enhance(a, [0, 1], 2)
    assert.ok(c.hits.filter(([j]) => j === 0 || j === 1).length >= 2)
  }
  for (const count of slots) assert.ok(count > 650 && count < 950)
  assert.ok(fourHits > 650 && fourHits < 950)
})

test('仓库为空、刷取、升级、重复消息和别名口令', () => {
  withGame(({ game, store }) => {
    const run = (cmd, mid = '', group = '200', delta = 0) =>
      game.run('10001', group, '测试旅行者', cmd, mid, NOW + delta, false)

    assert.equal(run('仓库').kind, 'text')
    const drawn = run('刷 魔女', 'a')
    assert.equal(drawn.kind, 'card')
    assert.equal(drawn.item.level, 0)
    assert.equal(run('刷 魔女', 'a').kind, 'skip')
    assert.equal(run('羽毛 总量').text, '还有 10 根羽毛，每天 +10。')
    assert.equal(run('羽毛 1 13').kind, 'text')
    assert.equal(run('升级 1', 'b', '201').kind, 'card')
    assert.ok(store.get('10001').bag['1'].hits.length >= 4)
    assert.equal(run('强化 1').kind, 'text')
    assert.equal(run('羽毛 1 44').kind, 'text')
    assert.equal(run('羽毛 1 24').kind, 'card')
  })
})

test('四星 +16 满级和重塑确认', () => {
  withGame(({ game, store }) => {
    const run = (cmd, mid = '', group = '200', delta = 0) =>
      game.run('10001', group, '测试旅行者', cmd, mid, NOW + delta, false)
    assert.equal(run('刷 魔女 四星', 'f').kind, 'card')
    assert.equal(store.get('10001').bag['1'].rarity, 4)
    assert.equal(run('升级 1').item.level, 16)
    assert.match(run('升级 1').text, /四星圣遗物已达到16级/)
    assert.match(run('羽毛 1 14').text, /羽毛只可重塑满级五星/)

    store.set('10001', {
      next: 2,
      dust: 10,
      day: DAY,
      points: 0,
      stage: 0,
      bag: { 1: fixedItem('炽烈的炎之魔女', 0, 5, 20, [['暴击率', 272], ['暴击伤害', 544], ['生命值', 20913], ['防御力', 1620]]) },
      pending: {},
    })
    const reshaped = run('重塑 1 14')
    assert.equal(reshaped.kind, 'card')
    const code = /候选码 ([a-f0-9]{6}) ·/.exec(reshaped.note)[1]
    assert.match(reshaped.note, /双爆分/)
    const player = store.get('10001')
    assert.equal(player.pending['1'].group, '200')
    // 别的群不能确认
    assert.match(run('重塑 1 14', '', '201').text, /请回原群/)
    assert.ok(store.get('10001').pending['1'])
    assert.match(run(`重塑 采用 ${code}`, '', '201').text, /未找到本群待选结果/)
    assert.match(run(`重塑 保留 ${code}`).text, /保留原结果/)
    assert.equal(store.get('10001').pending['1'], undefined)
    assert.equal(store.get('10001').dust, 9)
  })
})

test('私聊虚拟群归属与每日羽毛', () => {
  withGame(({ game, store }) => {
    const run = (cmd, group = PRIVATE_GROUP, delta = 0) =>
      game.run('10001', group, '测试旅行者', cmd, `mid-${Math.random()}`, NOW + delta, false)
    const drawn = run('刷 魔女')
    assert.equal(drawn.place, '私聊')
    assert.equal(run('升级 1').item.level, 20)
    const reshaped = run('重塑 1 14')
    const code = /候选码 ([a-f0-9]{6}) ·/.exec(reshaped.note)[1]
    assert.equal(store.get('10001').pending['1'].group, '私聊')
    assert.match(run('重塑 1 14', '200').text, /请回私聊/)
    assert.match(run(`重塑 采用 ${code}`, '200').text, /未找到本群待选结果/)
    assert.match(run(`重塑 保留 ${code}`).text, /保留原结果/)
    // 第二天补 10 根
    const before = store.get('10001').dust
    run('羽毛 总量', PRIVATE_GROUP, 86400)
    assert.equal(store.get('10001').dust, before + 10)
  })
})

test('仓库按双爆分排名，关闭/缺失的物品不参与', () => {
  withGame(({ game, store }) => {
    const mk = (num, rate, dmg, level, rarity = 5) => [
      num,
      fixedItem('炽烈的炎之魔女', 0, rarity, level, [['暴击率', rate], ['暴击伤害', dmg], ['生命值', 20913], ['防御力', 1620]]),
    ]
    store.set('10001', {
      next: 5,
      dust: 10,
      day: DAY,
      points: 0,
      stage: 0,
      bag: Object.fromEntries([mk('1', 272, 544, 20), mk('2', 389, 777, 0), mk('3', 311, 622, 20)]),
      pending: {},
    })
    const result = game.run('10001', '200', '测试', '仓库', 'm1', NOW, false)
    assert.equal(result.kind, 'warehouse')
    assert.deepEqual(result.entries.map((x) => x.num), [2, 3, 1])
    assert.deepEqual(result.pages, [1])
    assert.equal(result.total, 3)
  })
})

test('批量丢弃：多选、上限、重复、缺失和待选保护', () => {
  withGame(({ game, store }) => {
    const bag = {}
    for (let i = 1; i <= 22; i++) {
      bag[String(i)] = fixedItem('炽烈的炎之魔女', 0, 5, 0, [['暴击率', 272], ['暴击伤害', 544], ['生命值', 20913], ['防御力', 1620]])
    }
    bag['3'] = fixedItem('炽烈的炎之魔女', 0, 5, 20, [['暴击率', 272], ['暴击伤害', 544], ['生命值', 20913], ['防御力', 1620]])
    store.set('10001', { next: 23, dust: 10, day: DAY, points: 0, stage: 0, bag, pending: {} })
    const run = (cmd) => game.run('10001', '200', '测试', cmd, `m-${Math.random()}`, NOW, false)

    assert.match(run('丢弃').text, /用法：\/丢弃/)
    assert.match(run('丢弃 1 1').text, /重复/)
    assert.match(run('丢弃 1 99').text, /找不到你的 99 号/)
    assert.equal(Object.keys(store.get('10001').bag).length, 22)
    assert.match(run('丢弃 ' + Array.from({ length: 21 }, (_, i) => i + 1).join(' ')).text, /最多丢弃 20/)
    assert.match(run('丢弃 1 2 3').text, /已丢弃 3 个：/)
    assert.deepEqual(Object.keys(store.get('10001').bag).includes('1'), false)
    // 带待选结果不能丢
    const pendingBag = { 1: bag['4'] }
    store.set('10001', {
      next: 5,
      dust: 10,
      day: DAY,
      points: 0,
      stage: 0,
      bag: pendingBag,
      pending: { 1: { group: '200', code: 'abcdef', expires: NOW + 100, new: bag['4'], title: 't' } },
    })
    assert.match(run('丢弃 1').text, /请先处理待选的重塑结果/)
    assert.ok(store.get('10001').bag['1'])
  })
})

test('可刷套装列表和帮助', () => {
  withGame(({ game }) => {
    const list = game.run('10001', '200', '测试', '圣遗物 套装', 'm1', NOW, false)
    assert.equal(list.kind, 'text')
    assert.match(list.text, /炽烈的炎之魔女\(5\/5\)/)
    assert.match(list.text, /祭火之人\(1\/1\)/)
    const help = game.run('10001', '200', '测试', '圣遗物', 'm2', NOW, false)
    assert.equal(help.kind, 'help')
    assert.equal(help.pages.length, 2)
  })
})
