// 热词解释模块测试：不联网（fetch 用假的）。
// 跑法：AURABOT_PLUGIN_DIR=<插件目录> node --import ./scripts/plugin-env.mjs --test "modules/buzz-explain/test/*.test.mjs"

import test from 'node:test'
import assert from 'node:assert/strict'
import { parseBingHtml, bingUrl, decodeEntities, stripTags } from '../lib/bing.mjs'
import { DEFAULTS, normalize, searchBuzz } from '../index.mjs'

const SAMPLE = `<html><body>
<li class="b_algo" data-id iid=SERP.1><div class="b_tpcn"><a class="tilk" href="https://example.com/a">x</a></div>
<h2><a target="_blank" href="https://baike.example.com/item/1">奶蛙飞车 是什么梗</a></h2>
<div class="b_caption"><p class="b_lineclamp2">这是第一条摘要 &amp; 有转义</p></div></li>
<li class="b_algo" data-id iid=SERP.2>
<h2><a href="https://example.com/b">第二条</a></h2>
<div class="b_caption"><p>第二条的摘要内容</p></div></li>
<li class="b_algo"><h2><a href="https://example.com/c">第三条</a></h2></li>
</body></html>`

test('parseBingHtml：抠出标题/链接/摘要，条数受 limit 限制', () => {
  const hits = parseBingHtml(SAMPLE, 6)
  assert.equal(hits.length, 3)
  assert.equal(hits[0].title, '奶蛙飞车 是什么梗')
  assert.equal(hits[0].url, 'https://baike.example.com/item/1')
  assert.equal(hits[0].snippet, '这是第一条摘要 & 有转义')
  assert.equal(hits[2].snippet, '')
  assert.equal(parseBingHtml(SAMPLE, 2).length, 2)
  assert.equal(parseBingHtml('', 5).length, 0)
})

test('decodeEntities / stripTags：转义和标签都去掉', () => {
  assert.equal(decodeEntities('a &amp; b &#x4E2D; &#20013;'), 'a & b 中 中')
  assert.equal(stripTags('<b>奶</b> 蛙 飞车'), '奶 蛙 飞车')
})

test('bingUrl：中文词编码进 query', () => {
  const u = bingUrl('奶蛙飞车 是什么梗')
  assert.ok(u.startsWith('https://cn.bing.com/search?q='))
  assert.ok(u.includes(encodeURIComponent('奶蛙飞车')))
})

test('searchBuzz：假 fetch，返回解析好的结果；空词不发请求', async () => {
  const calls = []
  const fetchImpl = async (url, opt) => { calls.push({ url, opt }); return { ok: true, status: 200, text: async () => SAMPLE } }
  const hits = await searchBuzz('奶蛙飞车', { fetchImpl, suffix: ' 是什么梗', topN: 2 })
  assert.equal(hits.length, 2)
  assert.ok(calls[0].url.includes(encodeURIComponent('奶蛙飞车 是什么梗')))
  assert.equal((await searchBuzz('   ', { fetchImpl })).length, 0)
  const bad = async () => ({ ok: false, status: 429, text: async () => '' })
  await assert.rejects(() => searchBuzz('x', { fetchImpl: bad }), /HTTP 429/)
})

test('normalize：默认值和范围', () => {
  assert.equal(normalize({}).topN, DEFAULTS.topN)
  assert.equal(normalize({ topN: 99 }).topN, 8)
  assert.equal(normalize({ topN: 0 }).topN, 1)
  assert.equal(normalize({}).enabled, true)
  assert.equal(normalize({}).suffix, DEFAULTS.suffix)
})

test('setup：注册 explain_buzz 工具和 /梗 命令（关掉就没有工具）', async () => {
  const mod = (await import('../index.mjs')).default
  const made = { tools: [], cmds: [], rules: [] }
  const api = {
    settings: () => ({ ...DEFAULTS, enabled: true }),
    tool: (fn) => made.tools.push(fn),
    defineTool: (t) => t,
    command: (c) => made.cmds.push(c),
    rule: (fn) => made.rules.push(fn),
  }
  mod.setup(api)
  assert.equal(made.tools[0]({ level: 'full' }).length, 1)
  assert.equal(made.tools[0]({ level: 'social' }).length, 0)
  assert.equal(made.cmds[0].name, '梗')
  assert.ok(made.rules[0]().includes('explain_buzz'))
})
