/** @type {import('../aurabot').AurabotModule} */
// 人设一致出图：把「这个角色长什么样」做成卡，画之前钉死，画完体检。
// 只做定义和接线：卡片的存取在 lib/cards.mjs，外观锁和体检在 lib/lock.mjs。
import { ensureDir, findCard, loadCards, refExists, removeCard, upsertCard } from './lib/cards.mjs'
import { DEFAULT_BANNED, buildLock, checkPrompt, featuresOf, matchCard, normalizeCard } from './lib/lock.mjs'

const HELP = [
  '角色卡：',
  '/角色                            看有哪些卡',
  '/角色 看 林知秋                  看一张',
  '/角色 记 林知秋 | 外观描述        记一张',
  '/角色 参考图 林知秋 <绝对路径>    挂参考图',
  '/角色 体检 林知秋 | 提示词        查这条提示词够不够像她',
  '/角色 删 林知秋                  删掉',
  '',
  '记的写法：/角色 记 名字 | 外观描述',
  '  外观用 + 分段会拼成一句；段里可以夹：',
  '  头身=7.5        体型比例',
  '  锚点=navy-blue hair,sapphire blue eyes   必须一字不落出现的硬锚点',
  '  禁词=娃娃脸,制服诱惑                       这张卡额外不许出现的词',
].join('\n')

