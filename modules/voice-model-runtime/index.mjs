// 音色模型显存管家：谁在吃显存、还剩多少、现在装的是哪一档，都摆在明面上。
// 想换模型的时候先算一遍，装不下就直说，不硬上——硬上的结果一律是爆显存。
import { listProfiles, load, status, unload } from './lib/runtime.mjs'

export default {
  id: 'voice-model-runtime',
  name: '音色模型显存管家',
  version: '1.0.0',
  api: 1,
  description: '看显存、按档位加载或卸载本机音色模型，装不下先劝退',
  tab: 'voice',
  defaults: {
    on: true,
    profiles: '',
    smiEnabled: true,
    smiCommand:
      'nvidia-smi --query-gpu=index,name,memory.total,memory.used,memory.free --format=csv,noheader,nounits',
    headroomMiB: 512,
    loadCommand: '',
    unloadCommand: '',
    port: '',
    loadTimeoutMs: 120000,
    unloadTimeoutMs: 60000,
    unloadBeforeLoad: true,
  },
  settings: [
    { key: 'on', label: '启用', type: 'switch', hint: '关掉之后工具不会出现在她的工具表里' },
    {
      key: 'profiles',
      label: '模型档位',
      type: 'textarea',
      hint: '一行一个：名字|模型路径|显存MB|备注（也可以写 JSON 数组）。从小到大排好，挑档时会用在里面对',
    },
    { key: 'smiEnabled', label: '查显存', type: 'switch', hint: '关掉就不跑 nvidia-smi，只按档位表说事' },
    { key: 'smiCommand', label: '查显存的命令', type: 'text', hint: '默认 nvidia-smi 的 csv 输出，改了要保证格式一样' },
    {
      key: 'headroomMiB',
      label: '留多少余量',
      type: 'number',
      min: 0,
      max: 8192,
      step: 128,
      hint: '不把显存塞满，留这些给运行时',
    },
    {
      key: 'loadCommand',
      label: '默认加载命令',
      type: 'text',
      placeholder: 'python serve_tts.py --model "{path}" --port {port}',
      hint: '档位自己没写命令就用这条；可用 {model} {path} {port}',
    },
    {
      key: 'unloadCommand',
      label: '默认卸载命令',
      type: 'text',
      placeholder: 'python serve_tts.py stop --model "{model}"',
      hint: '同上，可用 {model} {path} {port}',
    },
    { key: 'port', label: '服务端口', type: 'text', placeholder: '9880', hint: '替换命令里的 {port}' },
    { key: 'loadTimeoutMs', label: '加载超时（毫秒）', type: 'number', min: 5000, max: 1800000, step: 5000 },
    { key: 'unloadTimeoutMs', label: '卸载超时（毫秒）', type: 'number', min: 3000, max: 600000, step: 3000 },
    { key: 'unloadBeforeLoad', label: '换档前先卸旧的', type: 'switch', hint: '关掉就是自己保证显存够，两条模型能同时待着' },
  ],
  setup(api) {
    const readSettings = () => api.settings() || {}
    const enabled = () => readSettings().on !== false

    async function run(action, model) {
      if (!enabled()) return { ok: false, message: '音色模型管家关着呢' }
      if (action === 'status') return await status(api)
      if (action === 'list') {
        const { message } = await listProfiles(api)
        return { ok: true, message }
      }
      if (action === 'load') {
        const result = await load(api, model)
        const after = await status(api)
        return { ...result, message: result.message + '\n' + after.message }
      }
      if (action === 'unload') {
        const result = await unload(api)
        const after = await status(api)
        return { ...result, message: result.message + '\n' + after.message }
      }
      return { ok: false, message: '只认 status / list / load / unload 这四个动作' }
    }

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'voice_model_control',
        description: '管本机音色模型：看显存还剩多少（status）、看有哪些档位（list）、装某一档（load）、卸掉（unload）。要换模型、怕显存不够、跑起来就爆的时候用。',
        properties: {
          action: { type: 'string', enum: ['status', 'list', 'load', 'unload'], description: '要做什么' },
          model: { type: 'string', description: 'load 时装哪个档位，不填就自己挑装得下的最大的' },
        },
        required: ['action'],
        execute: async ({ action, model }) => await run(action, model),
      })
    })

    api.command({
      name: 'voicemodel',
      aliases: ['音色管家'],
      desc: '看显存、装或卸音色模型。用法：voicemodel status / list / load 小档 / unload',
      run: async (arg) => {
        const body = String(arg ?? '').trim()
        const [action = 'status', ...rest] = body.split(/\s+/)
        const model = rest.join(' ').trim() || undefined
        const result = await run(action, model)
        return result.message
      },
    })

    api.rule((kind) => {
      if (kind === 'system') return ''
      return '你有 voice_model_control 这个工具：要换音色模型、担心显存不够、或者刚跑起来就爆的时候，先用它看显存和档位，再决定装哪一档。装不下就换小档，别硬装。'
    })

    return {
      /** 别的模块也能用：api.use('voice-model-runtime').status() */
      status: async () => status(api),
      load: async (name) => load(api, name),
      unload: async () => unload(api),
      profiles: async () => listProfiles(api),
    }
  },
}
