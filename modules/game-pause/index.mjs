// 游戏操控紧急暂停：把主人配置的本地暂停/恢复命令接到 QQ 触发上。
// 入口只放定义和接线，命令解析、触发词匹配和状态机都在 lib/。

import { DEFAULTS, SETTINGS } from './lib/defaults.mjs'
import { createGamePauseController } from './lib/controller.mjs'

const ID = 'game-pause'
const NAME = '游戏操控紧急暂停'
const VERSION = '1.0.0'
const DESCRIPTION = '主人一句话紧急暂停她对游戏角色的操控：执行主人提供的暂停/恢复命令，可接入模拟器、手柄映射或游戏 mod 接口；暂停时约束她不要继续操作。'

function errorText(error) {
  return String((error && error.message) || error || '未知错误').slice(0, 300)
}

function isOwnerMessage(api, msg) {
  try {
    const id = String((msg && msg.userId) || '').trim()
    if (!id) return false
    if (typeof api.isOwner !== 'function' || !api.isOwner(id)) return false
    const cfg = typeof api.config === 'function' ? api.config() || {} : {}
    const ownerQQ = String(cfg.ownerQQ || '').trim()
    return !ownerQQ || id === ownerQQ
  } catch {
    return false
  }
}

export default {
  id: ID,
  name: NAME,
  version: VERSION,
  api: 1,
  description: DESCRIPTION,
  defaults: DEFAULTS,
  settings: SETTINGS,

  setup(api) {
    const hooks = api.__gamePauseTestHooks || {}
    const controller = createGamePauseController(api, {
      runCommand: hooks.runCommand,
      now: hooks.now,
    })
    const log = api.log || {}
    const warn = (message) => {
      try {
        if (typeof log.warn === 'function') log.warn(message)
      } catch {
        // 日志失败不能影响暂停/恢复本身
      }
    }

    const denied = '只有主人可以操作游戏操控开关。'

    async function runForOwner(action, msg) {
      if (!isOwnerMessage(api, msg)) return denied
      try {
        if (action === 'pause') return (await controller.pause()).message
        if (action === 'resume') return (await controller.resume()).message
        return controller.status().message
      } catch (error) {
        warn(`游戏操控紧急暂停：${action} 出错：${errorText(error)}`)
        return `⚠️ 游戏操控开关出错：${errorText(error)}`
      }
    }

    api.command({
      name: '游戏暂停',
      aliases: ['暂停游戏', '停手'],
      desc: '紧急停住她对游戏角色的操控（执行设置里的暂停命令）',
      run: async (_arg, msg) => runForOwner('pause', msg),
    })
    api.command({
      name: '游戏继续',
      aliases: ['继续游戏', '恢复操控'],
      desc: '恢复她对游戏角色的操控（执行设置里的恢复命令）',
      run: async (_arg, msg) => runForOwner('resume', msg),
    })
    api.command({
      name: '游戏状态',
      aliases: ['操控状态'],
      desc: '查看游戏操控现在是暂停还是恢复',
      run: async (_arg, msg) => runForOwner('status', msg),
    })

    // 触发词只在主人发的、她能处理的消息上生效；主人命令不走 message 事件。
    api.on('message', async (msg) => {
      if (!msg || typeof msg.text !== 'string') return false
      if (!isOwnerMessage(api, msg)) return false
      const action = controller.actionForMessage(msg.text)
      if (!action) return false
      if (action === 'resume' && !controller.isPaused()) return false

      let text
      try {
        const result = action === 'pause'
          ? await controller.pause()
          : await controller.resume()
        text = result.message
      } catch (error) {
        warn(`游戏操控紧急暂停：${action} 出错：${errorText(error)}`)
        text = `⚠️ 游戏操控开关出错：${errorText(error)}`
      }
      try {
        await api.reply(msg, text)
      } catch (error) {
        warn(`游戏操控紧急暂停：回执发送失败：${errorText(error)}`)
      }
      // 即使命令失败，也接管这条暂停请求，不让她把“停手”当成普通聊天继续操作游戏。
      return true
    })

    api.rule(() => controller.ruleText())

    if (controller.isPaused()) {
      try {
        if (typeof log.info === 'function') log.info('游戏操控紧急暂停：恢复了上次的暂停状态')
      } catch {
        // 仅日志
      }
    }

    return {
      isPaused: controller.isPaused,
      pause: controller.pause,
      resume: controller.resume,
      status: controller.status,
    }
  },
}
