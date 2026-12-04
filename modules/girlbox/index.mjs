// 「女友盲盒」模块。
//
// 玩法：群里发「女友盲盒」→ 随机抽一种画风 → 说一句「正在设计角色【画风：xxx】…」
//      → 画出来 → 发图。
//
// ★ 配置共用「生图」页（imageGen）★
// 服务地址 / API Key / 模型都从 api.config().imageGen 读，自己**不存一份**。
// 好处：用户只在一个地方配（「平台 → 生图」），改一处就生效。
//
// ★ 2026-12-01 使用者要求改的 ★
// 以前是共用「画图」模块（ext.paintcmd），代价是没装画图就用不了盲盒。
// 现在改成读全局 imageGen，**盲盒可以单独用，不依赖画图模块**。
//
// 自己的独立配置只有：总开关、群白名单（跟画图的群列表无关）、存图目录。

import { rollBox, ARTIST_COUNT, STYLE_COUNT, artistCategories } from './lib/styles.mjs'
// ★ 2026-11-30：原本靠插件内部源码，换成模块自带的 lib/，能上架市场。
import { createImageGen } from './lib/imagegen.mjs'
import { redact } from './lib/redact.mjs'
import { readQuery, sendRaw } from './lib/http.mjs'
import { join, basename, extname, isAbsolute } from 'node:path'
import { mkdirSync, writeFileSync, readdirSync, statSync } from 'node:fs'

