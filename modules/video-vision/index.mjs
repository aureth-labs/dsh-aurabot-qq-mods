// Aurabot 视频感知（Video Vision）入口：只做模块定义、注册与接线，业务逻辑都在 lib/。

import { DEFAULT_SETTINGS, SETTINGS } from './lib/config.mjs'
import { createVideoVisionRuntime } from './lib/video-handler.mjs'
import { registerCommands } from './lib/commands.mjs'

export default {
  id: 'video-vision',
  name: '视频感知（Video Vision）',
  version: '1.0.0',
  api: 1,
  description: '让 Aurabot 真正看懂 QQ 私聊 / 群聊视频：智能抽帧 + 可选语音识别，独立视觉模型，短期追问上下文，把结构化资料交给原本的人格聊天流程；不伪造没看到的内容。',
  defaults: { ...DEFAULT_SETTINGS },
  settings: SETTINGS,
  setup(api) {
    const runtime = createVideoVisionRuntime(api)
    api.on('message', async (msg) => {
      try { return await runtime.handleMessage(msg) } catch (error) {
        runtime.commandError('message_hook', error)
        return false
      }
    })
    api.on('prompt', (content, info) => {
      try { return runtime.handlePrompt(content, info) } catch (error) {
        runtime.commandError('prompt_hook', error)
        return undefined
      }
    })
    registerCommands(api, runtime)
    return { dispose: () => runtime.dispose() }
  },
}

