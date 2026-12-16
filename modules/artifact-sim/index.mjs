/** @type {import('../aurabot').AurabotModule} */
// 圣遗物模拟器：从 astrbot_plugin_artifact 移植到 AuraBot 模块接口。
// 群聊、私聊都能用，口令可带可不带 /；数据和原插件相互独立，按 QQ 跨群共享。

import { join } from 'node:path'
import { Game, PRIVATE_GROUP, parseCommand } from './lib/game.mjs'
import { Renderer } from './lib/render.mjs'
import { Store } from './lib/store.mjs'

const DEFAULTS = { critMode: '高双暴概率' }
const SETTINGS = [
  {
    key: 'critMode',
    label: '圣遗物双暴概率',
    type: 'select',
    options: [
      { value: '正常概率', label: '正常概率' },
      { value: '高双暴概率', label: '高双暴概率' },
    ],
    hint: '高双暴模式下，刷取时暴击率和暴击伤害副词条权重提高至 6 倍，升级时双暴命中权重为 4 倍；主属性、数值档位和羽毛重塑不变。',
  },
]

export default {
  id: 'artifact-sim',
  name: '圣遗物模拟器',
  version: '1.0.0',
  api: 1,
  description: '群里/私聊发口令刷五星圣遗物、强化、重塑和看双爆分仓库；不经过模型，带图片卡片',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const dataDir = api.dataDir()
    const store = new Store(join(dataDir, 'players.json'), api.log)
    const game = new Game({ store, bundleDir: api.dir, dataDir, log: api.log })
    const renderer = new Renderer({ moduleDir: api.dir, log: api.log })

    try {
      const saved = api.settings() || {}
      if (saved.critMode === undefined) api.saveSettings({ ...DEFAULTS, ...saved })
    } catch (error) {
      api.log?.warn?.(`圣遗物：保存默认设置失败：${error.message}`)
    }

    let botId = ''

    async function ensureBotId(msg) {
      const fromRaw = msg?.raw?.self_id
      if (fromRaw !== undefined && fromRaw !== null && String(fromRaw)) return String(fromRaw)
      if (botId) return botId
      try {
        const info = await api.onebot('get_login_info', {})
        botId = String(info?.user_id ?? info?.userId ?? '')
      } catch {
        botId = ''
      }
      return botId
    }

    function messageText(quoted) {
      if (!quoted) return ''
      if (typeof quoted.message === 'string') return quoted.message
      if (Array.isArray(quoted.message)) {
        return quoted.message
          .map((seg) =>
            typeof seg === 'string'
              ? seg
              : seg?.type === 'text'
                ? String(seg?.data?.text ?? '')
                : '',
          )
          .join('')
      }
      return String(quoted.raw_message || '')
    }

    async function sendText(chatId, value) {
      try {
        await api.sendText(chatId, String(value ?? ''))
      } catch (error) {
        api.log?.warn?.(`圣遗物：发送文字失败：${error.message}`)
      }
    }

    async function sendImage(chatId, buffer) {
      try {
        await api.sendSegments(
          chatId,
          [{ type: 'image', data: { file: 'base64://' + buffer.toString('base64') } }],
          '[artifact-sim] 圣遗物图片',
        )
      } catch (error) {
        api.log?.warn?.(`圣遗物：发送图片失败：${error.message}`)
      }
    }

    async function handleCommand(msg, cmd) {
      const qq = String(msg.userId ?? '')
      if (!/^\d+$/.test(qq)) return
      const group = msg.kind === 'group' ? String(msg.groupId ?? '') : PRIVATE_GROUP
      const settings = { ...DEFAULTS, ...(api.settings() || {}) }
      const boosted = String(settings.critMode) === '高双暴概率'
      let result
      try {
        result = game.run(
          qq,
          group,
          String(msg.nickname ?? ''),
          cmd,
          String(msg.messageId ?? ''),
          Date.now() / 1000,
          boosted,
        )
      } catch (error) {
        api.log?.error?.(`圣遗物处理失败：${error?.stack || error?.message || error}`)
        await sendText(msg.chatId, '处理失败，请先查 /仓库 确认状态。重塑候选可用 /羽毛 编号 找回。')
        return
      }
      if (!result || result.kind === 'skip') return
      if (result.kind === 'text') {
        await sendText(msg.chatId, result.text)
        return
      }
      if (result.kind === 'help') {
        for (const page of result.pages) await sendText(msg.chatId, page)
        return
      }
      if (result.kind === 'card') {
        let png
        try {
          png = await renderer.card(result.item, result.nick, result.qq, result.place)
        } catch (error) {
          api.log?.warn?.(`圣遗物卡片绘制失败：${error.message}`)
          await sendText(msg.chatId, `卡片绘制失败：${error.message}`)
          return
        }
        await sendImage(msg.chatId, png)
        if (result.note) await sendText(msg.chatId, result.note)
        return
      }
      if (result.kind === 'warehouse') {
        for (const page of result.pages) {
          const items = result.entries.slice((page - 1) * 20, page * 20)
          let png
          try {
            png = await renderer.warehouse(items, result.nick, page, result.total)
          } catch (error) {
            api.log?.warn?.(`圣遗物仓库绘制失败：${error.message}`)
            await sendText(msg.chatId, `卡片绘制失败：${error.message}`)
            return
          }
          await sendImage(msg.chatId, png)
        }
      }
    }

    async function tryAdoptReply(msg, choice) {
      if (!msg.replyId) return false
      try {
        const rawId = String(msg.replyId)
        const id = /^\d+$/.test(rawId) ? Number(rawId) : rawId
        const quoted = await api.onebot('get_msg', { message_id: id })
        const self = await ensureBotId(msg)
        const sender = quoted?.sender?.user_id ?? quoted?.sender?.userId
        if (self && sender !== undefined && sender !== null && String(sender) !== self) return false
        const match = /候选码 ([a-f0-9]{6}) ·/.exec(messageText(quoted))
        if (!match) return false
        await handleCommand(msg, `羽毛 ${choice} ${match[1]}`)
        return true
      } catch (error) {
        api.log?.debug?.(`圣遗物：读取引用消息失败：${error.message}`)
        return false
      }
    }

    api.on('message', async (msg) => {
      if (!msg || msg.kind === 'system' || msg.kind === 'bot') return false
      const text = String(msg.text ?? '').trim()
      if (!text) return false
      if (msg.replyId && (text === '采用' || text === '保留')) {
        return tryAdoptReply(msg, text)
      }
      const cmd = parseCommand(text)
      if (!cmd) return false
      await handleCommand(msg, cmd)
      return true
    })

    api.log?.info?.('圣遗物模拟器已加载：口令 圣遗物 / 刷 / 升级 / 强化 / 羽毛 / 重塑 / 仓库 / 丢弃')
    return { game, renderer, store }
  },
}
