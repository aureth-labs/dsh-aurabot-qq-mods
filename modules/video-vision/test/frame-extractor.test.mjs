import test from 'node:test'
import assert from 'node:assert/strict'
import {
  frameBudget, effectiveImageMaxSide, uniformTimestamps, selectTimestamps,
  dHashFromGray, hammingDistance, signatureFromRgb, filterDuplicateFrames,
} from '../lib/frame-extractor.mjs'

test('默认时长档位：10s≤6、30s≤10、60s≤16、3min≤24、5min≤32', () => {
  assert.equal(frameBudget(1), 6)
  assert.equal(frameBudget(10), 6)
  assert.equal(frameBudget(10.01), 10)
  assert.equal(frameBudget(30), 10)
  assert.equal(frameBudget(30.01), 16)
  assert.equal(frameBudget(60), 16)
  assert.equal(frameBudget(60.01), 24)
  assert.equal(frameBudget(180), 24)
  assert.equal(frameBudget(180.01), 32)
  assert.equal(frameBudget(300), 32)
  assert.equal(frameBudget(301), 32, '超过 5 分钟仍使用 32 上限，是否允许更长由 maxDurationSec 控制')
  assert.throws(() => frameBudget(0), RangeError)
  assert.throws(() => frameBudget(Number.NaN), RangeError)
})

test('经济约 60%、高清约 150%，但永不超过用户的最大抽帧数量', () => {
  assert.equal(frameBudget(30, { quality: 'economic' }), 6)
  assert.equal(frameBudget(30, { quality: 'high' }), 15)
  assert.equal(frameBudget(300, { quality: 'high' }), 32)
  assert.equal(frameBudget(300, { maxFrames: 12 }), 12)
  assert.equal(frameBudget(30, { quality: 'economic', maxFrames: 1 }), 1)
  assert.equal(frameBudget(30, { quality: 'nonsense' }), 10)
})

test('经济模式把最长边压到 768，标准/高清使用配置值且不会放大原图', () => {
  assert.equal(effectiveImageMaxSide(1024, 'economic'), 768)
  assert.equal(effectiveImageMaxSide(512, 'economic'), 512)
  assert.equal(effectiveImageMaxSide(2048, 'standard'), 2048)
  assert.equal(effectiveImageMaxSide(1024, 'high'), 1024)
})

test('均匀采样保留开头和结尾，并在只有一个名额时取中点', () => {
  assert.deepEqual(uniformTimestamps(10, 4), [0, 3.3, 6.6, 9.9])
  assert.deepEqual(uniformTimestamps(10, 1), [5])
  const ts = uniformTimestamps(30, 10)
  assert.equal(ts[0], 0)
  assert.equal(ts.at(-1), 29.9)
  assert.equal(new Set(ts).size, 10)
  assert.ok(ts.every((value, index) => index === 0 || value > ts[index - 1]))
})

test('智能抽帧从场景变化里补位，同时仍保留起止与最小间距', () => {
  const ts = selectTimestamps(10, 6, { sceneTimes: [2, 5, 8, 2, 99, -1, Number.NaN], smartFrames: true, sceneEnabled: true })
  assert.equal(ts.length, 6)
  assert.deepEqual(ts, [...new Set(ts)].sort((a, b) => a - b))
  assert.equal(ts[0], 0)
  assert.ok(ts.at(-1) >= 9.8)
  assert.ok(ts.includes(2) && ts.includes(8), `场景时间应进入采样：${ts}`)
  for (let i = 1; i < ts.length; i++) assert.ok(ts[i] - ts[i - 1] >= 0.1)
})

test('转场候选和均匀内点相撞时优先保留真实转场，头尾不动', () => {
  const ts = selectTimestamps(6, 6, { sceneTimes: [4], smartFrames: true, sceneEnabled: true })
  assert.equal(ts.length, 6)
  assert.equal(ts[0], 0)
  assert.ok(ts.at(-1) > 5.8)
  assert.ok(ts.includes(4), `应保留 4 秒处的转场：${ts}`)
})

