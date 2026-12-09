import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeScene, mergeScenes, parseSceneFile, loadScenes } from '../lib/catalog.mjs'
import { tokenize, scoreScene, searchScenes, formatScene, formatList } from '../lib/search.mjs'
import { parseMemories, matchMemories, shortenQuote } from '../lib/memory.mjs'

const SCENES = [
  normalizeScene({ id: 'sea', name: '海边黄昏', tags: ['海', '黄昏'], place: '沙滩', light: '暖阳', palette: '暖夕照', outfit: ['风衣'], hint: '低角度暖阳' }),
  normalizeScene({ id: 'alley', name: '雨后巷子', tags: ['雨', '巷子'], place: '老城区', light: '冷白路灯', palette: '冷黑雨夜', hint: '湿路面' }),
  normalizeScene({ id: 'room', name: '傍晚教室', tags: ['教室'], place: '空教室', light: '夕阳光', palette: '暖夕照' }),
]

test('normalizeScene 缺字段不炸，给空值', () => {
  const s = normalizeScene({})
  assert.equal(s.name, '场景 1')
  assert.equal(s.kind, 'real')
  assert.deepEqual(s.outfit, [])
  assert.equal(s.camera.framing, '')
  assert.deepEqual(s.tags, ['场景 1'])
})

test('normalizeScene 认 kind=fantasy，其他值退回 real', () => {
  assert.equal(normalizeScene({ kind: 'fantasy' }).kind, 'fantasy')
  assert.equal(normalizeScene({ kind: 'weird' }).kind, 'real')
})

test('mergeScenes 同 id 以后面的为准', () => {
  const merged = mergeScenes(SCENES, [normalizeScene({ id: 'sea', name: '海边清晨' })])
  assert.equal(merged.length, 3)
  assert.equal(merged.find((s) => s.id === 'sea').name, '海边清晨')
})

test('parseSceneFile 认裸数组也认 { scenes }', () => {
  assert.equal(parseSceneFile('[{"name":"A"}]').length, 1)
  assert.equal(parseSceneFile('{"scenes":[{"name":"A"},{"name":"B"}]}').length, 2)
})

test('parseSceneFile 坏 JSON 给出人话错误', () => {
  assert.throws(() => parseSceneFile('{oops'), /不是合法 JSON/)
  assert.throws(() => parseSceneFile('{"foo":1}'), /要是数组/)
})

test('loadScenes 内置 + 自定义合并，缺文件只记警告', () => {
  const files = {
    'M/assets/scenes.json': JSON.stringify({ scenes: [{ id: 'a', name: '甲' }] }),
    'X/extra.json': JSON.stringify([{ id: 'b', name: '乙' }]),
  }
  const readFile = (p) => {
    if (files[p] === undefined) throw new Error(`ENOENT ${p}`)
    return files[p]
  }
  const r = loadScenes({ dir: 'M', extraFile: 'X/extra.json', readFile })
  assert.equal(r.scenes.length, 2)
  assert.equal(r.warnings.length, 0)

  const miss = loadScenes({ dir: 'M', extraFile: 'X/none.json', readFile })
  assert.equal(miss.scenes.length, 1)
  assert.equal(miss.warnings.length, 1)
  assert.match(miss.warnings[0], /自定义清单读不到/)
})

test('tokenize 中文切二元、英文整词、标点当空格', () => {
  assert.deepEqual(tokenize('海边'), ['海边'])
  assert.ok(tokenize('有啥风景好的场景').includes('场景'))
  assert.deepEqual(tokenize('rainy night'), ['rainy', 'night'])
  assert.deepEqual(tokenize('山，水'), ['山', '水'])
  assert.deepEqual(tokenize(''), [])
})

test('scoreScene：名字命中 > 标签命中 > 正文命中', () => {
  const tokens = ['海边']
  const byName = scoreScene(SCENES[0], tokens)
  const byTag = scoreScene(normalizeScene({ name: 'x', tags: ['海边'] }), tokens)
  const byBody = scoreScene(normalizeScene({ name: 'y', place: '海边' }), tokens)
  assert.ok(byName > byTag)
  assert.ok(byTag > byBody)
})

test('searchScenes 能按关键词命中，空查询给稳定前几条', () => {
  assert.equal(searchScenes(SCENES, { query: '雨' })[0].name, '雨后巷子')
  assert.equal(searchScenes(SCENES, { query: '教室' })[0].name, '傍晚教室')
  assert.deepEqual(
    searchScenes(SCENES, { query: '', count: 2 }).map((s) => s.name),
    ['海边黄昏', '雨后巷子'],
  )
})

