import test from 'node:test'
import assert from 'node:assert/strict'
import { readBiliVideo } from '../lib/bilibili.mjs'

const WBI_IMG = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png'
const WBI_SUB = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png'

function jsonResponse(body) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function defaultView() {
  return {
    code: 0,
    data: {
      bvid: 'BV1RCHW62EGc',
      aid: 12345678,
      cid: 111,
      title: '帮你整理爆炸的B站收藏夹！',
      desc: '这里是视频简介',
      duration: 125,
      owner: { name: '测试UP主' },
      stat: { view: 100, like: 20, reply: 3 },
      pages: [
        { page: 1, cid: 111, part: 'P1' },
        { page: 2, cid: 222, part: 'P2' },
      ],
    },
  }
}

function defaultPlayer() {
  return {
    code: 0,
    data: {
      need_login_subtitle: false,
      subtitle: {
        subtitles: [
          {
            lan: 'zh-CN',
            lan_doc: '中文',
            subtitle_url: '//i0.hdslb.com/bfs/subtitle/zh.json',
          },
        ],
      },
    },
  }
}

function makeFetch(options = {}) {
  const calls = []
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init })
    const target = new URL(String(url))
    if (target.hostname === 'b23.tv') {
      return new Response(null, {
        status: 302,
        headers: { location: options.redirect || 'https://www.bilibili.com/video/BV1RCHW62EGc/?p=2' },
      })
    }
    if (target.pathname === '/x/web-interface/view') return jsonResponse(options.view ?? defaultView())
    if (target.pathname === '/x/web-interface/nav') {
      return jsonResponse({ code: -101, data: { wbi_img: { img_url: WBI_IMG, sub_url: WBI_SUB } } })
    }
    if (target.pathname === '/x/player/wbi/v2') return jsonResponse(options.player ?? defaultPlayer())
    if (target.hostname === 'i0.hdslb.com') {
      if (options.subtitleResponse) return options.subtitleResponse(target, init)
      return jsonResponse(options.subtitle ?? { body: [{ content: '第一句' }, { content: '第二句' }] })
    }
    throw new Error(`unexpected request ${url}`)
  }
  return { calls, fetchImpl }
}

test('解析 BV 链接并读取分P的简介与字幕', async () => {
  const { calls, fetchImpl } = makeFetch()
  const result = await readBiliVideo('https://www.bilibili.com/video/BV1RCHW62EGc/?p=2', {
    cookie: 'SESSDATA=test',
    timeoutMs: 5000,
    fetchImpl,
  })

  assert.equal(result.page, 2)
  assert.equal(result.pageCount, 2)
  assert.equal(result.partTitle, 'P2')
  assert.equal(result.title, '帮你整理爆炸的B站收藏夹！')
  assert.equal(result.subtitle.status, 'ok')
  assert.equal(result.subtitle.text, '第一句\n第二句')

  const viewCall = calls.find((call) => new URL(call.url).pathname === '/x/web-interface/view')
  const playerCall = calls.find((call) => new URL(call.url).pathname === '/x/player/wbi/v2')
  const subtitleCall = calls.find((call) => new URL(call.url).hostname === 'i0.hdslb.com')
  assert.equal(viewCall.init.headers.Cookie, undefined)
  assert.equal(playerCall.init.headers.Cookie, 'SESSDATA=test')
  assert.equal(subtitleCall.init.headers.Cookie, undefined)
})

test('解析 b23 短链跳转，且短链请求不带 Cookie', async () => {
  const { calls, fetchImpl } = makeFetch()
  const result = await readBiliVideo('https://b23.tv/abc123', {
    cookie: 'SESSDATA=test',
    timeoutMs: 5000,
    fetchImpl,
  })

  assert.equal(result.page, 2)
  assert.equal(result.partTitle, 'P2')
  const shortCall = calls.find((call) => new URL(call.url).hostname === 'b23.tv')
  assert.equal(shortCall.init.redirect, 'manual')
  assert.equal(shortCall.init.headers.Cookie, undefined)
})

test('未登录时把字幕标记为需要登录', async () => {
  const { fetchImpl } = makeFetch({
    player: {
      code: 0,
      data: { need_login_subtitle: true, subtitle: { subtitles: [] } },
    },
  })
  const result = await readBiliVideo('BV1RCHW62EGc', { timeoutMs: 5000, fetchImpl })
  assert.equal(result.subtitle.status, 'need_login')
  assert.equal(result.cookieProvided, false)
})

test('字幕接口没有提供字幕时标记为 none', async () => {
  const { fetchImpl } = makeFetch({
    player: {
      code: 0,
      data: { need_login_subtitle: false, subtitle: { subtitles: [] } },
    },
  })
  const result = await readBiliVideo('BV1RCHW62EGc', { timeoutMs: 5000, fetchImpl })
  assert.equal(result.subtitle.status, 'none')
})

test('字幕下载失败时仍然返回视频基本信息', async () => {
  const { fetchImpl } = makeFetch({
    subtitleResponse: () => new Response('oops', { status: 500 }),
  })
  const result = await readBiliVideo('BV1RCHW62EGc', { timeoutMs: 5000, fetchImpl })
  assert.equal(result.title, '帮你整理爆炸的B站收藏夹！')
  assert.equal(result.subtitle.status, 'error')
  assert.match(result.subtitle.error, /HTTP 500/)
})

test('拒绝读取非 B站域名的字幕地址', async () => {
  const { calls, fetchImpl } = makeFetch({
    player: {
      code: 0,
      data: {
        need_login_subtitle: false,
        subtitle: {
          subtitles: [
            {
              lan: 'zh-CN',
              lan_doc: '中文',
              subtitle_url: 'https://evil.example/subtitle.json',
            },
          ],
        },
      },
    },
  })
  const result = await readBiliVideo('BV1RCHW62EGc', { timeoutMs: 5000, fetchImpl })
  assert.equal(result.subtitle.status, 'error')
  assert.match(result.subtitle.error, /不在 B站域名内/)
  assert.equal(calls.some((call) => call.url.includes('evil.example')), false)
})

test('视频接口返回风控错误时抛出 BiliError', async () => {
  const { fetchImpl } = makeFetch({
    view: { code: -412, message: '请求被拦截' },
  })
  await assert.rejects(
    readBiliVideo('BV1RCHW62EGc', { timeoutMs: 5000, fetchImpl }),
    /-412/,
  )
})

test('请求不存在的分P时给出明确错误', async () => {
  const { fetchImpl } = makeFetch()
  await assert.rejects(
    readBiliVideo('https://www.bilibili.com/video/BV1RCHW62EGc/?p=3', {
      timeoutMs: 5000,
      fetchImpl,
    }),
    /第 3 P/,
  )
})
