// 仓库与远程同步测试（全部用临时目录和假 fetch，不联网）
import assert from 'node:assert'
import test from 'node:test'
import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { checkRemoteUrl, createGuideStore, typeOfKey, validateDataset } from '../lib/store.mjs'

const tempDir = () => mkdtempSync(join(tmpdir(), 'game-guide-'))

const PUBLIC_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }]

test('typeOfKey 认得常见中英文键名', () => {
  assert.equal(typeOfKey('tasks'), 'task')
  assert.equal(typeOfKey('任务'), 'task')
  assert.equal(typeOfKey('recipes'), 'recipe')
  assert.equal(typeOfKey('菜谱'), 'recipe')
  assert.equal(typeOfKey('levels'), 'level')
  assert.equal(typeOfKey('guides'), 'guide')
  assert.equal(typeOfKey('items'), 'item')
  assert.equal(typeOfKey(''), 'data')
})

test('validateDataset 校验结构', () => {
  assert.equal(validateDataset(null).ok, false)
  assert.equal(validateDataset([]).ok, false)
  assert.equal(validateDataset({ name: 'x' }).ok, false)
  assert.equal(validateDataset({ tasks: { a: 1 } }).ok, false)
  assert.equal(validateDataset({ tasks: [1, 2] }).ok, false)
  const ok = validateDataset({ tasks: [{ name: 'a' }, '纯文本'], recipes: [] })
  assert.equal(ok.ok, true)
  assert.equal(ok.count, 2)
})

test('checkRemoteUrl 拒绝危险地址', async () => {
  assert.equal((await checkRemoteUrl('ftp://example.com/a.json', PUBLIC_LOOKUP)).ok, false)
  assert.equal((await checkRemoteUrl('https://user:pass@example.com/a.json', PUBLIC_LOOKUP)).ok, false)
  assert.equal((await checkRemoteUrl('http://localhost/a.json', PUBLIC_LOOKUP)).ok, false)
  assert.equal((await checkRemoteUrl('http://127.0.0.1/a.json', PUBLIC_LOOKUP)).ok, false)
  assert.equal((await checkRemoteUrl('http://10.0.0.5/a.json', PUBLIC_LOOKUP)).ok, false)
  assert.equal((await checkRemoteUrl('http://[::1]/a.json', PUBLIC_LOOKUP)).ok, false)
  const privateDns = await checkRemoteUrl('https://evil.example.com/a.json', async () => [{ address: '192.168.1.10', family: 4 }])
  assert.equal(privateDns.ok, false)
  assert.ok(privateDns.error.includes('内网'))
  const good = await checkRemoteUrl('https://example.com/data.json', PUBLIC_LOOKUP)
  assert.equal(good.ok, true)
})

test('导入 JSON、导入攻略文档并都能搜到', () => {
  const dir = tempDir()
  const store = createGuideStore(dir, { settings: () => ({ enabled: true, maxResults: 5, maxResultChars: 4000 }) })

  const bad = store.addJson('bad', '{ not json')
  assert.equal(bad.ok, false)
  assert.ok(bad.message.includes('解析失败'))
  assert.equal(store.addJson('obj', JSON.stringify({ name: 'x' })).ok, false)

  const imported = store.addJson('云穹港数据', JSON.stringify({
    tasks: [{ id: 'port-delivery-1', name: '云穹港送货任务', npc: '货栈老板', goods: ['海盐 2 份'] }],
    recipes: [{ name: '海风炖鱼', level: '厨艺 10 级' }],
  }))
  assert.equal(imported.ok, true)
  assert.ok(imported.file.startsWith('data/'))

  const guide = store.addGuide('厨艺等级怎么看', '角色菜单 → 生活技能 → 厨艺')
  assert.equal(guide.ok, true)
  assert.ok(guide.file.startsWith('guides/'))
  const raw = readFileSync(join(dir, guide.file), 'utf8')
  assert.ok(raw.startsWith('# 厨艺等级怎么看'), '没有 # 标题时应自动补上')

  const r = store.search('云穹港 送货任务')
  assert.equal(r.ok, true)
  assert.ok(r.message.includes('云穹港送货任务'))
  assert.ok(r.message.includes('task:port-delivery-1'))

  const r2 = store.search('厨艺等级')
  assert.ok(r2.message.includes('guide:厨艺等级怎么看') || r2.message.includes('厨艺等级怎么看'))

  const r3 = store.search('', {})
  assert.equal(r3.ok, false)

  const got = store.get('task:port-delivery-1')
  assert.equal(got.ok, true)
  assert.ok(got.message.includes('货栈老板'))
  assert.ok(got.message.includes('来源：data/'))

  const st = store.stats()
  assert.equal(st.entries, 3)
  assert.equal(st.byType.task, 1)
  assert.equal(st.byType.recipe, 1)
  assert.equal(st.byType.guide, 1)
  assert.equal(st.files.length, 2)
})

