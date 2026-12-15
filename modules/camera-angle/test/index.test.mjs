import assert from 'node:assert/strict'
import { test } from 'node:test'
import mod from '../index.mjs'

/** 一个够用的假 api：记下注册了什么，能调命令和工具，不碰 QQ、不碰网络。 */
function fakeApi({ images = null, settings = {} } = {}) {
  const reg = { commands: [], tools: [], rules: [], contexts: [] }
  const gen = images
    ? {
      enabled: () => true,
      generate: async (prompt) => {
        gen.lastPrompt = prompt
        return Buffer.alloc(2048, 7)
      },
    }
    : null
  const api = {
    settings: () => ({ enabled: true, defaultAngle: '四分之三侧', allowShoot: true, ...settings }),
    config: () => ({ imageGen: { provider: 'custom' } }),
    command: (def) => reg.commands.push(def),
    tool: (fn) => reg.tools.push(...[].concat(fn())),
    defineTool: (t) => t,
    rule: (fn) => reg.rules.push(fn),
    context: (fn) => reg.contexts.push(fn),
    lazy: (id) => (id === 'imagegen' ? gen : null),
    use: (id) => (id === 'imagegen' ? gen : null),
    onDispose: () => {},
    sendImage: async () => { reg.sent = true },
    log: { info() {}, warn() {}, error() {} },
  }
  return { api, reg, gen }
}

test('setup 注册了命令、两个工具、规则和上下文', () => {
  const { api, reg } = fakeApi()
  mod.setup(api)
  assert.equal(reg.commands.length, 1)
  assert.equal(reg.commands[0].name, '机位')
  assert.equal(reg.tools.length, 2)
  assert.deepEqual(reg.tools.map((t) => t.name).sort(), ['camera_angle_lookup', 'camera_angle_shoot'])
  assert.ok(reg.rules.length >= 1)
  assert.ok(reg.contexts.length >= 1)
})

test('空参数给机位库和用法', async () => {
  const { api, reg } = fakeApi()
  mod.setup(api)
  const out = await reg.commands[0].run('', { chatId: 'private:1' })
  assert.match(out, /方位/)
  assert.match(out, /\/机位 侧面/)
})

test('「侧面」落成 90 度，并说明只看得见一侧', async () => {
  const { api, reg } = fakeApi()
  mod.setup(api)
  const out = await reg.commands[0].run('侧面', { chatId: 'private:1' })
  assert.match(out, /90 度/)
  assert.match(out, /轮廓/)
  assert.match(out, /front view/)
})

test('「背面 看镜头」是硬错，命令直接拦，不出图', async () => {
  const { api, reg, gen } = fakeApi({ images: true })
  mod.setup(api)
  const out = await reg.commands[0].run('背面 看镜头 拍 一个女孩', { chatId: 'private:1' })
  assert.match(out, /画不出来/)
  assert.equal(gen.lastPrompt, undefined, '拦下时不该调生图')
})

test('「侧面 半身 拍 …」会出图并回图', async () => {
  const { api, reg, gen } = fakeApi({ images: true })
  mod.setup(api)
  const out = await reg.commands[0].run('侧面 半身 拍 便利店里站着', { chatId: 'private:1' })
  assert.match(out, /出来了/)
  assert.match(gen.lastPrompt, /90 degree camera azimuth/)
  assert.match(gen.lastPrompt, /便利店里站着/)
})

test('关掉「允许直接出图」后不调生图', async () => {
  const { api, reg, gen } = fakeApi({ images: true, settings: { allowShoot: false } })
  mod.setup(api)
  const out = await reg.commands[0].run('侧面 拍 一个女孩', { chatId: 'private:1' })
  assert.match(out, /关掉/)
  assert.equal(gen.lastPrompt, undefined)
})

test('生图模块不在时给原因，不抛', async () => {
  const { api, reg } = fakeApi({ images: false })
  mod.setup(api)
  const out = await reg.commands[0].run('侧面 拍 一个女孩', { chatId: 'private:1' })
  assert.match(out, /出图不了|生图模块/)
})

test('lookup 工具认得出侧面的角度', async () => {
  const { api, reg } = fakeApi()
  mod.setup(api)
  const tool = reg.tools.find((t) => t.name === 'camera_angle_lookup')
  const r = await tool.execute({ angle: '侧面 半身' })
  assert.equal(r.ok, true)
  assert.match(r.message, /90 度/)
  assert.match(r.message, /1\.6 米/)
})

test('shoot 工具在矛盾时返回失败而不是图', async () => {
  const { api, reg } = fakeApi({ images: true })
  mod.setup(api)
  const tool = reg.tools.find((t) => t.name === 'camera_angle_shoot')
  const r = await tool.execute({ angle: '背面 看镜头', subject: '一个女孩' })
  assert.equal(r.ok, false)
  assert.match(r.message, /画不出来/)
})

test('上下文只在像要画图的那一轮出现', () => {
  const { api, reg } = fakeApi()
  mod.setup(api)
  const ctx = reg.contexts[0]
  assert.equal(ctx({ queryText: '今天天气不错' }), '')
  assert.match(ctx({ queryText: '给我画一张侧面机位的图' }), /camera_angle_lookup/)
})
