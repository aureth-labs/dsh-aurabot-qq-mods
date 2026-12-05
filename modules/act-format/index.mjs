// 动作互动（act-format）
//
// 定位：**观察者**。它永远在 api.on('message') 里返回 false，绝不拦截消息，
// 所以必须排在 night（拦截者）之前注册才有意义 —— 模块目录名 act-format 的字母序在 night 之前。
//
// 职责：
// 1. 把消息里 *动作* / ((动作)) / 〖动作〗 / //动作// 这类包裹文本解析成结构化动作；
// 2. 醒着时：记录结构化动作（供别的模块/面板消费），并给模型注入一条「对方刚才的动作」提示；
// 3. 睡着时：**不记录任何结构化动作**，只累计一个模糊体感残留；醒来后只注入模糊描述，
//    让「睡眠期间发生的动作」变成不可准确回溯的东西（后门）。
//
// 睡眠判定以长夜如梦为准（它管睡/醒），不在场时退化成「没在睡」。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

import { actionWeight, parseMessage, DEFAULT_FORMATS } from './lib/parse.mjs'

const DEFAULTS = {
  enabled: true,
  // 睡眠状态来源：auto=自动探测已安装的睡眠模块；也可指定某一模块，或用 setSleepProbe 注入
  sleepSource: 'auto',
  inject: true,                 // 醒着时把对方动作注入上下文
  formats: DEFAULT_FORMATS.join(','),
  injectChars: 200,             // 单条动作注入上限
  keepHistory: 200,             // 结构化动作保留条数
  actionFreshMinutes: 5,        // 动作提示在多少分钟内仍然注入
  sleepResidue: true,           // 睡眠期间只留模糊体感（关掉=睡眠期间也结构化记录）
  residueDecayPerHour: 8,       // 体感残留每小时衰减多少
  residueInjectAt: 20,          // 残留超过多少才注入模糊提示
  residueRepeatMinutes: 15,     // 同一段残留最短重复提示间隔
  wakeFreeInject: 3,            // 醒来后前几次回复忽略重复间隔，必定提示
  residueModel: true,           // 醒来时让模型把特征总结成一句自然的模糊感受（关了用内置措辞）
  profileUseModel: false,       // 睡眠期间用模型给动作打「部位/质感」标签（更准，但每条要一次模型调用）
  areaExtra: '',                // 自定义部位词：一行一个「关键词=归类」
  verbExtra: '',                // 自定义质感词：一行一个「关键词=归类」
  residuePrePolish: true,       // 按睡醒时间提前把美化跑好（需要睡眠模块提供醒来时刻）
  residuePrePolishMinutes: 2,   // 醒来前几分钟跑这一次
  // 衰减模型：rate(w) = K·max(0,w−2)^P + BASE + FAST/(1+e^(S(w−2)))
  groupDecayK: 0.1,             // 大值的主要衰减速度（超线性项系数）
  groupDecayP: 1.5,             // 超线性项的次方
  groupDecayBase: 0.06,         // 底噪：任何强度都在慢慢往下走
  groupDecayFast: 0.8,          // 跌破 2 之后的额外速率
  groupDecayS: 6,               // sigmoid 陡度（越大越快切换）
  groupDecayAwakeK: 3,          // 醒来后的衰减速度（每小时）
  // 强度就是某个质感的当前数值；这几个档决定它读起来像多重
  strengthBands: '1:很淡,3:隐约,6:明显,9:很强烈',
}

const emptyState = () => ({
  actions: [],
  residue: 0,
  residueAt: 0,
  residueInjectAt: 0,
  asleepSeen: false,
  suppressedCount: 0,
  chats: {},
  // 睡眠期间的动作特征（不存原文，只存“哪儿 / 什么感觉 / 多重”）
  profile: null,
  wokeAt: 0,             // 最近一次醒来的时刻（醒来后这段时间感觉要快速散掉）
  residueText: '',      // 醒来后生成的模糊感受（模型版本或内置版本）
  residueTextAt: 0,
})

/** 部位词表：默认只给大类，具体词由用户在「补充部位词」里加。 */
const AREA_WORDS = [
  ['头脸', ['头', '脸', '额', '脸颊', '下巴', '眼', '鼻']],
  ['颈肩', ['颈', '脖子', '喉咙', '肩']],
  ['胸背', ['胸', '背', '脊']],
  ['腹腰', ['腹', '肚子', '腰', '肋', '侧腹']],
  ['臀胯', ['臀', '胯', '后腰']],
  ['手臂', ['手臂', '胳膊', '手腕', '手指', '手']],
  ['腿脚', ['腿', '膝盖', '小腿', '大腿', '脚']],
  ['耳', ['耳']],
  ['口', ['嘴', '唇', '舌', '口腔']],
]

/** 质感词表：默认只给中性大类，具体词由用户在「补充质感词」里加。 */
const VERB_WORDS = [
  ['压迫', ['按', '压', '挤', '推', '抵', '撑']],
  ['揉搓', ['揉', '搓', '摩挲']],
  ['抚摸', ['摸', '抚', '描', '顺']],
  ['拍打', ['拍', '打', '扇']],
  ['掐捏', ['掐', '捏', '拧']],
  ['咬', ['咬', '啃']],
  ['摩擦', ['磨', '蹭', '擦']],
  ['挠刷', ['挠', '抓', '刷', '刮', '搔']],
  ['吹气', ['吹', '呵气']],
  ['拉拽', ['拉', '扯', '拽', '拽住', '拖']],
  ['震动', ['震', '抖动']],
]

/** 自定义词表：一行一个「关键词=归类」，返回 Map<归类, 关键词[]>。 */
function parseExtraWords(text) {
  const out = new Map()
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.split(/\s*[=＝:：]\s*/)
    if (m.length < 2) continue
    const words = m[0].split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean)
    const group = m[1].trim()
    if (!group || !words.length) continue
    if (!out.has(group)) out.set(group, [])
    out.get(group).push(...words)
  }
  return out
}

/** 内置词表 + 自定义词表合并。 */
function mergeWords(base, extra) {
  const map = new Map()
  for (const [key, words] of base) map.set(key, [...words])
  for (const [key, words] of extra) {
    if (!map.has(key)) map.set(key, [])
    for (const w of words) if (!map.get(key).includes(w)) map.get(key).push(w)
  }
  return [...map.entries()]
}

