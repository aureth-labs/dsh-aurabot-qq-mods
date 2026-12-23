import test from 'node:test'
import assert from 'node:assert/strict'
import { hasCollectIntent, hasImage, shouldHint } from '../lib/intent.mjs'

test('明确要求收藏才算收藏指令', () => {
  for (const text of ['存一下', '这张存起来', '收藏这个表情', '收进表情库吧', '存', '导入这个表情', '帮我收下这张']) {
    assert.equal(hasCollectIntent(text), true, text)
  }
})

test('普通聊天和否定说法不算收藏指令', () => {
  for (const text of ['', '可以', '真的假的', '这张不是让你收藏的', '别收了', '不用存', '哈哈哈哈', '收到请回复']) {
    assert.equal(hasCollectIntent(text), false, text)
  }
})

test('额外触发词生效', () => {
  assert.equal(hasCollectIntent('给我留着', '给我留着 放进表情库'), true)
  assert.equal(hasCollectIntent('天气不错', '给我留着 放进表情库'), false)
})

test('认出图片或表情占位', () => {
  assert.equal(hasImage([{ type: 'image' }], ''), true)
  assert.equal(hasImage([{ type: 'text', text: '哈哈 [动画表情]' }], ''), true)
  assert.equal(hasImage([{ type: 'image' }], ''), true)
  assert.equal(hasImage([{ type: 'text', text: '普通文字' }], '普通文字'), false)
})

test('带图但没说要收藏时才加提醒', () => {
  const content = [{ type: 'text', text: '这张不是让你收藏的' }, { type: 'image' }]
  assert.equal(shouldHint(content, '这张不是让你收藏的', { enabled: true }), true)
  assert.equal(shouldHint(content, '存一下这个表情', { enabled: true }), false)
  assert.equal(shouldHint([{ type: 'text', text: '在吗' }], '在吗', { enabled: true }), false)
  assert.equal(shouldHint(content, '这张不是让你收藏的', { enabled: false }), false)
})
