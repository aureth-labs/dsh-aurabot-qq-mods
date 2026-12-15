import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AZIMUTHS, ELEVATIONS, FRAMINGS, GAZES, findEntry, kindOf, listNames, parseAngle } from '../lib/angles.mjs'

test('四个维度各自认得口语说法', () => {
  assert.equal(kindOf('侧面'), 'azimuth')
  assert.equal(kindOf('背面'), 'azimuth')
  assert.equal(kindOf('俯拍'), 'elevation')
  assert.equal(kindOf('半身'), 'framing')
  assert.equal(kindOf('看镜头'), 'gaze')
})

test('侧面落到 90 度，四分之三落到 45 度，背面落到 180 度', () => {
  assert.equal(findEntry('侧面').entry.azimuth, 90)
  assert.equal(findEntry('四分之三').entry.azimuth, 45)
  assert.equal(findEntry('背面').entry.azimuth, 180)
  assert.equal(findEntry('正面').entry.azimuth, 0)
})

test('一句话能叠着解析出多个维度', () => {
  const p = parseAngle('侧面 半身')
  assert.equal(p.azimuth.id, 'profile')
  assert.equal(p.framing.id, 'bust')
  assert.equal(p.elevation, null)
  assert.deepEqual(p.unknown, [])
})

test('认不出的词留在 unknown 里，不偷偷塞进机位', () => {
  const p = parseAngle('侧面 半身 蹲着')
  assert.equal(p.unknown.includes('蹲着'), true)
  assert.equal(p.azimuth.id, 'profile')
})

test('英文和小写别名也认', () => {
  assert.equal(parseAngle('profile').azimuth.id, 'profile')
  assert.equal(parseAngle('low angle').elevation.id, 'low')
  assert.equal(parseAngle('full body').framing.id, 'full')
})

test('空输入不炸', () => {
  const p = parseAngle('')
  assert.equal(p.azimuth, null)
  assert.deepEqual(p.unknown, [])
})

test('每类都能列出名字，不出现 undefined', () => {
  for (const kind of ['azimuth', 'elevation', 'framing', 'gaze', 'all']) {
    const s = listNames(kind)
    assert.equal(typeof s, 'string')
    assert.equal(s.includes('undefined'), false)
    assert.ok(s.length > 0)
  }
})

test('词表本身没有重复 id，别名不撞车', () => {
  const seen = new Set()
  for (const list of [AZIMUTHS, ELEVATIONS, FRAMINGS, GAZES]) {
    for (const e of list) {
      assert.equal(seen.has(e.id), false, `id 重复：${e.id}`)
      seen.add(e.id)
    }
  }
  const words = new Map()
  for (const list of [AZIMUTHS, ELEVATIONS, FRAMINGS, GAZES]) {
    for (const e of list) {
      for (const w of [e.name, ...e.aliases]) {
        const key = w.toLowerCase()
        assert.equal(words.has(key), false, `「${w}」被 ${words.get(key)} 和 ${e.id} 同时用了`)
        words.set(key, e.id)
      }
    }
  }
})
