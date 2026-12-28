// 星露谷听令：把 QQ 里的指令接到游戏里的 BlindWhaleFarmer MCP 服务器。
// 这里只放模块定义和接线；协议、文本处理、启动游戏都在 lib/。

import { DEFAULTS, SETTINGS, normalizeSettings, isWhitelisted } from './lib/settings.mjs'
import { createGame } from './lib/game.mjs'
import { createCommandRunner } from './lib/commands.mjs'

const RULE = '你可以操作《星露谷物语》：主人私聊里让你在游戏里做事（浇水、收获、清理、走路、买卖、睡觉等）时，先用 stardew_status 看真实的游戏状态，再用 stardew_act 执行；不确定动作名或参数时先查 stardew_help。只根据工具返回的结果回答——没执行或失败了就直说，别只回一句“好”。主人只是闲聊、没让你动游戏时，不要调用这些工具。'

// social 档里白名单私聊和群聊共用同一份规则，所以写成“看得到这些工具时才适用”。
const WHITELIST_RULE = '如果当前对话里能看到 stardew_status / stardew_act / stardew_help 这三个工具：主人或主人白名单里的朋友在私聊里让你在游戏里做事（浇水、收获、清理、走路、买卖、睡觉等）时，先用 stardew_status 看真实的游戏状态，再用 stardew_act 执行；不确定动作名或参数时先查 stardew_help。只根据工具返回的结果回答——没执行或失败了就直说，别只回一句“好”。看不到这三个工具时忽略这条。'

/** @type {any} */
export default {
  id: 'stardew-command',
  name: '星露谷听令',
  version: '1.1.0',
  api: 1,
  description: '让主人在 QQ 里指挥她操作《星露谷物语》：通过本机 BlindWhaleFarmer 模组的 MCP 接口读状态、真正执行动作并回报真实结果。',
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const game = createGame({
      getSettings: () => normalizeSettings(api.settings()),
      log: api.log,
    })

    const statusTool = api.defineTool({
      name: 'stardew_status',
      description: '读取《星露谷物语》当前的真实状态（时间、位置、体力、金钱、背包、附近可做的事等）。主人要你操作星露谷之前先用它看状态；执行动作之后也用它确认结果。只读，不会动游戏。',
      properties: {
        section: { type: 'string', description: '可选：只看某一节，比如 箱子、人物、任务、出口；不填看紧凑总览' },
      },
      execute: async ({ section } = {}) => game.status(section),
    })

    const actTool = api.defineTool({
      name: 'stardew_act',
      description: '在《星露谷物语》里真正执行一个动作（会改变游戏：浇水、收获、移动、清理、播种、买卖、睡觉……）。action 必须是 stardew_help 列出的动作名，args 是它的参数对象（没有就省略）。主人明确让你在游戏里做事时才调用；先 stardew_status 看状态，做完再 stardew_status 确认。返回里出现“还在执行”时说明动作还在进行：别重复执行，过会儿看状态。',
      properties: {
        action: { type: 'string', description: '动作名，比如 water_crops、harvest_crops、move_to、clear_area、sleep' },
        args: { type: 'object', additionalProperties: true, description: '这个动作的参数对象，比如 {"x":64,"y":15}；没有参数就不填' },
      },
      required: ['action'],
      execute: async ({ action, args }) => game.act(action, args),
    })

    const helpTool = api.defineTool({
      name: 'stardew_help',
      description: '列出《星露谷物语》游戏模组提供的全部动作：名字、参数和一句话说明。不确定某个动作叫什么、要什么参数时用。',
      properties: {
        query: { type: 'string', description: '可选：只看名字或说明里包含这个词的动作，比如 水、树、鱼' },
      },
      execute: async ({ query } = {}) => game.help(query),
    })

    // 只给私聊：主人（level === 'full'）或设置里「白名单 QQ」的人；群里拿不到。
    api.tool(({ chat, level } = {}) => {
      if (!chat || chat.kind !== 'private') return []
      const s = normalizeSettings(api.settings())
      const allowed = level === 'full' || (level === 'social' && isWhitelisted(s, chat.userId))
      if (!allowed) return []
      return [statusTool, actTool, helpTool]
    })

    api.rule((kind) => {
      if (kind === 'private') return RULE
      if (kind === 'social' && normalizeSettings(api.settings()).whitelist.trim()) return WHITELIST_RULE
      return ''
    })

    const runCommand = createCommandRunner(game)
    api.command({
      name: '星露谷听令',
      aliases: ['星露谷指令'],
      delegatable: true,
      desc: '指挥她操作星露谷：/星露谷听令 [状态｜启动｜动作 <动作名> [JSON]｜帮助 [词]｜停止]',
      run: async (arg, msg) => {
        if (msg && !api.isOwner(msg.userId)) {
          const s = normalizeSettings(api.settings())
          if (!isWhitelisted(s, msg.userId)) return '这条命令只给主人和设置里「白名单 QQ」的人用。'
        }
        return runCommand(arg)
      },
    })

    const s = normalizeSettings(api.settings())
    api.log.info(`星露谷听令：已就绪，等本机 MCP（127.0.0.1:${s.port}）；给主人私聊${s.whitelist.trim() ? '和白名单里的 QQ' : ''}`)
  },
}