export default {
  id: 'char-look',
  name: '人设一致出图',
  version: '1.0.0',
  api: 1,
  description: '给角色建一张外观卡：画图前把外观、锚点和头身比钉死，画完体检，防止被画成萝莉或形象跑偏。',
  navGroup: 'home',
  defaults: {
    enabled: true,
    autoContext: true,
    strict: false,
    heads: 7.5,
  },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉就不挂工具，命令照常可用。' },
    {
      key: 'autoContext',
      label: '聊天里提到角色时自动提醒',
      type: 'switch',
      hint: '提到卡上的名字，就顺手把外观提要塞进上下文。',
    },
    {
      key: 'strict',
      label: '体检不过就拦下',
      type: 'switch',
      hint: '打开后 char_check 发现问题时返回失败，逼她改；关掉只提醒。',
    },
    {
      key: 'heads',
      label: '默认头身比',
      type: 'number',
      min: 4,
      max: 9,
      step: 0.5,
      hint: '新建卡片没写头身时用这个，默认 7.5（成人二次元）。',
    },
  ],

  setup(api) {
    const settings = () => {
      const s = api.settings() || {}
      return {
        enabled: s.enabled !== false,
        autoContext: s.autoContext !== false,
        strict: Boolean(s.strict),
        heads: Number(s.heads) > 0 ? Number(s.heads) : 7.5,
      }
    }
    const dir = () => ensureDir(api.dataDir())
    const cards = () => loadCards(dir())

    // 卡片没写头身时补默认值，别的字段原样
    const withDefaults = (card) => {
      const c = normalizeCard(card)
      if (!c.heads) c.heads = settings().heads
      return c
    }

    // 读一次生图配置：挂了参考图但参考图功能关着时得提醒，不然白挂
    function img2imgOn() {
      try {
        const cfg = api.config()
        const v = cfg?.imageGen?.img2img
        return v === undefined ? null : v !== false
      } catch {
        return null
      }
    }

    const look = (name) => {
      const list = cards()
      const card = findCard(list, name)
      if (!card) {
        const names = list.map((c) => c.name).join('、')
        return { ok: false, message: `没有「${name}」这张卡。有：${names || '（空的，先 /角色 记 ' + name + ' | 外观描述）'}` }
      }
      const c = withDefaults(card)
      const exists = c.refImage ? refExists(c.refImage) : null
      const text = buildLock(c, { refExists: exists })
      const notes = []
      if (c.refImage && exists === false) notes.push('参考图路径找不到这个文件，核对一下。')
      if (c.refImage && img2imgOn() === false) notes.push('面板「生图」里的参考图功能是关着的，挂参考图也不生效。')
      return { ok: true, message: notes.length ? `${text}\n\n注意：${notes.join(' ')}` : text, card: c }
    }

    const check = (name, prompt) => {
      const card = findCard(cards(), name)
      if (!card) return { ok: false, pass: false, message: `没有「${name}」这张卡。先 /角色 记 ${name} | 外观描述` }
      const r = checkPrompt(prompt, withDefaults(card))
      const head = r.ok ? `通过（外观覆盖 ${r.covered}%）` : `有问题（外观覆盖 ${r.covered}%）`
      const lines = [head, ...r.issues.map((i) => `- ${i}`)]
      if (!r.ok) lines.push('', '改好再画：缺的特征补进提示词，禁词删掉。')
      const blocked = !r.ok && settings().strict
      return { ok: !blocked, pass: r.ok, message: lines.join('\n') }
    }

    // ---- 命令 ----
    api.command({
      name: '角色',
      aliases: ['char'],
      desc: '角色外观卡：记一张、看外观锁、体检提示词',
      async run(arg) {
        const text = String(arg || '').trim()
        const list = cards()
        if (!text) {
          if (!list.length) return `还没有角色卡。\n\n${HELP}`
          const rows = list.map((c) => `- ${c.name}${c.heads ? `（${c.heads} 头身）` : ''}${c.refImage ? '（有参考图）' : ''}`)
          return ['角色卡：', ...rows, '', HELP].join('\n')
        }
        const [sub, ...restArr] = text.split(/\s+/u)
        const rest = restArr.join(' ')

        if (sub === '看') return look(rest).message

        if (sub === '记' || sub === '改') {
          const [name, body] = rest.split('|').map((s) => (s || '').trim())
          if (!name || !body) return '写法：/角色 记 林知秋 | 外观描述（可以夹 头身=7.5、锚点=…、禁词=…）'
          const prev = findCard(list, name)
          let heads = prev?.heads || 0
          let anchors = prev?.anchors || []
          let banned = prev?.banned || []
          const appearance = []
          for (const part of body.split('+').map((s) => s.trim()).filter(Boolean)) {
            const m = /^(头身|锚点|禁词|禁)\s*[=＝]\s*(.+)$/u.exec(part)
            if (!m) {
              appearance.push(part)
              continue
            }
            const [, key, value] = m
            if (key === '头身') heads = Number(value) || heads
            else if (key === '锚点') anchors = value.split(/[,，]/u).map((s) => s.trim()).filter(Boolean)
            else banned = value.split(/[,，]/u).map((s) => s.trim()).filter(Boolean)
          }
          const next = upsertCard(dir(), list, {
            ...(prev || {}),
            name,
            appearance: appearance.join('，') || prev?.appearance || '',
            anchors,
            banned,
            heads,
          })
          return `记下了：${name}${heads ? `（${heads} 头身）` : ''}${anchors.length ? `，${anchors.length} 条硬锚点` : ''}\n现在有 ${next.length} 张卡。`
        }

        if (sub === '参考图') {
          const [name, ...p] = rest.split(/\s+/u)
          const path = p.join(' ').trim()
          if (!name || !path) return '写法：/角色 参考图 林知秋 F:\\路径\\参考图.png'
          const prev = findCard(list, name)
          if (!prev) return `没有「${name}」这张卡，先 /角色 记 ${name} | 外观描述`
          upsertCard(dir(), list, { ...prev, refImage: path })
          const exists = refExists(path)
          if (exists === true) return '挂上了，文件在。'
          if (exists === false) return '挂上了，但这个路径下没找到文件，核对一下。'
          return '要绝对路径。'
        }

        if (sub === '体检') {
          const [name, prompt] = rest.split('|').map((s) => (s || '').trim())
          if (!name || !prompt) return '写法：/角色 体检 林知秋 | 一条提示词'
          return check(name, prompt).message
        }

        if (sub === '删') {
          const r = removeCard(dir(), list, rest)
          return r.removed ? `删掉了：${rest}` : `没有「${rest}」这张卡。`
        }

        return HELP
      },
    })

    // ---- 工具 ----
    api.tool(() => {
      if (!settings().enabled) return []
      return [
        api.defineTool({
          name: 'char_look',
          description:
            '取某个角色的外观锁：外观描述、硬锚点、体型比例、禁词、参考图。画这个角色之前先调它，把返回的「外观」那段原样放进提示词。',
          properties: {
            name: { type: 'string', description: '角色名，比如「林知秋」' },
          },
          required: ['name'],
          execute: async ({ name }) => {
            const r = look(name)
            return r.ok ? { ok: true, message: r.message } : { ok: false, message: r.message }
          },
        }),
        api.defineTool({
          name: 'char_check',
          description:
            '体检一条画图提示词：这个角色的外观特征覆盖够不够、硬锚点在不在、有没有被画成萝莉/幼态、头身比对不对。出图前用它过一遍。',
          properties: {
            prompt: { type: 'string', description: '要画的提示词全文' },
            name: { type: 'string', description: '角色名' },
          },
          required: ['prompt', 'name'],
          execute: async ({ prompt, name }) => {
            const r = check(name, prompt)
            return { ok: r.ok, message: r.message }
          },
        }),
      ]
    })

    // ---- 上下文：提到卡上的角色就提醒一句 ----
    api.context(({ queryText } = {}) => {
      if (!settings().enabled || !settings().autoContext) return ''
      const hit = matchCard(queryText, cards())
      if (!hit) return ''
      const c = withDefaults(hit)
      const bits = [c.appearance, c.heads ? `${c.heads} 头身` : '', c.refImage ? `参考图 ${c.refImage}` : '']
        .filter(Boolean)
        .join('；')
      return `【角色卡·${c.name}】${bits}。画这个角色前先 char_look，出图前用 char_check 过一遍。`
    })

    // ---- 规则 ----
    api.rule(() => {
      if (!settings().enabled) return ''
      const names = cards().map((c) => c.name)
      if (!names.length) return ''
      return `画角色（${names.join('、')}）之前先 char_look 取外观锁，把「外观」那段原样放进提示词，别自己改写；出图前用 char_check 过一遍，覆盖不够或出现禁词就改好再画。她们都是成人比例，不许画成三四头身的幼态。`
    })

    api.log.info(`人设一致出图就绪：${cards().length} 张卡，默认禁词 ${DEFAULT_BANNED.length} 条`)
  },
}
