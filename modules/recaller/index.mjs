// 「撤回」模块：在群里发「撤」就把机器人刚发的消息撤回。
//
// 为什么单独做成模块（2026-11-29 使用者要求）：
// 原来「撤回」是画图模块私有的，只能撤画图发的图。群友想要「刚才那句说错了，撤掉」，
// 或者别的模块发错东西，就没办法。所以拆成全局模块。
//
// ★ 关键难点：怎么知道「机器人自己刚才发了什么」★
// Aurabot 1.3.0 不提供跨模块的「发送事件」。模块只能看到别处发来的消息（api.on('message')），
// 看不到别的模块发了什么。所以这里用三条路，按可靠性排序：
//
//   ① 引用消息  如果撤令本身引用了某条，直接撤那条（最精确，用户指哪打哪）
//   ② 本地账本  本模块自己经手发的（目前不主动发消息，留给以后）
//   ③ 群历史    拉最近 N 条，挑「发送者 = 机器人」的（最通用，能撤任何模块发的）
//
// ③ 是本模块真正能「全局」的关键：不依赖别的模块配合，自己从历史里认。

import { join } from 'node:path'

/** QQ 只允许撤回 2 分钟内的消息，这个窗口别调大（调了也撤不掉）。 */
export const RECALL_WINDOW_MS = 120_000

/** 撤回指令：「撤」「撤回」「撤5」「撤回 3」「撤回3」。数字是往前撤几条。 */
export function parseRecallCommand (text) {
  const s = String(text || '').trim()
  if (!s) return null
  const m = /^撤(?:回)?\s*(\d{0,2})$/.exec(s)
  if (!m) return null
  const n = Number(m[1]) || 1
  return { n: Math.max(1, Math.min(10, n)) }
}

/**
 * 从历史消息里挑出「机器人自己发的、还在可撤窗口内」的，按时间从新到旧。
 * @param {Array} messages  get_group_msg_history / get_friend_msg_history 返回的数组
 * @param {string} selfId   机器人 QQ
 * @param {number} now
 */
export function pickMine (messages, selfId, now = Date.now()) {
  const self = String(selfId || '')
  if (!self) return []
  const out = []
  for (const m of Array.isArray(messages) ? messages : []) {
    if (!m) continue
    const sender = String(m?.sender?.user_id ?? m?.user_id ?? '')
    if (sender !== self) continue
    const id = String(m?.message_id ?? m?.real_id ?? '')
    if (!id) continue
    // QQ 的 time 是秒
    const at = Number(m?.time) > 0 ? Number(m.time) * 1000 : 0
    // 时间缺失就别猜：交给 delete_msg 去判断能不能撤
    if (at && now - at > RECALL_WINDOW_MS) continue
    out.push({ id, at: at || now })
  }
  out.sort((a, b) => b.at - a.at) // 新的在前
  return out
}

