import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import mod from '../index.mjs'
import { BVID, VIEW, fakeApi, fakeFetch } from './fake.mjs'

const PRIVATE_CHAT = { chatId: 'private:10001', kind: 'private', userId: '10001' }

async function withFetch(fetchImpl, fn) {
  const real = globalThis.fetch
  globalThis.fetch = fetchImpl
  try {
    return await fn()
  } finally {
    globalThis.fetch = real
  }
}

test('模块定义和 module.json 对得上', () => {
  const manifest = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'))
  assert.equal(mod.id, 'bili-read')
  assert.equal(mod.id, manifest.id)
  assert.equal(mod.version, manifest.version)
  assert.equal(mod.api, manifest.api)
  assert.equal(manifest.category, 'platform')
  assert.deepEqual(manifest.capabilities, ['network'])
  assert.equal(manifest.license, 'MIT')
  assert.equal(mod.defaults.maxChars, 6000)
  assert.equal(mod.defaults.descChars, 400)
  assert.equal(mod.defaults.lang, 'zh')
  assert.equal(mod.defaults.autoRead, true)
  assert.equal(mod.defaults.cacheMinutes, 30)
  assert.equal(mod.settings.length, 6)
})

test('setup 注册工具、命令、规则和 prompt 钩子', () => {
  const api = fakeApi()
  const exports = mod.setup(api)
  assert.equal(typeof exports.read, 'function')
  assert.equal(api.promptHandlers.length, 1)
  assert.equal(typeof api.toolFactory, 'function')
  assert.equal(api.commandDef.name, 'bili-read')
  assert.deepEqual(api.commandDef.aliases, ['读视频', '读b站'])
  const rules = api.ruleDef()
  assert.equal(Array.isArray(rules), true)
  assert.match(rules.join('\n'), /bili_read/)
})

test('工具 bili_read 能读到标题、简介和字幕', async () => {
  await withFetch(fakeFetch(), async () => {
    const api = fakeApi()
    mod.setup(api)
    const tool = api.toolFactory({ chat: PRIVATE_CHAT })
    assert.equal(tool.name, 'bili_read')
    assert.deepEqual(tool.required, ['video'])
    const result = await tool.execute({ video: BVID })
    assert.equal(result.ok, true)
    assert.equal(result.bvid, BVID)
    assert.equal(result.page, 1)
    assert.equal(result.subtitleLang, 'zh-CN')
    assert.match(result.message, /标题：测试视频/)
    assert.match(result.message, /简介：\n这是一段测试简介。/)
    assert.match(result.message, /你好\n世界/)
  })
})

test('系统会话不给工具', () => {
  const api = fakeApi()
  mod.setup(api)
  assert.deepEqual(api.toolFactory({ chat: { kind: 'system' } }), [])
})

test('用户消息带 BV 号时自动把内容附到本轮上下文', async () => {
  await withFetch(fakeFetch(), async () => {
    const api = fakeApi()
    mod.setup(api)
    const content = [{ type: 'text', text: '看看这个 BV1Gf4y1y7wc' }]
    const out = await api.promptHandlers[0](content, { chat: PRIVATE_CHAT, queryText: '看看这个 BV1Gf4y1y7wc' })
    assert.equal(out.length, 2)
    assert.equal(out[0].text, content[0].text)
    assert.match(out[1].text, /B 站视频内容/)
    assert.match(out[1].text, /标题：测试视频/)
    assert.match(out[1].text, /你好\n世界/)
  })
})

test('autoRead 关掉时不自动读，也没有网络请求', async () => {
  const calls = []
  await withFetch(fakeFetch({ calls }), async () => {
    const api = fakeApi({ settings: { autoRead: false } })
    mod.setup(api)
    const content = [{ type: 'text', text: '看看这个 BV1Gf4y1y7wc' }]
    const out = await api.promptHandlers[0](content, { chat: PRIVATE_CHAT, queryText: '看看这个 BV1Gf4y1y7wc' })
    assert.equal(out, content)
    assert.equal(calls.length, 0)
  })
})

test('没有链接或系统会话时不自动读', async () => {
  const calls = []
  await withFetch(fakeFetch({ calls }), async () => {
    const api = fakeApi()
    mod.setup(api)
    const content = [{ type: 'text', text: '今天天气不错' }]
    assert.equal(await api.promptHandlers[0](content, { chat: PRIVATE_CHAT, queryText: '今天天气不错' }), content)
    const linked = [{ type: 'text', text: '看看这个 BV1Gf4y1y7wc' }]
    assert.equal(await api.promptHandlers[0](linked, { chat: { kind: 'system' }, queryText: '看看这个 BV1Gf4y1y7wc' }), linked)
    assert.equal(calls.length, 0)
  })
})

test('自动读取失败也会把原因告诉这一轮，不让她瞎编', async () => {
  await withFetch(fakeFetch({ view: { ...VIEW, title: '' } }), async () => {
    const api = fakeApi()
    mod.setup(api)
    const content = [{ type: 'text', text: '看看这个 BV1Gf4y1y7wc' }]
    const out = await api.promptHandlers[0](content, { chat: PRIVATE_CHAT, queryText: '看看这个 BV1Gf4y1y7wc' })
    assert.match(out[1].text, /B 站视频读取失败/)
    assert.match(out[1].text, /别编视频内容/)
  })
})

test('主人命令 /bili-read 读视频，带分P', async () => {
  await withFetch(fakeFetch(), async () => {
    const api = fakeApi()
    mod.setup(api)
    const message = await api.commandDef.run('BV1Gf4y1y7wc')
    assert.match(message, /标题：测试视频/)
    const second = await api.commandDef.run('https://www.bilibili.com/video/BV1Gf4y1y7wc 2')
    assert.match(second, /分P：第 2 P \/ 共 2 P（第二P）/)
    assert.match(await api.commandDef.run(''), /用法：\/bili-read/)
    assert.match(await api.commandDef.run('随便说点什么'), /没认出 B 站视频/)
  })
})

test('命令里的 ?p=2 不会被尾部数字当成另一个分P', async () => {
  await withFetch(fakeFetch(), async () => {
    const api = fakeApi()
    mod.setup(api)
    const message = await api.commandDef.run('https://www.bilibili.com/video/BV1Gf4y1y7wc?p=2')
    assert.match(message, /分P：第 2 P \/ 共 2 P/)
  })
})
