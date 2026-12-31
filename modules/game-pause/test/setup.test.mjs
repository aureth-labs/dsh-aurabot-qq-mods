import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import plugin from '../index.mjs'
import { NOW, makeFakeApi, makeMessage } from './helpers.mjs'

const manifest = JSON.parse(readFileSync(new URL('../module.json', import.meta.url), 'utf8'))

function setup(options = {}) {
  const fake = makeFakeApi(plugin, options)
  fake.exported = plugin.setup(fake.api)
  return fake
}

test('入口定义与 module.json 一致', () => {
  assert.equal(plugin.id, manifest.id)
  assert.equal(plugin.name, manifest.name)
  assert.equal(plugin.version, manifest.version)
  assert.equal(plugin.api, manifest.api)
  assert.equal(plugin.description, manifest.description)
  assert.deepEqual(manifest.capabilities, ['plugin-config', 'process'])
  assert.equal(manifest.category, 'desktop')
  assert.equal(manifest.author, 'CKduck-yuan')
  assert.equal(manifest.license, 'MIT')
})

test('默认设置：命令默认空，触发词默认存在，不暴露内部暂停状态', () => {
  assert.equal(plugin.defaults.pauseCommand, '')
  assert.equal(plugin.defaults.resumeCommand, '')
  assert.equal(plugin.defaults.commandTimeoutMs, 10000)
  assert.match(plugin.defaults.pauseWords, /停手/)
  assert.match(plugin.defaults.resumeWords, /继续游戏/)
  assert.equal('paused' in plugin.defaults, false)
  const keys = new Set(plugin.settings.map((item) => item.key))
  for (const key of Object.keys(plugin.defaults)) assert.equal(keys.has(key), true, `缺少设置项 ${key}`)
})

test('setup 注册主人命令、message 事件、规则和导出，初始为正常状态', () => {
  const s = setup()
  assert.ok(s.findCommand('游戏暂停'))
  assert.ok(s.findCommand('游戏继续'))
  assert.ok(s.findCommand('游戏状态'))
  assert.deepEqual(s.findCommand('游戏暂停').aliases, ['暂停游戏', '停手'])
  assert.equal(typeof s.getMessageHandler(), 'function')
  assert.equal(typeof s.getRule(), 'function')
  assert.equal(s.exported.isPaused(), false)
  assert.equal(s.getRule()(), '')
  assert.equal(s.replies.length, 0)
})

test('主人发送暂停触发词：执行暂停命令、保存暂停状态、回复并接管消息', async () => {
  const s = setup({ saved: {
    pauseCommand: String.raw`"C:\Tools\pause game\pause.exe" --stop "a b"`,
    commandCwd: String.raw`C:\Tools`,
    commandTimeoutMs: 2500,
  } })
  const handled = await s.getMessageHandler()(makeMessage({ text: '先别操作！', messageId: 'm1' }))
  assert.equal(handled, true)
  assert.equal(s.calls.length, 1)
  assert.deepEqual(s.calls[0].parsed, {
    ok: true,
    file: String.raw`C:\Tools\pause game\pause.exe`,
    args: ['--stop', 'a b'],
  })
  assert.deepEqual(s.calls[0].opts, {
    timeoutMs: 2500,
    cwd: String.raw`C:\Tools`,
  })
  assert.equal(s.stored.paused, true)
  assert.equal(s.stored.pausedAt, NOW)
  assert.equal(s.exported.isPaused(), true)
  assert.match(s.replies[0].text, /游戏操控已暂停/)
  assert.match(s.getRule()(), /游戏操控暂停中/)
})

test('群聊里主人发送暂停触发词也会生效，但不会接管别人的触发词', async () => {
  const s = setup()
  assert.equal(await s.getMessageHandler()(makeMessage({
    kind: 'group',
    chatId: 'group:200',
    userId: '10001',
    text: '停手',
    messageId: 'm1',
  })), true)
  assert.equal(s.stored.paused, true)

  const fresh = setup({ isOwner: () => false })
  assert.equal(await fresh.getMessageHandler()(makeMessage({
    kind: 'group',
    chatId: 'group:200',
    userId: '20002',
    text: '停手',
    messageId: 'm1',
  })), false)
  assert.equal(fresh.calls.length, 0)
  assert.equal(fresh.stored.paused, undefined)
})

