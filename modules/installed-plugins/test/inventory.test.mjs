import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SCOPES,
  countInstalled,
  filterInstalled,
  normalizeMaxListed,
  normalizeModule,
  normalizeModules,
  readInstalledModules,
  renderInstalled,
  sortInstalled,
} from '../lib/inventory.mjs'

// 模拟 api.core.modules.status() 的返回，包含几种典型状态和多余的本机路径。
const RAW = [
  { id: 'stickers', name: '表情包', description: '收集、挑选和发送表情包', version: '1.0.0', builtin: true, builtinVersion: '1.0.0', hasUser: false, enabled: true, running: 'builtin', userDir: 'C:\\Users\\secret\\modules\\stickers', routes: ['/stickers'] },
  { id: 'sticker-kit', name: '表情进阶', description: '给表情加玩法', version: '1.0.0', builtin: false, hasUser: true, community: true, enabled: true, running: 'user', userDir: 'C:\\Users\\secret\\modules\\sticker-kit', tools: ['secret_tool'] },
  { id: 'my-note', name: '我的便签', description: '一个自己写的小工具', version: '0.2.0', builtin: false, hasUser: true, community: false, enabled: true, running: 'user' },
  { id: 'off-mod', name: '停用测试', description: '被主人关掉的社区模块', version: '1.0.0', builtin: false, hasUser: true, community: true, enabled: false, running: null },
  { id: 'broken', name: '坏插件', description: '启动会报错的模块', version: '1.0.0', builtin: false, hasUser: true, community: false, enabled: true, running: null, error: 'boom 启动失败' },
  { id: 'safe-mod', name: '安全模式测试', description: '安全模式下会被跳过', version: '1.0.0', builtin: false, hasUser: true, community: false, enabled: true, running: null, safeSkipped: true },
  { id: 'stopped-mod', name: '等待加载', description: '还没开始跑', version: '1.0.0', builtin: false, hasUser: true, community: false, enabled: true, running: null },
  { id: 'speakup', name: '主动搭话', description: '用户版出错后回退内置', version: '1.0.0', builtin: true, hasUser: true, community: true, enabled: true, running: 'builtin', fallback: true, error: '用户版本启动失败' },
]

test('constants and small helpers', () => {
  assert.deepEqual(SCOPES, ['all', 'installed', 'running', 'problems'])
  assert.equal(normalizeMaxListed(undefined), 80)
  assert.equal(normalizeMaxListed('25'), 25)
  assert.equal(normalizeMaxListed(1), 5)
  assert.equal(normalizeMaxListed(999), 200)
  assert.equal(normalizeMaxListed('abc'), 80)
  assert.equal(normalizeModule(null), null)
  assert.equal(normalizeModule({}), null)
  assert.equal(normalizeModule([]), null)
})

