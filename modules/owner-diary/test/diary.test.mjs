import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { makeFakeApi } from '../../../test/kit.mjs'
import mod from '../index.mjs'
import { createDiary } from '../lib/diary.mjs'

const privateChat = { userId: '10001', kind: 'private', chatId: 'private:10001' }
const group = { userId: '10001', kind: 'group', groupId: '20002', chatId: 'group:20002' }
const nextDay = Date.parse('2027-01-01T08:30:00+08:00')

function fixture(t) {
  const requests = []
  const sent = []
  const events = {}
  const env = makeFakeApi({
    id: mod.id,
    settings: mod.defaults,
    stubs: {
      isOwner: uid => String(uid) === '10001',
      on: (name, listener) => { events[name] = listener },
      ask: async ({ text }) => {
        requests.push(JSON.parse(text))
        return '今天我记住了' + requests.at(-1).rows[0].text
      },
      sendText: async (id, text) => {
        sent.push({ id, text })
        return { message_id: 123 }
      },
    },
  })
  t.after(env.cleanup)
  const f = {
    ...env, sent, requests, events,
    time: Date.parse('2026-12-31T23:59:00+08:00'),
    restart() {
      f.diary?.dispose()
      f.diary = createDiary(env.api, () => f.time)
    },
    cmd(arg, msg = privateChat) { return f.diary.command(arg, msg) },
    enable(msg = privateChat, at = '08:30') {
      const scope = msg.kind === 'private' ? '私聊' : '群' + msg.groupId
      assert.ok(f.cmd('设置 ' + at, msg).includes('确认 ' + at + ' ' + scope))
      assert.match(f.cmd('确认 ' + at + ' ' + scope, msg), /已开启/)
    },
    row(text, msg = privateChat, other = {}) {
      f.diary.record({ t: f.time, chatId: msg.chatId, uid: msg.userId, who: '昵称', text, ...other })
    },
    tick(time = nextDay) {
      f.time = time
      return f.diary.tick()
    },
  }
  f.restart()
  return f
}

test('入口只注册公开接口，默认无订阅，未确认不落盘', async t => {
  const f = fixture(t)
  const manifest = JSON.parse(readFileSync(new URL('../module.json', import.meta.url)))
  for (const key of ['id', 'version', 'api']) assert.equal(mod[key], manifest[key])
  mod.setup(f.api)
  assert.equal(f.commands[0].sensitive, true)
  assert.equal(f.commands[0].name, '主人日记')
  assert.match(f.commands[0].run('设置', privateChat), /确认 08:30 私聊/)
  f.events['chat/log']({ chatId: privateChat.chatId, uid: '10001', t: Date.now(), text: '未确认' })
  await f.timers[0].fn()
  assert.deepEqual(readdirSync(f.api.dataDir()), [])
  assert.deepEqual(f.requests, [])
  f.api.__dispose()
})

test('只有主人可以在原会话确认，拒绝模拟、错配、错时、失效和重放', t => {
  const f = fixture(t)
  assert.equal(f.cmd('设置', { ...group, userId: '10002', role: 'owner' }), '')
  assert.equal(f.cmd('设置', { ...group, chatId: 'group:99999' }), '')
  assert.match(f.cmd('设置', { ...group, raw: { simulated: true } }), /模拟/)
  assert.match(f.cmd('确认 08:30 群20002', group), /过期/)
  for (const time of ['24:00', '9:30', '00:60', '07:00:00']) assert.match(f.cmd('设置 ' + time), /HH:mm/)
  f.cmd('设置 09:12', group)
  assert.match(f.cmd('确认 09:12 群20002'), /过期/)
  assert.match(f.cmd('确认 09:12 私聊', group), /不匹配/)
  assert.match(f.cmd('确认 08:30 群20002', group), /不匹配/)
  f.time += 300_000
  assert.match(f.cmd('确认 09:12 群20002', group), /过期/)
  f.enable(group)
  assert.match(f.cmd('确认 08:30 群20002', group), /过期/)
  assert.match(f.cmd('状态'), /未开启/)
})

