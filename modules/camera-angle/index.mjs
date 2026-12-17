// 机位与视角 · 入口。
// 只做定义和接线：词表和解析在 lib/angles.mjs，拼句子在 lib/compose.mjs，
// 矛盾检查在 lib/conflicts.mjs，出图在 lib/shoot.mjs。
/** @type {import('../aurabot').AurabotModule} */
import { AZIMUTHS, ELEVATIONS, FRAMINGS, GAZES, findEntry, listNames, parseAngle } from './lib/angles.mjs'
import { composeAngle, negativeFor, renderCameraBlock } from './lib/compose.mjs'
import { checkConflicts, hasBlocker, renderConflicts } from './lib/conflicts.mjs'
import { checkImageGen, shoot } from './lib/shoot.mjs'

const DEFAULTS = {
  enabled: true,
  defaultAngle: '四分之三侧',
  allowShoot: true,
}

const HELP = [
  '机位与视角：',
  '/机位 —— 看机位库',
  '/机位 侧面 —— 要这一档的机位写法',
  '/机位 侧面 半身 —— 叠景别',
  '/机位 侧面 看镜头 —— 带视线，有矛盾会直接告诉你',
  '/机位 侧面 拍 便利店里站着 —— 按这个机位出一张图',
].join('\n')

/** 把「方位 俯仰 景别 视线」补齐成完整的一套。缺的用默认值。 */
function resolveAngle(parsed, settings) {
  const fallbackName = String(settings?.defaultAngle || DEFAULTS.defaultAngle).trim()
  const fbParsed = parseAngle(fallbackName)
  return {
    azimuth: parsed.azimuth || fbParsed.azimuth || AZIMUTHS[1],
    elevation: parsed.elevation || ELEVATIONS[1],
    framing: parsed.framing || FRAMINGS[1],
    gaze: parsed.gaze || GAZES[0],
  }
}

function describe(resolved) {
  const conflicts = checkConflicts(resolved)
  const block = renderCameraBlock({
    ...resolved,
    head: undefined,
  })
  const extra = renderConflicts(conflicts)
  return extra ? `${block}\n\n${extra}` : block
}

