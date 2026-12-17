import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AZIMUTHS, ELEVATIONS, FRAMINGS, GAZES } from '../lib/angles.mjs'
import { composeAngle, negativeFor } from '../lib/compose.mjs'
import { checkConflicts, hasBlocker, renderConflicts } from '../lib/conflicts.mjs'

const pick = (list, id) => list.find((e) => e.id === id)

const base = {
  azimuth: pick(AZIMUTHS, 'quarter'),
  elevation: pick(ELEVATIONS, 'eye'),
  framing: pick(FRAMINGS, 'bust'),
  gaze: pick(GAZES, 'off'),
}

test('正侧的描述里出现 90 度，并且说明只能看见一侧', () => {
  const c = composeAngle({ ...base, azimuth: pick(AZIMUTHS, 'profile') })
  assert.match(c.body, /90 度/)
  assert.match(c.body, /轮廓/)
  assert.doesNotMatch(c.body, /两只眼/)
})

test('背面机位不给脸', () => {
  const c = composeAngle({ ...base, azimuth: pick(AZIMUTHS, 'back') })
  assert.match(c.body, /不出现|不露/)
  assert.match(c.frame, /不要给任何正脸/)
})

test('景别决定距离和裁切位置', () => {
  const close = composeAngle({ ...base, framing: pick(FRAMINGS, 'close') })
  const full = composeAngle({ ...base, framing: pick(FRAMINGS, 'full') })
  assert.match(close.camera, /0\.6 米/)
  assert.match(full.camera, /3\.2 米/)
  assert.match(close.frame, /锁骨/)
  assert.match(full.frame, /脚要完整进画面/)
})

test('画面位置给的是百分比，不是形容词', () => {
  const c = composeAngle(base)
  assert.match(c.frame, /横向 \d+%/)
  assert.match(c.frame, /纵向 \d+%/)
})

test('仰拍和俯拍会改脸在画面里的高度', () => {
  const eye = composeAngle({ ...base, elevation: pick(ELEVATIONS, 'eye') })
  const high = composeAngle({ ...base, elevation: pick(ELEVATIONS, 'high') })
  const y = (s) => Number(/纵向 (\d+)%/.exec(s.frame)[1])
  assert.ok(y(high) > y(eye), '俯拍时脸应该更低')
})

test('正侧的负面要压掉正面词', () => {
  const neg = negativeFor(pick(AZIMUTHS, 'profile'), pick(FRAMINGS, 'bust'))
  assert.match(neg, /front view/)
  assert.match(neg, /both eyes visible/)
})

test('背面的负面要压脸', () => {
  const neg = negativeFor(pick(AZIMUTHS, 'back'), pick(FRAMINGS, 'full'))
  assert.match(neg, /visible face/)
  assert.match(neg, /turned head/)
})

test('全身的负面要压裁脚', () => {
  const neg = negativeFor(pick(AZIMUTHS, 'front'), pick(FRAMINGS, 'full'))
  assert.match(neg, /cropped feet/)
})

test('正侧 + 看镜头要给警告并给出两条改法', () => {
  const c = checkConflicts({ ...base, azimuth: pick(AZIMUTHS, 'profile'), gaze: pick(GAZES, 'camera') })
  assert.equal(c.length, 1)
  assert.equal(c[0].severity, 'warn')
  assert.match(c[0].fix, /四分之三|不看镜头/)
})

test('背面 + 看镜头是硬错，直接拦', () => {
  const c = checkConflicts({ ...base, azimuth: pick(AZIMUTHS, 'back'), gaze: pick(GAZES, 'camera') })
  assert.equal(hasBlocker(c), true)
})

test('顶拍 + 全身要提示', () => {
  const c = checkConflicts({ ...base, elevation: pick(ELEVATIONS, 'top'), framing: pick(FRAMINGS, 'full') })
  assert.equal(c.length, 1)
  assert.match(c[0].code, /top-down/)
})

test('仰拍 + 特写要提示', () => {
  const c = checkConflicts({ ...base, elevation: pick(ELEVATIONS, 'low'), framing: pick(FRAMINGS, 'close') })
  assert.equal(c.length, 1)
  assert.match(c[0].code, /low-angle-closeup/)
})

test('合理的组合不报矛盾', () => {
  assert.deepEqual(checkConflicts(base), [])
})

test('矛盾渲染成人话，不是 JSON', () => {
  const s = renderConflicts([{ severity: 'error', code: 'x', message: '会断脖子', fix: '换机位' }])
  assert.match(s, /画不出来/)
  assert.match(s, /改法/)
  assert.doesNotMatch(s, /code/)
})
