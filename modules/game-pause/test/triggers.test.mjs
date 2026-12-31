import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeTriggerText, parseWordList, matchTrigger } from '../lib/triggers.mjs'

test('normalizeTriggerText：去首尾空白、合并空白、去句末标点、英文小写', () => {
  assert.equal(normalizeTriggerText('  停手！！  '), '停手')
  assert.equal(normalizeTriggerText('Stop   The   Game。'), 'stop the game')
  assert.equal(normalizeTriggerText('先别操作, '), '先别操作')
})

test('parseWordList：支持换行和逗号，去空、去重', () => {
  assert.deepEqual(
    parseWordList('先别操作\n停手，停手\n\n  STOP  \r\nstop'),
    ['先别操作', '停手', 'stop'],
  )
})

test('parseWordList：空值返回空数组', () => {
  assert.deepEqual(parseWordList(''), [])
  assert.deepEqual(parseWordList(undefined), [])
  assert.deepEqual(parseWordList(' ,，\n'), [])
})

test('matchTrigger：整句匹配暂停词和恢复词，按优先级返回', () => {
  const pause = ['先别操作', '停手']
  const resume = ['继续游戏']
  assert.equal(matchTrigger('先别操作！', pause, resume), 'pause')
  assert.equal(matchTrigger('继续游戏。', pause, resume), 'resume')
})

test('matchTrigger：不匹配包含触发词的句子，忽略大小写', () => {
  const pause = ['先别操作', 'stop']
  const resume = ['continue']
  assert.equal(matchTrigger('你先别操作吧', pause, resume), null)
  assert.equal(matchTrigger('STOP', pause, resume), 'pause')
  assert.equal(matchTrigger('Continue!', pause, resume), 'resume')
  assert.equal(matchTrigger('', pause, resume), null)
})

test('matchTrigger：同一个词同时配置为暂停和恢复时，暂停优先', () => {
  assert.equal(matchTrigger('停手', ['停手'], ['停手']), 'pause')
})
