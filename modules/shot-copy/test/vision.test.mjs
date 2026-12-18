import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildRequest, callVision, SCHEMA_HINT, SYSTEM } from '../lib/vision.mjs'

const fakeFetch = (reply, { status = 200, capture } = {}) => async (url, init) => {
  if (capture) capture({ url, init })
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => reply,
    text: async () => JSON.stringify(reply),
  }
}

test('buildRequest 带上图和控制参数', () => {
  const body = buildRequest({ model: 'vlm-1', imageUrl: 'data:image/png;base64,AA' })
  assert.equal(body.model, 'vlm-1')
  assert.equal(body.temperature, 0)
  assert.equal(body.messages[0].role, 'system')
  const parts = body.messages[1].content
  assert.equal(parts[0].type, 'text')
  assert.match(parts[0].text, /JSON/)
  assert.equal(parts[1].type, 'image_url')
  assert.equal(parts[1].image_url.url, 'data:image/png;base64,AA')
})

test('buildRequest 带补充要求', () => {
  const body = buildRequest({ model: 'm', imageUrl: 'u', extra: '重点看机位' })
  assert.match(body.messages[1].content[0].text, /重点看机位/)
})

test('系统提示明确不许评价长相', () => {
  assert.match(SYSTEM, /不要描述人物长相/)
  assert.match(SCHEMA_HINT, /subjectBox/)
})

test('callVision 没填地址直接拒绝，不联网', async () => {
  const r = await callVision({ endpoint: '', model: 'm', imageUrl: 'u', fetchImpl: fakeFetch({}) })
  assert.equal(r.ok, false)
  assert.match(r.message, /接口地址/)
})

test('callVision 没填模型拒绝', async () => {
  const r = await callVision({ endpoint: 'https://x/v1', model: '', imageUrl: 'u', fetchImpl: fakeFetch({}) })
  assert.equal(r.ok, false)
  assert.match(r.message, /模型名/)
})

test('callVision 正常返回文本', async () => {
  const reply = { choices: [{ message: { content: '{"shot":"full shot"}' } }] }
  const r = await callVision({ endpoint: 'https://x/v1/', model: 'm', imageUrl: 'u', fetchImpl: fakeFetch(reply) })
  assert.equal(r.ok, true)
  assert.match(r.text, /full shot/)
})

test('callVision 要求打到 /chat/completions 并带鉴权头', async () => {
  let seen = null
  const reply = { choices: [{ message: { content: '{}' } }] }
  await callVision({
    endpoint: 'https://x/v1',
    apiKey: 'sk-test',
    model: 'm',
    imageUrl: 'u',
    fetchImpl: fakeFetch(reply, { capture: (c) => (seen = c) }),
  })
  assert.equal(seen.url, 'https://x/v1/chat/completions')
  assert.equal(seen.init.headers.authorization, 'Bearer sk-test')
})

test('callVision 没 key 时不带鉴权头', async () => {
  let seen = null
  await callVision({
    endpoint: 'https://x/v1',
    apiKey: '',
    model: 'm',
    imageUrl: 'u',
    fetchImpl: fakeFetch({ choices: [{ message: { content: '{}' } }] }, { capture: (c) => (seen = c) }),
  })
  assert.equal(seen.init.headers.authorization, undefined)
})

test('callVision 非 2xx 说清楚状态码', async () => {
  const r = await callVision({
    endpoint: 'https://x/v1',
    model: 'm',
    imageUrl: 'u',
    fetchImpl: fakeFetch({ error: 'nope' }, { status: 401 }),
  })
  assert.equal(r.ok, false)
  assert.match(r.message, /401/)
})

test('callVision 空内容算失败', async () => {
  const r = await callVision({
    endpoint: 'https://x/v1',
    model: 'm',
    imageUrl: 'u',
    fetchImpl: fakeFetch({ choices: [{ message: { content: '' } }] }),
  })
  assert.equal(r.ok, false)
  assert.match(r.message, /没返回内容/)
})

test('callVision 网络异常不抛裸错', async () => {
  const r = await callVision({
    endpoint: 'https://x/v1',
    model: 'm',
    imageUrl: 'u',
    fetchImpl: async () => {
      throw new Error('ECONNREFUSED')
    },
  })
  assert.equal(r.ok, false)
  assert.match(r.message, /调不通/)
})

test('callVision 支持数组形式的 content', async () => {
  const reply = { choices: [{ message: { content: [{ type: 'text', text: '{"dof":"deep"}' }] } }] }
  const r = await callVision({ endpoint: 'https://x/v1', model: 'm', imageUrl: 'u', fetchImpl: fakeFetch(reply) })
  assert.equal(r.ok, true)
  assert.match(r.text, /deep/)
})
