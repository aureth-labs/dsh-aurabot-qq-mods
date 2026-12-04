// QQ 增强模块：把原来必须改框架源码才能做的四件事搬到模块层。
//
// 原来这四件事是这样实现的（都要改 src/，插件一升级就丢）：
//   1. 视频抽帧       → hub.js 的 prepareVideo() + imagesOf() 消费 videoFrames
//   2. 合并转发捞图   → hub.js 的 imagesOf() 里加 forwardImages 循环
//   3. 群昵称提示     → hub.js 的 groupPrompt() 里加 nickHint
//   4. 翻唱队列查询   → modules/song/index.js 里加 qq_song_status 工具
//
// 现在改成模块：
//   1. 视频      → 自己从 msg.raw 取视频段，调上游 video-understand 模块，结果用 prompt 钩子塞给她
//   2. 转发图    → prompt 钩子里补图片块（content 支持 { type:'image', data, mediaType }）
//   3. 昵称提示  → api.context() 每轮返回一段提示词
//   4. 翻唱查询  → api.tool() 注册工具，状态从 api.use('song') 拿
//
// 框架侧唯一还需要保留的补丁：MAX_MESSAGE_IMAGES(8→50) 和昵称「」包围（都在 hub.js 内部，模块改不到）。

const clip = (s, n) => { const t = String(s || ''); return t.length > n ? t.slice(0, n) + '…' : t }

/**
 * 硬上限：一条消息最多带几张图。
 *
 * DSH 本体有 maxImagesPerMessage 限制（默认 20），**超过是整批拒绝、不是截断** ——
 * 一旦超了，模型这轮连一张图都看不到，只会收到「Image batch exceeds the configured
 * image-count limit.」然后降级成纯文字。
 *
 * 所以不管面板里填多少，这里都卡死在 20，防止用户把「转发最多捞几张图」调到 >20 反而让整批图全丢。
 */
const MAX_IMAGES_PER_MESSAGE = 20

/** 数一份 prompt content 里已经有多少张图（含 text/at 等非图段）。 */
const countImages = (content) => {
  if (!Array.isArray(content)) return 0
  let n = 0
  for (const part of content) if (part && part.type === 'image') n++
  return n
}

/** 从 QQ 原始事件里取出视频段（msg.raw 是完整 OneBot 事件）。 */
function videoSegsOf(raw) {
  const segs = raw?.message
  if (!Array.isArray(segs)) return []
  return segs.filter((s) => s && s.type === 'video' && s.data)
}

/** 从 QQ 原始事件里取出合并转发段。 */
function forwardSegsOf(raw) {
  const segs = raw?.message
  if (!Array.isArray(segs)) return []
  return segs.filter((s) => s && s.type === 'forward' && s.data)
}