/**
 * 在一段文本里按词表归类。长词优先占位，避免长词被更短的默认词抢走
 * （例如某个两字词被它包含的单字先匹配掉）。
 */
function matchGroups(text, table) {
  const hits = []
  for (const [key, words] of table) {
    for (const w of words) {
      if (!w) continue
      let idx = text.indexOf(w)
      while (idx >= 0) {
        hits.push({ key, start: idx, end: idx + w.length })
        idx = text.indexOf(w, idx + 1)
      }
    }
  }
  hits.sort((a, b) => (b.end - b.start) - (a.end - a.start) || a.start - b.start)
  const used = new Array(text.length).fill(false)
  const out = []
  for (const h of hits) {
    let free = true
    for (let i = h.start; i < h.end; i += 1) {
      if (used[i]) { free = false; break }
    }
    if (!free) continue
    for (let i = h.start; i < h.end; i += 1) used[i] = true
    if (!out.includes(h.key)) out.push(h.key)
  }
  return out
}

/** 动作文本 → 特征（只记部位 / 质感 / 强度，不记原文）。 */
function profileOfAction(text, weight, tables) {
  const t = String(text || '')
  const areaTable = (tables && tables.areas) || AREA_WORDS
  const verbTable = (tables && tables.verbs) || VERB_WORDS
  return {
    areas: matchGroups(t, areaTable),
    verbs: matchGroups(t, verbTable),
    weight: Number(weight) || 0,
  }
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, Number(n) || 0))
}