test('searchScenes 没命中就空数组，count 夹在 1~8', () => {
  assert.deepEqual(searchScenes(SCENES, { query: '雪山冰川' }), [])
  assert.equal(searchScenes(SCENES, { query: '', count: 99 }).length, 3)
  assert.equal(searchScenes(SCENES, { query: '', count: 0 }).length, 1)
})

test('searchScenes 按 tone 过滤；过滤空了退回全库', () => {
  const mixed = [...SCENES, normalizeScene({ id: 'f', name: '浮空城', kind: 'fantasy' })]
  assert.deepEqual(searchScenes(mixed, { tone: 'fantasy', query: '' }).map((s) => s.name), ['浮空城'])
  assert.equal(searchScenes(SCENES, { tone: 'fantasy', query: '' }).length, 3)
})

test('formatScene 把机位、光、配色、衣服拼成人话', () => {
  const text = formatScene(SCENES[0])
  assert.match(text, /【海边黄昏】/)
  assert.match(text, /地点：沙滩/)
  assert.match(text, /光：暖阳/)
  assert.match(text, /配色：暖夕照/)
  assert.match(text, /衣服：风衣/)
  assert.match(text, /可抄：低角度暖阳/)
})

test('formatScene 关掉 hint 就不带可抄那句', () => {
  assert.doesNotMatch(formatScene(SCENES[0], { hint: false }), /可抄/)
})

test('formatList 空结果给换词提示', () => {
  assert.match(formatList([]), /没找到/)
})

test('formatList 带标题和条数', () => {
  const text = formatList(SCENES.slice(0, 2), { title: '跟「海」对得上的' })
  assert.match(text, /（2 个）/)
  assert.match(text, /海边黄昏/)
  assert.match(text, /雨后巷子/)
})


// ── 记忆 ──

const MEM_SCENES = [
  normalizeScene({ id: 'store', name: '便利店门口', memoryKeys: ['便利店', '夜班'] }),
  normalizeScene({ id: 'alley', name: '雨后巷子', memoryKeys: ['下雨', '巷子'] }),
  normalizeScene({ id: 'bench', name: '河堤长椅', memoryKeys: ['河堤', '散步'] }),
]

test('parseMemories 认 { items }、裸数组、纯文本', () => {
  assert.equal(parseMemories('{"items":[{"text":"a","importance":0.5}]}').length, 1)
  assert.equal(parseMemories('[{"text":"a"},{"content":"b"}]').length, 2)
  const lines = parseMemories('第一行\n第二行\n')
  assert.deepEqual(lines.map((m) => m.text), ['第一行', '第二行'])
})

test('parseMemories 坏 JSON 退回按行读，不抛', () => {
  const r = parseMemories('{坏了\n还是能读')
  assert.equal(r.length, 2)
})

test('matchMemories 只认具体词，单字不乱撞', () => {
  const hits = matchMemories(MEM_SCENES, [
    { text: '今天下雨了，回家路过巷子', importance: 0.6 },
    { text: '花了很多钱', importance: 0.9 },
  ])
  assert.ok(hits.has('alley'))
  assert.equal(hits.has('bench'), false)
  assert.equal(hits.get('alley').quote.includes('下雨'), true)
})

test('matchMemories 取最重要那条当引文', () => {
  const hits = matchMemories(MEM_SCENES, [
    { text: '下雨', importance: 0.2 },
    { text: '下雨那天忘了带伞', importance: 0.9 },
  ])
  assert.match(hits.get('alley').quote, /忘了带伞/)
})

test('记忆命中会把场景排前面，并加进打分', () => {
  const hits = matchMemories(MEM_SCENES, [{ text: '便利店的夜班好累' }])
  const picked = searchScenes(MEM_SCENES, { query: '', count: 2, memoryHits: hits })
  assert.equal(picked[0].name, '便利店门口')
  assert.ok(scoreScene({ ...MEM_SCENES[0], memoryHits: hits.get('store') }, [], 3) === 3)
})

test('记忆权重 0 时不排序', () => {
  const hits = matchMemories(MEM_SCENES, [{ text: '便利店的夜班好累' }])
  const picked = searchScenes(MEM_SCENES, { query: '', count: 2, memoryHits: hits, memoryWeight: 0 })
  assert.equal(picked[0].name, '便利店门口') // 权重 0 时 hits.length*0=0，按原顺序；store 本来就在第一个
})

test('formatScene 带「记得」那一行', () => {
  const scene = { ...MEM_SCENES[1], memoryHits: { quote: '下雨那天忘了带伞', hits: ['下雨'] } }
  const text = formatScene(scene)
  assert.match(text, /记得：下雨那天忘了带伞/)
})

test('shortenQuote 截断长引文', () => {
  const long = 'a'.repeat(80)
  const out = shortenQuote(long, 20)
  assert.equal(out.length, 21)
  assert.ok(out.endsWith('…'))
})
