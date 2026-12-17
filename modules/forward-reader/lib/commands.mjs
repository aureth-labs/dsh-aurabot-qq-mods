// 主人用的两条命令：/转发自检（协议端有没有节点 API）和 /转发（把某条转发展开看看）。
// 都是主人私聊或白名单群里手动发的，不做任何自动发送。

import { refOfSegment } from './refs.mjs'
import { chunksOf } from './format.mjs'

const PROTOCOL_LABEL = { auto: '自动 / 不确定', napcat: 'NapCat', lagrange: 'Lagrange', other: '其他 OneBot 实现' }

const say = async (api, msg, text) => {
  const parts = chunksOf(text)
  if (!parts.length) return
  if (typeof api.reply === 'function') await api.reply(msg, parts[0])
  else await api.send(msg.chatId, parts[0])
  for (const part of parts.slice(1)) await api.send(msg.chatId, part)
}

/** 引用消息里如果带合并转发，取出它的引用。 */
async function quotedRef(api, messageId) {
  if (!messageId || typeof api.onebot !== 'function') return null
  try {
    const got = await api.onebot('get_msg', { message_id: messageId })
    const segments = got?.message ?? got?.data?.message
    if (!Array.isArray(segments)) return null
    for (const seg of segments) {
      const ref = refOfSegment(seg)
      if (ref) return ref
    }
  } catch (error) {
    api.log?.debug?.(`取的引用消息失败：${String(error?.message || error)}`)
  }
  return null
}

export function createCommands({ api, gateway, store, options, expandRefs }) {
  /** /转发自检 */
  async function selfCheck(msg) {
    const opts = options()
    const probe = await gateway.probe()
    const stats = gateway.stats()
    const lines = ['合并转发自检', `设置里的协议端：${PROTOCOL_LABEL[opts.protocol] || opts.protocol}`]

    if (probe.versionName) lines.push(`协议端回报：${probe.versionName}`)
    if (probe.api === 'ok') {
      lines.push(`节点 API：可用（get_forward_msg 有回应${stats.goodParam ? `，最近用参数「${stats.goodParam}」成功` : ''}）`)
    } else if (probe.api === 'unsupported') {
      lines.push('节点 API：不可用 —— 协议端没有实现 get_forward_msg')
    } else if (probe.api === 'timeout') {
      lines.push('节点 API：没等到回应（8 秒超时），可能网关卡住了')
    } else {
      lines.push('节点 API：没探出来')
    }

    const batch = store.latest(msg?.chatId)
    if (batch?.refs?.length) {
      const results = await gateway.probeParam(batch.refs[0])
      const good = results.filter((r) => r.ok)
      if (good.length) {
        lines.push(`拿手上这条转发实测：${good.map((r) => `「${r.param}」可用（${r.count} 条）`).join('、')}`)
      } else if (results.length) {
        const why = results.find((r) => r.unsupported) ? '协议端不支持这个接口' : (results[0].error || '都失败了')
        lines.push(`拿手上这条转发实测：三个参数名都拉不到（${why}）`)
      }
      lines.push(`待展开：这个聊天还有 ${store.pendingCount(msg?.chatId)} 条`)
    }

    if (probe.api !== 'ok') {
      lines.push('', '怎么办：')
      lines.push('1. 把协议端升级到实现了 get_forward_msg 的版本（NapCat、Lagrange 的新版本都支持）')
      lines.push('2. 确认设置里的「协议端」和实际接的那个一致，再发一次 /转发自检')
      lines.push('3. 协议端确实不开放节点 API 时，这个模块读不到转发正文，只能看到占位符')
      if (probe.error) lines.push(`最后的报错：${String(probe.error).slice(0, 200)}`)
    }

    return say(api, msg, lines.join('\n'))
  }

  /** /转发 [转发ID] */
  async function showForward(arg, msg) {
    const opts = options()
    let refs = null

    if (arg) refs = [{ id: arg.trim() }]
    else if (msg?.replyId) {
      const ref = await quotedRef(api, msg.replyId)
      if (ref) refs = [ref]
    } else {
      const batch = store.latest(msg?.chatId)
      if (batch) refs = batch.refs
    }

    if (!refs?.length) {
      await say(api, msg, '用法：引用一条合并转发后发 /转发，或 /转发 <转发ID>。这个聊天里也没有记下的转发。')
      return
    }

    const got = await expandRefs(refs, opts)
    if (!got.ok) {
      await say(api, msg, '没读到这条转发的内容。可以先发 /转发自检，看看协议端有没有开放转发消息节点 API。')
      return
    }
    await say(api, msg, got.text)
  }

  return { selfCheck, showForward }
}