export default {
  id: 'act-format',
  name: '动作互动',
  version: '0.3.0',
  api: 1,
  description:
    '把 *动作* 这类包裹文本解析成结构化动作（观察者，不拦消息）；睡眠期间只保留模糊体感残留，不记录具体发生了什么',
  flag: 'enabled',
  defaults: DEFAULTS,
  // 面板字段全部用声明式表单，省掉自定义 panel.js
  settings: [
    { key: 'enabled', label: '启用动作解析', type: 'switch' },
    {
      key: 'sleepSource',
      label: '睡眠状态来源',
      type: 'select',
      hint: '自动探测会依次看 real-world → sleep → night → real-life，谁在用就听谁的',
      options: [
        { label: '自动探测（谁在就用谁）', value: 'auto' },
        { label: '她的世界（real-world）', value: 'real-world' },
        { label: '眠（sleep）', value: 'sleep' },
        { label: '长夜如梦（night）', value: 'night' },
        { label: '生理模块（real-life）', value: 'real-life' },
        { label: '自定义端口（setSleepProbe）', value: 'custom' },
        { label: '不判断（永远当醒着）', value: 'none' },
      ],
    },
    { key: 'inject', label: '把对方动作注入上下文', type: 'switch', hint: '只在消息里真的带动作时才注入，普通聊天不花 token' },
    {
      key: 'formats',
      label: '识别的包裹格式',
      type: 'text',
      hint: 'star=*动作*  double-paren=((动作))  corner-paren=〖动作〗  slash=//动作//（逗号分隔）',
    },
    { key: 'actionFreshMinutes', label: '动作提示有效期（分钟）', type: 'number' },
    { key: 'keepHistory', label: '结构化动作保留条数', type: 'number' },
    { key: 'sleepResidue', label: '睡眠期间只留模糊体感', type: 'switch', hint: '开着：睡觉时收到的动作不记录，只累计说不清的身体感觉' },
    { key: 'residueDecayPerHour', label: '体感残留每小时衰减', type: 'number' },
    { key: 'residueInjectAt', label: '残留超过多少才提示', type: 'number' },
    { key: 'residueModel', label: '用模型总结体感', type: 'switch', hint: '开着：醒来时把特征交给模型写成一句自然感受；关掉：用内置措辞（也按部位/质感变化，不是固定文本）' },
    { key: 'residueRepeatMinutes', label: '残留提示最短重复间隔（分钟）', type: 'number' },
    { key: 'residuePrePolish', label: '醒来前提前美化', type: 'switch',
      hint: '按睡眠模块给的醒来时刻，在醒来前一小会儿把体感美化跑好，醒来直接能用。中途被叫醒的不预生成，用内置措辞兜底。需要睡眠模块提供醒来时间（real-world 会给）' },
    { key: 'residuePrePolishMinutes', label: '醒来前几分钟跑（分钟）', type: 'number',
      hint: '默认 2。只跑一次，不会中途反复调模型' },
    { key: 'wakeFreeInject', label: '醒来后前几次必提示', type: 'number',
      hint: '刚醒来那几句最容易露馅，这几条消息忽略上面的重复间隔，一定带上身体感觉；0=不特殊处理' },
    {
      key: 'profileUseModel',
      label: '用模型打部位/质感标签',
      type: 'switch',
      hint: '开着更准（冷僻部位、冷僻动词也能认出来）；睡眠期间每条动作要一次模型调用，标签之外不保留原文。关掉走本地词表',
    },
    { key: 'areaExtra', label: '补充部位词', type: 'textarea', hint: '一行一个「关键词=归类」，例如：锁骨=颈肩。归类可用：头脸 颈肩 胸背 腹腰 臀胯 手臂 腿脚 耳 口（也可以自己起新归类）' },
    { key: 'verbExtra', label: '补充质感词', type: 'textarea', hint: '一行一个「关键词=归类」，例如：推搡=拉拽。归类可用：压迫 揉搓 抚摸 拍打 掐捏 咬 摩擦 挠刷 吹气 拉拽 震动（也可以自己起新归类）' },
    { key: 'groupDecayK', label: '体感衰减：主速度 K', type: 'number',
      hint: '大值的主要衰减，默认 0.1。速率 = K·(w−2)^P + 底噪 + 跌破后的加速项，所以越靠近 2 掉得越慢、跌破 2 之后迅速清空' },
    { key: 'groupDecayP', label: '主速度的次方 P', type: 'number',
      hint: '默认 1.5。越大则"强的地方掉得越快、弱的地方越稳"' },
    { key: 'groupDecayBase', label: '底噪（任何强度都在掉）', type: 'number',
      hint: '默认 0.06。保证不会卡在某个值不动' },
    { key: 'groupDecayFast', label: '跌破 2 之后的加速', type: 'number',
      hint: '默认 0.8。掉到 2 以下后按这个速度线性清空，大概 2 小时归零' },
    { key: 'groupDecayS', label: '加速切换的陡度', type: 'number',
      hint: '默认 6。越大则"2 以上慢、2 以下快"的切换越干脆' },
    { key: 'groupDecayAwakeK', label: '醒来后的衰减速度', type: 'number',
      hint: '默认 3。醒来之后感觉快速散掉（1~1.5 小时清空），不会带到下一轮睡眠' },
    { key: 'strengthBands', label: '强度档位', type: 'text',
      hint: '数值→说法。格式「数值:说法」，逗号分隔，从小到大。默认 1:很淡,3:隐约,6:明显,9:很强烈' },
  ],

  setup(api) {
    const cfg = () => ({ ...DEFAULTS, ...(api.settings() || {}) })
    const formats = () => String(cfg().formats || '').trim() || DEFAULT_FORMATS.join(',')
    const file = api.dataDir('state.json')
    mkdirSync(dirname(file), { recursive: true })

    let st = emptyState()
    try {
      if (existsSync(file)) {
        const raw = JSON.parse(readFileSync(file, 'utf8'))
        if (raw && typeof raw === 'object') {
          st = { ...emptyState(), ...raw }
          if (!Array.isArray(st.actions)) st.actions = []
          if (!st.chats || typeof st.chats !== 'object') st.chats = {}
        }
      }
    } catch (error) {
      api.log.warn('动作模块状态读取失败，按空状态启动：' + (error?.message || error))
    }

    let migratedOldProfile = false

    // 从 0.2.x 升上来的旧存档：profile 是 { areas, verbs, strength }，没有 groups。
    // 那套数据跟新结构（部位 → { 质感: 强度 }）对不上，也分不清哪条质感属于哪个部位，
    // 留着只会让旧感受一直挂在身上。直接清掉，从下一觉重新开始记。
    {
      const oldProf = st.profile
      if (oldProf && (!oldProf.groups || typeof oldProf.groups !== 'object')
        && (oldProf.areas || oldProf.verbs || oldProf.strength)) {
        st.profile = null
        st.residue = 0
        st.residueAt = 0
        st.residueText = ''
        st.residueTextAt = 0
        st.polishedFor = 0
        st.residueInjectAt = 0
        st.wokeAt = 0
        api.log.info('[act-format] 清掉了 0.2.x 的旧体感数据（areas/verbs 结构），按新格式重新开始')
        migratedOldProfile = true
      }
    }


    const save = () => {
      try {
        const tmp = `${file}.tmp`
        writeFileSync(tmp, JSON.stringify(st, null, 1), 'utf8')
        renameSync(tmp, file)
      } catch (error) {
        api.log.warn('动作模块状态保存失败：' + (error?.message || error))
      }
    }

    // 刚才清掉旧存档的话，这里补一次落盘
    if (migratedOldProfile) save()

    // ---------------------------------------------------------------- 睡眠状态端口（可插拔）
    // 本模块不绑定任何具体的睡眠模块：默认自动探测已安装的（night → real-life），
    // 也可以通过 api.use('act-format').setSleepProbe(fn) 把自家作息接进来。
    let sleepProbe = null

    const modeOf = (id) => {
      try {
        const snap = api.use(id)?.snapshot?.()
        const mode = snap && typeof snap === 'object' ? snap.mode : null
        return typeof mode === 'string' ? mode : null
      } catch {
        return null
      }
    }

    const askProbe = () => {
      if (typeof sleepProbe !== 'function') return undefined
      try {
        const v = sleepProbe()
        return v === undefined ? undefined : Boolean(v)
      } catch (error) {
        api.log.warn('[act-format] 自定义睡眠探针报错，按醒着处理：' + (error?.message || error))
        return false
      }
    }

    /** 某个模块的睡眠快照（real-world 会给 mode/until，sleep 也会给）。 */
    const snapshotOf = (id) => {
      try {
        const snap = api.use(id)?.snapshot?.()
        return snap && typeof snap === 'object' ? snap : null
      } catch { return null }
    }

    /** 当前在管睡眠的那个模块的快照（按 sleepSource 找）。 */
    const activeSleepSnapshot = () => {
      const src = String(cfg().sleepSource || 'auto')
      if (src === 'none' || src === 'custom') return null
      if (src !== 'auto') return snapshotOf(src)
      for (const id of ['real-world', 'sleep', 'night', 'real-life']) {
        const snap = snapshotOf(id)
        if (snap && typeof snap.mode === 'string') return snap
      }
      return null
    }

    /** 睡着了没：来源由设置 sleepSource 决定，默认 auto（谁在就用谁）。 */
    const sleeping = () => {
      const src = String(cfg().sleepSource || 'auto')
      if (src === 'none') return false
      if (src === 'custom') return askProbe() === true
      if (src === 'real-world') return modeOf('real-world') === 'asleep'
      if (src === 'sleep') return modeOf('sleep') === 'asleep'
      if (src === 'night') return modeOf('night') === 'asleep'
      if (src === 'real-life') return modeOf('real-life') === 'asleep'
      // auto：先问自定义探针（返回 undefined 表示“我不管”），
      // 再按 real-world → sleep → night → real-life 的顺序找第一个在管的模块
      const asked = askProbe()
      if (asked !== undefined) return asked
      for (const id of ['real-world', 'sleep', 'night', 'real-life']) {
        const mode = modeOf(id)
        if (mode) return mode === 'asleep'
      }
      return false
    }

    /** 按特征拼一句模糊感受（模型不可用时的兜底，也不是固定文本）。 */
    /**
     * 按组拼一句模糊感受（模型不可用时的兜底）。
     * 组 = 部位 + 一组质感（质感的值就是强度）。
     */
    function fuzzyText(profile, residue = 0) {
      const pick = (arr) => arr[Math.floor(Math.random() * arr.length)]
      const groups = (profile && profile.groups) || {}
      const entries = Object.entries(groups)
        .map(([area, verbs]) => {
          const list = Object.entries(verbs || {}).filter(([, w]) => Number(w) >= 1)
          const total = list.reduce((n, [, w]) => n + Number(w), 0)
          return { area, list, total }
        })
        .filter((x) => x.list.length)
        .sort((a, b) => b.total - a.total)

      if (!entries.length) return '你醒来后身上有点黏、不太舒服，说不上来是怎么弄的。'

      // 部位词：把大类换成更口语的说法
      const bodyWord = {
        头脸: ['头', '脸颊'], 颈肩: ['颈侧', '肩头', '喉咙'], 胸背: ['胸口', '后背'],
        腹腰: ['腰腹', '小腹', '腰侧'], 臀胯: ['腰后', '胯侧'], 手臂: ['手臂', '手腕'],
        腿脚: ['腿', '腿根', '膝盖'], 耳: ['耳朵', '耳后'], 口: ['嘴唇', '舌根'],
      }
      // 质感词：每种质感一组可说出口的说法
      const verbPhrase = {
        压迫: ['有被压过的钝感', '像被重重按过', '还留着闷闷的压感'],
        揉搓: ['像被反复揉过', '皮肤还有点发热', '摸上去还留着被揉过的感觉'],
        抚摸: ['皮肤还温温的', '像被轻轻描过一遍', '表面还留着被碰过的触感'],
        拍打: ['有点火辣辣的', '皮肉还发烫', '还留着被拍过的麻'],
        掐捏: ['有被掐过的印子似的', '皮肤还发紧', '捏过的地方钝钝地疼'],
        咬: ['有点点刺痛的痕', '像被咬过', '牙印似的钝痛'],
        摩擦: ['皮肤发烫', '火辣辣地热'],
        挠刷: ['有点痒，又像被刮过的痒', '皮肤上还留着细细的痒意'],
        吹气: ['皮肤上还留着凉意', '有点发麻'],
        拉拽: ['皮肤发紧', '像被拽过'],
        震动: ['还有点发麻', '皮肤上残留着细细的麻'],
      }

      // 取最重的一两处，按档位说成「很强烈/明显/隐约/很淡」
      const top = entries.slice(0, 2)
      const parts = top.map(({ area, list }) => {
        const [verb, w] = list.sort((a, b) => b[1] - a[1])[0]
        const areaWord = pick(bodyWord[area] || [area])
        const feel = pick(verbPhrase[verb] || ['说不清是怎么弄的'])
        return `${areaWord}${bandOf(w)}地${feel.replace(/^(有|像|有点)/, '')}`
      })

      const heavyTotal = entries.reduce((n, x) => n + x.total, 0)
      const heavy = heavyTotal >= 20 ? 3 : heavyTotal >= 12 ? 2 : heavyTotal >= 5 ? 1 : 0
      const overall = [
        '',
        '身上还有点不对劲',
        '整个人像被抽了力气，发软发黏',
        '浑身软得不像自己的，稍微一动就发酸',
      ][heavy]
      const tail = residue >= 75 ? '可你怎么想都想不起具体发生过什么。' : '细节想不大起来了。'
      return `你醒来后${parts.join('，')}${overall ? `，${overall}` : ''}，${tail}`
    }

    /**
     * 按睡醒时间提前把美化跑好：在她醒来前 N 分钟跑一次，醒来就能直接用。
     * 中途被突然叫醒的情况不预生成——那边靠 fuzzyText() 的默认措辞兜底。
     *
     * 醒来时刻从睡眠模块的快照里拿（real-world 的 snapshot().until）。
     * 拿不到 until（别的睡眠模块没给）就永远不预生成，只能等醒来的异步补。
     */
    const maybePrePolishBeforeWake = () => {
      if (cfg().residuePrePolish === false) return
      if (cfg().residueModel === false) return
      if (typeof api.ask !== 'function') return
      if (!sleeping()) {
        if (st.prePolishedUntil) { st.prePolishedUntil = 0; save() }
        return
      }
      const snap = activeSleepSnapshot()
      const until = Number(snap?.until) || 0
      if (!until) return                                   // 这模块没给醒来时间
      if (Number(st.prePolishedUntil) === until) return     // 这一觉已经生成过
      const lead = Math.max(0, Number(cfg().residuePrePolishMinutes) || 2) * 60_000
      const now = Date.now()
      if (now < until - lead) return                        // 还没到点
      if (now >= until) return                              // 已经过了，交给醒来那条路
      st.prePolishedUntil = until
      save()
      api.log.debug?.(`[act-format] 醒来前 ${Math.round((until - now) / 60_000)} 分钟，提前把体感美化好`)
      polishResidue(true).catch(() => {})
    }

    /** 让模型把特征写成一句自然的感受（不喂原文，只说部位/质感/强度）。 */
    async function polishResidue(force = false) {
      const c = cfg()
      if (c.residueModel === false) return ''
      // 同一段残留（residueAt 相同）只润色一次：醒来翻转、补算、注入兜底都可能想要文案，
      // 但模型只需要被问一次。force 只在明确要重写这句时用。
      const stamp = Number(st.residueAt) || 0
      if (!force && st.polishedFor === stamp && st.residueText) {
        api.log.debug?.('[act-format] 这段残留已经润色过，跳过模型调用')
        return st.residueText
      }
      const nowProfile = decayedProfile()
      const entries = Object.entries(nowProfile.groups || {})
        .map(([area, verbs]) => {
          const list = Object.entries(verbs || {}).filter(([, w]) => Number(w) >= 1)
          return { area, list, total: list.reduce((n, [, w]) => n + Number(w), 0) }
        })
        .filter((x) => x.list.length)
        .sort((a, b) => b.total - a.total)
        .slice(0, 4)
      if (!entries.length) return ''
      // 每组写成「部位：质感 数值」——喂原始数值，让模型自己拿捏轻重
      const lines = entries.map(({ area, list }) => {
        const feels = list
          .sort((a, b) => b[1] - a[1])
          .map(([verb, w]) => `${verb} ${Math.round(Number(w) * 10) / 10}`)
          .join('、')
        return `${area}：${feels}`
      }).join('；')
      // 数值参考：把档位反过来写成「范围 ≈ 说法」，模型自己决定用词
      const bands = strengthBands()
      const refs = bands.map(([min, label], i) => {
        const next = bands[i + 1]
        const range = next ? `${min}~${next[0] - 1}` : `≥${min}`
        return `${range} → ${label}`
      }).join('，')
      const prompt = [
        '【系统任务，不是主人说的话】她睡着的时候被做了些事，她自己不记得具体经过，只留下身体感觉。',
        `身体上还留着的（数字是强度）：${lines}。`,
        `强度参考：${refs}（数字越大越明显；同一处可以有好几种感觉，轻重不一）。`,
        '请写一到两句她刚醒来时的身体感受，用第二人称（以「你」开头）——这段会原样当成她自己的感觉给她看。',
        '只写感觉（发软、发黏、发酸、发胀、发麻、皮肉发热之类），按数字决定说得重还是轻，不用把数字写出来。',
        '可以说清是哪儿、大概多重，但不要写出具体做了什么动作、不要出现道具名、不要解释原因、不要编造经过。',
        '40 字以内，直接给正文，不要引号。',
      ].join('\n')
      // 走独立接口（跟做梦一样）：不用 runSystemTurn，这一轮不会进她的会话历史。
      // 没有这个接口就跳过美化，用内置措辞（fuzzyText 已经先写好了）。
      if (typeof api.ask !== 'function') return ''
      try {
        const text = String(await api.ask({
          system: '你在帮一个刚睡醒的人描述她身上的感觉。只输出那一句话，不要解释、不要引号、不要分段。',
          text: prompt,
          maxTokens: 200,
        }) || '').trim()
        if (!text) return ''
        const clean = text.replace(/^["“「]|["”」]$/g, '').replace(/\s+/g, ' ').slice(0, 120)
        st.residueText = clean
        st.residueTextAt = Date.now()
        st.polishedFor = stamp
        save()
        api.log.info('[act-format] 体感由模型生成：' + clean.slice(0, 60))
        return clean
      } catch (error) {
        api.log.warn('[act-format] 体感生成失败，用内置措辞：' + (error?.message || error))
        return ''
      }
    }

    /** 强度档位：'1:很淡,3:隐约,6:明显,9:很强烈' → [[1,'很淡'],[3,'隐约']...] */
    function strengthBands() {
      const raw = String(cfg().strengthBands || '1:很淡,3:隐约,6:明显,9:很强烈')
      const bands = raw.split(/[,，]/).map((x) => {
        const [n, ...rest] = x.split(':')
        const v = Number(String(n).trim())
        const label = rest.join(':').trim()
        return Number.isFinite(v) && label ? [v, label] : null
      }).filter(Boolean).sort((a, b) => a[0] - b[0])
      return bands.length ? bands : [[1, '很淡'], [3, '隐约'], [6, '明显'], [9, '很强烈']]
    }

    /** 数值 → 「很淡 / 隐约 / 明显 / 很强烈」 */
    function bandOf(v) {
      const bands = strengthBands()
      let out = bands[0][1]
      for (const [min, label] of bands) if (Number(v) >= min) out = label
      return out
    }

    /** 当前生效的词表（内置 + 面板里的自定义补充）。 */
    const tables = () => {
      const c = cfg()
      return {
        areas: mergeWords(AREA_WORDS, parseExtraWords(c.areaExtra)),
        verbs: mergeWords(VERB_WORDS, parseExtraWords(c.verbExtra)),
      }
    }

    function bumpProfile(p, areas, verbs, strength) {
      // 先按时间把旧的质感衰减/淘汰一次，免得历史感受一直挂着
      try { commitDecay() } catch { /* 不影响主流程 */ }
      if (!p.groups) p.groups = {}
      // 一条动作的强度（10~30）×0.1 → 组内每个质感涨 1~3
      const inc = Math.max(1, Math.round((Number(strength) || 10) / 10))
      const verbList = verbs.length ? verbs : ['说不清']
      for (const area of areas) {
        if (!p.groups[area]) p.groups[area] = {}
        for (const verb of verbList) {
          p.groups[area][verb] = Math.round(((Number(p.groups[area][verb]) || 0) + inc) * 100) / 100
        }
      }
      p.count = Number(p.count) + 1
      p.at = Date.now()
      st.residueText = ''      // 有新动作，旧的感受作废
      st.residueTextAt = 0
      st.residueInjectAt = 0   // 刚被弄过，下一轮立刻可以提示（不受 15 分钟节流限制）
    }

    /** 让模型给这批动作打「部位/质感」标签（只见文本用于打标签，不落库）。 */
    async function modelTags(actions, tbl) {
      const areaKeys = tbl.areas.map(([k]) => k).join('、')
      const verbKeys = tbl.verbs.map(([k]) => k).join('、')
      const list = actions.map((a, i) => `${i + 1}. ${String(a.text || '').slice(0, 120)}`).join('\n')
      const prompt = [
        '【系统任务】给下面这些动作打标签。只判断身体部位和动作质感，不要复述内容、不要评价。',
        `动作：\n${list}`,
        `部位只能从这些里选（可多选，没有就留空）：${areaKeys}`,
        `质感只能从这些里选（可多选，没有就留空）：${verbKeys}`,
        '只输出 JSON，格式：{"items":[{"areas":["小腹"],"verbs":["压迫"],"strength":20}]}，顺序与上面一致；',
        'strength 用 10~30 表示这一条动作的强度（轻=10 中=18 重=26）。',
      ].join('\n')
      try {
        // 同样走独立接口：睡眠期间打的标签不能进她的会话历史
        if (typeof api.ask !== 'function') return null
        const reply = await api.ask({
          system: '你只输出一个 JSON 对象，不要解释，不要代码块标记。',
          text: prompt,
          maxTokens: 400,
        })
        const text = String(reply || '')
        const a = text.indexOf('{')
        const b = text.lastIndexOf('}')
        if (a < 0 || b <= a) return null
        const j = JSON.parse(text.slice(a, b + 1))
        const items = Array.isArray(j.items) ? j.items : []
        if (!items.length) return null
        return items
      } catch (error) {
        api.log.warn('[act-format] 模型打标签失败，退回本地词表：' + (error?.message || error))
        return null
      }
    }

    /** 把一条/一组动作吸进特征画像（睡眠期间用，不存原文）。 */
    async function absorbProfile(actions) {
      if (!st.profile) st.profile = { groups: {}, count: 0, at: 0, source: '' }
      const p = st.profile
      const tbl = tables()
      if (cfg().profileUseModel) {
        const items = await modelTags(actions, tbl)
        if (items) {
          p.source = 'model'
          const areaSet = new Set(tbl.areas.map(([k]) => k))
          const verbSet = new Set(tbl.verbs.map(([k]) => k))
          actions.forEach((a, i) => {
            const it = items[i] || {}
            const areas = (Array.isArray(it.areas) ? it.areas : []).filter((x) => areaSet.has(x))
            const verbs = (Array.isArray(it.verbs) ? it.verbs : []).filter((x) => verbSet.has(x))
            const strength = Math.max(5, Math.min(30, Number(it.strength) || actionWeight(a)))
            bumpProfile(p, areas, verbs, strength)
          })
          return
        }
      }
      p.source = p.source === 'model' ? 'model+keywords' : 'keywords'
      for (const a of actions) {
        const f = profileOfAction(a.text, actionWeight(a), tbl)
        bumpProfile(p, f.areas, f.verbs, f.weight)
      }
    }

    /**
     * 画像按时间衰减：每个部位/质感的权重按「距上次更新过了几小时 × profileDecayPerHour」打折，
     * 打到 profileMinKeep 以下就删掉。
     * 返回新对象，不动原数据（要落盘的地方自己调 commitDecay）。
     */
    /** 瞬时衰减速率（强度/小时），恒为正 —— 越靠近 2 越慢，跌破 2 后拉满 */
    const decayRateOf = (w) => {
      const x = Number(w) || 0
      if (x <= 0) return 0
      const over = Math.max(0, x - 2)
      const K = Math.max(0, Number(cfg().groupDecayK) || 0)
      const P = Number(cfg().groupDecayP) || 1.5
      const BASE = Math.max(0, Number(cfg().groupDecayBase) || 0)
      const FAST = Math.max(0, Number(cfg().groupDecayFast) || 0)
      const S = Number(cfg().groupDecayS) || 6
      return K * Math.pow(over, P) + BASE + FAST / (1 + Math.exp(S * (x - 2)))
    }

    /** 睡着期间：w0 强度，过了 hours 小时（数值积分） */
    const decayWhileAsleep = (w0, hours) => {
      let w = Number(w0) || 0
      const h = Number(hours) || 0
      if (w <= 0 || h <= 0) return Math.max(0, w)
      const dt = 0.02
      let t = 0
      while (t < h && w > 0) {
        const step = Math.min(dt, h - t)
        w -= decayRateOf(w) * step
        if (w < 0) w = 0
        t += step
      }
      return w
    }

    /** 醒来之后：快速衰减清零（不带到下一轮） */
    const decayWhileAwake = (w0, hours) => {
      const w = Number(w0) || 0
      const h = Number(hours) || 0
      if (w <= 0 || h <= 0) return Math.max(0, w)
      const A = Math.max(0, Number(cfg().groupDecayAwakeK) || 0)
      return Math.max(0, w * Math.exp(-A * h))
    }

    /**
     * 从「最后一次记录」到「现在」衰减了多少。
     * 中间如果跨过醒来时刻，前段按睡、后段按醒。
     */
    const decayValueAt = (w0, lastAt, nowAt) => {
      const w = Number(w0) || 0
      if (w <= 0) return 0
      const now = Number(nowAt) || Date.now()
      const last = Number(lastAt) || now
      if (now <= last) return w
      const woke = Number(st.wokeAt) || 0
      if (!woke || woke <= last || woke >= now) {
        return decayWhileAsleep(w, (now - last) / 3_600_000)
      }
      const slept = decayWhileAsleep(w, (woke - last) / 3_600_000)
      return decayWhileAwake(slept, (now - woke) / 3_600_000)
    }

    const decayedProfile = () => {
      const p = st.profile
      if (!p) return { groups: {}, count: 0, at: 0 }
      const src = p.groups || {}
      const last = Number(p.at) || 0
      if (!last) return { groups: src, count: Number(p.count) || 0, at: 0 }
      const now = Date.now()
      if (now <= last) return { groups: src, count: Number(p.count) || 0, at: last }

      const groups = {}
      for (const [area, verbs] of Object.entries(src)) {
        const kept = {}
        for (const [verb, w] of Object.entries(verbs || {})) {
          const nw = Math.round(decayValueAt(w, last, now) * 100) / 100
          if (nw >= 1) kept[verb] = nw
        }
        // 组内质感全掉光了 → 整组删掉（部位不单独衰减，但没质感就没意义）
        if (Object.keys(kept).length) groups[area] = kept
      }
      const empty = !Object.keys(groups).length
      return { groups, count: Number(p.count) || 0, at: empty ? 0 : last }
    }

    /** 把衰减结果写回存档（有变化才写）。 */
    const commitDecay = () => {
      const now = decayedProfile()
      if (!st.profile) return false
      const before = JSON.stringify(st.profile.groups || {})
      const after = JSON.stringify(now.groups || {})
      if (before === after) return false
      // 必须原地改：bumpProfile 手里拿着 st.profile 的引用，
      // 这里换成新对象的话，它后面的写入就加到废弃对象上了（词全丢）
      st.profile.groups = now.groups
      st.profile.at = now.at
      return true
    }

    /** 残留按时间衰减后的当前值。 */
    const residueNow = () => {
      const decay = Math.max(0.5, Number(cfg().residueDecayPerHour) || 8)
      const hours = Math.max(0, (Date.now() - (Number(st.residueAt) || 0)) / 3_600_000)
      return Math.round(clamp(Number(st.residue) - hours * decay, 0, 100))
    }

    // 睡着 → 醒来的翻转：记一次，醒来后允许立刻提示残留
    const checkWake = () => {
      const asleep = sleeping()
      if (asleep) {
        st.asleepSeen = true
        return
      }
      if (st.asleepSeen) {
        st.asleepSeen = false
        st.wokeAt = Date.now()
        st.residueInjectAt = 0
        st.wakeFree = Math.max(0, Number(cfg().wakeFreeInject) ?? 3)
        // 醒来
        const wakeProf = decayedProfile()
        const wakeTotal = Object.values(wakeProf.groups || {}).reduce(
          (n, verbs) => n + Object.values(verbs || {}).reduce((m, w) => m + Number(w || 0), 0), 0)
        if (residueNow() > 0 || wakeTotal > 0) {
          // 睡着期间已经预生成过、而且比这次残留还新 → 直接用，不再等模型
          const textAt = Number(st.residueTextAt) || 0
          const fresh = textAt > 0 && textAt >= (Number(st.residueAt) || 0) - 60_000
          if (fresh && st.residueText) {
            api.log.debug?.('[act-format] 醒来：用睡下期间预生成的体感文案')
          } else {
            // 没有预生成（开关关着 / 睡得太短 / 模型接口不在）：先兜底，再补一次
            st.residueText = fuzzyText(wakeProf, residueNow())
            st.residueTextAt = Date.now()
            save()
            polishResidue().catch(() => {})
          }
        }
      }
    }

    // 每分钟看一眼：快到醒点了就把美化跑掉（不占消息处理的时间）
    try {
      api.every?.(60_000, () => {
        try { maybePrePolishBeforeWake() } catch (error) {
          api.log.warn?.('[act-format] 预生成体感失败：' + (error?.message || error))
        }
      })
    } catch { /* 不支持定时器就算了 */ }

    // ---------------------------------------------------------------- 观察消息（永不拦截）
    /**
     * 统一入口：解析一条消息并按「睡/醒」决定落库还是只累计残留。
     * forceAsleep：由 night 的广播带进来（那条消息被睡眠拦下了，本模块自己收不到）。
     */
    async function ingest(msg, { forceAsleep = false } = {}) {
      try {
        const c = cfg()
        if (!c.enabled) return false
        const text = String(msg?.text || '')
        if (!text.trim()) return false
        const chatId = String(msg?.chatId || '')
        if (!chatId) return false

        // 同一条消息可能既走 api.on('message') 又被 night/message 广播喂一次，这里去重
        const dedupeKey = chatId + '|' + text + '|' + String(msg?.userId || '')
        const last = st._lastIngest
        if (last && last.key === dedupeKey && Date.now() - (Number(last.at) || 0) < 5000) {
          return false
        }
        st._lastIngest = { key: dedupeKey, at: Date.now() }

        const parsed = parseMessage(text, {
          formats: String(c.formats || '').split(/[,，\s]+/).filter(Boolean),
        })
        if (!parsed.actions.length) {
          // 这条消息没动作：清掉该会话上一轮的动作提示，避免一直挂着
          if (st.chats[chatId]) {
            delete st.chats[chatId]
            save()
          }
          return false
        }

        checkWake()
        const now = Date.now()
        const winner = parsed.actions.reduce((sum, a) => sum + actionWeight(a), 0)

        if ((forceAsleep || sleeping()) && c.sleepResidue !== false) {
          // 睡眠期间：不落任何结构化记录，只累计模糊体感
          const base = Math.max(0, residueNow())
          st.residue = clamp(base + winner, 0, 100)
          st.residueAt = now
          st.suppressedCount = (Number(st.suppressedCount) || 0) + parsed.actions.length
          await absorbProfile(parsed.actions)
          delete st.chats[chatId]
          save()
          api.log.info(`[act-format] 睡眠中拦下 ${parsed.actions.length} 个动作（不记录细节）→ 体感残留 ${st.residue}/100，醒来后以模糊体感注入`)
          return false
        }

        // 醒着：结构化记录
        for (const a of parsed.actions) {
          st.actions.unshift({
            at: now,
            chatId,
            userId: String(msg?.userId || ''),
            nickname: String(msg?.nickname || '对方').slice(0, 32),
            kind: a.kind,
            wrapper: a.wrapper,
            text: String(a.text || '').slice(0, 300),
          })
        }
        const keep = Math.max(20, Math.min(2000, Number(c.keepHistory) || 200))
        if (st.actions.length > keep) st.actions.length = keep
        st.chats[chatId] = {
          at: now,
          actions: parsed.actions.map((a) => String(a.text || '').slice(0, 300)),
        }
        save()
        return false
      } catch (error) {
        api.log.warn('[act-format] 解析消息出错：' + (error?.message || error))
        return false
      }
    }

    // 醒着时走常规 message 链；睡着时这条会被 night 吞掉，所以另听它的广播
    api.on('message', (msg) => ingest(msg))
    api.on('night/message', (msg) => ingest(msg, { forceAsleep: true }))

    // ---------------------------------------------------------------- 上下文注入
    api.context(({ chat } = {}) => {
      try {
        const c = cfg()
        if (!c.enabled) return ''
        // 醒来翻转也在这里检查一次：醒来后的第一条消息常常没有动作，
        // 只靠 ingest 里的 checkWake 会漏掉，导致「醒来前几次必提示」不生效。
        checkWake()
        const chatId = String(chat?.chatId || '')
        const lines = []
        const freshMs = Math.max(1, Number(c.actionFreshMinutes) || 5) * 60_000
        const pending = st.chats?.[chatId]
        if (c.inject !== false && pending && Date.now() - (Number(pending.at) || 0) <= freshMs) {
          const list = (pending.actions || [])
            .map((t) => String(t || '').slice(0, Math.max(20, Number(c.injectChars) || 200)))
            .filter(Boolean)
          if (list.length) {
            lines.push(
              `【对方动作】对方刚才的动作/神态：${list.map((t, i) => `${i + 1}) ${t}`).join('；')}` +
                '（这些是动作描写，不是他说的话，别当成台词复述；按你自己的性格自然回应这个动作。）',
            )
          }
        }

        if (!sleeping()) {
          const res = residueNow()
          const threshold = Math.max(1, Number(c.residueInjectAt) || 20)
          const repeat = Math.max(1, Number(c.residueRepeatMinutes) || 15) * 60_000
          const free = Math.max(0, Number(st.wakeFree) || 0)
          if (res >= threshold && (free > 0 || Date.now() - (Number(st.residueInjectAt) || 0) >= repeat)) {
            if (!st.residueText) {
              st.residueText = fuzzyText(st.profile, res)
              st.residueTextAt = Date.now()
              if (st.profile) polishResidue().catch(() => {})
            }
            const text = st.residueText || fuzzyText(st.profile, res)
            lines.push(`【身体残留】${text}（只有感觉，没有记忆：别编造具体经过。）`)
            st.residueInjectAt = Date.now()
            if (free > 0) st.wakeFree = free - 1
            save()
            api.log.info(`[act-format] 醒来注入体感残留（当前 ${res}/100）：${text.slice(0, 30)}…`)
          }
        }
        return lines.join('\n')
      } catch (error) {
        api.log.warn('[act-format] 注入上下文出错：' + (error?.message || error))
        return ''
      }
    })

    // ---------------------------------------------------------------- 查询接口（给别的模块 / 面板 / 工具）
    const recentActions = ({ chatId = '', limit = 20 } = {}) => {
      const n = Math.max(1, Math.min(200, Number(limit) || 20))
      const list = (st.actions || []).filter((a) => !chatId || a.chatId === chatId)
      return list.slice(0, n)
    }

    api.route('/actions', async () => ({
      ok: true,
      residue: residueNow(),
      suppressedCount: Number(st.suppressedCount) || 0,
      asleep: sleeping(),
      wakeFree: Number(st.wakeFree) || 0,
      asleepSeen: Boolean(st.asleepSeen),
      residueInjectAt: Number(st.residueInjectAt) || 0,
      profile: st.profile || null,
      residueText: st.residueText || '',
      actions: recentActions({ limit: 50 }),
    }))

    // 维护接口：按最近一段时间的动作重算体感画像 + 生成一句醒来感受（不记录新动作）
    api.route('/residue/rebuild', async (req) => {
      if (req?.method !== 'POST') return { ok: false, message: '只支持 POST' }
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const minutes = Math.max(1, Number(body?.minutes) || 240)
      const since = Date.now() - minutes * 60_000
      const acts = (st.actions || []).filter((a) => Number(a.at) >= since)
      if (!acts.length) {
        // 睡眠中的动作不落结构化记录，只留在 profile 里；这种情况直接用现有特征重算
        if (!st.profile || !(Number(st.profile.count) > 0)) {
          return { ok: false, message: `最近 ${minutes} 分钟没有动作，也没有体感特征` }
        }
      } else {
        st.profile = null
        await absorbProfile(acts)
      }
      // 新结构没有 profile.strength：总强度 = 所有组里质感数值之和
      const nowProf = decayedProfile()
      const total = Object.values(nowProf.groups || {}).reduce(
        (n, verbs) => n + Object.values(verbs || {}).reduce((m, w) => m + Number(w || 0), 0), 0)
      st.residue = clamp(Math.round(total * 1.6), 0, 100)
      st.residueAt = Date.now()
      st.residueInjectAt = 0
      st.asleepSeen = false
      st.wakeFree = Math.max(0, Number(cfg().wakeFreeInject) ?? 3)
      st.residueText = fuzzyText(st.profile, residueNow())
      st.residueTextAt = Date.now()
      save()
      // 默认不调模型：润色是「醒来那一次」的事，补算只需要一份能用的模糊文案。
      // 想重写这句就传 {"polish":true}。
      const polished = body?.polish === true ? await polishResidue(true).catch(() => '') : ''
      api.log.info(`[act-format] 重算体感：${acts.length} 个动作 → 残留 ${st.residue}/100`)
      return {
        ok: true,
        actions: acts.length,
        residue: st.residue,
        profile: st.profile,
        text: polished || st.residueText,
      }
    })

    api.route('/clear', async () => {
      const before = (st.actions || []).length
      st.actions = []
      st.chats = {}
      st.residue = 0
      st.residueAt = 0
      st.residueInjectAt = 0
      st.suppressedCount = 0
      st.profile = null
      st.residueText = ''
      st.residueTextAt = 0
      save()
      return { ok: true, cleared: before }
    })

    api.tool(() => {
      if (!cfg().enabled) return []
      return [
        api.defineTool({
          name: 'act_recent',
          description:
            '查看最近被解析出来的动作互动（结构化记录：谁、什么时候、什么动作）。主人问你刚才/之前做过什么动作时用。',
          properties: {
            limit: { type: 'number', description: '取多少条，默认 10' },
          },
          execute: async ({ limit } = {}) => {
            const list = recentActions({ limit: limit || 10 })
            if (!list.length) return { ok: true, message: '最近没有记录到动作互动。' }
            return {
              ok: true,
              message: list
                .map((a) => `${new Date(a.at).toLocaleTimeString('zh-CN', { hour12: false })} ${a.nickname}：${a.text}`)
                .join('\n'),
            }
          },
        }),
      ]
    })

    api.onDispose(() => save())

    api.log.info(
      `动作解析已启动（观察者，不拦截消息）：格式=${formats()}，结构化 ${st.actions.length} 条，体感残留 ${residueNow()}`,
    )

    return {
      /** 预留端口：把自己的作息接进来。fn 返回 true/false，返回 undefined 表示“我不判断”。 */
      setSleepProbe: (fn) => {
        sleepProbe = typeof fn === 'function' ? fn : null
        return () => { if (sleepProbe === fn) sleepProbe = null }
      },
      clearSleepProbe: () => { sleepProbe = null },
      sleepSource: () => String(cfg().sleepSource || 'auto'),
      isAsleep: () => sleeping(),
      parse: (text) => parseMessage(text, { formats: formats().split(/[,，\s]+/).filter(Boolean) }),
      recentActions,
      residue: residueNow,
      suppressed: () => Number(st.suppressedCount) || 0,
      // 对外给的画像已经是「还在生效的」：过期的部位/质感不会露出来
      state: () => {
        const view = decayedProfile()
        if (st.profile && (JSON.stringify(view.areas) !== JSON.stringify(st.profile.areas)
          || JSON.stringify(view.verbs) !== JSON.stringify(st.profile.verbs))) {
          return { ...st, profile: view }
        }
        return st
      },
      profileNow: () => decayedProfile(),
    }
  },
}
