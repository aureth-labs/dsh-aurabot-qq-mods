// 生活画面：把她此刻的虚拟生活交给生图模块画成图，发到当前聊天。
// 具体的数据读取、提示词和存图都在 lib/，这里只做定义和接线。
import { createLifeShot } from './lib/service.mjs'
import { MODULE_DEFAULTS } from './lib/settings.mjs'

/** @type {import('../aurabot').AurabotModule} */
export default {
  id: 'life-shot',
  name: '生活画面',
  version: '1.0.0',
  api: 1,
  description: '把她的虚拟生活——余额、背包、吃的和最近玩的游戏——交给生图模块画成一张生活画面，发到聊天里。',
  defaults: MODULE_DEFAULTS,
  settings: [
    { key: 'enabled', label: '启用生活画面', type: 'switch', hint: '关掉后 life_shot 工具和 /生活画面 都不会真的生图' },
    { key: 'includeDataOnImage', label: '把关键数据写进图里', type: 'switch', hint: '开：让生图在画面里加小卡片或字幕写余额、吃的、玩的；文字可能不如真实数据精确。关：只画场景不带字' },
    { key: 'keepShots', label: '保留最近几张图', type: 'number', min: 1, max: 50, step: 1, hint: '旧图会自动清理，默认保留 12 张' },
    { key: 'style', label: '画面风格', type: 'textarea', hint: '追加给生图的风格要求，默认是温馨明亮的二次元日常插画' },
  ],
  tab: 'imagegen',

  setup(api) {
    const shot = createLifeShot(api)

    api.command({
      name: '生活画面',
      aliases: ['画面', '生活照'],
      desc: '把她的虚拟生活画面画出来发到当前聊天；后面可写想看的东西，如 /画面 寿司',
      run: (arg, msg) => shot.fromCommand(arg, msg),
    })

    // 只给主人私聊挂工具：生图要花钱，也避免别人借她的生图服务刷图。
    api.tool((where) => {
      if (!where || !where.chat || where.chat.kind === 'system') return []
      if (where.level !== 'full') return []
      return api.defineTool({
        name: 'life_shot',
        description: '把她的虚拟生活画面画成图发到当前聊天。对方说「刚刚玩的画面给我看看」「寿司也给我看看」「你在虚拟世界里长什么样」这类话时用。',
        properties: {
          focus: { type: 'string', description: '可选：这次特别想看的东西，比如「刚刚玩的游戏」「寿司」「现在的房间」；不填就画当下整幅生活画面' },
        },
        required: [],
        execute: async ({ focus } = {}) => shot.fromTool(where.chat, focus),
      })
    })

    api.rule((kind) => {
      if (kind !== 'private' || api.settings().enabled === false) return ''
      return '你会把虚拟生活画成画面发出来：对方要「刚刚玩的画面」「寿司也给我看看」这类内容时，用 life_shot 工具；focus 填她想看的具体东西，不填就画当下全景。工具会直接把图发到聊天。'
    })

    api.log.info('生活画面已就绪：/生活画面、/画面 [想看什么]，主人私聊可用 life_shot')
  },
}
