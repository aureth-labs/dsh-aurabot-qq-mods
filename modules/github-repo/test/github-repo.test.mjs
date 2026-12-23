// GitHub 仓库访问模块测试：不联网（fetch 用假的）、不写文件。
// 跑法：AURABOT_PLUGIN_DIR=<插件目录> node --import ./scripts/plugin-env.mjs --test "modules/github-repo/test/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'
import mod, { DEFAULTS, parseRepo, normalize, explainStatus, listDir, readFile, searchCode } from '../index.mjs'

test('parseRepo：owner/name、网址、带 .git 都认；乱写的返回空', () => {
  assert.equal(parseRepo('aureth-labs/dsh-aurabot-qq-mods'), 'aureth-labs/dsh-aurabot-qq-mods')
  assert.equal(parseRepo('https://github.com/aureth-labs/dsh-aurabot-qq-mods'), 'aureth-labs/dsh-aurabot-qq-mods')
  assert.equal(parseRepo('git@github.com:aureth-labs/dsh-aurabot-qq-mods.git'), 'aureth-labs/dsh-aurabot-qq-mods')
  assert.equal(parseRepo('aureth-labs/dsh-aurabot-qq-mods.git'), 'aureth-labs/dsh-aurabot-qq-mods')
  assert.equal(parseRepo('只有一半'), '')
  assert.equal(parseRepo(''), '')
})

test('normalize：enabled 默认开；token 去空格', () => {
  assert.equal(normalize({}).enabled, true)
  assert.equal(normalize({ token: '  abc  ' }).token, 'abc')
  assert.equal(normalize({ repo: 'https://github.com/a/b' }).repo, 'a/b')
})

test('explainStatus：401/403/404 翻成人话', () => {
  assert.ok(explainStatus(401).includes('令牌无效'))
  assert.ok(explainStatus(403, 'API rate limit exceeded').includes('限流'))
  assert.ok(explainStatus(403, '').includes('没权限'))
  assert.ok(explainStatus(404).includes('没找到'))
})

test('listDir：列目录，带 Authorization 头，目录/文件有标记', async () => {
  let seen = null
  const fetchImpl = async (url, opt) => {
    seen = { url, opt }
    return { ok: true, status: 200, text: async () => JSON.stringify([
      { type: 'dir', path: 'modules' },
      { type: 'file', path: 'README.md', size: 123 },
    ]) }
  }
  const r = await listDir({ repo: 'a/b', path: '', token: 'tok', fetchImpl })
  assert.ok(seen.url.endsWith('/repos/a/b/contents/'))
  assert.equal(seen.opt.headers.Authorization, 'Bearer tok')
  assert.equal(r.count, 2)
  assert.ok(r.text.includes('d/ modules'))
  assert.ok(r.text.includes('f  README.md (123B)'))
})

test('readFile：base64 解码；截断要到 12000 字；目录会报错', async () => {
  const big = '甲'.repeat(13000)
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({
    type: 'file', size: big.length, encoding: 'base64',
    content: Buffer.from(big).toString('base64').replace(/(.{60})/g, '$1\n'),
  }) })
  const r = await readFile({ repo: 'a/b', path: 'x.md', token: 't', fetchImpl })
  assert.equal(r.text.length, 12000)
  assert.equal(r.cut, true)

  const dirFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify([{ type: 'file' }]) })
  await assert.rejects(() => readFile({ repo: 'a/b', path: 'modules', token: 't', fetchImpl: dirFetch }), /文件夹/)
})

test('searchCode：带 repo 会把 repo: 拼进查询；不带就全站', async () => {
  let url = ''
  const fetchImpl = async (u) => { url = u; return { ok: true, status: 200, text: async () => JSON.stringify({ total_count: 1, items: [{ repository: { full_name: 'a/b' }, path: 'lib/x.mjs' }] }) } }
  const r = await searchCode({ q: 'defineTool', repo: 'a/b', token: 't', fetchImpl })
  assert.ok(decodeURIComponent(url).includes('defineTool repo:a/b'))
  assert.equal(r.total, 1)
  assert.ok(r.text.includes('a/b lib/x.mjs'))
  await searchCode({ q: 'defineTool', token: 't', fetchImpl })
  assert.ok(!decodeURIComponent(url).includes('repo:'))
})

test('出错：404 会抛出翻好的话', async () => {
  const fetchImpl = async () => ({ ok: false, status: 404, text: async () => '{"message":"Not Found"}' })
  await assert.rejects(() => listDir({ repo: 'a/b', token: 't', fetchImpl }), /没找到/)
})

// ── fake api ────────────────────────────────────────────────

function fakeApi(initial = {}) {
  let store = { ...mod.defaults, ...initial }
  const tools = []
  const cmds = []
  const rules = []
  const api = {
    id: 'github-repo',
    settings: () => ({ ...store }),
    saveSettings: (patch) => { store = { ...store, ...patch } },
    config: () => ({ enabled: true, dryRun: false }),
    tool: (fn) => { tools.push(fn) },
    defineTool: (t) => t,
    rule: (fn) => { rules.push(fn) },
    command: (c) => { cmds.push(c) },
    __tools: tools, __cmds: cmds, __rules: rules,
  }
  return api
}

test('setup：没填 token 不给工具；填了也只在主人私聊给', () => {
  const a = fakeApi()
  mod.setup(a)
  assert.deepEqual(a.__tools[0]({ chat: { kind: 'private' }, level: 'full' }), [])
  assert.equal(a.__rules[0](), '')

  const b = fakeApi({ token: 't' })
  mod.setup(b)
  assert.equal(b.__tools[0]({ chat: { kind: 'group' }, level: 'social' }).length, 0)
  assert.equal(b.__tools[0]({ chat: { kind: 'private' }, level: 'full' }).length, 3)
  assert.ok(b.__rules[0]().includes('github_read'))
})

test('setup：/gh 有摘要，令牌只显示位数', () => {
  const b = fakeApi({ token: 'abcdef1234', repo: 'a/b' })
  mod.setup(b)
  const cmd = b.__cmds[0]
  assert.equal(cmd.name, 'gh')
  const out = cmd.run()
  assert.ok(out.includes('已填（10 位）'))
  assert.ok(out.includes('a/b'))
  assert.ok(!out.includes('abcdef1234'))
})
