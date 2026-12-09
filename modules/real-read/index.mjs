// 真读一条（real-read）—— 把「刷热榜只看标题」改成「真点开读完一条再说」。
//
// 她自己的原话：
//   「我刷热榜只看标题就当成看过了，其实一条都没点进去。以后挑一条真点开，看完再说。」
//
// 这个模块做的事：
//   1. 从热榜里挑一条值得读的（过滤广告、纯数字、太短的）
//   2. 真用浏览器点开，拿到正文
//   3. 判断到底读没读到（登录墙 / 验证码 → 不算读过）
//   4. 让她用自己的话写四句读后感想，并检查是不是在假装读过
//   5. 只有真读过的才允许分享出去
//
// 依赖：tophub（取热榜）、browser-ops（真打开网页）。
// 两个都没装时模块安静停下，不影响其他功能。
//
// 纯逻辑在 lib/read.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import {
  DEFAULT_DAILY,
  MIN_READ_CHARS,
  dayKey,
  judgeRead,
  keyOf,
  looksFake,
  notePrompt,
  pickOne,
  stripBoilerplate,
  worthReading,
} from './lib/read.mjs'

export default {
  id: 'real-read',
  name: '真读一条',
  version: '1.0.0',
  api: 1,
  description: '从热榜挑一条真点开读完再说，没读到内容不算读过；读后感想会检查是不是在假装',

  defaults: {
    enabled: true,
    daily: 1,
    preferNodes: ['抖音热点', '微博热搜', '知乎热榜', 'B站热门'],
    shareAfterRead: true,
    minReadChars: 200,
  },

  settings: [
    { key: 'enabled', label: '启用真读一条', type: 'switch', hint: '关掉后不主动读，工具也撤掉' },
    { key: 'daily', label: '一天读几条', type: 'number', min: 1, max: 30, hint: '默认 1。调到 10 就是一天真读十条' },
    { key: 'preferNodes', label: '从哪些榜挑', type: 'textarea', hint: '每行一个，按顺序优先' },
    { key: 'shareAfterRead', label: '读完主动分享', type: 'switch', hint: '默认开。只有真读到的才会分享' },
    { key: 'minReadChars', label: '正文至少多少字才算读过', type: 'number', min: 100, max: 2000, hint: '默认 200，低于这个数认为撞上登录墙' },
  ],

  setup(api) {
    const log = api.log

    const file = () => join(api.dataDir(), 'read.jsonl')
    let cache = null

    function load() {
      if (cache) return cache
      const p = file()
      if (!existsSync(p)) { cache = []; return cache }
      const out = []
      try {
        for (const line of readFileSync(p, 'utf8').split('\n')) {
          const t = line.trim()
          if (!t) continue
          try { out.push(JSON.parse(t)) } catch {}
        }
      } catch (error) {
        log.warn?.(`真读一条：读取失败 ${error && error.message}`)
      }
      cache = out
      return cache
    }

    function save(list) {
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const p = file()
        const tmp = `${p}.tmp`
        const lines = list.map((r) => JSON.stringify(r)).join('\n')
        writeFileSync(tmp, lines ? lines + '\n' : '', 'utf8')
        renameSync(tmp, p)
        cache = list
      } catch (error) {
        log.warn?.(`真读一条：写入失败 ${error && error.message}`)
      }
    }

    function addRecord(rec) {
      const list = load()
      list.push(rec)
      if (list.length > 500) list.splice(0, list.length - 500)
      save(list)
      return rec
    }

    /** 今天读了几条。 */
    function countToday() {
      const today = dayKey()
      return load().filter((r) => r.day === today && r.verdict === 'read').length
    }

    /** 最近读过的 key（避免重复挑同一条）。 */
    function recentKeys(days = 7) {
      const since = Date.now() - days * 86400_000
      return new Set(load().filter((r) => (r.at || 0) >= since).map((r) => r.key))
    }

    // ---------- 核心：真读一条 ----------
    async function readOne({ node, force = false } = {}) {
      const s = api.settings()
      if (!s.enabled) return { ok: false, message: '真读一条是关的' }
      if (!force && countToday() >= (Number(s.daily) || DEFAULT_DAILY)) {
        return { ok: false, message: `今天已经读够了（${countToday()} 条）` }
      }

      const tophub = api.use('tophub')
      if (!tophub || typeof tophub.hot !== 'function') {
        return { ok: false, message: '取不到热榜（tophub 模块没开）' }
      }

      // 挑榜：指定的优先，否则按设置顺序
      const nodes = node
        ? [node]
        : (Array.isArray(s.preferNodes) ? s.preferNodes : String(s.preferNodes || '').split('\n'))
            .map((x) => String(x).trim())
            .filter(Boolean)

      const seen = recentKeys()
      let picked = null
      let usedNode = ''
      for (const n of nodes) {
        let hot
        try {
          hot = await tophub.hot(n)
        } catch (error) {
          log.debug?.(`真读一条：取「${n}」失败 ${error && error.message}`)
          continue
        }
        if (!hot || !hot.ok || !Array.isArray(hot.items) || !hot.items.length) continue
        const p = pickOne(hot.items, seen)
        if (p) { picked = p; usedNode = n; break }
      }

      if (!picked) return { ok: false, message: '几个榜里都没挑出值得读的' }

      const { item, key } = picked
      const title = String(item.title || '').trim()
      const url = String(item.url || '').trim()
      log.info(`真读一条：挑中「${title}」（${usedNode}）`)

      // 真打开
      let snap = null
      try {
        const r = await callBrowserVisit(api, url, `读一条${usedNode}的新闻`)
        snap = { ok: r.ok !== false, text: r.text || r.message || '', error: r.message }
      } catch (error) {
        snap = { ok: false, error: String(error && error.message || error) }
      }

      const verdictInfo = judgeRead(snap)
      const minChars = Math.max(100, Number(s.minReadChars) || MIN_READ_CHARS)
      let verdict = verdictInfo.verdict
      let body = verdictInfo.body || ''
      if (verdict === 'read' && body.length < minChars) {
        verdict = 'empty'
      }

      const rec = {
        at: Date.now(),
        day: dayKey(),
        key,
        node: usedNode,
        title,
        url,
        verdict,
        chars: verdictInfo.chars || 0,
        reason: verdictInfo.reason || '',
        note: '',
      }

      if (verdict !== 'read') {
        addRecord(rec)
        return {
          ok: false,
          verdict,
          message: `点开了「${title}」，但${verdict === 'empty' ? '没读到内容（' + (verdictInfo.reason || '正文太短') + '）' : '没打开（' + (verdictInfo.reason || '未知') + '）'}。这条不算读过。`,
        }
      }

      // 真读到了：让她写四句感想
      let note = ''
      try {
        const raw = await api.think(notePrompt({ title, url, body, platformName: usedNode }), {
          title: '真读一条 · 读后感想',
          timeoutMs: 120_000,
        })
        note = String(raw || '').trim()
      } catch (error) {
        log.debug?.(`真读一条：写感想失败 ${error && error.message}`)
      }

      const fake = looksFake(note, { title, body })
      rec.note = note
      rec.fake = fake.fake
      rec.fakeReason = fake.reason || ''
      addRecord(rec)

      if (fake.fake) {
        return {
          ok: false,
          verdict: 'fake',
          message: `读是读了（${body.length} 字），但感想不像真读过：${fake.reason}。这条先不分享，重写一遍。`,
          body: body.slice(0, 800),
        }
      }

      // 分享
      if (s.shareAfterRead !== false) {
        try {
          const ownerQQ = String(api.config()?.ownerQQ || '')
          if (ownerQQ) {
            await api.sendText(`private:${ownerQQ}`, `${note}\n\n${url}`, { proactive: true, proactiveCause: 'real-read' })
            rec.shared = true
            save(load().map((r) => (r.at === rec.at && r.key === rec.key ? { ...r, shared: true } : r)))
          }
        } catch (error) {
          log.debug?.(`真读一条：分享失败 ${error && error.message}`)
        }
      }

      return {
        ok: true,
        verdict: 'read',
        title,
        url,
        chars: body.length,
        note,
        message: `真读完了「${title}」（${body.length} 字）。\n\n${note}\n\n${url}`,
      }
    }

    /**
     * 用浏览器真打开一页，拿正文。
     *
     * browser-ops 的跨模块 API 面是 launch / navigate / snapshot / runTask，
     * 没有单独的 visit。优先用 runTask（launch → navigate → 快照，一站式）；
     * 没有 browser-ops 时退回 fetch + HTML 转文本。
     *
     * 踩过的坑：一开始按 `visit()` 调，browser-ops 根本没这个方法，于是静默退回 fetch，
     * 而微博/抖音/知乎都会给无 Cookie 的请求返回登录墙，正文 0 字，全判成 empty。
     */
    async function callBrowserVisit(apiRef, url, goal) {
      const bo = apiRef.use('browser-ops')

      // 一站式：launch → navigate → snapshot
      if (bo && typeof bo.runTask === 'function') {
        const r = await bo.runTask({ goal, url })
        if (!r || r.ok === false) return { ok: false, message: r?.message || '浏览器没打开' }
        return { ok: true, text: String(r.text || r.message || '') }
      }

      // 分步：launch + navigate + snapshot
      if (bo && typeof bo.navigate === 'function' && typeof bo.snapshot === 'function') {
        if (typeof bo.launch === 'function') {
          const l = await bo.launch('真读一条')
          if (l && l.ok === false) return { ok: false, message: l.message || '浏览器没起来' }
        }
        const nav = await bo.navigate(url)
        if (!nav || nav.ok === false) return { ok: false, message: nav?.message || '打不开' }
        const snap = await bo.snapshot({ mode: 'dom', maxChars: 8000 })
        return { ok: snap?.ok !== false, text: String(snap?.text || '') }
      }

      // 退路：fetch（只对静态页有效）
      const res = await fetch(url, {
        headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36' },
        signal: AbortSignal.timeout(15_000),
        redirect: 'follow',
      })
      if (!res.ok) return { ok: false, message: `HTTP ${res.status}` }
      const html = await res.text()
      return { ok: true, text: htmlToText(html) }
    }

    /** 粗暴但够用的 HTML → 文本。 */
    function htmlToText(html) {
      let s = String(html || '')
      s = s.replace(/<script[\s\S]*?<\/script>/gi, ' ')
      s = s.replace(/<style[\s\S]*?<\/style>/gi, ' ')
      s = s.replace(/<!--[\s\S]*?-->/g, ' ')
      s = s.replace(/<(br|\/p|\/div|\/li|\/h[1-6])[^>]*>/gi, '\n')
      s = s.replace(/<[^>]+>/g, ' ')
      s = s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
      s = s.replace(/[ \t]+/g, ' ')
      s = s.split('\n').map((x) => x.trim()).filter(Boolean).join('\n')
      return stripBoilerplate(s)
    }

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'read_one_thing',
          description: '从热榜挑一条真点开读完，然后用自己的话讲。只看标题不算看过，这个工具会真打开页面、拿到正文。',
          properties: {
            node: { type: 'string', description: '可选：指定从哪个榜挑，比如「抖音热点」。不填就按设置顺序' },
          },
          execute: async ({ node } = {}) => {
            const r = await readOne({ node })
            return { ok: r.ok, message: r.message }
          },
        }),
        api.defineTool({
          name: 'read_status',
          description: '看今天真读了几条、最近读过什么、有没有假装读过被抓到。',
          properties: {},
          execute: async () => {
            const list = load()
            const today = list.filter((r) => r.day === dayKey())
            const read = today.filter((r) => r.verdict === 'read')
            const fake = today.filter((r) => r.fake)
            const empty = today.filter((r) => r.verdict === 'empty' || r.verdict === 'failed')
            const lines = [
              `今天真读了 ${read.length} 条（目标 ${api.settings().daily} 条）`,
              fake.length ? `被抓到假装 ${fake.length} 次：${fake.map((r) => r.fakeReason).join('、')}` : '没有假装过',
              empty.length ? `点开但没读到 ${empty.length} 条：${empty.map((r) => r.title).join('、')}` : '',
            ].filter(Boolean)
            const recent = [...list].reverse().filter((r) => r.verdict === 'read').slice(0, 3)
            if (recent.length) {
              lines.push('', '最近读过的：')
              for (const r of recent) lines.push(`- ${r.title}（${r.chars} 字）`)
            }
            return { ok: true, message: lines.join('\n') }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      return [
        '刷热榜只看标题不算看过。真想聊某个话题，先用 read_one_thing 真点开读完。',
        '没读到正文（登录墙、验证码、页面空白）就说没读到，别装。',
        '读完用你自己的话说，不要复述标题，不要「受益匪浅」这种套话。',
        '一天真读一条就够，别贪多。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '读',
      aliases: ['read', '真读'],
      desc: '真点开热榜里的一条读完：/读 或 /读 抖音热点',
      run: async (arg) => {
        if (!api.settings().enabled) return '真读一条是关的'
        const node = String(arg || '').trim() || undefined
        const r = await readOne({ node, force: true })
        return r.message
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const list = load()
      const today = list.filter((r) => r.day === dayKey())
      return {
        ok: true,
        enabled: api.settings().enabled,
        todayRead: today.filter((r) => r.verdict === 'read').length,
        todayFake: today.filter((r) => r.fake).length,
        daily: Number(api.settings().daily) || DEFAULT_DAILY,
        total: list.length,
      }
    })

    api.route('/run', async () => {
      const r = await readOne({ force: true })
      return { ok: r.ok, verdict: r.verdict || '', message: r.message }
    })

    api.route('/history', async (req) => {
      const url = String(req?.url || '')
      const n = Number(new URLSearchParams(url.split('?')[1] || '').get('n')) || 20
      return { ok: true, list: [...load()].reverse().slice(0, n) }
    })

    // 改设置。必须走 api.saveSettings —— 直接改 config.json 不生效：
    // 插件读的是内存里的配置（core/modules.js 的 getConfig()），没有文件监听。
    api.route('/set', async (req) => {
      const body = await api.core.http.body(req).catch(() => ({}))
      const patch = body && typeof body === 'object' ? body : {}
      const allowed = ['enabled', 'daily', 'preferNodes', 'shareAfterRead', 'minReadChars']
      const clean = {}
      for (const [k, v] of Object.entries(patch)) {
        if (!allowed.includes(k)) continue
        if (k === 'daily') clean[k] = Math.max(1, Math.min(30, Number(v) || 1))
        else if (k === 'minReadChars') clean[k] = Math.max(100, Math.min(2000, Number(v) || 200))
        else if (k === 'enabled' || k === 'shareAfterRead') clean[k] = v === true || v === 'true'
        else if (k === 'preferNodes') clean[k] = Array.isArray(v) ? v.map(String) : String(v || '').split('\n').map((x) => x.trim()).filter(Boolean)
      }
      if (!Object.keys(clean).length) return { ok: false, message: '没有可改的键' }
      const next = api.saveSettings(clean)
      log.info(`真读一条：设置改成 ${JSON.stringify(clean)}`)
      return { ok: true, settings: next }
    })

    log.info(`真读一条启动：每天 ${api.settings().daily} 条，从 ${(Array.isArray(api.settings().preferNodes) ? api.settings().preferNodes : []).join('/') || '默认榜'} 挑`)

    return {
      readOne,
      status: () => ({ todayRead: countToday(), total: load().length }),
      history: () => [...load()].reverse(),
      judgeRead,
      looksFake,
      worthReading,
    }
  },
}
