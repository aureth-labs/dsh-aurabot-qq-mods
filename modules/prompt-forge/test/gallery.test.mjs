import { test } from 'node:test'
import assert from 'node:assert/strict'
import { formatPoses, loadCatalog, normalizeAngle, parseCatalog, searchPoses } from '../lib/gallery.mjs'

const CSV = [
  'id,体系,分类,姿势编号,姿势名称,角度,图片',
  'full_single_P041_front,全身单人・标准系,侧坐・女孩坐,P041,女孩坐・双手扶腿,正面,img/a.png',
  'full_single_P041_diag,全身单人・标准系,侧坐・女孩坐,P041,女孩坐・双手扶腿,斜侧,img/b.png',
  'full_single_P041_side,全身单人・标准系,侧坐・女孩坐,P041,女孩坐・双手扶腿,侧面,img/c.png',
  'full_sexy_P016_front,全身单人・性感系,侧坐,P016,侧坐・单手支撑・身体柔弯,正面,img/d.png',
  'upper80v2_P017_front,上半身单人,抱,上半身,017,抱紧自己・害羞姿势,正面,img/e.png',
].join('\n')

test('parseCatalog 跳表头、按列取字段', () => {
  const rows = parseCatalog(CSV)
  assert.equal(rows.length, 5)
  assert.equal(rows[0].名称, '女孩坐・双手扶腿')
  assert.equal(rows[0].角度, '正面')
  assert.equal(rows[0].图片, 'img/a.png')
})

test('parseCatalog 处理引号里的逗号', () => {
  const rows = parseCatalog('id,体系,分类,姿势编号,姿势名称,角度,图片\nx,"甲,乙",丙,n,名称,正面,p.png')
  assert.equal(rows[0].体系, '甲,乙')
})

test('normalizeAngle 认中英写法', () => {
  assert.equal(normalizeAngle('正'), '正面')
  assert.equal(normalizeAngle('front'), '正面')
  assert.equal(normalizeAngle('侧面'), '侧面')
  assert.equal(normalizeAngle('随机'), '随机')
  assert.equal(normalizeAngle(''), '')
})

test('searchPoses 按关键词收窄，同一姿势合并角度', () => {
  const list = searchPoses(parseCatalog(CSV), '侧坐')
  assert.equal(list.length, 2, '两个不同的侧坐姿势')
  const first = list.find((x) => x.name === '女孩坐・双手扶腿')
  assert.deepEqual(first.angles, ['正面', '斜侧', '侧面'])
})

test('searchPoses 多个词是「都要命中」', () => {
  const rows = parseCatalog(CSV)
  assert.equal(searchPoses(rows, '侧坐 双手').length, 1)
  assert.equal(searchPoses(rows, '侧坐 膝盖').length, 0)
})

test('searchPoses 能按角度筛', () => {
  const rows = parseCatalog(CSV)
  const only = searchPoses(rows, '女孩坐', { angle: '斜侧' })
  assert.equal(only.length, 1)
  assert.deepEqual(only[0].angles, ['斜侧'])
})

test('searchPoses 角度按正面优先排序', () => {
  const rows = parseCatalog(CSV)
  const list = searchPoses(rows, '女孩坐')
  assert.deepEqual(list[0].angles, ['正面', '斜侧', '侧面'])
})

test('searchPoses 空关键词给空', () => {
  assert.deepEqual(searchPoses(parseCatalog(CSV), ''), [])
  assert.deepEqual(searchPoses(parseCatalog(CSV), '   '), [])
})

test('searchPoses 限制条数', () => {
  const rows = parseCatalog(CSV)
  assert.equal(searchPoses(rows, '侧坐', { limit: 1 }).length, 1)
})

test('formatPoses 排成人能读的样子', () => {
  const text = formatPoses(searchPoses(parseCatalog(CSV), '女孩坐'), { keyword: '女孩坐' })
  assert.match(text, /女孩坐・双手扶腿/u)
  assert.match(text, /正面 \/ 斜侧 \/ 侧面/u)
})

test('formatPoses 没结果时给替代词', () => {
  const text = formatPoses([], { keyword: '飞翔' })
  assert.match(text, /没找到/u)
  assert.match(text, /坐/u)
})

test('loadCatalog 路径不对时报错而不是抛异常', () => {
  const r = loadCatalog('Z:\\nope\\catalog.csv')
  assert.deepEqual(r.rows, [])
  assert.match(r.error, /读不到/u)
})

test('loadCatalog 空路径也给空', () => {
  const r = loadCatalog('')
  assert.deepEqual(r.rows, [])
  assert.ok(r.error)
})
