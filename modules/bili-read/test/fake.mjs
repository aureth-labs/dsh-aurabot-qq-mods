// 测试用的假 B 站：按 URL 路由返回固定数据，不发真实网络请求。

export const BVID = 'BV1Gf4y1y7wc'
export const VIEW = {
  bvid: BVID,
  aid: 288571926,
  cid: 1001,
  title: '测试视频',
  desc: '这是一段测试简介。',
  owner: { name: '测试UP', mid: 42 },
  duration: 300,
  stat: { view: 123456, danmaku: 12, like: 345, reply: 6 },
  pubdate: 1700000000,
  tname: '知识',
  pages: [
    { page: 1, cid: 1001, part: '第一P', duration: 100 },
    { page: 2, cid: 1002, part: '第二P', duration: 200 },
  ],
}

export const TRACKS = [
  {
    lan: 'ai-zh',
    lan_doc: '中文（自动生成）',
    subtitle_url: 'http://aisubtitle.hdslb.com/bfs/ai_subtitle/prod/ai.json?auth_key=test-auth',
    ai_type: 0,
    type: 1,
  },
  {
    lan: 'zh-CN',
    lan_doc: '中文（中国）',
    subtitle_url: '//aisubtitle.hdslb.com/bfs/subtitle/cc.json',
    type: 0,
  },
  {
    lan: 'en',
    lan_doc: 'English',
    subtitle_url: 'https://aisubtitle.hdslb.com/bfs/subtitle/en.json',
    type: 0,
  },
]

export const SUBTITLES = {
  '/bfs/subtitle/cc.json': { body: [{ from: 0, to: 1, content: '你好' }, { from: 1, to: 2, content: '世界' }] },
  '/bfs/ai_subtitle/prod/ai.json': { body: [{ from: 0, to: 1, content: 'AI 字幕' }] },
  '/bfs/subtitle/en.json': { body: [{ from: 0, to: 1, content: 'Hello world' }] },
}

export function jsonResponse(body, status = 200) {
  return { status, ok: status >= 200 && status < 300, headers: new Headers(), json: async () => body }
}

export function redirectResponse(location, status = 302) {
  return { status, headers: new Headers({ location }), json: async () => ({}) }
}

/**
 * 假 fetch。calls 记录每次请求的 url / headers / redirect，方便断言。
 * failWbiView=true 时 wbi/view 返回错误，用来测退回旧接口。
 */
export function fakeFetch({ calls = [], view = VIEW, tracks = TRACKS, subtitles = SUBTITLES, failWbiView = false } = {}) {
  return async (url, options = {}) => {
    const u = String(url)
    calls.push({ url: u, headers: options.headers || {}, redirect: options.redirect })
    if (u.includes('/x/frontend/finger/spi')) {
      return jsonResponse({ code: 0, data: { b_3: 'anon-buvid', b_4: 'anon-buvid4' } })
    }
    if (u.includes('/x/web-interface/nav')) {
      return jsonResponse({
        code: -101,
        message: '账号未登录',
        data: {
          isLogin: false,
          wbi_img: {
            img_url: 'https://i0.hdslb.com/bfs/wbi/abcdef.png',
            sub_url: 'https://i0.hdslb.com/bfs/wbi/ghijkl.png',
          },
        },
      })
    }
    if (u.includes('/x/web-interface/wbi/view')) {
      if (failWbiView) return jsonResponse({ code: -400, message: '请求错误' })
      return jsonResponse({ code: 0, data: view })
    }
    if (u.includes('/x/web-interface/view')) return jsonResponse({ code: 0, data: view })
    if (u.includes('/x/v2/dm/view')) return jsonResponse({ code: 0, data: { subtitle: { subtitles: tracks } } })
    if (u.includes('/x/player/v2')) return jsonResponse({ code: 0, data: { subtitle: { subtitles: tracks } } })
    if (u.startsWith('https://b23.tv/')) return redirectResponse('https://www.bilibili.com/video/' + view.bvid + '?p=2')
    try {
      const path = new URL(u).pathname
      if (subtitles[path]) return jsonResponse(subtitles[path])
    } catch {
      // 不是合法 URL，走后面统一报错
    }
    return jsonResponse({ code: -404, message: 'not found: ' + u }, 404)
  }
}

/** 给模块 setup 用的最小 api 假对象，收集注册的命令 / 工具 / prompt 钩子。 */
export function fakeApi({ settings = {} } = {}) {
  const api = {
    settingsState: settings,
    promptHandlers: [],
    toolFactory: null,
    commandDef: null,
    ruleDef: null,
    settings() {
      return this.settingsState
    },
    on(event, fn) {
      if (event === 'prompt') this.promptHandlers.push(fn)
      return () => {}
    },
    tool(factory) {
      this.toolFactory = factory
      return () => {}
    },
    command(def) {
      this.commandDef = def
      return () => {}
    },
    rule(def) {
      this.ruleDef = def
      return () => {}
    },
    defineTool(tool) {
      return tool
    },
    log: { info() {}, warn() {}, error() {}, debug() {} },
  }
  return api
}
