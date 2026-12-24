// 模块入口接线测试（mock 宿主 api，零联网）
import assert from 'node:assert'
import test from 'node:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mod from '../index.mjs'

const dir = mkdtempSync(join(tmpdir(), 'game-guide-index-'))
const routes = {}
const commands = []
let toolBuilder = null
let ruleFn = null
let settingsVar = { enabled: true, remoteUrl: '', maxResults: 5, maxResultChars: 4000, allowInGroup: true }

const api = {
  dataDir: () => dir,
  settings: () => ({ ...settingsVar }),
  saveSettings: (patch) => { Object.assign(settingsVar, patch) },
  log: { info() {}, warn() {}, error() {} },
  tool: (fn) => { toolBuilder = fn },
  defineTool: (p) => p,
  command: (c) => { commands.push(c) },
  rule: (fn) => { ruleFn = fn },
  route: (p, fn, opts) => { routes[p] = { fn, opts } },
}

const hooks = mod.setup(api)

test('模块元信息与必需字段一致', () => {
  assert.equal(mod.id, 'game-guide')
  assert.equal(mod.version, '1.0.0')
  assert.equal(mod.api, 1)
  assert.ok(mod.panel)
  assert.ok(Array.isArray(mod.settings) && mod.settings.length >= 5)
  assert.ok(typeof mod.setup === 'function')
})

test('工具按会话权限开放：系统会话和关掉群聊不给工具', () => {
  const priv = { chat: { kind: 'private', chatId: 'p1', userId: 'u1' }, level: 'full', sessionId: 's1' }
  const group = { chat: { kind: 'group', chatId: 'g1', groupId: 'g1' }, level: 'social', sessionId: 's2' }
  const system = { chat: { kind: 'system', chatId: 'system:autotelic' }, level: 'full', sessionId: 's3' }

  const names = (where) => (toolBuilder(where) || []).map((t) => t.name).sort()
  assert.deepEqual(names(priv), ['game_guide_get', 'game_guide_search', 'game_guide_sync'])
  assert.deepEqual(names(group), ['game_guide_get', 'game_guide_search'])
  assert.deepEqual(names(system), [])
  assert.deepEqual(names({ chat: { kind: 'private', chatId: 'p1' }, level: 'chat' }), [])

  settingsVar = { ...settingsVar, allowInGroup: false }
  assert.deepEqual(names(group), [])
  assert.deepEqual(names(priv), ['game_guide_get', 'game_guide_search', 'game_guide_sync'])
  settingsVar = { ...settingsVar, allowInGroup: true }

  settingsVar = { ...settingsVar, enabled: false }
  assert.deepEqual(names(priv), [])
  settingsVar = { ...settingsVar, enabled: true }
})

test('路由带 panel 授权，导入 JSON 后工具能查到', async () => {
  assert.equal(routes['/state'].opts.access, 'panel')
  assert.equal(routes['/addJson'].opts.access, 'panel')

  const imported = await routes['/addJson'].fn({
    __body: {
      name: '云穹港数据',
      content: JSON.stringify({
        tasks: [{ id: 'port-delivery-1', name: '云穹港送货任务', npc: '货栈老板', goods: ['海盐 2 份'] }],
        recipes: [{ name: '海风炖鱼', level: '厨艺 10 级' }],
      }),
    },
  })
  assert.equal(imported.ok, true)

  const tools = toolBuilder({ chat: { kind: 'private', chatId: 'p1' }, level: 'full' })
  const searchTool = tools.find((t) => t.name === 'game_guide_search')
  const getTool = tools.find((t) => t.name === 'game_guide_get')
  assert.ok(searchTool && getTool)

  const found = await searchTool.execute({ query: '云穹港 送货任务' })
  assert.equal(found.ok, true)
  assert.ok(found.message.includes('云穹港送货任务'))

  const got = await getTool.execute({ id: 'task:port-delivery-1' })
  assert.equal(got.ok, true)
  assert.ok(got.message.includes('货栈老板'))

  const empty = await searchTool.execute({ query: '豆腐' })
  assert.equal(empty.ok, true)
  assert.ok(empty.message.includes('没有查到'))

  const missing = await getTool.execute({})
  assert.equal(missing.ok, false)
})

test('攻略文档路由与删除路由', async () => {
  const saved = await routes['/addGuide'].fn({ __body: { title: '厨艺等级怎么看', text: '角色菜单 → 生活技能 → 厨艺' } })
  assert.equal(saved.ok, true)
  const st = await routes['/state'].fn()
  assert.equal(st.ok, true)
  assert.ok(st.files.some((f) => f.path.startsWith('guides/')))
  const del = await routes['/deleteFile'].fn({ __body: { path: '../evil.json' } })
  assert.equal(del.ok, false)
  const okDel = await routes['/deleteFile'].fn({ __body: { path: saved.file } })
  assert.equal(okDel.ok, true)
})

test('同步命令与工具：没配远程地址时给出提示', async () => {
  const cmdSync = commands.find((c) => c.name === '攻略同步')
  const cmdState = commands.find((c) => c.name === '攻略状态')
  assert.ok(cmdSync && cmdState)
  const r = await cmdSync.run('')
  assert.ok(r.includes('同步失败'))
  assert.ok(r.includes('还没有配置远程数据地址'))
  const st = await cmdState.run('')
  assert.ok(st.includes('游戏攻略库：共 2 条'))

  const tools = toolBuilder({ chat: { kind: 'private', chatId: 'p1' }, level: 'full' })
  const syncTool = tools.find((t) => t.name === 'game_guide_sync')
  const r2 = await syncTool.execute({})
  assert.equal(r2.ok, false)
  assert.ok(r2.message.includes('还没有配置'))

  // 内网地址会被 checkRemoteUrl 直接拒绝，不会发起任何网络请求
  settingsVar = { ...settingsVar, remoteUrl: 'http://127.0.0.1/data.json' }
  const r3 = await routes['/sync'].fn()
  assert.equal(r3.ok, false)
  assert.ok(r3.message.includes('本机或内网'))
  settingsVar = { ...settingsVar, remoteUrl: '' }
})

test('规则按设置拼接', () => {
  assert.ok(ruleFn('private').includes('game_guide_search'))
  assert.ok(ruleFn('social').includes('游戏攻略库'))
  settingsVar = { ...settingsVar, allowInGroup: false }
  assert.equal(ruleFn('social'), '')
  assert.ok(ruleFn('private').length > 0)
  settingsVar = { ...settingsVar, enabled: false }
  assert.equal(ruleFn('private'), '')
  settingsVar = { ...settingsVar, enabled: true, allowInGroup: true }
})

test('导出 hooks 可调用', () => {
  assert.equal(typeof hooks.search, 'function')
  assert.equal(typeof hooks.get, 'function')
  assert.equal(typeof hooks.stats, 'function')
  assert.ok(hooks.stats().entries >= 2)
})
