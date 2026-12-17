// 群聊摘要（group-digest）v1.0.0：入口只放定义和接线，取数/整理在 lib/。
// 主人问「群里在聊什么」→ 她用 group_digest 工具取最近消息，自己概括；
// 主人也可以直接发「群摘要 <群号或群名> [条数]」让她整理成摘要。
// 只读：不发消息、不改配置；读取来源是插件的原话档案 / 聊天流水。

import { collect, resolveGroup, summarize } from './lib/collect.mjs'
import {
  DEFAULTS, buildSummaryPrompt, clampLimit, clampWindow, formatTranscript,
  isAllowed, parseArg, parseGroupList, trimForTool,
} from './lib/parse.mjs'

const USAGE = '用法：群摘要 <群号或群名> [条数]，比如「群摘要 123456789 50」'

export default {
  id: 'group-digest',
  name: '群聊摘要',
  version: '1.0.0',
  api: 1,
  description: '把某个群最近的消息整理成摘要：主人问「群里在聊什么」时她用工具取消息自己概括，也可以发命令直接要一段摘要。',
  defaults: { ...DEFAULTS },
  settings: [
    { key: 'groups', label: '允许查询的群', type: 'textarea', hint: '每行一个群号；留空表示不限制。命令和工具都按这里放行', placeholder: '123456789\n987654321' },
    { key: 'limit', label: '一次取多少条', type: 'number', min: 10, max: 200, step: 10, hint: `默认 ${DEFAULTS.limit} 条，最多 200 条` },
    { key: 'window', label: '只看最近多少分钟', type: 'number', min: 0, max: 1440, step: 30, hint: '0 = 不限时间，只按条数截' },
    {
      key: 'style', label: '摘要风格', type: 'select', options: [{ value: 'bullet', label: '分条要点' }, { value: 'paragraph', label: '一段话' }],
      hint: '命令给的摘要用这个格式；她在聊天里自己说的不受影响',
    },
  ],

  setup(api) {
    const options = () => {
      const s = api.settings() || {}
      return {
        groups: parseGroupList(s.groups),
        limit: clampLimit(s.limit),
        window: clampWindow(s.window),
        style: s.style === 'paragraph' ? 'paragraph' : 'bullet',
      }
    }

    /**
     * 取消息 + 概括，命令和工具共用。
     * 返回 { ok, message, title?, count?, items? }。
     */
    const digest = async (query, limitOverride) => {
      const opts = options()
      const group = resolveGroup(api, query)
      if (!group) return { ok: false, message: `找不到群「${query}」：可以用群号，或者用她待过的群名` }
      if (!isAllowed(opts.groups, group.id)) return { ok: false, message: `群 ${group.id} 不在允许查询的名单里（面板「群聊摘要」里加）` }
      const limit = clampLimit(limitOverride || opts.limit)
      const { items } = collect(api, group.id, { limit, window: opts.window })
      if (!items.length) {
        return { ok: false, message: `「${group.title}」最近没有能读的消息（原话档案关着时只能读到今天的聊天流水）` }
      }
      const transcript = formatTranscript(items, { limit, maxChars: 160 })
      const prompt = buildSummaryPrompt({ title: group.title, transcript, count: items.length, style: opts.style })
      const text = await summarize(api, { items, prompt })
      return { ok: true, message: text, title: group.title, count: items.length, items, limit }
    }

    api.command({
      name: '群摘要',
      aliases: ['摘要', 'groupdigest'],
      desc: '把某个群最近的消息整理成摘要：群摘要 <群号或群名> [条数]',
      sensitive: true, // 摘要里是别人的聊天内容，只给主人看，日志也不留回执
      run: async (arg) => {
        const parsed = parseArg(arg)
        if (!parsed) return USAGE
        const r = await digest(parsed.query, parsed.limit)
        if (!r.ok) return r.message
        return `「${r.title}」最近 ${r.count} 条：\n${r.message}`
      },
    })

    api.tool(({ chat, sessionId }) => {
      if (!chat || chat.kind === 'system') return []
      return api.defineTool({
        name: 'group_digest',
        description: '取某个群最近的消息原文，用来说明群里在聊什么。主人问「群里/XX 群最近聊了什么」时用；只能看允许查询的群。',
        properties: {
          group: { type: 'string', description: '群号，或者她待过的群名' },
          limit: { type: 'number', description: '最多取多少条，默认按面板设置' },
        },
        required: ['group'],
        execute: async ({ group, limit }) => {
          // 授权：这一轮说话的人必须全是主人（群友搭话时不能借权看群）
          const allOwner = api.core.hub.turnSendersAllOwner?.(sessionId)
          if (!allOwner) return { ok: false, message: '只有主人能看群聊摘要' }
          const r = await digest(String(group || ''), limit)
          if (!r.ok) return r
          const transcript = trimForTool(formatTranscript(r.items, { limit: r.limit, maxChars: 160 }))
          return {
            ok: true,
            message: [
              `「${r.title}」最近 ${r.count} 条消息：`,
              transcript,
              '',
              '用你自己的话概括给主人听，别逐条复述；看不清的地方就说看不出，别编。',
            ].join('\n'),
          }
        },
      })
    })

    api.rule((kind) => (kind === 'private'
      ? '主人问某个群最近在聊什么时，用 group_digest 工具取那个群的最近消息，再自己概括；别凭印象编，也别把群友的聊天转给外人。'
      : ''))
  },
}