export default {
  id: 'recaller',
  name: '撤回',
  version: '1.0.0',
  api: 1,
  description: '发「撤」撤回机器人刚发的消息，全局生效',
  tab: 'recaller',
  navGroup: 'express',
  panel: 'panel.js',
  flag: 'enabled',
  defaults: {
    enabled: true,
    // 只认这些人发「撤」：owner = 只有主人；all = 谁都能；groups = 白名单群里谁都能
    whoCanRecall: 'owner',
    // 白名单群号（whoCanRecall = groups 时用）
    groups: '',
    // 一次最多撤几条（指令里写数字也不超过这个）
    maxCount: 3,
    // 拉多少条历史来找机器人自己发的消息
    historyCount: 20,
  },

  setup (api) {
    const log = api.log
    const s = () => api.settings()

    /** 本模块自己发出去的（目前不主动发消息，留着给以后扩展用）。chatId → [{ id, at }] */
    const sentLog = new Map()

    /**
     * 清掉没用的群记录。
     *
     * 为什么需要（2026-11-30 排查）：sentLog 按 chatId 存，机器人被拉进多少个群
     * 就有多少条，而且一个群只要发过消息就永远留着。
     * 撤回窗口只有 2 分钟，超过 10 分钟的记录一定用不上了。
     */
    const pruneSentLog = (now = Date.now()) => {
      if (sentLog.size < 30) return            // 群不多就不扫
      for (const [cid, list] of sentLog) {
        const alive = (list || []).filter((x) => now - x.at <= RECALL_WINDOW_MS)
        if (alive.length) sentLog.set(cid, alive)
        else sentLog.delete(cid)               // 整个群都没可用记录 → 删掉这个 key
      }
    }

    const noteSent = (chatId, r) => {
      const id = r && r.message_id !== undefined && r.message_id !== null ? String(r.message_id) : ''
      if (!chatId || !id) return
      const now = Date.now()
      const list = (sentLog.get(chatId) || []).filter((x) => now - x.at <= RECALL_WINDOW_MS)
      list.push({ id, at: now })
      sentLog.set(chatId, list.slice(-20))
      pruneSentLog(now)
    }

    const toSet = (v) => {
      if (Array.isArray(v)) return new Set(v.map((x) => String(x).trim()).filter(Boolean))
      if (typeof v === 'string') return new Set(v.split(/[\s,，;；\n]+/).map((x) => x.trim()).filter(Boolean))
      return new Set()
    }

    /** 谁能发「撤」。 */
    function mayRecall (msg) {
      const st = s()
      const uid = String(msg.userId || '')
      if (!uid) return false
      // 主人永远能用
      if (api.isOwner(uid)) return true
      const mode = String(st.whoCanRecall || 'owner')
      if (mode === 'all') return true
      if (mode === 'groups') {
        const gid = String(msg.groupId || '')
        if (gid && toSet(st.groups).has(gid)) return true
      }
      return false
    }

    /** 拉到这个聊天最近 N 条历史（群聊 / 私聊各一个接口）。 */
    async function fetchHistory (msg, count) {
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
        log.debug('拉历史失败：' + error.message)
      }
      return []
    }

    /** 机器人自己的 QQ。 */
    async function selfIdOf () {
      const fromCfg = String(api.config()?.botQQ || '')
      if (fromCfg) return fromCfg
      try {
        const r = await api.onebot('get_login_info', {}, { timeoutMs: 5000, retries: 0 })
        return String(r?.user_id ?? '')
      } catch (e) {
        return ''
      }
    }

    /** 删一条；成功返回 true。 */
    async function deleteOne (id) {
      try {
        await api.onebot('delete_msg', { message_id: Number(id) || id })
        return true
      } catch (error) {
        log.debug('删消息失败（' + id + '）：' + error.message)
        return false
      }
    }

    /**
     * 执行撤回。返回撤到了几条。
     * 优先级：① 引用 → ② 本地账本 → ③ 群历史
     */
    async function recall (msg, n) {
      const want = Math.max(1, Math.min(Number(s().maxCount) || 3, Number(n) || 1))
      const chatId = String(msg.chatId || '')
      const now = Date.now()
      let done = 0

      // ① 引用了某条 → 优先撤那一条（精确指定，不用凑 want 条）
      if (msg.replyId) {
        if (await deleteOne(msg.replyId)) {
          log.info(`撤回：${msg.nickname || msg.userId} 撤了引用的一条`)
          return 1
        }
        // 撤不掉（别人的消息 / 已超时）就继续走常规路径
      }

      // ② 本地账本
      const local = (sentLog.get(chatId) || []).filter((x) => now - x.at <= RECALL_WINDOW_MS)
      while (done < want && local.length) {
        const item = local.pop()
        if (await deleteOne(item.id)) done++
      }
      sentLog.set(chatId, local)
      if (done >= want) return done

      // ③ 群历史（关键路径：能撤任何模块发的消息）
      const selfId = await selfIdOf()
      if (!selfId) return done
      const list = await fetchHistory(msg, s().historyCount)
      for (const item of pickMine(list, selfId, now)) {
        if (done >= want) break
        if (await deleteOne(item.id)) done++
      }

      return done
    }

    /** 最近出现过消息的群号（面板检测用它来试拉历史）。 */
    let lastGroupId = ''

    // ---------- 指令入口 ----------
    api.on('message', async (msg) => {
      if (msg.kind === 'group' && msg.groupId) lastGroupId = String(msg.groupId)
      if (!s().enabled) return false
      if (msg.kind !== 'group' && msg.kind !== 'private') return false
      if (!mayRecall(msg)) return false
      const hit = parseRecallCommand(msg.text)
      if (!hit) return false

      try {
        const done = await recall(msg, hit.n)
        if (done > 0) log.info(`撤回：${msg.nickname || msg.userId} 撤了 ${done} 条`)
        else log.debug(`撤回：${msg.nickname || msg.userId} 想撤 ${hit.n} 条，但没找到可撤的`)
      } catch (error) {
        log.warn('撤回出错：', error.message)
      }
      // 不管撤没撤到都接管这条消息，免得「撤」被当成普通聊天让她接话
      return true
    })

    // 挂成主人命令（私聊也能用）
    api.command({
      name: '撤回',
      desc: '撤回机器人刚发的消息（可带数字，例如「撤3」）',
      run: async (arg, msg) => {
        const n = Number(String(arg || '').trim()) || 1
        const chat = { ...msg, kind: msg.kind || 'private', chatId: msg.chatId || `private:${msg.userId}` }
        const done = await recall(chat, n)
        return done > 0 ? `撤回了 ${done} 条` : '没找到可撤回的消息（只撤机器人 2 分钟内发的）'
      },
    })

    /**
     * 面板「检测环境」：确认这几件事能不能做到。
     * 只读，不删任何东西——删消息是不可逆的，检测阶段绝不动手。
     */
    api.route('/probe', async () => {
      const out = []
      // ① 机器人身份
      const selfId = await selfIdOf()
      out.push(selfId ? `机器人 QQ：${selfId}` : '❌ 拿不到机器人 QQ（get_login_info 失败）')

      // ② 群历史能不能拉（这是全局撤回的关键）
      //    从最近的群消息里挑一个群来试
      const gid = lastGroupId
      if (!gid) {
        out.push('⚠ 最近没有群消息，无法测试拉历史（在群里说句话再点一次）')
      } else {
        const list = await fetchHistory({ kind: 'group', groupId: gid, userId: '0', chatId: `group:${gid}` }, s().historyCount)
        if (!list.length) {
          out.push(`❌ 拉不到群 ${gid} 的历史消息（网关可能不支持 get_group_msg_history）`)
        } else {
          const mine = selfId ? pickMine(list, selfId, Date.now()) : []
          out.push(`✔ 群 ${gid} 拉到 ${list.length} 条历史`)
          out.push(mine.length
            ? `✔ 其中 ${mine.length} 条是机器人 2 分钟内发的（可以撤）`
            : '⚠ 机器人 2 分钟内没在这个群发过消息，所以现在没东西可撤（这是正常的）')
        }
      }

      const ok = Boolean(selfId) && out.every((x) => !x.startsWith('❌'))
      return { ok, message: out.join('\n') }
    })

    return { recall, noteSent }
  },
}
