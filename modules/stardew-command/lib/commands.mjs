// QQ 命令的分发：把 /星露谷听令 后面的字变成对 game 的调用。

import { parseActionAndArgs } from './text.mjs'

export const COMMAND_USAGE = [
  '/星露谷听令 — 看游戏连没连上、现在什么状态',
  '/星露谷听令 启动 — 启动游戏并读档（要先填游戏目录）',
  '/星露谷听令 动作 <动作名> [JSON参数] — 直接执行一个游戏动作，比如 /星露谷听令 动作 water_crops',
  '/星露谷听令 帮助 [关键词] — 看模组有哪些动作、参数是什么',
  '/星露谷听令 停止 — 中止正在执行的长动作',
].join('\n')

export function createCommandRunner(game) {
  return async (arg) => {
    const text = String(arg ?? '').trim()
    if (!text || text === '状态') return game.brief()

    const m = /^(\S+)(?:\s+([\s\S]*))?$/.exec(text)
    const sub = m[1]
    const rest = (m[2] ?? '').trim()

    switch (sub) {
      case '启动':
      case '开始':
        return game.launch()
      case '帮助':
      case 'help': {
        const r = await game.help(rest)
        return r.message
      }
      case '停止':
      case '取消': {
        const r = await game.cancel()
        return r.message
      }
      case '动作': {
        const parsed = parseActionAndArgs(rest)
        if (parsed.error) return parsed.error
        const r = await game.act(parsed.action, parsed.args)
        return r.message
      }
      default:
        return `不认识的子命令「${sub}」。\n\n用法：\n${COMMAND_USAGE}`
    }
  }
}