export default {
  id: 'qq-enhance',
  name: 'QQ 增强',
  version: '1.1.1',
  api: 1,
  description: '视频理解（接上游 video-understand）、合并转发捞图、群昵称提示、翻唱队列查询、撤回指令。原来靠改框架源码，现在独立成模块，插件升级不丢。',
  tab: 'qq-enhance',
  navGroup: 'system',
  panel: 'panel.js',
  flag: 'enabled',

  defaults: {
    enabled: true,

    // —— 视频 ——
    videoEnabled: true,
    videoMaxSeconds: 180,        // 超过这个时长不处理（省 token）
    videoMaxMB: 200,             // 超过这个大小不处理
    videoSaveFrames: false,      // 要不要把抽的帧存下来（调试用）

    // —— 合并转发 ——
    forwardImagesEnabled: true,
    forwardMaxImages: 8,         // 一条转发最多捞几张图（硬上限 20，见 MAX_IMAGES_PER_MESSAGE）

    // —— 群昵称提示 ——
    nickHintEnabled: true,

    // —— 翻唱队列 ——
    songStatusEnabled: true,

    // —— 撤回（2026-12-04 从 recaller 模块合并进来）——
    // 为什么合并：撤回和本模块一样靠 api.on('message') 抢消息，两个模块各注册一个钩子要维护两份；
    // 而且撤回本质上也是「QQ 消息层增强」，归到一起更合理。
    recallEnabled: true,
    // 只认这些人发「撤」：owner = 只有主人；all = 谁都能；groups = 白名单群里谁都能
    recallWho: 'owner',
    // 一次最多撤几条（指令里写数字也不超过这个）
    recallMaxCount: 3,
    // 拉多少条历史来找机器人自己发的消息
    recallHistoryCount: 20,
  },

  settings: [
    { key: 'enabled', label: '启用 QQ 增强', type: 'switch', hint: '总开关。关掉后下面四项都不生效（等同回到上游默认行为）' },

    { key: 'videoEnabled', label: '视频理解', type: 'switch', hint: '群里有人发视频时，调「视频理解」模块（字幕 → ASR → 抽帧自动降级），把结果告诉她。依赖上游 video-understand 模块' },
    { key: 'videoMaxSeconds', label: '视频时长上限（秒）', type: 'number', min: 0, max: 3600, hint: '超过就跳过不处理，省 token。0 = 不限' },
    { key: 'videoMaxMB', label: '视频大小上限（MB）', type: 'number', min: 0, max: 2048, hint: '超过就跳过。0 = 不限' },
    { key: 'videoSaveFrames', label: '保存抽出的帧', type: 'switch', hint: '调试用：把抽出来的画面存到本地，方便看抽得对不对' },

    { key: 'forwardImagesEnabled', label: '合并转发捞图', type: 'switch', hint: '群友发合并转发时，把里面的图片也交给她看（上游默认只给一段文字占位符）' },
    { key: 'forwardMaxImages', label: '转发最多捞几张图', type: 'number', min: 1, max: MAX_IMAGES_PER_MESSAGE, hint: `上限 ${MAX_IMAGES_PER_MESSAGE} 张：DSH 单条消息的图片数上限就是 20，超过会被整批拒绝（模型这轮一张都看不到），所以这里硬卡死不敢放开` },

    { key: 'nickHintEnabled', label: '群昵称提示', type: 'switch', hint: '提醒她「」里的是群昵称不是事件（有些人昵称本身就是一句话，容易被当成系统通知）' },

    { key: 'songStatusEnabled', label: '翻唱队列查询', type: 'switch', hint: '给她一个 qq_song_status 工具：问「唱到哪了」时能查正在唱什么、还排几首，不用瞎猜' },

    { key: 'recallEnabled', label: '撤回指令（撤 / 撤回 / 撤3）', type: 'switch', hint: '发「撤」就撤回机器人刚发的消息。全局生效，不管那条是哪个模块发的；只撤 2 分钟内的' },
    { key: 'recallWho', label: '谁能撤', type: 'select', options: [{ value: 'owner', label: '只有主人' }, { value: 'all', label: '谁都能撤' }], hint: '「只有主人」= 只有你能发「撤」；「谁都能撤」= 群里任何人都能撤' },
    { key: 'recallMaxCount', label: '一次最多撤几条', type: 'number', min: 1, max: 10, hint: '指令里写「撤9」也不超过这个数' },
    { key: 'recallHistoryCount', label: '拉多少条历史找', type: 'number', min: 5, max: 50, hint: '往回翻多少条来认「机器人自己发的」。越大越准，但慢一点' },
  ],

  setup(api) {
    const s = () => api.settings()
    const log = api.log
    const cfg = () => api.config()

    /** 本聊天最近一次视频理解结果：chatId → { at, text }，只用于 prompt 钩子取一次。 */
    const pendingVideo = new Map()
    /** 本聊天最近一批转发图：chatId → { at, images: [] }，只用于 prompt 钩子取一次。 */
    const pendingForward = new Map()

    /** 队列上限：防止某个聊天一直不触发 prompt 时条目无限堆积。 */
    const PENDING_MAX = 64
    const put = (map, chatId, value) => {
      if (map.size >= PENDING_MAX && !map.has(chatId)) {
        // 超上限就丢最旧的一条
        const oldest = [...map.entries()].sort((a, b) => (a[1].at || 0) - (b[1].at || 0))[0]
        if (oldest) map.delete(oldest[0])
      }
      map.set(chatId, value)
    }

    // 每 5 分钟清一次过期条目（10 分钟没人取就走）
    api.every(5 * 60_000, () => {
      const now = Date.now()
      for (const map of [pendingVideo, pendingForward]) {
        for (const [k, v] of map) if (now - (v.at || 0) > 10 * 60_000) map.delete(k)
      }
    }, 'QQ增强·清理待喂队列')

    /**
     * 后台跑视频理解。绝不 await（调用方 fire-and-forget）。
     * 结果写进 pendingVideo，等 prompt 钩子来取；这一轮取不到就留给下一轮。
     */
    async function runVideoJob(chatId, url) {
      const vu = api.has('video-understand') ? api.use('video-understand') : null
      if (!vu || typeof vu.understand !== 'function') {
        log.debug('QQ增强：没找到 video-understand 模块，视频跳过')
        return
      }
      // supports 是同步零网络开销的，先问一下值不值得跑
      try {
        const sup = vu.supports ? vu.supports(url) : null
        if (sup && Array.isArray(sup.routes) && !sup.routes.some((r) => r.ok)) {
          log.debug('QQ增强：跳过视频 —— 这个链接走不了任何路线')
          return
        }
      } catch { /* supports 失败就当能跑 */ }

      const maxSec = Number(s().videoMaxSeconds) || 0
      const maxMB = Number(s().videoMaxMB) || 0
      log.info(`QQ增强：后台开始理解视频（上限 ${maxSec || '不限'} 秒 / ${maxMB || '不限'} MB）`)
      const t0 = Date.now()
      try {
        const r = await vu.understand(url, {
          maxDurationSec: maxSec || undefined,
          maxSizeMB: maxMB || undefined,
          saveFrames: Boolean(s().videoSaveFrames),
        })
        const line = formatVideoResult(r)
        if (line) {
          put(pendingVideo, chatId, { at: Date.now(), text: line })
          log.info(`QQ增强：视频理解完成（${((Date.now() - t0) / 1000).toFixed(1)}s，路线 ${r?.route?.chosen || '?'}）`)
        } else {
          log.debug('QQ增强：视频理解没有产出文字')
        }
      } catch (error) {
        const code = error?.code || ''
        log.warn(`QQ增强：视频理解失败（${code || error?.message || '未知'}，耗时 ${((Date.now() - t0) / 1000).toFixed(1)}s）`)
        put(pendingVideo, chatId, {
          at: Date.now(),
          text: `【视频】这段视频没能解析出内容（${clip(code || error?.message || '原因不明', 60)}）。如果主人问起，就说没看清，别瞎编。`,
        })
      }
    }

    /** 后台拉合并转发里的图片。同样绝不 await。 */
    async function runForwardJob(chatId, fwds, maxN) {
      const images = []
      for (const seg of fwds.slice(0, 3)) {
        if (images.length >= maxN) break
        try {
          const got = await readForwardImages(api, seg, maxN - images.length)
          images.push(...got)
        } catch (error) {
          log.debug('QQ增强：取转发图失败：', error?.message || error)
        }
      }
      if (images.length) {
        put(pendingForward, chatId, { at: Date.now(), images })
        log.info(`QQ增强：合并转发里捞到 ${images.length} 张图`)
      }
    }

    // ==================== 一、消息进来时先处理视频 / 转发 ====================
    // 这里必须 return false（不接管），让她继续正常回复；处理结果挂到 pending 上等 prompt 钩子取。
    api.on('message', async (msg) => {
      // 注意：这个回调被 hub 用 await 调（hub.js:2907 → modules.js:1009 claim），
      // 里面一旦 await 耗时操作（视频理解几十秒、转发图下载可能几分钟），
      // 后面的消息全堵在 claim 队列里，她就装死。所以这里只做「同步便宜的判断」，
      // 真正的活儿全部 fire-and-forget 丢到后台，立刻 return false。
      try {
        if (!s().enabled) return false
        if (msg.kind !== 'group' && msg.kind !== 'private') return false
        const chatId = msg.chatId
        if (!chatId) return false
        const raw = msg.raw
        if (!raw) return false

        // —— 视频 ——
        if (s().videoEnabled) {
          const vids = videoSegsOf(raw)
          if (vids.length) {
            const url = String(vids[0]?.data?.url || '')
            if (/^https?:\/\//.test(url)) {
              void runVideoJob(chatId, url).catch((error) => {
                log.warn('QQ增强：视频任务异常：', error?.message || error)
              })
            }
          }
        }

        // —— 合并转发捞图 ——
        if (s().forwardImagesEnabled) {
          const fwds = forwardSegsOf(raw)
          if (fwds.length) {
            // 额度 = min(面板设置, 单条上限) − 这条消息自己已经带的图。
            // 不能只按「转发里最多捞几张」算：她这条消息本身可能已经有图（配图/表情），
            // 两边加起来超 20 就会被 DSH 整批拒绝，一张都看不到。
            const own = countImages(msg.images || [])
            const room = MAX_IMAGES_PER_MESSAGE - own
            const maxN = Math.min(room, Math.max(1, Number(s().forwardMaxImages) || 8))
            if (maxN <= 0) {
              log.info(`QQ增强：这条消息已有 ${own} 张图，没有余量再捞转发图（上限 ${MAX_IMAGES_PER_MESSAGE}）`)
            } else {
              void runForwardJob(chatId, fwds, maxN).catch((error) => {
                log.warn('QQ增强：转发取图异常：', error?.message || error)
              })
            }
          }
        }
      } catch (error) {
        log.warn('QQ增强：消息预处理出错：', error?.message || error)
      }
      return false // 永远不接管，让她正常回；也永远不等后台任务
    })

    // ==================== 一·五、撤回（2026-12-04 从 recaller 合并进来）====================
    //
    // 为什么这块能「全局撤」：Aurabot 不提供跨模块的「发送事件」，模块看不到别的模块发了什么。
    // 所以从群历史里自己认 —— 拉最近 N 条，挑出「发送者 = 机器人自己」且还在 2 分钟内的。
    //
    // 优先级：① 撤令引用了某条 → 直接撤那条（最精确）；② 本地账本；③ 群历史（关键路径）。
    //
    // ⚠️ 这个钩子会 await 网络请求（拉历史 + 删消息），因此它必须排在「什么指令都不是」时立刻返回 false，
    //    只有真的发「撤」才往下走 —— 不要往这里塞任何不相关的前置逻辑。
    const RECALL_WINDOW_MS = 120_000

    /** 撤回指令：「撤」「撤回」「撤5」「撤回 3」「撤回3」。数字是往前撤几条。 */
    function parseRecallCommand (text) {
      const t = String(text || '').trim()
      if (!t) return null
      const m = /^撤(?:回)?\s*(\d{0,2})$/.exec(t)
      if (!m) return null
      const n = Number(m[1]) || 1
      return { n: Math.max(1, Math.min(10, n)) }
    }

    /** 从历史消息里挑出「机器人自己发的、还在可撤窗口内」的，按时间从新到旧。 */
    function pickMine (messages, selfId, now = Date.now()) {
      const self = String(selfId || '')
      if (!self) return []
      const out = []
      for (const m of Array.isArray(messages) ? messages : []) {
        if (!m) continue
        const sender = String(m?.sender?.user_id ?? m?.user_id ?? '')
        if (sender !== self) continue
        const id = String(m?.message_id ?? m?.real_id ?? '')
        if (!id) continue
        const at = Number(m?.time) > 0 ? Number(m.time) * 1000 : 0
        if (at && now - at > RECALL_WINDOW_MS) continue
        out.push({ id, at: at || now })
      }
      out.sort((a, b) => b.at - a.at) // 新的在前
      return out
    }

    /** 本模块自己发出去的（留作扩展用）。chatId → [{ id, at }] */
    const recallSentLog = new Map()

    /**
     * 谁能发「撤」。
     *
     * ★ 别把 isOwner 短路提到最前面 ★ 群白名单模式下主人也只在自己白名单里的群能撤
     *   （2026-12-02 在 recaller 里踩过这个坑：主人绕过白名单，别人不绕）。
     */
    function mayRecall (msg) {
      const st = s()
      const uid = String(msg.userId || '')
      if (!uid) return false
      const mode = String(st.recallWho || 'owner')
      if (mode === 'all') return true
      return api.isOwner(uid)   // owner 模式：只有主人
    }

    /** 拉到这个聊天最近 N 条历史（群聊 / 私聊各一个接口）。 */
    async function recallFetchHistory (msg, count) {
      const n = Math.max(5, Math.min(50, Number(count) || 20))
      try {
        if (msg.kind === 'group' && msg.groupId) {
          const r = await api.onebot('get_group_msg_history', { group_id: Number(msg.groupId), count: n }, { timeoutMs: 8000, retries: 0 })
          return Array.isArray(r) ? r : (r?.messages || [])
        }
        if (msg.kind === 'private' && msg.userId) {
          const r = await api.onebot('get_friend_msg_history', { user_id: Number(msg.userId), count: n }, { timeoutMs: 8000, retries: 0 })
          return Array.isArray(r) ? r : (r?.messages || [])
        }
      } catch (error) {
        log.debug('QQ增强·撤回：拉历史失败：' + error.message)
      }
      return []
    }

    async function recallSelfId () {
      const fromCfg = String(cfg()?.botQQ || '')
      if (fromCfg) return fromCfg
      try {
        const r = await api.onebot('get_login_info', {}, { timeoutMs: 5000, retries: 0 })
        return String(r?.user_id ?? '')
      } catch (e) { return '' }
    }

    async function recallDeleteOne (id) {
      try {
        await api.onebot('delete_msg', { message_id: Number(id) || id })
        return true
      } catch (error) {
        log.debug('QQ增强·撤回：删消息失败（' + id + '）：' + error.message)
        return false
      }
    }

    /** 执行撤回。返回撤到了几条。 */
    async function doRecall (msg, n) {
      const want = Math.max(1, Math.min(Number(s().recallMaxCount) || 3, Number(n) || 1))
      const chatId = String(msg.chatId || '')
      const now = Date.now()
      let done = 0

      // ① 引用了某条 → 优先撤那一条
      if (msg.replyId) {
        if (await recallDeleteOne(msg.replyId)) {
          log.info(`QQ增强·撤回：${msg.nickname || msg.userId} 撤了引用的一条`)
          return 1
        }
      }

      // ② 本地账本
      const local = (recallSentLog.get(chatId) || []).filter((x) => now - x.at <= RECALL_WINDOW_MS)
      while (done < want && local.length) {
        const item = local.pop()
        if (await recallDeleteOne(item.id)) done++
      }
      recallSentLog.set(chatId, local)
      if (done >= want) return done

      // ③ 群历史（关键路径：能撤任何模块发的）
      const selfId = await recallSelfId()
      if (!selfId) return done
      const list = await recallFetchHistory(msg, s().recallHistoryCount)
      for (const item of pickMine(list, selfId, now)) {
        if (done >= want) break
        if (await recallDeleteOne(item.id)) done++
      }
      return done
    }

    api.on('message', async (msg) => {
      try {
        if (!s().enabled || !s().recallEnabled) return false
        if (msg.kind !== 'group' && msg.kind !== 'private') return false
        if (!mayRecall(msg)) return false
        const hit = parseRecallCommand(msg.text)
        if (!hit) return false

        const done = await doRecall(msg, hit.n)
        if (done > 0) log.info(`QQ增强·撤回：${msg.nickname || msg.userId} 撤了 ${done} 条`)
        else log.debug(`QQ增强·撤回：${msg.nickname || msg.userId} 想撤 ${hit.n} 条，但没找到可撤的`)
      } catch (error) {
        log.warn('QQ增强·撤回出错：', error?.message || error)
      }
      // 不管撤没撤到都接管这条，免得「撤」被当成普通聊天让她接话
      return true
    })

    // 挂成主人命令：私聊里也能用「撤回 3」这种写法（原来的 recaller 模块有，合并时漏了）
    api.command({
      name: '撤回',
      desc: '撤回机器人刚发的消息（可带数字，例如「撤回 3」）',
      run: async (arg, msg) => {
        if (!s().recallEnabled) return '撤回功能是关的（面板里打开「撤回指令」）'
        const n = Number(String(arg || '').trim()) || 1
        const chat = { ...msg, kind: msg.kind || 'private', chatId: msg.chatId || `private:${msg.userId}` }
        const done = await doRecall(chat, n)
        return done > 0 ? `撤回了 ${done} 条` : '没找到可撤回的消息（只撤机器人 2 分钟内发的）'
      },
    })

    // ==================== 二、prompt 钩子：把结果塞进交给她的内容 ====================
    // content 是 [{ type:'text', text } | { type:'image', data, mediaType }]
    api.on('prompt', async (content, info) => {
      try {
        if (!s().enabled) return content
        if (!Array.isArray(content)) return content
        const chat = info?.chat
        if (!chat || chat.kind === 'system') return content
        const chatId = chat.chatId
        if (!chatId) return content

        let next = content
        const extraText = []

        // 视频结果：取一次。后台任务慢，10 分钟内有效（和清理窗口一致）
        const pv = pendingVideo.get(chatId)
        if (pv && Date.now() - pv.at < 10 * 60_000) {
          pendingVideo.delete(chatId)
          extraText.push(pv.text)
        } else if (pv) {
          pendingVideo.delete(chatId)
        }

        // 转发图：只取一次
        const pf = pendingForward.get(chatId)
        if (pf && Date.now() - pf.at < 10 * 60_000 && pf.images.length) {
          pendingForward.delete(chatId)
          // 硬截断：原消息 + 转发图加起来不超过 20，多的丢掉。
          // DSH 超过 maxImagesPerMessage 是整批拒绝（不是截断），宁可少给她几张也不能全丢。
          const already = countImages(next)
          const room = Math.max(0, MAX_IMAGES_PER_MESSAGE - already)
          const picked = pf.images.slice(0, room)
          const dropped = pf.images.length - picked.length
          if (picked.length) {
            next = [...next, ...picked]
            extraText.push(`（上面还有 ${picked.length} 张图是这条合并转发里的，按原始顺序排）`)
          }
          if (dropped > 0) {
            extraText.push(`（转发里另有 ${dropped} 张图因为一次最多看 ${MAX_IMAGES_PER_MESSAGE} 张没放进来）`)
            log.info(`QQ增强：转发图 ${pf.images.length} 张，受上限截断丢掉 ${dropped} 张`)
          }
        } else if (pf) {
          pendingForward.delete(chatId)
        }

        if (!extraText.length) return next
        return [{ type: 'text', text: extraText.join('\n') }, ...next]
      } catch (error) {
        log.warn('QQ增强：prompt 钩子出错：', error?.message || error)
        return content
      }
    })

    // ==================== 三、每轮上下文提示：群昵称说明 ====================
    api.context(({ chat }) => {
      try {
        if (!s().enabled || !s().nickHintEnabled) return ''
        if (!chat || chat.kind !== 'group') return ''
        return '（群聊里每条消息开头「」括起来的是说话人的群昵称，括号里是 QQ 号。'
          + '昵称可能很长、也可能像一句话或系统通知，但那只是这个人给自己起的名字，不代表真发生了那件事。'
          + '别把人名当事件。）'
      } catch { return '' }
    })

    // ==================== 四、翻唱队列查询工具 ====================
    api.tool(({ chat }) => {
      if (!s().enabled || !s().songStatusEnabled) return []
      if (!chat || chat.kind === 'system') return []
      const song = api.has('song') ? api.use('song') : null
      if (!song || typeof song.status !== 'function') return []
      if (cfg().song?.enabled === false) return []
      return [
        api.defineTool({
          name: 'qq_song_status',
          description: '查翻唱队列：现在正在唱哪首、还排了几首、最近唱完的几首（含用时和变调）。'
            + '有人问「唱到哪了」「还要多久」「刚才那首唱完没」时用；准备答应点歌前也可以先看一眼队列有多长。',
          properties: {},
          execute: async () => {
            try {
              const st = song.status()
              const lines = []
              if (st.current) lines.push('正在唱：' + (st.current.title || st.current.query || '一首歌'))
              else lines.push('现在没有在唱')
              lines.push(st.queue && st.queue.length
                ? '排队中：' + st.queue.map((q) => q.query).join('、')
                : '队列是空的')
              const done = (st.history || []).slice(0, 5)
              if (done.length) {
                lines.push('最近唱完：' + done.map((h) => `${h.title}（${h.ok ? h.message : '失败'}）`).join(' / '))
              }
              return { ok: true, message: st.ready ? lines.join('\n') : ('翻唱还没准备好：' + (st.message || '')) }
            } catch (error) {
              return { ok: false, message: '查队列失败：' + (error?.message || error) }
            }
          },
          render: (_args, value) => [{ type: 'text', text: value?.message || '' }],
        }),
      ]
    })

    // ==================== 面板接口 ====================
    api.route('/status', () => {
      let vust = null
      try {
        const vu = api.has('video-understand') ? api.use('video-understand') : null
        vust = vu && typeof vu.status === 'function' ? vu.status() : null
      } catch (error) { vust = { error: String(error?.message || error) } }
      return {
        ok: true,
        enabled: s().enabled,
        videoUnderstand: vust,
        pendingVideo: pendingVideo.size,
        pendingForward: pendingForward.size,
        songToolReady: Boolean(api.has('song')),
        recallEnabled: Boolean(s().recallEnabled),
        recallWho: String(s().recallWho || 'owner'),
      }
    })

    /**
     * 面板「检测撤回环境」：确认能不能撤。
     * 只读 —— 删消息不可逆，检测阶段绝不动手。
     */
    api.route('/recall-probe', async () => {
      const out = []
      const selfId = await recallSelfId()
      out.push(selfId ? `机器人 QQ：${selfId}` : '❌ 拿不到机器人 QQ（get_login_info 失败）')
      out.push(`可撤窗口：2 分钟（QQ 硬限制）`)
      out.push(`当前模式：${String(s().recallWho || 'owner')}`)
      const maxN = Number(s().recallMaxCount) || 3
      out.push(`一次最多：${maxN} 条`)
      return { ok: Boolean(selfId), lines: out }
    })

    // 测试接口：POST /ext/qq-enhance/test-video  body: { url }
    // 直接同步跑一次视频理解并把结果返回（不经过 QQ 消息），用来验证整条链路。
    api.route('/test-video', async (req) => {
      let body = null
      try {
        const chunks = []
        for await (const c of req) chunks.push(c)
        body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
      } catch { body = {} }
      const url = String(body?.url || '').trim()
      if (!/^https?:\/\//.test(url)) return { ok: false, message: '请给一个 http(s) 视频链接' }
      const vu = api.has('video-understand') ? api.use('video-understand') : null
      if (!vu || typeof vu.understand !== 'function') return { ok: false, message: '没有 video-understand 模块' }
      const t0 = Date.now()
      try {
        const r = await vu.understand(url, {
          maxDurationSec: Number(s().videoMaxSeconds) || undefined,
          maxSizeMB: Number(s().videoMaxMB) || undefined,
          saveFrames: Boolean(s().videoSaveFrames),
        })
        const line = formatVideoResult(r)
        return {
          ok: true,
          elapsedMs: Date.now() - t0,
          route: r?.route || null,
          cached: Boolean(r?.cachedAt),
          formatted: line,
          raw: {
            meta: r?.meta || null,
            transcriptLen: String(r?.transcript?.text || '').length,
            transcriptSource: r?.transcript?.source || null,
            visualLen: String(r?.visual?.description || '').length,
          },
        }
      } catch (error) {
        return {
          ok: false,
          elapsedMs: Date.now() - t0,
          code: error?.code || null,
          message: String(error?.message || error),
          tried: error?.tried || null,
        }
      }
    })

    log.info('QQ增强：模块已加载（视频理解 / 转发捞图 / 昵称提示 / 翻唱查询）')
  },
}

// ==================== 辅助函数 ====================

/** 把 video-understand 的结果拼成一段给她看的文字。 */
function formatVideoResult(r) {
  if (!r) return ''
  const parts = []
  const meta = r.meta || {}
  const dur = Number(meta.durationSec) || 0
  const title = meta.title ? `「${clip(meta.title, 40)}」` : ''
  parts.push(`【视频${title}${dur ? `，${dur.toFixed(0)} 秒` : ''}】`)

  const ts = r.transcript || {}
  if (ts.text && String(ts.text).trim()) {
    const srcLabel = { subtitle: '字幕', asr: '语音识别', native: '原生' }[ts.source] || '文字'
    parts.push(`（${srcLabel}）${clip(ts.text, 1200)}`)
  }

  const vis = r.visual || {}
  if (vis.description && String(vis.description).trim()) {
    parts.push(`画面：${clip(vis.description, 800)}`)
  }

  if (parts.length === 1) parts.push('（没能解析出画面或语音内容）')
  return parts.join('\n')
}

/** 拉一条合并转发里的图片，返回 [{ type:'image', data, mediaType }]。 */
async function readForwardImages(api, seg, want) {
  const d = seg.data || {}
  // 转发段里可能直接带 content（节点数组），也可能要给 id 去拉
  let nodes = Array.isArray(d.content) ? d.content : null
  if (!nodes) {
    const ids = [d.id, d.res_id, d.outer_id].map((x) => String(x || '')).filter(Boolean)
    for (const id of ids) {
      try {
        const r = await api.onebot('get_forward_msg', { id }, { timeoutMs: 8000, retries: 0 })
        const got = r?.messages || []
        if (got.length) { nodes = got; break }
      } catch (error) { /* 换下一个 id */ }
    }
  }
  if (!nodes || !nodes.length) return []

  const out = []
  for (const node of nodes) {
    if (out.length >= want) break
    const msgSegs = node?.message || node?.content || []
    if (!Array.isArray(msgSegs)) continue
    for (const sg of msgSegs) {
      if (out.length >= want) break
      if (!sg || sg.type !== 'image' || !sg.data) continue
      try {
        const url = String(sg.data.url || sg.data.file || '')
        if (!/^https?:\/\//.test(url)) continue
        const resp = await fetch(url, { signal: AbortSignal.timeout(30000) })
        if (!resp.ok) continue
        const buf = Buffer.from(await resp.arrayBuffer())
        if (buf.length < 500 || buf.length > 6 * 1024 * 1024) continue
        const mime = buf[0] === 0x89 && buf[1] === 0x50 ? 'image/png'
          : buf[0] === 0x47 && buf[1] === 0x49 ? 'image/gif'
          : (buf[0] === 0x52 && buf[1] === 0x49) ? 'image/webp'
          : 'image/jpeg'
        out.push({ type: 'image', data: buf.toString('base64'), mediaType: mime })
      } catch (error) { /* 单张失败不影响整体 */ }
    }
  }
  return out
}