test('关闭智能抽帧或场景检测时只用均匀网格', () => {
  assert.deepEqual(selectTimestamps(10, 3, { sceneTimes: [1, 5], smartFrames: false, sceneEnabled: true }), uniformTimestamps(10, 3))
  assert.deepEqual(selectTimestamps(10, 3, { sceneTimes: [1, 5], smartFrames: true, sceneEnabled: false }), uniformTimestamps(10, 3))
  assert.deepEqual(selectTimestamps(10, 1, { sceneTimes: [1, 5], smartFrames: true, sceneEnabled: true }), [5])
})

test('感知哈希：差异位数、纯色不误判、颜色不同的转场不被当成重复', () => {
  assert.equal(dHashFromGray(Buffer.alloc(72)), '0000000000000000')
  const gradient = Buffer.from(Array.from({ length: 72 }, (_, i) => Math.floor(i / 9) * 20 + (i % 9) * 5))
  const hash = dHashFromGray(gradient)
  assert.match(hash, /^[0-9a-f]{16}$/)
  assert.equal(hammingDistance(hash, hash), 0)
  assert.equal(hammingDistance('0000000000000000', '0000000000000001'), 1)
  assert.equal(hammingDistance('bad', hash), Number.POSITIVE_INFINITY)

  const redRgb = Buffer.alloc(216)
  const greenRgb = Buffer.alloc(216)
  for (let i = 0; i < 72; i++) { redRgb[i * 3] = 254; greenRgb[i * 3 + 1] = 180 }
  const red = signatureFromRgb(redRgb)
  const green = signatureFromRgb(greenRgb)
  assert.equal(red.hash, green.hash, '纯色块的差异哈希都是 0')
  assert.notDeepEqual(red.mean, green.mean)

  const redFrames = [
    { timestampSec: 0, hash: red.hash, mean: red.mean },
    { timestampSec: 1, hash: red.hash, mean: red.mean },
    { timestampSec: 2, hash: green.hash, mean: green.mean },
    { timestampSec: 3, hash: green.hash, mean: green.mean },
    { timestampSec: 4, hash: red.hash, mean: red.mean },
  ]
  const kept = filterDuplicateFrames(redFrames, { threshold: 2 })
  assert.deepEqual(kept.map((x) => x.timestampSec), [0, 2, 4], '首帧、颜色转场、尾帧都应保留')
  assert.deepEqual(filterDuplicateFrames(redFrames.slice(0, 2)).map((x) => x.timestampSec), [0, 1], '两帧以内不丢弃')
})

test('相同静态画面只留首尾；阈值和异常哈希输入不导致崩溃', () => {
  const frames = Array.from({ length: 8 }, (_, i) => ({ timestampSec: i, hash: '1234567890abcdef', mean: [10, 20, 30] }))
  assert.deepEqual(filterDuplicateFrames(frames).map((x) => x.timestampSec), [0, 7])
  assert.deepEqual(filterDuplicateFrames([]), [])
  const weird = [{ hash: 'not-a-hash', timestampSec: 0 }, { hash: null, timestampSec: 1 }, { hash: 42, timestampSec: 2 }, { hash: 'zzzz', timestampSec: 3 }]
  assert.equal(filterDuplicateFrames(weird).length, 4, '无法计算哈希的帧宁可保留，也不误删')
  assert.equal(filterDuplicateFrames([{ hash: '0000000000000000' }, { hash: '0000000000000000' }, { hash: '0000000000000000' }], { threshold: -9 }).length, 2)
})

test('字符串/异常参数不绕过抽帧上限', () => {
  assert.ok(frameBudget(25, { maxFrames: '999999999999' }) <= 128)
  assert.ok(frameBudget(25, { quality: 'high', maxFrames: -1 }) >= 1)
  assert.equal(frameBudget(25, { maxFrames: 0 }), 1)
  assert.deepEqual(selectTimestamps(1, 1000, { sceneTimes: [], smartFrames: false })[0], 0)
})
