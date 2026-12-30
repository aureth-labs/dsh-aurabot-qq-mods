import test from 'node:test'
import assert from 'node:assert/strict'
import { createBiliApi, normalizeSubtitleUrl, wbiSign } from '../lib/bili.mjs'
import { BVID, TRACKS, VIEW, fakeFetch, jsonResponse } from './fake.mjs'

test('WBI 签名带 wts 和 32 位 w_rid，时间变了签名也变', () => {
  const img = '0123456789abcdef0123456789abcdef'
  const sub = 'fedcba9876543210fedcba9876543210'
  const first = wbiSign({ bvid: BVID }, img, sub, 1700000000000)
  assert.match(first, /^bvid=BV1Gf4y1y7wc&wts=1700000000&w_rid=[0-9a-f]{32}$/)
  const second = wbiSign({ bvid: BVID }, img, sub, 1700000001000)
  assert.notEqual(first, second)
})

test('字幕地址统一成 https，只允许 B 站域名', () => {
  assert.equal(
    normalizeSubtitleUrl('http://aisubtitle.hdslb.com/bfs/subtitle/cc.json?auth_key=a'),
    'https://aisubtitle.hdslb.com/bfs/subtitle/cc.json?auth_key=a',
  )
  assert.equal(normalizeSubtitleUrl('//aisubtitle.hdslb.com/bfs/subtitle/cc.json'), 'https://aisubtitle.hdslb.com/bfs/subtitle/cc.json')
  assert.equal(normalizeSubtitleUrl('https://evil.example/x.json'), '')
  assert.equal(normalizeSubtitleUrl('https://hdslb.com.evil.example/x.json'), '')
  assert.equal(normalizeSubtitleUrl('javascript:alert(1)'), '')
})

test('view 走匿名 buvid + WBI 签名，不读 Cookie', async () => {
  const calls = []
  const api = createBiliApi({ fetchImpl: fakeFetch({ calls }) })
  const video = await api.view({ bvid: BVID })
  assert.equal(video.title, VIEW.title)
  assert.equal(video.desc, VIEW.desc)
  assert.equal(video.ownerName, VIEW.owner.name)
  assert.equal(video.pages.length, 2)
  assert.equal(video.url, 'https://www.bilibili.com/video/' + BVID)

  const wbiCall = calls.find((call) => call.url.includes('/x/web-interface/wbi/view'))
  assert.ok(wbiCall)
  assert.match(wbiCall.url, /w_rid=[0-9a-f]{32}/)
  assert.match(wbiCall.url, /wts=\d+/)
  assert.equal(wbiCall.headers.cookie, 'buvid3=anon-buvid')
  assert.doesNotMatch(wbiCall.headers.cookie, /SESSDATA|bili_jct/i)
})

test('wbi/view 失败时退回旧 view 接口', async () => {
  const calls = []
  const api = createBiliApi({ fetchImpl: fakeFetch({ calls, failWbiView: true }) })
  const video = await api.view({ bvid: BVID })
  assert.equal(video.title, VIEW.title)
  assert.ok(calls.some((call) => /\/x\/web-interface\/view\?bvid=/.test(call.url)))
})

test('B 站错误码变成能看懂的失败原因', async () => {
  const api = createBiliApi({
    fetchImpl: async (url) => {
      if (String(url).includes('/x/frontend/finger/spi')) return jsonResponse({ code: 0, data: { b_3: 'buvid' } })
      if (String(url).includes('/x/web-interface/nav')) {
        return jsonResponse({ code: -101, data: { wbi_img: { img_url: 'a.png', sub_url: 'b.png' } } })
      }
      return jsonResponse({ code: -404, message: '啥都木有' })
    },
  })
  await assert.rejects(() => api.view({ bvid: BVID }), /视频不存在或不可见/)
})

test('接口返回非 JSON 时给出风控提示', async () => {
  const api = createBiliApi({
    fetchImpl: async (url) => {
      if (String(url).includes('/x/frontend/finger/spi')) return jsonResponse({ code: 0, data: { b_3: 'buvid' } })
      if (String(url).includes('/x/web-interface/nav')) {
        return jsonResponse({ code: -101, data: { wbi_img: { img_url: 'a.png', sub_url: 'b.png' } } })
      }
      return { status: 412, json: async () => { throw new Error('not json') } }
    },
  })
  await assert.rejects(() => api.view({ bvid: BVID }), /非 JSON/)
})

test('subtitleTracks 用弹幕元数据接口拿字幕轨（aid + oid + type=1）', async () => {
  const calls = []
  const api = createBiliApi({ fetchImpl: fakeFetch({ calls }) })
  const tracks = await api.subtitleTracks({ aid: VIEW.aid, bvid: BVID, cid: 1001 })
  assert.equal(tracks.length, TRACKS.length)
  const call = calls.find((item) => item.url.includes('/x/v2/dm/view'))
  const url = new URL(call.url)
  assert.equal(url.searchParams.get('aid'), String(VIEW.aid))
  assert.equal(url.searchParams.get('oid'), '1001')
  assert.equal(url.searchParams.get('type'), '1')
})

test('dm/view 失败时退回 player/v2', async () => {
  const calls = []
  const fallback = fakeFetch({ calls })
  const api = createBiliApi({
    fetchImpl: async (url, options) => {
      if (String(url).includes('/x/v2/dm/view')) return jsonResponse({ code: -400, message: '请求错误' })
      return fallback(url, options)
    },
  })
  const tracks = await api.subtitleTracks({ aid: VIEW.aid, bvid: BVID, cid: 1001 })
  assert.equal(tracks.length, TRACKS.length)
  assert.ok(calls.some((call) => call.url.includes('/x/player/v2')))
})

test('字幕 JSON 正常下载；非 B 站地址拒绝下载', async () => {
  const api = createBiliApi({ fetchImpl: fakeFetch() })
  const body = await api.subtitle(TRACKS[0])
  assert.equal(body[0].content, 'AI 字幕')
  await assert.rejects(() => api.subtitle({ subtitle_url: 'https://evil.example/x.json' }), /不是 B 站的/)
})

test('短链只跟跳转地址，不读落地页', async () => {
  const calls = []
  const api = createBiliApi({ fetchImpl: fakeFetch({ calls }) })
  const finalUrl = await api.resolveShortLink('https://b23.tv/AbC123')
  assert.equal(finalUrl, 'https://www.bilibili.com/video/' + BVID + '?p=2')
  const follow = calls.find((call) => call.url.startsWith('https://b23.tv/'))
  assert.equal(follow.redirect, 'manual')
  assert.equal(calls.some((call) => call.url.includes('www.bilibili.com')), false)
})