test('normalizeModules keeps the safe display fields and drops paths/internal lists', () => {
  const list = normalizeModules([...RAW, null, {}, { id: '' }, { id: 'stickers', name: '重复项' }])
  assert.equal(list.length, RAW.length)

  const stickers = list.find((m) => m.id === 'stickers')
  assert.equal(stickers.origin, 'builtin')
  assert.equal(stickers.originLabel, '内置')
  assert.equal(stickers.state, 'running')
  assert.equal(stickers.stateLabel, '运行中')
  assert.equal(stickers.enabled, true)
  assert.equal(stickers.error, '')
  assert.deepEqual(Object.keys(stickers).sort(), [
    'description', 'enabled', 'error', 'id', 'name', 'origin', 'originLabel', 'running', 'state', 'stateLabel', 'version',
  ])
  const serialized = JSON.stringify(list)
  assert.equal(serialized.includes('secret'), false)
  assert.equal(serialized.includes('secret_tool'), false)
  assert.equal(serialized.includes('userDir'), false)

  const kit = list.find((m) => m.id === 'sticker-kit')
  assert.equal(kit.origin, 'community')
  assert.equal(kit.originLabel, '社区安装')
  assert.equal(kit.state, 'running')

  const local = list.find((m) => m.id === 'my-note')
  assert.equal(local.origin, 'local')
  assert.equal(local.originLabel, '自写')

  assert.equal(list.find((m) => m.id === 'off-mod').state, 'disabled')
  assert.equal(list.find((m) => m.id === 'off-mod').stateLabel, '已停用')
  assert.equal(list.find((m) => m.id === 'broken').state, 'error')
  assert.equal(list.find((m) => m.id === 'broken').stateLabel, '启动失败')
  assert.equal(list.find((m) => m.id === 'broken').error, 'boom 启动失败')
  assert.equal(list.find((m) => m.id === 'safe-mod').state, 'safeSkipped')
  assert.equal(list.find((m) => m.id === 'safe-mod').stateLabel, '安全模式跳过')
  assert.equal(list.find((m) => m.id === 'stopped-mod').state, 'stopped')
  assert.equal(list.find((m) => m.id === 'stopped-mod').stateLabel, '未运行')

  const fallback = list.find((m) => m.id === 'speakup')
  assert.equal(fallback.origin, 'builtin')
  assert.equal(fallback.state, 'running')
  assert.equal(fallback.stateLabel, '运行中（已回退内置）')
  assert.equal(fallback.error, '用户版本启动失败')
})

test('normalizeModules tolerates non-array input', () => {
  assert.deepEqual(normalizeModules(null), [])
  assert.deepEqual(normalizeModules({}), [])
  assert.deepEqual(normalizeModules('nope'), [])
})

const NORMALIZED = normalizeModules(RAW)

test('filterInstalled filters by keyword across id, name and description', () => {
  assert.deepEqual(filterInstalled(NORMALIZED, { query: '表情' }).map((m) => m.id).sort(), ['sticker-kit', 'stickers'])
  assert.deepEqual(filterInstalled(NORMALIZED, { query: '表情 kit' }).map((m) => m.id), ['sticker-kit'])
  assert.deepEqual(filterInstalled(NORMALIZED, { query: 'STICKER' }).map((m) => m.id).sort(), ['sticker-kit', 'stickers'])
  assert.deepEqual(filterInstalled(NORMALIZED, { query: '一个不会命中的词' }), [])
  assert.equal(filterInstalled(NORMALIZED, { query: '   ' }).length, NORMALIZED.length)
})

test('filterInstalled applies includeBuiltin and scopes', () => {
  const all = filterInstalled(NORMALIZED, {})
  assert.equal(all.length, 8)

  const installed = filterInstalled(NORMALIZED, { scope: 'installed' })
  assert.equal(installed.some((m) => m.origin === 'builtin'), false)
  assert.deepEqual(installed.map((m) => m.id).sort(), ['broken', 'my-note', 'off-mod', 'safe-mod', 'sticker-kit', 'stopped-mod'])

  assert.deepEqual(filterInstalled(NORMALIZED, { scope: 'running' }).map((m) => m.id).sort(), ['my-note', 'speakup', 'sticker-kit', 'stickers'])
  assert.deepEqual(filterInstalled(NORMALIZED, { scope: 'problems' }).map((m) => m.id).sort(), ['broken', 'off-mod', 'safe-mod', 'stopped-mod'])

  const noBuiltin = filterInstalled(NORMALIZED, { includeBuiltin: false })
  assert.equal(noBuiltin.some((m) => m.origin === 'builtin'), false)
  assert.equal(noBuiltin.length, 6)

  // unknown scope behaves like all
  assert.equal(filterInstalled(NORMALIZED, { scope: 'does-not-exist' }).length, 8)
})

test('countInstalled and sortInstalled', () => {
  assert.deepEqual(countInstalled(NORMALIZED), { total: 8, running: 4, disabled: 1, problems: 3 })
  const sorted = sortInstalled(NORMALIZED)
  // Installed modules come before builtin ones, running ones before disabled/other.
  assert.equal(sorted.at(-1).id, 'speakup')
  assert.equal(sorted.at(-2).id, 'stickers')
  assert.equal(sorted[0].id, 'sticker-kit')
  assert.equal(sorted[1].id, 'my-note')
  assert.deepEqual(sorted.slice(2, 8).map((m) => m.state), ['disabled', 'safeSkipped', 'stopped', 'error', 'running', 'running'])
})