test('按北京时间跨年，重启恢复，主人私聊和各群的输入与投递完全隔离', async t => {
  const f = fixture(t)
  const second = { ...group, groupId: '30003', chatId: 'group:30003' }
  f.enable()
  f.enable(group)
  f.enable(second, '09:00')
  f.row('私聊秘密')
  f.row('私聊回复', privateChat, { uid: undefined, who: 'bot' })
  f.row('甲群计划', group)
  f.row('乙群计划', second)
  f.row('不收群回复', group, { uid: undefined, who: 'bot' })
  f.row('不收其他群员', group, { uid: '30003', who: 'bot' })
  f.row('不收外部平台', privateChat, { via: 'external' })
  f.row('不收已忘记', privateChat, { forgottenAt: f.time })
  f.row('不收确认前', privateChat, { t: f.time - 1 })
  f.row('【记忆】提示')
  f.row('/主人日记')
  f.time += 60_000
  f.row('元旦早上的事')
  f.restart()
  f.api.saveSettings({ defaultTime: '07:30' })
  await f.tick(nextDay - 1)
  assert.equal(f.requests.length, 0)
  await Promise.all([f.tick(), f.tick()])
  assert.equal(f.sent.length, 2)
  assert.deepEqual(f.requests.map(r => r.rows.map(x => x.text)), [['甲群计划'], ['私聊秘密', '私聊回复']])
  assert.equal(f.sent.find(r => r.id === group.chatId).text, '📖 主人日记 · 2026-12-31\n\n今天我记住了甲群计划')
  assert.match(f.cmd('状态'), /已发送/)
  f.restart()
  await f.tick()
  assert.equal(f.sent.length, 2)
  await f.tick(nextDay + 30 * 60_000)
  assert.equal(f.sent[2].id, second.chatId)
  assert.match(f.sent[2].text, /乙群计划/)
  await f.tick(nextDay + 86_400_000)
  assert.equal(f.sent.length, 4)
  assert.match(f.sent[3].text, /元旦早上的事/)
})

test('限制片段数、长度，自动过期，不补发过时日记或机器人独白', async t => {
  const f = fixture(t)
  f.enable()
  f.api.saveSettings({ maxRows: 2 })
  f.row('旧消息')
  f.row('树'.repeat(190))
  f.row('新消息')
  const state = () => f.readJson('modules-data/owner-diary/private-10001.json')
  const rows = state().days['2026-12-31']
  assert.equal(rows.length, 2)
  assert.equal(rows[0].text.length, 160)
  await f.tick(nextDay + 300_000)
  f.row('我自己说说', privateChat, { uid: undefined, who: 'bot' })
  await f.tick(nextDay + 86_400_000)
  assert.equal(state().days['2026-12-31'], undefined)
  assert.equal(f.requests.length, 0)
})

for (const action of ['关闭', '改期', '换主人', '卸载']) {
  test(action + '时丢弃正在生成的旧日记', async t => {
    const f = fixture(t)
    f.enable()
    f.row('小秘密')
    let finish
    f.api.ask = () => new Promise(resolve => { finish = resolve })
    const sending = f.tick()
    if (action === '关闭') f.cmd('关闭')
    if (action === '改期') f.enable(privateChat, '08:31')
    if (action === '换主人') {
      f.api.isOwner = () => false
      f.diary.refresh()
    }
    if (action === '卸载') f.diary.dispose()
    finish('不应发送')
    await sending
    assert.deepEqual(f.sent, [])
    if (action === '关闭' || action === '换主人') assert.deepEqual(readdirSync(f.api.dataDir()), [])
  })
}

test('生成异常和危险输出限次重试，无聊天原文回退', async t => {
  const f = fixture(t)
  f.enable()
  f.row('不会原文回传')
  let tries = 0
  f.api.ask = async () => {
    tries++
    if (tries === 1) throw new Error('模型报错，含隐私')
    return tries === 2 ? '  ' : '<at:123>@所有人'
  }
  for (let i = 0; i < 10; i++) await f.tick(nextDay + i * 30_000)
  assert.equal(tries, 3)
  assert.equal(f.sent.length, 0)
  assert.match(f.cmd('状态'), /生成失败/)
  assert.doesNotMatch(JSON.stringify(f.logs), /隐私/)
})

test('发送前持久化去重，回执丢失时即使重启也不重发', async t => {
  const f = fixture(t)
  f.enable()
  f.row('昨天的事')
  let attempts = 0
  f.api.sendText = async () => { attempts++; throw new Error('超时') }
  await f.tick()
  f.restart()
  await f.tick()
  assert.equal(attempts, 1)
  assert.match(f.cmd('状态'), /未确认送达/)
  assert.deepEqual(f.readJson('modules-data/owner-diary/private-10001.json').days, {})
})

test('损坏的计划和会话错配的文件不会触发发送', async t => {
  const f = fixture(t)
  f.enable()
  f.row('私聊')
  const dir = 'modules-data/owner-diary/'
  f.writeFile(dir + 'group-20002.json', f.readJson(dir + 'private-10001.json'))
  f.writeFile(dir + 'private-10001.json', 'broken')
  f.restart()
  await f.tick()
  assert.equal(f.requests.length, 0)
  assert.equal(f.logs.length, 2)
})