export default {
  id: 'girlbox',
  name: '女友盲盒',
  version: '1.2.0',
  api: 1,
  description: '随机画风画一个女性角色',
  tab: 'girlbox',
  navGroup: 'express',
  panel: 'panel.js',
  flag: 'enabled',
  defaults: {
    enabled: true,
    // 只在这些群生效（留空 = 所有已允许的群）。**和画图模块的群列表互不影响**
    groups: '',
    // 私聊总开关（2026-11-30 加的，之前完全不支持私聊）
    private: true,
    // 私聊白名单：填 QQ 号就只认这些人；留空 = 所有人
    privateUsers: '',
    // 开画前说一句话（留空则不说，直接出图）
    noticeEnabled: true,
    // 固定二次元基调：开着时人物先打二次元底子，再叠加随机画风库
    animeBase: false,
    // 画风来源开关（2026-11-29 使用者要求）
    useArtistStyle: true,   // 抽画师画风（805 条）
    useBaseStyle: true,     // 抽基础画法（20 条）；两个都开按 6:4 混合
    // 同一个人两次的最小间隔（秒），防刷
    cooldownSec: 10,
    // 存图目录（留空 = 跟着「画图」那个盘，另建 girlbox 文件夹）
    dir: '',
    // 面板显示最近几张
    galleryShown: 20,
  },

  setup (api) {
    const log = api.log
    const s = () => api.settings()

    /**
     * 取接口配置：**直接用「生图」页（imageGen）那套**，不依赖「画图」模块。
     *
     * ★ 2026-12-01 使用者要求改的 ★
     * 以前是共用「画图」模块的 ext.paintcmd，好处是只配一处；
     * 代价是**没装画图模块就用不了盲盒**——而盲盒本来不需要画图那套东西。
     * 现在改成读全局 imageGen（「生图」页），盲盒可以单独用。
     *
     * 这里只挑需要的字段，其余（风格 / 构图 / GIF）全部自己定：
     *   · allowGif 强制关：盲盒只出静态图（一帧 8 张图，烧钱）
     *   · stylePrompt 清空：盲盒的画风才是主角，不要被固定风格盖掉
     *   · shape 固定竖图：1024×1536 最容得下全身，方图容易裁成半身
     *
     * @returns {{ok:boolean, reason?:string, cfg?:object}}
     */
    function imageConfigOf () {
      const ig = (api.config() || {}).imageGen || {}
      const baseUrl = String(ig.baseUrl || '').trim()
      const model = String(ig.model || '').trim()
      if (!baseUrl || !model) {
        return { ok: false, reason: '还没配生图接口。去「平台 → 生图」里填好服务地址和模型，女友盲盒就用这套。' }
      }
      if (ig.enabled === false) {
        return { ok: false, reason: '「生图」页的总开关关着。去「平台 → 生图」把它打开。' }
      }
      return {
        ok: true,
        cfg: {
          ...ig,
          enabled: true,
          allowGif: false,
          baseUrl,
          model,
          stylePrompt: '',
          shape: 'portrait',
        },
      }
    }

    /** 这个群能不能用。 */
    function allowedGroup (groupId) {
      const gid = String(groupId || '')
      if (!gid) return false
      const wl = String(s().groups || '')
        .split(/[\s,，;；\n]+/)
        .map((x) => x.trim())
        .filter(Boolean)
      return !wl.length || wl.includes(gid)
    }

    /**
     * 这条消息能不能用（群 + 私聊两套白名单）。
     *
     * 私聊支持是 2026-11-30 加的：之前只认群，私聊发「女友盲盒」没反应。
     * 私聊白名单留空 = 所有人（使用者要求）。
     *
     * 主人永远放行：否则私聊白名单里没写主人的号，主人自己反而进不来。
     */
    function allowedChat (msg) {
      // 私聊总开关关掉 = 谁都不行（含主人）
      if (msg.kind === 'private' && s().private === false) return false
      if (msg.kind === 'private') {
        // 私聊里主人永远放行：否则 privateUsers 没写主人的号，主人自己反而进不来
        if (api.isOwner?.(msg.userId)) return true
        const pl = String(s().privateUsers || '')
          .split(/[\s,，;；]+/).map((x) => x.replace(/\D/g, '')).filter(Boolean)
        if (!pl.length) return true
        return pl.includes(String(msg.userId || ''))
      }
      // 群聊只看群白名单，**主人也不例外**（2026-12-02 使用者要求）：
      // 之前这里在群/私聊分支之前就 `if (isOwner) return true`，
      // 结果主人在非白名单群发指令照样触发，而别人不触发。
      return allowedGroup(msg.groupId)
    }

    // ---------- 存图 ----------

    /**
     * 盲盒自己的存图目录。
     *
     * 优先级（2026-12-01 改成跟「生图」页走以后）：
     *   ① 自己面板里填了绝对路径 → 就用它
     *   ② 「生图」页的存图目录 → 在它下面建 girlbox 子文件夹
     *      （生图默认 E:\Aurabot\imagegen → 盲盒 E:\Aurabot\imagegen\girlbox）
     *   ③ 都没有 → 数据目录的 imagegen/girlbox
     *
     * 和「画图」模块的存图目录**没有关系**了，两边各管各的。
     */
    function galleryDir () {
      // ① 自己面板填了绝对路径 → 就用它
      const own = String(s().dir ?? '').trim()
      if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(own)) return own.replace(/[\\/]+$/, '')

      // ② 跟着「生图」页的盘走：拿它的 dir，后面拼 girlbox
      try {
        const igDir = String(api.config()?.imageGen?.dir ?? '').trim()
        if (/^([a-zA-Z]:[\\/]|\\\\|\/)/.test(igDir)) {
          return join(igDir.replace(/[\\/]+$/, ''), 'girlbox')
        }
      } catch (e) { /* 读不到就往下走 */ }

      // ③ 兜底：数据目录下 imagegen/girlbox
      try { return join(api.dataDir('imagegen'), 'girlbox') } catch (e) { return '' }
    }

    const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])

    /** MIME → 扩展名。 */
    function extOf (buf) {
      if (!buf || !buf.length) return 'png'
      if (buf[0] === 0x89 && buf[1] === 0x50) return 'png'
      if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg'
      if (buf[0] === 0x47 && buf[1] === 0x49) return 'gif'
      if (buf.length > 12 && buf.slice(8, 12).toString('ascii') === 'WEBP') return 'webp'
      return 'png'
    }

    /**
     * 存一张，返回绝对路径；失败返回 ''（存不下不该让出图中断）。
     * 文件名格式和画图那边一致：20261129-195800-画风-slug.png
     */
    function savePainting (buf, box, now = new Date()) {
      try {
        const d = galleryDir()
        if (!d) return ''
        mkdirSync(d, { recursive: true })
        const p = (n) => String(n).padStart(2, '0')
        const stamp = `${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`
        // 用中文画风当 slug（方便翻文件夹时看得出是什么）
        const slug = String(box?.style?.zh || '盲盒').replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 20)
        const file = join(d, `${stamp}-${slug}.${extOf(buf)}`)
        writeFileSync(file, buf)
        return file
      } catch (error) {
        log.warn('女友盲盒存图失败：', error.message)
        return ''
      }
    }

    /** 图库里有多少张、最近几张（给面板用）。 */
    function listPaintings (limit = 20) {
      const n = Math.min(50, Math.max(1, Math.round(Number(limit) || 20)))
      const d = galleryDir()
      let names = []
      try { names = readdirSync(d) } catch (e) { return { total: 0, items: [], dir: d } }
      const files = names
        .filter((f) => IMG_EXT.has(extname(f).toLowerCase()) && basename(f) === f)
        .map((f) => {
          const full = join(d, f)
          try { return { file: f, at: statSync(full).mtimeMs } } catch (e) { return null }
        })
        .filter(Boolean)
        .sort((a, b) => b.at - a.at)
      return {
        total: files.length,
        items: files.slice(0, n).map((x) => ({ file: x.file, at: x.at })),
        dir: d,
      }
    }

    /** 同一个人两次的最小间隔。 */
    const lastAt = new Map()

    /**
     * 清掉过期的冷却记录。
     *
     * 为什么需要（2026-11-30 排查）：lastAt 只写不删，群里每来一个新成员
     * 就永久多一条，长跑几个月会慢慢涨。冷却窗口最长按 600 秒算，
     * 超过 1 小时的记录一定失效了，直接清掉。每次写入时顺手清，不用额外定时器。
     */
    function pruneLastAt (now = Date.now()) {
      if (lastAt.size < 200) return          // 小表不值得每次都扫
      const ttl = Math.max(Number(s().cooldownSec) || 0, 600) * 1000 * 6
      for (const [k, t] of lastAt) if (now - t > ttl) lastAt.delete(k)
    }

    function tooSoon (userId) {
      const sec = Number(s().cooldownSec) || 0
      if (sec <= 0) return 0
      const key = String(userId)
      const prev = lastAt.get(key) || 0
      const left = prev + sec * 1000 - Date.now()
      return left > 0 ? Math.ceil(left / 1000) : 0
    }

    /**
     * 「女友盲盒」认这个指令。
     *
     * 2026-11-30：加了一步「剥掉开头的 @提及」——
     * QQ 收到「@某人 女友盲盒」时，inbound.js 会把别人的 @ 拼进正文
     * （`texts.push('@' + name + ' ')`），于是 msg.text 变成「@某人 女友盲盒」，
     * 原来的 /^女友盲盒$/ 就认不出来了。剥掉再判，两种写法都能触发。
     */
    const LEADING_MENTION = /^@[^\s@]{1,40}\s+/
    function stripLeadingMentions (text) {
      let s = String(text || '')
      for (let i = 0; i < 5; i++) {
        const next = s.replace(LEADING_MENTION, '')
        if (next === s) break
        s = next
      }
      return s
    }

    function parseBoxCommand (text) {
      const t = stripLeadingMentions(String(text || '')).trim().replace(/^[\s/!！]+/, '')
      return /^女友盲盒$/.test(t)
    }

    /**
     * 把失败原因整理成一句能发出去的话。
     *
     * ★ 必须脱敏 ★
     * 服务商的报错里经常原样回显 API Key（「API key sk-xxx is invalid」），
     * 直接转发到群里就等于把 Key 贴给所有人（2026-11-29 复查发现这个漏洞）。
     * 所以：先抹掉已知的 Key 原文，再过一遍 core/redact.js 的通用脱敏。
     *
     * @param {unknown} error
     * @param {string[]} secrets 已知的敏感串（主 Key / 备用 Key 等）
     */
    function failText (error, secrets = []) {
      let raw = String((error && error.message) || '').trim()
      if (!raw) return '角色生成失败（原因未知）'

      // ① 抹掉已知的 Key 原文（最可靠：我们本来就知道 Key 是什么）
      for (const sec of secrets) {
        const k = String(sec || '').trim()
        if (k && k.length >= 6) raw = raw.split(k).join('***')
      }
      // ② 通用脱敏（兜底：认 sk- / Bearer 这类形状）
      raw = redact(raw)
      // ③ 最后自己再把 sk-xxx 这种形状抹一遍（防 redact 没覆盖到）
      raw = raw.replace(/\bsk-[A-Za-z0-9_\-]{8,}/g, 'sk-***')
      raw = raw.replace(/\b(Bearer)\s+[A-Za-z0-9_\-\.]{8,}/gi, '$1 ***')

      const hints = [
        [/rejected by the safety system|content[_ ]?policy|safety/i, '提示词或画面被安全审核拒绝'],
        [/分组.*可用渠道不存在|no available (?:channel|provider)|渠道不存在/i, '这个模型当前没有可用渠道（服务商那边暂时不通）'],
        [/\binvalid api key\b|\bunauthorized\b|\b401\b/i, 'API Key 不对或没权限（检查「画图」模块里的 Key）'],
        [/insufficient|quota|余额|billing/i, '额度或余额不够'],
        [/\b404\b|not found/i, '接口地址不对或模型名不存在'],
        [/\b429\b|rate limit|too many/i, '请求太频繁，被服务商限流了'],
        [/timeout|timed out|ETIMEDOUT/i, '请求超时（服务商太慢或网络不通）'],
        [/ENOTFOUND|ECONNREFUSED|getaddrinfo|network/i, '网络连不上服务商'],
      ]
      for (const [re, hint] of hints) if (re.test(raw)) return `角色生成失败：${hint}（${raw.slice(0, 80)}）`
      return `角色生成失败：${raw.slice(0, 120)}`
    }

    // ---------- 主流程 ----------
    async function draw (msg) {
      // ① 接口配置（共用画图模块的）
      const conf = imageConfigOf()
      if (!conf.ok) return conf.reason

      // ② 抽盲盒（固定二次元开着就先打二次元底子）
      const box = rollBox({
        animeBase: s().animeBase === true,
        useArtist: s().useArtistStyle !== false,
        useBase: s().useBaseStyle !== false,
      })

      // ③ 先播报「正在设计角色【画风：xxx】…」
      if (s().noticeEnabled !== false) {
        try {
          await api.reply(msg, `正在设计角色【画风：${box.label}】…`)
        } catch (e) {
          log.debug('播报画风失败（不影响出图）：' + e.message)
        }
      }

      // ④ 画
      let buf
      try {
        const gen = createImageGen({
          getConfig: () => ({ ...api.config(), imageGen: conf.cfg }),
          log: api.log,
        })
        if (!gen.enabled()) {
          return '角色生成失败：「画图」模块的接口没接好（检查服务地址和模型）'
        }
        buf = await gen.generate(box.prompt, { shape: box.shape.key })
      } catch (error) {
        log.warn('女友盲盒生成失败：', error.message)
        // 把已知的 Key 传进去，让 failText 能把它抹掉再发群
        return failText(error, [conf.cfg?.apiKey])
      }

      if (!Buffer.isBuffer(buf) || !buf.length) return '角色生成失败：接口没有返回图片'

      // ⑤ 先存盘（存不下来不影响发图，只是记个日志）
      const saved = savePainting(buf, box)

      // ⑥ 发图（引用那条指令，看得出在回谁）
      try {
        const segs = []
        if (msg.kind === 'group' && msg.messageId) {
          segs.push({ type: 'reply', data: { id: String(msg.messageId) } })
        }
        segs.push({ type: 'image', data: { file: 'base64://' + buf.toString('base64') } })
        const r = await api.sendSegments(msg.chatId, segs, `[女友盲盒] ${box.label}`)
        if (!r) return '图没发出去（看看总开关、试运行和网关）'
      } catch (error) {
        log.warn('女友盲盒发图失败：', error.message)
        return '图没发出去：' + String(error.message || '').slice(0, 80)
      }
      log.info(`女友盲盒：${msg.nickname || msg.userId} 抽到「${box.label}」${saved ? '，已存 ' + saved.slice(-40) : ''}`)
      return '' // 图已经发了，不再补文字
    }

    // ---------- 指令入口 ----------
    api.on('message', async (msg) => {
      if (!s().enabled) return false
      if (msg.kind !== 'group' && msg.kind !== 'private') return false
      if (!allowedChat(msg)) return false
      if (!parseBoxCommand(msg.text)) return false

      const wait = tooSoon(msg.userId)
      if (wait) {
        log.debug(`女友盲盒太密，还有 ${wait}s`)
        await api.reply(msg, `画得太快了，等 ${wait} 秒再来～`).catch(() => {})
        return true
      }
      lastAt.set(String(msg.userId), Date.now())
      pruneLastAt()

      try {
        const reply = await draw(msg)
        if (reply) await api.reply(msg, reply)
      } catch (error) {
        log.warn('女友盲盒出错：', error.message)
        // 外层的兜底也要脱敏：conf 可能拿不到，但是 sk- 形状的会被清掉
        const secs = []
        try { const c = imageConfigOf(); if (c.ok) secs.push(c.cfg.apiKey) } catch (e) {}
        await api.reply(msg, failText(error, secs)).catch(() => {})
      }
      return true
    })

    // 面板「检测」用：看看共用配置通不通
    api.route('/probe', async () => {
      const conf = imageConfigOf()
      if (!conf.ok) return { ok: false, message: conf.reason }
      return {
        ok: true,
        message: [
          `服务地址：${conf.cfg.baseUrl}`,
          `模型：${conf.cfg.model}`,
          `Key：${conf.cfg.apiKey ? '已配置' : '没填（去「平台 → 生图」里填）'}`,
          `存图目录：${galleryDir()}`,
        ].join('\n'),
      }
    })

    // 面板用：图库列表
    api.route('/gallery', async () => {
      const r = listPaintings(s().galleryShown || 20)
      return {
        ok: true,
        images: r.items.map((x) => x.file),
        total: r.total,
        dir: r.dir,
        // 面板里 <img> 不能走 call()，得给一个能直接拼的相对地址
        imageBase: '/aurabot/api/ext/girlbox/gallery/image',
      }
    })

    // 面板用：单张图（缩略图就靠它）
    api.route('/gallery/image', async (req, res) => {
      const name = String(readQuery(req).file || '').trim()
      // 纯文件名才算数，挡住 ../ 之类
      if (!name || name !== basename(name) || isAbsolute(name) || name.includes('\0')) {
        return sendRaw(res, 404, '')
      }
      if (!IMG_EXT.has(extname(name).toLowerCase())) return sendRaw(res, 404, '')
      const full = join(galleryDir(), name)
      try {
        const { readFileSync } = await import('node:fs')
        const buf = readFileSync(full)
        const mime = extname(name).toLowerCase() === '.png' ? 'image/png'
          : extname(name).toLowerCase() === '.gif' ? 'image/gif'
          : extname(name).toLowerCase() === '.webp' ? 'image/webp' : 'image/jpeg'
        sendRaw(res, 200, buf, mime)
      } catch (e) {
        sendRaw(res, 404, '')
      }
    })

    // 面板用：打开存图文件夹
    api.route('/open-folder', async () => {
      const d = galleryDir()
      try {
        const { spawn } = await import('node:child_process')
        mkdirSync(d, { recursive: true })
        spawn('explorer.exe', [d], { detached: true, stdio: 'ignore' }).unref()
        return { ok: true, message: '打开了：' + d }
      } catch (error) {
        return { ok: false, message: '打不开：' + error.message + '\n路径：' + d }
      }
    })

    // 面板用：画风库信息
    api.route('/styles', async () => ({
      ok: true,
      artists: ARTIST_COUNT,
      categories: artistCategories(),
      builtin: STYLE_COUNT,
    }))

    // 规则：告诉她「女友盲盒」是指令，插件自己处理，别接话（2026-11-30 使用者要求）
    api.rule(() => (s().enabled
      ? '群里有人发「女友盲盒」时，插件会自己抽画风画一张图发出来（不经过你）。你在群聊记录里看到这句话，当没看见：不评论、不解释、不说自己画不了。'
      : ''))

    return { draw, imageConfigOf, galleryDir }
  },
}