test('renderInstalled shows a readable grouped inventory with counts', () => {
  const text = renderInstalled(NORMALIZED, {})
  assert.match(text, /^已装插件清单（Aurabot 模块）：共 8 个（运行中 4 · 已停用 1 · 未运行或出错 3）/)
  assert.match(text, /自己装的（6 个）/)
  assert.match(text, /内置模块（2 个）/)
  assert.match(text, /表情进阶（sticker-kit） · 社区安装 · v1\.0\.0 · 运行中 — 给表情加玩法/)
  assert.match(text, /表情包（stickers） · 内置 · v1\.0\.0 · 运行中 — 收集、挑选和发送表情包/)
  assert.match(text, /坏插件（broken） · 自写 · v1\.0\.0 · 启动失败 — 启动会报错的模块 ｜ 错误：boom 启动失败/)
  assert.match(text, /安全模式测试（safe-mod） · 自写 · v1\.0\.0 · 安全模式跳过/)
  assert.match(text, /主动搭话（speakup） · 内置 · v1\.0\.0 · 运行中（已回退内置）/)
  assert.equal(text.includes('secret'), false)
  assert.equal(text.includes('userDir'), false)
})

test('renderInstalled applies keyword, scope, includeBuiltin and truncation', () => {
  const filtered = renderInstalled(NORMALIZED, { query: '表情' })
  assert.match(filtered, /^匹配「表情」的已装插件（Aurabot 模块）：共 2 个（运行中 2 · 已停用 0 · 未运行或出错 0）/)
  assert.match(filtered, /sticker-kit/)
  assert.match(filtered, /stickers/)
  assert.equal(filtered.includes('我的便签'), false)

  const installedOnly = renderInstalled(NORMALIZED, { scope: 'installed', includeBuiltin: false })
  assert.match(installedOnly, /筛选：只看另外安装的（社区安装或自写）；不含内置模块/)
  assert.equal(installedOnly.includes('内置模块（'), false)
  assert.equal(installedOnly.includes('（stickers）'), false)

  const problems = renderInstalled(NORMALIZED, { scope: 'problems' })
  assert.match(problems, /共 4 个（运行中 0 · 已停用 1 · 未运行或出错 3）/)
  assert.equal(problems.includes('（stickers）'), false)

  const empty = renderInstalled(NORMALIZED, { query: '根本没有这个' })
  assert.match(empty, /^匹配「根本没有这个」的已装插件（Aurabot 模块）：共 0 个/)
  assert.match(empty, /没有找到匹配的插件。/)

  const truncated = renderInstalled(NORMALIZED, { maxListed: 5 })
  assert.match(truncated, /还有 3 个没列出/)
  assert.equal((truncated.match(/^- /gm) || []).length, 5)
})

test('renderInstalled handles an empty inventory', () => {
  const text = renderInstalled([], {})
  assert.match(text, /^已装插件清单（Aurabot 模块）：共 0 个/)
  assert.match(text, /没有找到匹配的插件。/)
})

test('readInstalledModules reads api.core.modules.status and handles failures', () => {
  const ok = readInstalledModules({ core: { modules: { status: () => RAW } } })
  assert.equal(ok.ok, true)
  assert.equal(ok.modules.length, RAW.length)

  const missing = readInstalledModules({})
  assert.equal(missing.ok, false)
  assert.match(missing.message, /不支持读取/)

  const old = readInstalledModules({ core: { modules: { list: () => [] } } })
  assert.equal(old.ok, false)
  assert.match(old.message, /缺少 modules\.status/)

  const boom = readInstalledModules({ core: { modules: { status: () => { throw new Error('registry exploded') } } } })
  assert.equal(boom.ok, false)
  assert.match(boom.message, /读取已装插件清单失败：registry exploded/)
})