test('触发词必须整句匹配；自然语言里顺带出现“停手”不会触发', async () => {
  const s = setup()
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '你先别操作吧' })), false)
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '刚才为什么喊停手？' })), false)
  assert.equal(s.calls.length, 0)
})

test('非主人即使满足 api.isOwner 也不能通过配置的 ownerQQ 校验', async () => {
  const s = setup({ isOwner: () => true, ownerQQ: '10001' })
  assert.equal(await s.getMessageHandler()(makeMessage({ userId: '10002', text: '停手' })), false)
  assert.equal(s.calls.length, 0)
  assert.equal(s.stored.paused, undefined)
})

test('暂停触发词可通过设置自定义；自定义后旧的默认词不再触发', async () => {
  const s = setup({ saved: { pauseWords: 'halt now\n停一下', resumeWords: 'go' } })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: 'halt now!' })), true)
  assert.equal(s.stored.paused, true)
  const another = setup({ saved: { pauseWords: 'halt now' } })
  assert.equal(await another.getMessageHandler()(makeMessage({ text: '停手' })), false)
})

test('未配置暂停命令时仍进入软暂停，并明确提示无法强制停输入', async () => {
  const s = setup()
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '先别操作' })), true)
  assert.equal(s.calls.length, 0)
  assert.equal(s.stored.paused, true)
  assert.match(s.replies[0].text, /还没有配置「暂停命令」/)
  assert.match(s.replies[0].text, /只能先靠规则约束她/)
  assert.match(s.getRule()(), /游戏操控暂停中/)
})

test('暂停命令失败：仍保存暂停状态，回复失败原因但不把命令输出贴进聊天', async () => {
  const s = setup({
    saved: { pauseCommand: 'pause.exe' },
    runCommand: async () => ({ ok: false, code: 1, stderr: 'very secret output' }),
  })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '停手' })), true)
  assert.equal(s.stored.paused, true)
  assert.match(s.replies[0].text, /暂停命令执行失败：退出码 1/)
  assert.equal(s.replies[0].text.includes('very secret output'), false)
  assert.match(s.logs.map((entry) => entry[1]).join('\n'), /very secret output/)
})

test('暂停命令自身格式错误（引号未闭合）：不启动进程，仍进入暂停状态并报错', async () => {
  const s = setup({ saved: { pauseCommand: '"C:\\Tools\\pause.exe' } })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '停手' })), true)
  assert.equal(s.calls.length, 0)
  assert.equal(s.stored.paused, true)
  assert.match(s.replies[0].text, /引号没有闭合/)
})

test('暂停命令抛异常：仍进入暂停状态并回复“执行失败”', async () => {
  const s = setup({
    saved: { pauseCommand: 'pause.exe' },
    runCommand: async () => { throw new Error('boom') },
  })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '停手' })), true)
  assert.equal(s.stored.paused, true)
  assert.match(s.replies[0].text, /暂停命令执行失败：boom/)
})

test('已暂停时再次发暂停触发词会重新执行暂停命令（处理重复喊停）', async () => {
  const s = setup({ saved: { pauseCommand: 'pause.exe', paused: true, pausedAt: 1 } })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '停手' })), true)
  assert.equal(s.calls.length, 1)
  assert.equal(s.stored.paused, true)
  assert.equal(s.stored.pausedAt, NOW)
})

test('主人发送暂停命令：执行命令并返回同一条确认文字', async () => {
  const s = setup({ saved: { pauseCommand: 'pause.exe' } })
  const result = await s.findCommand('游戏暂停').run('', makeMessage({ text: '/游戏暂停' }))
  assert.match(result, /游戏操控已暂停/)
  assert.equal(s.calls.length, 1)
  assert.equal(s.calls[0].parsed.file, 'pause.exe')
  assert.equal(s.stored.paused, true)
})

test('主人命令也会复核主人身份；非主人返回拒绝且不执行进程', async () => {
  const s = setup({ isOwner: () => false })
  const result = await s.findCommand('游戏暂停').run('', makeMessage({ userId: '20002' }))
  assert.equal(result, '只有主人可以操作游戏操控开关。')
  assert.equal(s.calls.length, 0)
  assert.equal(s.stored.paused, undefined)
})