export default {
  id: 'camera-angle',
  name: '机位与视角',
  version: '0.1.0',
  api: 1,
  description: '把「要侧面机位」这类说法拆成可测量的角度、距离和朝向，附矛盾检查与负面词；可选直接出图。',
  defaults: DEFAULTS,
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉后不再往上下文塞机位提示，命令照常可用' },
    {
      key: 'defaultAngle',
      label: '默认机位',
      type: 'text',
      hint: '只说了景别或什么都没说时，用哪一档补方位',
      placeholder: '四分之三侧',
    },
    {
      key: 'allowShoot',
      label: '允许直接出图',
      type: 'switch',
      hint: '打开后 /机位 … 拍 … 会真的调生图；关掉就只给提示词',
    },
  ],
  navGroup: 'market',

  setup(api) {
    const settings = () => api.settings()
    const enabled = () => settings().enabled !== false
    // 上一次用过的机位（只在内存里记；不写设置，避免每查一次就触发一次配置保存）
    let lastUsed = ''
    const rememberAngle = (resolved) => {
      lastUsed = `${resolved.azimuth.name} · ${resolved.elevation.name} · ${resolved.framing.name}`
    }

    // 读一次插件配置，判断这一条生图链路吃不吃负面词：
    // 本地链路（local.image 开着，比如 MOSS）会真的把负面词喂进模型，
    // 远端接口大多只有一个 prompt 字段，负面词写进去等于写进正文。
    // 两种情况下机位段的用法不一样，所以这里要说出来。
    function chainHint() {
      let cfg = null
      try {
        cfg = api.config()
      } catch {
        return ''
      }
      if (!cfg) return ''
      const localOn = cfg?.local?.image !== false
      if (localOn) return '链路：本地生图（local.image 开着）。中文描述和英文锚点一起给，负面词照加。'
      const provider = String(cfg?.imageGen?.provider || '')
      if (provider === 'custom' || provider === 'minimax' || provider === 'openai') {
        return '链路：远端生图接口。它多半只吃一段正向描述，负面词写进去会被当成正文，机位要写成一整句话。'
      }
      return ''
    }

    function lookup(text) {
      const parsed = parseAngle(text)
      if (!parsed.azimuth && !parsed.elevation && !parsed.framing && !parsed.gaze && !parsed.raw) {
        return { ok: false, message: `机位库：\n方位：${listNames('azimuth')}\n俯仰：${listNames('elevation')}\n景别：${listNames('framing')}\n视线：${listNames('gaze')}` }
      }
      const resolved = resolveAngle(parsed, settings())
      const prevUsed = lastUsed
      rememberAngle(resolved)
      const conflicts = checkConflicts(resolved)
      const lines = [`【机位】${resolved.azimuth.name} · ${resolved.elevation.name} · ${resolved.framing.name} · ${resolved.gaze.name}`]
      if (prevUsed) lines.push(`上一次用的机位：${prevUsed}（想延续就直接写同一组；要换就别管这句）`)
      const block = renderCameraBlock({ ...resolved, head: undefined })
      lines.push(block)
      const bad = renderConflicts(conflicts)
      if (bad) lines.push(`【矛盾】\n${bad}`)
      if (parsed.unknown.length) lines.push(`没认出来的词：${parsed.unknown.join(' ')}（照原样保留，没往机位里塞）`)
      const neg = negativeFor(resolved.azimuth, resolved.framing)
      if (neg) lines.push(`要加进负面的：${neg}`)
      const hint = chainHint()
      if (hint) lines.push(hint)
      return { ok: true, message: lines.join('\n\n') }
    }

    // 给 prompt-forge 等模块用的纯提示词段（不带机位库/矛盾说明/负面词表）
    function promptFor(text) {
      const parsed = parseAngle(text)
      if (!parsed.azimuth && !parsed.elevation && !parsed.framing && !parsed.gaze) return ''
      const resolved = resolveAngle(parsed, settings())
      rememberAngle(resolved)
      const c = composeAngle({ ...resolved })
      return [c.camera, c.body, c.frame, c.en ? `英文锚点：${c.en}` : ''].filter(Boolean).join('')
    }

    // ---- 命令 ----
    api.command({
      name: '机位',
      aliases: ['camera-angle', 'camera'],
      desc: '查机位的写法，或者按机位出图',
      async run(arg, msg) {
        const text = String(arg || '').trim()
        if (!text) {
          return [`机位库：\n方位：${listNames('azimuth')}\n俯仰：${listNames('elevation')}\n景别：${listNames('framing')}\n视线：${listNames('gaze')}`, '', HELP].join('\n')
        }
        if (text === '列表' || text === 'list') {
          return [`方位：${listNames('azimuth')}`, `俯仰：${listNames('elevation')}`, `景别：${listNames('framing')}`, `视线：${listNames('gaze')}`].join('\n')
        }

        // 「… 拍 <主体>」：出图
        const shootMatch = text.match(/^(.*?)\s*(?:拍|画|出图)\s+(.+)$/)
        if (shootMatch) {
          if (settings().allowShoot === false) return '直接出图被关掉了。面板里打开「允许直接出图」，或者把提示词拿去自己画。'
          const angleText = shootMatch[1].trim()
          const subject = shootMatch[2].trim()
          const parsed = parseAngle(angleText)
          const resolved = resolveAngle(parsed, settings())
          rememberAngle(resolved)
          const conflicts = checkConflicts(resolved)
          if (hasBlocker(conflicts)) return `这个组合画不出来：\n${renderConflicts(conflicts)}\n\n${HELP}`
          const ready = checkImageGen(api)
          if (!ready.ok) return `出图不了：${ready.reason}`
          const chatId = msg?.chatId
          if (!chatId) return '拿不到当前聊天，没法回图。'
          try {
            const { buf } = await shoot({ api, angle: resolved, subject })
            await api.sendImage(chatId, buf)
            const warn = renderConflicts(conflicts)
            return warn ? `出来了。${warn}` : '出来了。'
          } catch (error) {
            return `没出来：${error.message}`
          }
        }

        const r = lookup(text)
        return r.message
      },
    })

    // ---- 工具 ----
    api.tool(() =>
      api.defineTool({
        name: 'camera_angle_lookup',
        description:
          '把机位说法（侧面、背面、俯拍、过肩、半身、特写……）拆成可测量的角度、距离、朝向和画面位置，并检查组合是否自相矛盾。用户对画面机位有要求、或者抱怨「要侧面出来还是正面」时用它。',
        properties: {
          angle: {
            type: 'string',
            description: '机位说法，可以叠着写，比如「侧面 半身」「俯拍 特写」「背面」「四分之三侧 看镜头」',
          },
        },
        required: ['angle'],
        execute: async ({ angle }) => {
          const r = lookup(angle)
          return { ok: r.ok, message: r.message }
        },
      }),
    )

    api.tool(() =>
      api.defineTool({
        name: 'camera_angle_shoot',
        description:
          '按指定机位出一张图。只有用户明确要图、且说了机位时才用；机位和主体都要写清楚。画不了会返回原因。',
        properties: {
          angle: { type: 'string', description: '机位说法，比如「侧面 半身」' },
          subject: { type: 'string', description: '画面主体和场景，一句话，写清楚人、衣着、地点、动作' },
        },
        required: ['angle', 'subject'],
        execute: async ({ angle, subject }) => {
          if (settings().allowShoot === false) return { ok: false, message: '直接出图被关掉了，请只给提示词。' }
          const parsed = parseAngle(angle)
          const resolved = resolveAngle(parsed, settings())
          rememberAngle(resolved)
          const conflicts = checkConflicts(resolved)
          if (hasBlocker(conflicts)) return { ok: false, message: `这个组合画不出来：\n${renderConflicts(conflicts)}` }
          const ready = checkImageGen(api)
          if (!ready.ok) return { ok: false, message: ready.reason }
          try {
            const { buf, prompt } = await shoot({ api, angle: resolved, subject })
            return { ok: true, message: `画好了（${Math.round(buf.length / 1024)}KB）。用的提示词：${prompt}` }
          } catch (error) {
            return { ok: false, message: `没出来：${error.message}` }
          }
        },
      }),
    )

    // ---- 规则 ----
    api.rule(() => {
      if (!enabled()) return ''
      return '用户对机位有要求时（要侧面、要背面、要俯拍），先用 camera_angle_lookup 把机位拆成可测量的角度再画；别把「侧面」两个字直接写进提示词，那样画出来还是正面。'
    })

    // ---- 上下文：只在像是要画图的那一轮塞一行 ----
    api.context(({ queryText } = {}) => {
      if (!enabled()) return ''
      const q = String(queryText || '')
      if (!/画|出图|机位|角度|侧面|背面|俯拍|仰拍|特写|半身|全身|视角/.test(q)) return ''
      const prev = lastUsed
      return `【机位】要控制视角先调 camera_angle_lookup。只写「侧面」不算数，要落到角度（45/90/180 度）、景别（特写/半身/全身）、身体和头的朝向。${prev ? `上一次机位：${prev}。` : ''}`
    })

    api.onDispose(() => {})
    // 给 prompt-forge 等别的模块用：拿到解析好的机位文字
    return {
      lookup: (text) => lookup(text).message,
      promptFor: (text) => promptFor(text),
      lastAngle: () => lastUsed,
      listNames,
    }
  },
}
