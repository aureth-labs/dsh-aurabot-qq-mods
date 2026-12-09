// 直接跑：node modules/vision-relay/test/vision.test.mjs
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { dataUrl, guessByExt, isRemote, readLocal, sniff } from '../lib/image.mjs'
import { askVision, buildBody, buildHeaders, endpointOf, parseReply } from '../lib/client.mjs'
import { configOf, look, readiness } from '../lib/look.mjs'

const cases = []
function test(name, run) {
  cases.push({ name, run })
}

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex')

test('按文件头认 png', () => {
  assert.equal(sniff(PNG), 'image/png')
})

test('按文件头认 jpg', () => {
  assert.equal(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg')
})

test('按文件头认 gif', () => {
  assert.equal(sniff(Buffer.from('GIF89a....', 'ascii')), 'image/gif')
})

test('认不出的给空', () => {
  assert.equal(sniff(Buffer.from('hello world', 'utf8')), '')
})

test('扩展名兜底', () => {
  assert.equal(guessByExt('a/b/c.webp'), 'image/webp')
  assert.equal(guessByExt('x.txt'), '')
})

test('是不是网上的图', () => {
  assert.equal(isRemote('https://x.com/a.png'), true)
  assert.equal(isRemote('C:/a.png'), false)
})

test('拼 data url', () => {
  assert.ok(dataUrl('image/png', 'AAAA').startsWith('data:image/png;base64,'))
})

test('读本机图', () => {
  const dir = mkdtempSync(join(tmpdir(), 'vision-'))
  const file = join(dir, 'a.png')
  writeFileSync(file, PNG)
  const out = readLocal(file)
  assert.equal(out.ok, true)
  assert.equal(out.mime, 'image/png')
})

test('读不到的文件说读不到', () => {
  const out = readLocal('C:/肯定没有这个文件.png')
  assert.equal(out.ok, false)
})

test('空路径不炸', () => {
  assert.equal(readLocal('').ok, false)
})

test('地址自动补全', () => {
  assert.equal(endpointOf('https://a.com'), 'https://a.com/v1/chat/completions')
  assert.equal(endpointOf('https://a.com/v1/'), 'https://a.com/v1/chat/completions')
  assert.equal(endpointOf('https://a.com/v1/chat/completions'), 'https://a.com/v1/chat/completions')
  assert.equal(endpointOf(''), '')
})

test('请求体里图在 image_url', () => {
  const body = buildBody({ model: 'm', mime: 'image/png', base64: 'AAAA', question: '这是什么' })
  assert.equal(body.model, 'm')
  const parts = body.messages[0].content
  assert.equal(parts[0].text, '这是什么')
  assert.ok(parts[1].image_url.url.startsWith('data:image/png'))
})

test('没问什么时给默认问法', () => {
  const body = buildBody({ model: 'm', url: 'https://a/b.png' })
  assert.ok(body.messages[0].content[0].text.includes('照实说'))
  assert.equal(body.messages[0].content[1].image_url.url, 'https://a/b.png')
})

test('带头', () => {
  assert.equal(buildHeaders('k').authorization, 'Bearer k')
})

test('拆回包', () => {
  assert.equal(parseReply({ choices: [{ message: { content: ' 一只猫 ' } }] }), '一只猫')
})

test('拆数组形状的回包', () => {
  assert.equal(parseReply({ choices: [{ message: { content: [{ text: '图上' }, { text: '写着字' }] } }] }), '图上写着字')
})

test('回包没话时给空串', () => {
  assert.equal(parseReply({}), '')
})

function fakeFetch(payload) {
  return async () => ({ ok: true, status: 200, text: async () => JSON.stringify(payload) })
}

test('配齐了就认得出话', async () => {
  const out = await askVision(
    { baseUrl: 'https://a.com', apiKey: 'k', model: 'm' },
    { mime: 'image/png', base64: 'AAAA', question: '这是什么' },
    { fetchImpl: fakeFetch({ choices: [{ message: { content: '一个杯子' } }] }) },
  )
  assert.equal(out.ok, true)
  assert.equal(out.text, '一个杯子')
})

test('没配地址不硬发', async () => {
  const out = await askVision({ baseUrl: '', apiKey: 'k', model: 'm' }, { mime: 'image/png', base64: 'AAAA' })
  assert.equal(out.ok, false)
  assert.ok(out.why.includes('服务地址'))
})

test('那边报错时把话带回来', async () => {
  const out = await askVision(
    { baseUrl: 'https://a.com', apiKey: 'k', model: 'm' },
    { mime: 'image/png', base64: 'AAAA' },
    { fetchImpl: async () => ({ ok: false, status: 401, text: async () => 'bad key' }) },
  )
  assert.equal(out.ok, false)
  assert.ok(out.why.includes('401'))
})

test('连不上时说连不上', async () => {
  const out = await askVision(
    { baseUrl: 'https://a.com', apiKey: 'k', model: 'm' },
    { mime: 'image/png', base64: 'AAAA' },
    { fetchImpl: async () => { throw new Error('网络不通') } },
  )
  assert.equal(out.ok, false)
  assert.ok(out.why.includes('连不上'))
})

test('缺哪样说哪样', () => {
  const state = readiness({ baseUrl: '', apiKey: '', model: 'm' })
  assert.equal(state.ready, false)
  assert.ok(state.missing.includes('服务地址'))
  assert.ok(state.missing.includes('key'))
})

test('设置读成配置', () => {
  const config = configOf({ baseUrl: ' https://a.com ', apiKey: ' k ', model: 'm' })
  assert.equal(config.baseUrl, 'https://a.com')
  assert.equal(config.apiKey, 'k')
  assert.equal(config.maxTokens, 600)
})

test('没配的时候 look 不编答案', async () => {
  const api = { dataDir: () => mkdtempSync(join(tmpdir(), 'vision-')) }
  const out = await look(api, 'C:/a.png', { settings: {} })
  assert.equal(out.ok, false)
  assert.ok(out.why.includes('不硬猜'))
})

test('配好时认得出，并把结果记下来', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'vision-'))
  const file = join(dir, 'a.png')
  writeFileSync(file, PNG)
  const api = { dataDir: () => dir }
  const settings = { baseUrl: 'https://a.com', apiKey: 'k', model: 'm', cache: true }
  const first = await look(api, file, {
    settings,
    question: '这是什么',
    fetchImpl: fakeFetch({ choices: [{ message: { content: '一个杯子' } }] }),
  })
  assert.equal(first.ok, true)
  const second = await look(api, file, { settings, question: '这是什么', fetchImpl: async () => { throw new Error('不该再问') } })
  assert.equal(second.ok, true)
  assert.equal(second.cached, true)
})

let failed = 0
for (const item of cases) {
  try {
    await item.run()
    console.log('✓ ' + item.name)
  } catch (error) {
    failed += 1
    console.error('✗ ' + item.name + '\n  ' + error.message)
  }
}
console.log(`\n${cases.length - failed}/${cases.length} 通过`)
if (failed > 0) process.exitCode = 1