test('主人命令复核 ownerQQ：api.isOwner 返回 true 但 QQ 不一致仍拒绝', async () => {
  const s = setup({ isOwner: () => true, ownerQQ: '10001' })
  const result = await s.findCommand('游戏暂停').run('', makeMessage({ userId: '10002' }))
  assert.equal(result, '只有主人可以操作游戏操控开关。')
  assert.equal(s.calls.length, 0)
})

test('恢复流程：执行恢复命令、清除暂停状态、恢复规则', async () => {
  const s = setup({ saved: {
    resumeCommand: 'resume.exe',
    paused: true,
    pausedAt: 123,
  } })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '继续游戏！' })), true)
  assert.equal(s.calls.length, 1)
  assert.equal(s.calls[0].parsed.file, 'resume.exe')
  assert.equal(s.stored.paused, false)
  assert.equal(s.exported.isPaused(), false)
  assert.match(s.replies[0].text, /游戏操控已恢复/)
  assert.equal(s.getRule()(), '')
})

test('未暂停时自然语言“继续游戏”不接管，命令 /游戏继续 只提示没有暂停', async () => {
  const s = setup()
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '继续游戏' })), false)
  assert.equal(s.calls.length, 0)
  const result = await s.findCommand('游戏继续').run('', makeMessage())
  assert.equal(result, '现在没有暂停游戏操控。')
  assert.equal(s.calls.length, 0)
})

test('恢复命令失败时保持暂停状态', async () => {
  const s = setup({
    saved: { resumeCommand: 'resume.exe', paused: true, pausedAt: 123 },
    runCommand: async () => ({ ok: false, code: 9 }),
  })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '继续游戏' })), true)
  assert.equal(s.stored.paused, true)
  assert.match(s.replies[0].text, /恢复命令执行失败：退出码 9/)
})

test('没有恢复命令时仍解除暂停，但提示手动恢复被暂停命令关掉的输入程序', async () => {
  const s = setup({ saved: { pauseCommand: 'pause.exe', paused: true, pausedAt: 123 } })
  const result = await s.findCommand('游戏继续').run('', makeMessage())
  assert.match(result, /已解除暂停状态/)
  assert.match(result, /需要你手动恢复/)
  assert.equal(s.calls.length, 0)
  assert.equal(s.stored.paused, false)
})

test('状态命令：显示当前状态、命令配置情况和最近操作', async () => {
  const s = setup({ saved: { pauseCommand: 'pause.exe' } })
  let result = await s.findCommand('游戏状态').run('', makeMessage())
  assert.match(result, /游戏操控：正常/)
  assert.match(result, /暂停命令：已配置/)
  assert.match(result, /恢复命令：未配置/)

  await s.findCommand('游戏暂停').run('', makeMessage())
  result = await s.findCommand('游戏状态').run('', makeMessage())
  assert.match(result, /游戏操控：已暂停/)
  assert.match(result, /暂停于：/)
  assert.match(result, /最近一次：暂停成功/)
})

test('回执发送失败时仍然接管消息并保持暂停状态', async () => {
  const s = setup({ saved: { pauseCommand: 'pause.exe' }, replyError: new Error('send failed') })
  assert.equal(await s.getMessageHandler()(makeMessage({ text: '停手' })), true)
  assert.equal(s.stored.paused, true)
  assert.match(s.logs.map((entry) => entry[1]).join('\n'), /回执发送失败/)
})

test('导出接口可供其他模块直接暂停/恢复/查询', async () => {
  const s = setup({ saved: { pauseCommand: 'pause.exe', resumeCommand: 'resume.exe' } })
  const paused = await s.exported.pause()
  assert.equal(paused.ok, true)
  assert.equal(s.exported.isPaused(), true)
  assert.match(s.exported.status().message, /已暂停/)
  const resumed = await s.exported.resume()
  assert.equal(resumed.ok, true)
  assert.equal(s.exported.isPaused(), false)
  assert.equal(s.calls.length, 2)
})

test('暂停状态跨模块重新加载保留', async () => {
  const first = setup({ saved: { pauseCommand: 'pause.exe' } })
  await first.exported.pause()
  const saved = { ...first.stored }
  const second = setup({ saved })
  assert.equal(second.exported.isPaused(), true)
  assert.match(second.getRule()(), /游戏操控暂停中/)
  const result = await second.findCommand('游戏状态').run('', makeMessage())
  assert.match(result, /游戏操控：已暂停/)
})