test('删除文件只允许 data/*.json 或 guides/*.md|txt', () => {
  const dir = tempDir()
  const store = createGuideStore(dir, {})
  store.addGuide('临时攻略', '内容')
  assert.equal(store.deleteFile('../secret.json').ok, false)
  assert.equal(store.deleteFile('data/../meta.json').ok, false)
  assert.equal(store.deleteFile('guides/不存在.md').ok, false)
  const ok = store.deleteFile('guides/临时攻略.md')
  assert.equal(ok.ok, true)
  assert.equal(existsSync(join(dir, 'guides', '临时攻略.md')), false)
})

test('损坏的 JSON 文件被跳过并记警告，不影响其它数据', () => {
  const dir = tempDir()
  mkdirSync(join(dir, 'data'), { recursive: true })
  writeFileSync(join(dir, 'data', 'broken.json'), '{ oops', 'utf8')
  const store = createGuideStore(dir, {})
  store.addJson('ok', JSON.stringify({ tasks: [{ name: '正常任务' }] }))
  const warnings = []
  const store2 = createGuideStore(dir, { log: { warn: (m) => warnings.push(m) } })
  const r = store2.search('正常任务')
  assert.equal(r.ok, true)
  assert.ok(r.message.includes('正常任务'))
  store2.stats()
  assert.ok(warnings.some((w) => w.includes('broken.json')))
})

test('远程同步：成功写 data/remote.json 和 meta.json，拒绝重定向和超大响应', async () => {
  const dir = tempDir()
  let mode = 'ok'
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    if (mode === 'redirect') return { status: 302, ok: false, headers: { get: () => null }, text: async () => '' }
    if (mode === 'big') {
      return {
        status: 200,
        ok: true,
        headers: { get: (k) => (k.toLowerCase() === 'content-length' ? String(9 * 1024 * 1024) : null) },
        text: async () => '',
      }
    }
    return {
      status: 200,
      ok: true,
      headers: { get: (k) => (k.toLowerCase() === 'content-length' ? null : null) },
      text: async () => JSON.stringify({ tasks: [{ name: '远程送货任务', npc: '码头管理员' }] }),
    }
  }
  const settingsVar = { enabled: true, remoteUrl: 'https://example.com/game-data.json' }
  const store = createGuideStore(dir, {
    settings: () => settingsVar,
    fetchImpl,
    lookupImpl: PUBLIC_LOOKUP,
  })

  const noUrl = createGuideStore(tempDir(), { settings: () => ({}) })
  const r0 = await noUrl.syncRemote()
  assert.equal(r0.ok, false)
  assert.ok(r0.message.includes('还没有配置'))

  mode = 'redirect'
  const r1 = await store.syncRemote()
  assert.equal(r1.ok, false)
  assert.ok(r1.message.includes('重定向'))

  mode = 'big'
  const r2 = await store.syncRemote()
  assert.equal(r2.ok, false)
  assert.ok(r2.message.includes('太大'))

  mode = 'ok'
  const r3 = await store.syncRemote()
  assert.equal(r3.ok, true)
  assert.ok(r3.message.includes('1 条'))
  assert.ok(existsSync(join(dir, 'data', 'remote.json')))
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8'))
  assert.ok(meta.lastSync)
  assert.equal(meta.entries, 1)
  const search = store.search('远程送货任务')
  assert.ok(search.message.includes('码头管理员'))
  // 只 GET 配置的地址，不带 cookie，不自动跟重定向
  const last = calls[calls.length - 1]
  assert.equal(last.url, 'https://example.com/game-data.json')
  assert.equal(last.init.redirect, 'manual')
  assert.equal(last.init.credentials, 'omit')
  assert.equal(last.init.method, 'GET')
})
