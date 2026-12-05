/** @type {import('../aurabot').AurabotModule} */
// 提示词生成器：把一句画面拼成她那套七段骨架的完整提示词，顺手挑配色、剪禁忌词。
import { auditPrompt, composePrompt, isRedEyes, PALETTES, pickPalette } from './lib/build.mjs'
import { RATIOS, ratioTable, resolveRatio } from './lib/ratios.mjs'
import { formatPoses, loadCatalog, searchPoses } from './lib/gallery.mjs'

const USAGE = [
  '提示词生成器：',
  '/提示词 她站在巷口回头               竖图全身',
  '/提示词 横幅 海边黄昏，她站在礁石上   16:9 横幅',
  '可选：配色=暖夕照|冷黑雨夜|冷室暖灯|逆光高调蓝|白底，衣服=…，表情=…',
].join('\n')

const PALETTE_CN = {
  sunset: '暖夕照',
  rainy: '冷黑雨夜',
  lamp: '冷室暖灯',
  backlit: '逆光高调蓝',
  white: '白底',
}

const BY_CN = Object.fromEntries(Object.entries(PALETTE_CN).map(([k, v]) => [v, k]))

export default {
  id: 'prompt-forge',
  name: '提示词生成器',
  version: '1.4.0',
  api: 1,
  description: '把一句画面拼成画法骨架的完整画图提示词：自动挑配色、剪掉禁忌词、出完还自检一遍；顺带查姿势参考图库。',
  navGroup: 'home',
  defaults: {
    enabled: true,
    mode: 'portrait',
    poseCatalog: 'F:\\aurabot-data\\templates\\pose-gallery\\pose-reference-all\\references\\catalog.csv',
  },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉就不挂工具，命令还能用。' },
    {
      key: 'mode',
      label: '默认画幅',
      type: 'select',
      options: [
        { value: 'portrait', label: '竖图全身（人设默认）' },
        { value: 'wallpaper', label: '16:9 横幅' },
      ],
      hint: '不写「横幅」时用哪个。',
    },
    {
      key: 'poseCatalog',
      label: '姿势目录',
      type: 'text',
      hint: '姿势参考图库的 catalog.csv 绝对路径。查名字用，不读图片。',
    },
  ],

  setup(api) {
    const settings = () => {
      const s = api.settings() || {}
      return {
        enabled: s.enabled !== false,
        mode: s.mode === 'wallpaper' ? 'wallpaper' : 'portrait',
        poseCatalog: String(s.poseCatalog || '').trim(),
      }
    }
    const isOwner = (chat) => Boolean(chat && api.isOwner(chat.userId))

    // 姿势图库只查名字和角度：给它一个关键词，回「名字｜角度｜分类」，让她照着写动作
    const poseSearch = (keyword, { angle = '', limit = 6 } = {}) => {
      const { rows, error } = loadCatalog(settings().poseCatalog)
      if (error) return { ok: false, message: error, list: [] }
      const all = searchPoses(rows, keyword, { angle, limit })
      return { ok: true, list: all, message: formatPoses(all, { keyword, total: rows.length }) }
    }

    // 拼提示词时顺手查一条，塞一句「这组姿势大致长什么样」
    const lookPose = (keyword) => {
      const r = poseSearch(keyword, { limit: 3 })
      if (!r.ok || !r.list.length) return ''
      return r.list.map((g) => `${g.name}（${g.angles.join('/')}）`).join('；')
    }

    const build = (opts) => {
      const scene = String(opts.scene || '').trim()
      if (!scene) return { ok: false, message: '给一句画面' }
      const redEyes = opts.redEyes != null ? Boolean(opts.redEyes) : isRedEyes(scene)
      let palette = opts.palette || ''
      if (palette && BY_CN[palette]) palette = BY_CN[palette]
      if (!palette) {
        const guess = pickPalette(scene)
        // 红瞳角色不吃冷蓝：猜成雨夜/冷室也拉回白底或暖夕照
        palette = redEyes ? (guess === 'sunset' ? 'sunset' : 'white') : (guess || 'sunset')
      }
      if (redEyes && (palette === 'rainy' || palette === 'lamp' || palette === 'backlit')) palette = 'white'
      // 难姿势：问一下 pose-guard 模块（没在跑就跳过，不硬编）
      let poseBlock = ''
      let poseName = ''
      const wanted = String(opts.pose || '').trim()
      if (wanted) {
        const guard = api.lazy('pose-guard')
        const found = guard && typeof guard.promptFor === 'function' ? guard.promptFor(wanted) : ''
        if (found) {
          poseBlock = found
          poseName = wanted
        } else {
          const found2 = lookPose(wanted)
          poseBlock = found2
            ? `【姿势参考】「${wanted}」：${found2}`
            : `【姿势约束】「${wanted}」查不到（pose-guard 和姿势图库都没有），按普通姿势画。`
        }
      }
      // 画幅比例：用户点名了就按那个来，没点就按默认 mode
      const wantedRatio = resolveRatio(opts.ratio)
      const ratioMode = wantedRatio && wantedRatio.scaffold === 'wallpaper' ? 'wallpaper' : opts.mode === 'wallpaper' ? 'wallpaper' : 'portrait'
      const prompt = composePrompt({
        scene,
        outfit: opts.outfit,
        expression: opts.expression,
        extra: opts.extra,
        palette,
        poseBlock,
        duo: Boolean(poseName),
        mode: ratioMode,
        redEyes,
      })
      const audit = auditPrompt(prompt)
      return {
        ok: true,
        prompt,
        audit,
        palette,
        paletteCn: PALETTE_CN[palette] || palette,
        redEyes,
        poseName,
        ratio: wantedRatio || null,
      }
    }

    const render = (r) => {
      if (!r.ok) return r.message
      const head = `配色：${r.paletteCn}${r.redEyes ? '（红瞳角色）' : ''}`
      const tail = r.audit.ok ? '自检：通过' : `自检：${r.audit.issues.join('；')}`
      return `${head}\n${tail}\n\n${r.prompt}`
    }

    api.command({
      name: '姿势库',
      aliases: ['pose-lib'],
      desc: '姿势参考图库检索：/姿势库 侧坐 [角度]',
      run: async (arg) => {
        const text = String(arg || '').trim()
        if (!text) return '用法：/姿势库 侧坐｜/姿势库 抱 正面｜词可以叠：/姿势库 侧坐 双手'
        const parts = text.split(/\s+/u)
        const maybeAngle = parts.length > 1 ? parts[parts.length - 1] : ''
        const isAngle = /^(正|正面|斜侧|侧|侧面|俯视|仰视|front|side|diag|high|low)$/iu.test(maybeAngle)
        const keyword = (isAngle ? parts.slice(0, -1) : parts).join(' ')
        const r = poseSearch(keyword, { angle: isAngle ? maybeAngle : '', limit: 12 })
        return r.message
      },
    })

    api.command({
      name: '提示词',
      aliases: ['prompt'],
      desc: '拼一条完整画图提示词：/提示词 一句话画面',
      run: async (arg) => {
        let text = String(arg || '').trim()
        if (!text) return USAGE
        let mode = settings().mode
        if (/^(横幅|壁纸|wide)\s*/u.test(text)) {
          mode = 'wallpaper'
          text = text.replace(/^(横幅|壁纸|wide)\s*/u, '')
        }
        if (/^(比例|画幅)$/u.test(text)) return ratioTable()
        const kv = {}
        const rest = text.replace(/(配色|衣服|表情|补充|比例|画幅)=([^\s，,]+)/gu, (_, key, value) => {
          kv[key] = value
          return ''
        }).replace(/\s{2,}/gu, ' ').trim()
        const r = build({
          scene: rest,
          outfit: kv['衣服'],
          expression: kv['表情'],
          extra: kv['补充'],
          palette: kv['配色'],
          ratio: kv['比例'] || kv['画幅'],
          mode,
        })
        return render(r)
      },
    })

    api.tool(({ chat }) => {
      if (!settings().enabled) return []
      const tools = [
        api.defineTool({
          name: 'prompt_build',
          description: '把一句画面拼成完整的画图提示词（七段骨架、自动挑配色、剪禁忌词、自检）。要写提示词时先用它，别自己现编。',
          properties: {
            scene: { type: 'string', description: '一句画面：她在哪、在干嘛、看哪儿' },
            outfit: { type: 'string', description: '服装，从上到下逐件写，可空' },
            expression: { type: 'string', description: '表情一句，可空' },
            palette: { type: 'string', description: '暖夕照 / 冷黑雨夜 / 冷室暖灯 / 逆光高调蓝 / 白底，不填就按场景猜' },
            mode: { type: 'string', description: 'portrait 竖图（默认）或 wallpaper 16:9 横幅' },
            extra: { type: 'string', description: '额外的光或背景一句，可空' },
            ratio: { type: 'string', description: '画幅比例：1:1 / 3:4 / 2:3 / 9:16 / 4:3 / 3:2 / 16:9 / 21:9，也可以写「竖图」「方图」「宽幅」。不填就用默认画幅' },
            pose: { type: 'string', description: '难姿势的名字（跨坐抱抱、膝盖夹胯、背后抱、公主抱、膝枕、背靠背、侧卧、对视坐）；双人或贴身姿势必须填，会自动去 pose-guard 取约束' },
            redEyes: { type: 'boolean', description: '画的是不是大哥（红瞳角色），不填就按描述自动认' },
          },
          required: ['scene'],
          execute: async (args = {}) => {
            const r = build(args)
            if (!r.ok) return { ok: false, message: r.message }
            const sizeHint = r.ratio
              ? `\n\n画幅：${r.ratio.key}（${r.ratio.label}）→ qq_draw_image 的 shape=${r.ratio.shape}、size=${r.ratio.size}${r.ratio.note ? '；' + r.ratio.note : ''}`
              : ''
            return {
              ok: true,
              message: `${r.audit.ok ? '' : '（自检有问题：' + r.audit.issues.join('；') + '）\n'}${r.prompt}${sizeHint}\n\n——下一步：把上面这段原样作为 qq_draw_image 的 prompt，notice 写一句自然的话，别改字。`,
              palette: r.palette,
            }
          },
        }),
      ]
      tools.push(
        api.defineTool({
          name: 'pose_lookup',
          description:
            '按关键词查姿势参考图库（1439 组白模姿势）：回「姿势名｜角度｜分类」。不好用文字描述的动作先查它，再把动作写成文字放进提示词——图库只给名字，不给图。',
          properties: {
            keyword: { type: 'string', description: '关键词，比如「侧坐」「跪」「抱」「前倾」；可以叠词' },
            angle: { type: 'string', description: '可选：正面 / 斜侧 / 侧面 / 俯视 / 仰视' },
            limit: { type: 'number', description: '最多几组，默认 8' },
          },
          required: ['keyword'],
          execute: async ({ keyword, angle, limit }) => {
            const r = poseSearch(keyword, { angle, limit: Number(limit) || 8 })
            return { ok: r.ok, message: r.message }
          },
        }),
      )
      return isOwner(chat) ? tools : tools
    })

    api.rule((kind) => {
      if (kind !== 'private' && kind !== 'social') return ''
      return [
        '画图一律走两步，不许跳：',
        '① 先调 prompt_build（给它一句画面、服装、表情、配色）；双人、贴身、抱抱、坐腿上这类难姿势，把姿势名填进 pose 参数，它会去 pose-guard 取约束；',
        '② 再把这个 prompt 原样交给 qq_draw_image 的 prompt 参数，notice 写一句自然的话，然后发出去。',
        '不许自己手写或改写这个 prompt——七段骨架、配色、禁忌词都由 prompt_build 负责。',
        '对方没说要改画之前，不要复用上一轮的 prompt。',
        '画幅比例由对方定：说了「竖图/方图/16:9/手机壁纸」这类就把它填进 ratio；没说就按用途挑一档（全身立绘 2:3、头像 1:1、场景 3:2、壁纸 16:9），拿不准就问一句。比例表在 templates/画幅比例.md，也可以用 /提示词 比例 看。',
        '动作不好用文字说清时（跪、趴、拧身、抱腿这类），先调 pose_lookup 按关键词查姿势名，再照着那个名字把动作写成文字：谁朝哪、手放哪、膝盖朝哪、重心在哪只脚。图库只给名字，别去找图。',
      ].join('')
    })

    api.log.info(`提示词生成器就绪：默认 ${settings().mode}，配色 ${Object.values(PALETTE_CN).join('/')}`)
  },
}
