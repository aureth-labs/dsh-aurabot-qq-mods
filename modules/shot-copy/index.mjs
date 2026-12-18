/** @type {import('../aurabot').AurabotModule} */
// 参考图构图与机位复刻：看一张参考图，拆出画幅/机位/景别/主体位置/光位，
// 再翻成一段只管构图、不管长相的提示词和一组出图参数。
// 定义和接线在这里，拆解在 lib/brief.mjs，图片来源在 lib/source.mjs，模型调用在 lib/vision.mjs。
import { buildBrief, buildPromptPatch, extractJson, normalizeAnalysis, suggestParams } from './lib/brief.mjs'
import { resolveImage } from './lib/source.mjs'
import { callVision } from './lib/vision.mjs'

const HELP = [
  '构图复刻：',
  '/复刻 <图片网址或本机路径>    看这张图的构图',
  '/复刻 设置                    看现在用的接口',
  '',
  '要连视觉模型才看得懂图；没配接口就只能读本地图片的画幅。',
].join('\n')

export default {
  id: 'shot-copy',
  name: '参考图构图复刻',
  version: '1.0.0',
  api: 1,
  description: '看一张参考图，拆出画幅、机位、景别、主体位置和光位，翻成提示词片段和出图参数。',
  navGroup: 'home',
  defaults: {
    enabled: true,
    endpoint: '',
    apiKey: '',
    model: '',
    timeoutMs: 30000,
    hasControlNet: false,
  },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉不挂工具，命令照常可用。' },
    {
      key: 'endpoint',
      label: '视觉模型地址',
      type: 'text',
      hint: 'OpenAI 兼容的 /chat/completions 前缀，例如 https://api.example.com/v1。留空＝只读本地图片画幅，不联网。',
      placeholder: 'https://api.example.com/v1',
    },
    { key: 'apiKey', label: 'API Key', type: 'text', hint: '存在本机配置里，请求时放在 Authorization 头。' },
    { key: 'model', label: '模型名', type: 'text', hint: '要能看图的模型，例如 gpt-4o-mini、qwen-vl-plus。' },
    { key: 'timeoutMs', label: '超时（毫秒）', type: 'number', min: 3000, max: 120000, step: 1000 },
    {
      key: 'hasControlNet',
      label: '生图链路有 ControlNet',
      type: 'switch',
      hint: '打开后建议里会带 ControlNet 类型和权重；没有就只建议图生图 denoise。',
    },
  ],

  setup(api) {
    const settings = () => {
      const s = api.settings() || {}
      return {
        enabled: s.enabled !== false,
        endpoint: String(s.endpoint || '').trim(),
        apiKey: String(s.apiKey || '').trim(),
        model: String(s.model || '').trim(),
        timeoutMs: Number(s.timeoutMs) > 0 ? Number(s.timeoutMs) : 30000,
        hasControlNet: Boolean(s.hasControlNet),
      }
    }

    const analyze = async (input) => {
      const src = resolveImage(input)
      if (!src.ok) return { ok: false, message: src.message }

      const s = settings()
      // 没配接口：只给本地能看出来的那点东西，说清楚剩下要人补
      if (!s.endpoint || !s.model) {
        const bits = [src.ratio && `画幅 ${src.ratio}`, src.width && `${src.width}×${src.height}`].filter(Boolean)
        return {
          ok: false,
          message: [
            bits.length ? `这张图 ${bits.join('，')}。` : '读到图了。',
            '但没配视觉模型，看不出机位、景别和光位。',
            '在面板「参考图构图复刻」里填接口地址和模型名，或者你自己把构图说一句。',
          ].join('\n'),
        }
      }

      const r = await callVision({
        endpoint: s.endpoint,
        apiKey: s.apiKey,
        model: s.model,
        imageUrl: src.url,
        timeoutMs: s.timeoutMs,
      })
      if (!r.ok) return { ok: false, message: r.message }

      const parsed = extractJson(r.text)
      if (!parsed) {
        return { ok: false, message: `模型没按格式回：${r.text.slice(0, 160)}` }
      }
      const analysis = normalizeAnalysis(parsed)
      // 本地读到的画幅比模型猜的靠谱，优先用本地的
      if (src.ratio) analysis.aspect = src.ratio

      const params = suggestParams(analysis, { hasControlNet: s.hasControlNet })
      return {
        ok: true,
        analysis,
        message: [buildBrief(analysis), '', `提示词片段：${buildPromptPatch(analysis) || '（没拆出来，图可能太糊）'}`, '', '出图参数：', ...params.lines.map((l) => `- ${l}`)].join('\n'),
      }
    }

    // ---- 命令 ----
    api.command({
      name: '复刻',
      aliases: ['shot'],
      desc: '看一张参考图的构图：画幅、机位、景别、主体位置、光位',
      async run(arg) {
        const text = String(arg || '').trim()
        if (!text) return HELP
        if (text === '设置') {
          const s = settings()
          return [
            `接口：${s.endpoint || '（没填，不联网）'}`,
            `模型：${s.model || '（没填）'}`,
            `Key：${s.apiKey ? '已填' : '（没填）'}`,
            `超时：${s.timeoutMs} 毫秒`,
            `ControlNet：${s.hasControlNet ? '有' : '没有'}`,
          ].join('\n')
        }
        const r = await analyze(text)
        return r.message
      },
    })

    // ---- 工具 ----
    api.tool(() => {
      if (!settings().enabled) return []
      return [
        api.defineTool({
          name: 'shot_copy',
          description:
            '拆一张参考图的构图与机位：返回画幅、景别、机位高度、等效焦距、主体在画面里的位置、画面分层、光位和景深，另外给一段只管构图的提示词片段和出图参数。别人说「照这张的构图/机位画」时用它。',
          properties: {
            image: { type: 'string', description: '图片网址，或者本机绝对路径' },
          },
          required: ['image'],
          execute: async ({ image }) => {
            const r = await analyze(image)
            return { ok: r.ok, message: r.message }
          },
        }),
      ]
    })

    // ---- 规则 ----
    api.rule(() => {
      if (!settings().enabled) return ''
      return '别人说「照着这张图的构图/机位/镜头画」时，先调 shot_copy 拆构图，把它给的提示词片段并进 prompt_build 的场景段（只借构图，不借长相和画风）；出图参数里 denoise 按它建议的填。'
    })

    api.log.info(`参考图构图复刻就绪：${settings().endpoint ? '接了视觉模型' : '没配接口，只读本地画幅'}`)
  },
}
