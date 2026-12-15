// 圣遗物抽取、强化和数值显示规则。
// 抽卡权重、数值档位、四星/五星和重塑规则均移植自 astrbot_plugin_artifact。

export const SLOTS = ['生之花', '死之羽', '时之沙', '空之杯', '理之冠']

/** 副词条：第一项是权重，后面四档是 0.01 点或 0.01 个百分点。 */
export const SUB = {
  生命值: [6, 20913, 23900, 26888, 29875],
  攻击力: [6, 1362, 1556, 1751, 1945],
  防御力: [6, 1620, 1852, 2083, 2315],
  '生命值%': [4, 408, 466, 525, 583],
  '攻击力%': [4, 408, 466, 525, 583],
  '防御力%': [4, 510, 583, 656, 729],
  元素充能效率: [4, 453, 518, 583, 648],
  元素精通: [4, 1632, 1865, 2098, 2331],
  暴击率: [3, 272, 311, 350, 389],
  暴击伤害: [3, 544, 622, 699, 777],
}

const MAIN_BASE = {
  生命值: ['717', '4780'],
  攻击力: ['47', '311'],
  '攻击力%': ['7.0%', '46.6%'],
  '生命值%': ['7.0%', '46.6%'],
  '防御力%': ['8.7%', '58.3%'],
  元素精通: ['28', '187'],
  暴击率: ['4.7%', '31.1%'],
  暴击伤害: ['9.3%', '62.2%'],
  元素充能效率: ['7.8%', '51.8%'],
  治疗加成: ['5.4%', '35.9%'],
  物理伤害加成: ['8.7%', '58.3%'],
}

export const MAIN = { ...MAIN_BASE }
for (const element of '火水冰雷风岩草') {
  MAIN[element + '元素伤害加成'] = ['7.0%', '46.6%']
}

export const POOLS = [
  { 生命值: 1 },
  { 攻击力: 1 },
  {
    '生命值%': 2668,
    '攻击力%': 2666,
    '防御力%': 2666,
    元素充能效率: 1000,
    元素精通: 1000,
  },
  {
    '生命值%': 1925,
    '攻击力%': 1925,
    '防御力%': 1900,
    元素精通: 250,
    ...Object.fromEntries(Object.keys(MAIN).filter((k) => k.endsWith('伤害加成')).map((k) => [k, 500])),
  },
  {
    '生命值%': 22,
    '攻击力%': 22,
    '防御力%': 22,
    元素精通: 4,
    暴击率: 10,
    暴击伤害: 10,
    治疗加成: 10,
  },
]

export const CROWNS = new Set(['祭火之人', '祭水之人', '祭雷之人', '祭冰之人'])

export const FOUR_ONLY = new Set([
  ...CROWNS,
  '行者之心',
  '勇士之心',
  '守护之心',
  '奇迹',
  '战狂',
  '武人',
  '教官',
  '赌徒',
  '流放者',
  '学士',
])

export const LOW_ONLY = new Set(['游医', '幸运儿', '冒险家'])

export const THREE_START_RATE = 0.2

const MAIN4_BASE = {
  生命值: ['645', '3571'],
  攻击力: ['42', '232'],
  '攻击力%': ['6.3%', '34.8%'],
  '生命值%': ['6.3%', '34.8%'],
  '防御力%': ['7.9%', '43.5%'],
  元素精通: ['25', '139'],
  暴击率: ['4.2%', '23.2%'],
  暴击伤害: ['8.4%', '46.4%'],
  元素充能效率: ['7.0%', '38.7%'],
  治疗加成: ['4.8%', '26.8%'],
  物理伤害加成: ['7.9%', '43.5%'],
}

export const MAIN4 = { ...MAIN4_BASE }
for (const element of '火水冰雷风岩草') {
  MAIN4[element + '元素伤害加成'] = ['6.3%', '34.8%']
}

export const SUB4 = {
  生命值: [16730, 19120, 21510, 23900],
  攻击力: [1089, 1245, 1400, 1556],
  防御力: [1296, 1482, 1667, 1852],
  '生命值%': [326, 373, 420, 466],
  '攻击力%': [326, 373, 420, 466],
  '防御力%': [408, 466, 525, 583],
  元素充能效率: [363, 414, 466, 518],
  元素精通: [1306, 1492, 1679, 1865],
  暴击率: [218, 249, 280, 311],
  暴击伤害: [435, 497, 560, 622],
}

export const FOUR_RATE = 0.2
export const COST = [1, 1, 2, 2, 2]
export const TIER = { 2: '普通', 3: '高阶', 4: '谕告' }

const CRITS = new Set(['暴击率', '暴击伤害'])
const FLAT = new Set(['生命值', '攻击力', '防御力', '元素精通'])

/** 按权重从对象里挑一个键。 */
function pick(pool) {
  const keys = Object.keys(pool)
  let total = 0
  for (const key of keys) total += pool[key]
  let roll = Math.random() * total
  for (const key of keys) {
    roll -= pool[key]
    if (roll < 0) return key
  }
  return keys[keys.length - 1]
}

/** 按权重从索引权重数组里挑一个下标。 */
function pickIndex(weights) {
  let total = 0
  for (const w of weights) total += w
  let roll = Math.random() * total
  for (let i = 0; i < weights.length; i++) {
    roll -= weights[i]
    if (roll < 0) return i
  }
  return weights.length - 1
}

/** 随机一个副词条档位；rarity=4 用四星数值池。 */
export function roll(key, rarity = 5) {
  const values = rarity === 4 ? SUB4[key] : SUB[key].slice(1)
  return values[Math.floor(Math.random() * values.length)]
}

/** 抽一件圣遗物。rarity 不传时按套装决定四星或五星。 */
export function draw(suit, rarity = null, { boosted = false } = {}) {
  rarity = rarity ?? (FOUR_ONLY.has(suit) ? 4 : 5)
  const slot = CROWNS.has(suit) ? 4 : Math.floor(Math.random() * 5)
  const main = pick(POOLS[slot])
  const pool = {}
  for (const [key, value] of Object.entries(SUB)) {
    if (key !== main) pool[key] = value[0]
  }
  if (boosted) {
    for (const key of Object.keys(pool)) {
      if (CRITS.has(key)) pool[key] *= 6
    }
  }
  const base = []
  for (let i = 0; i < 4; i++) {
    const key = pick(pool)
    delete pool[key]
    base.push([key, roll(key, rarity)])
  }
  const initial =
    rarity === 4
      ? Math.random() < THREE_START_RATE
        ? 3
        : 2
      : Math.random() < FOUR_RATE
        ? 4
        : 3
  return { suit, slot, main, rarity, initial, base, hits: [] }
}

/**
 * 强化（升满或重塑）。保留四条初值，只重抽强化行和增量。
 * selected 是参与保底的两条行下标，minimum 是这两条合计至少要中的次数。
 */
export function enhance(a, selected = [], minimum = 0, { boosted = false } = {}) {
  const rarity = a.rarity ?? 5
  const n = a.initial + rarity - 4
  if (minimum && (new Set(selected).size !== 2 || minimum < 2 || minimum > n)) {
    throw new Error('invalid guarantee')
  }
  let weights = null
  if (boosted && selected.length === 0 && !minimum) {
    weights = a.base.map(([key]) => (CRITS.has(key) ? 4 : 1))
  }
  let indices = []
  let guard = 0
  while (true) {
    indices = weights
      ? Array.from({ length: n }, () => pickIndex(weights))
      : Array.from({ length: n }, () => Math.floor(Math.random() * 4))
    if (indices.filter((i) => selected.includes(i)).length >= minimum) break
    if (++guard > 100000) break // 理论上不会发生；避免异常权重卡死
  }
  return { ...a, hits: indices.map((i) => [i, roll(a.base[i][0], rarity)]) }
}

/** 把内部数值格式化成卡面显示的文字（0.01 点 -> 进位到整数或 0.1%）。 */
export function show(key, raw) {
  if (FLAT.has(key)) {
    const value = Math.floor((raw + 50) / 100)
    return String(value)
  }
  const tenths = Math.floor((raw + 5) / 10)
  return (tenths / 10).toFixed(1) + '%'
}

export class Item {
  constructor(num, suit, name, slot, main, value, level, initial, rows, path = '', rarity = 5) {
    this.num = num
    this.suit = suit
    this.name = name
    this.slot = slot
    this.main = main
    this.value = value
    this.level = level
    this.initial = initial
    this.rows = rows
    this.path = path
    this.rarity = rarity
  }

  dim(i) {
    return this.level === 0 && i >= this.initial
  }

  cv() {
    let total = 0
    this.rows.forEach(([key, value], i) => {
      if (this.dim(i)) return
      const weight = key === '暴击率' ? 2 : key === '暴击伤害' ? 1 : 0
      if (weight) total += Number(String(value).replace(/%$/, '')) * weight
    })
    return total
  }
}

/** 把玩家存档里的一条物品转换成用于显示和排序的 Item。 */
export function toItem(number, a, assets) {
  const rows = a.base.map(([key, base], i) => {
    const gains = a.hits.filter(([j]) => j === i).map(([, value]) => value)
    const total = gains.reduce((sum, value) => sum + value, base)
    return [key.replace(/%+$/, ''), show(key, total), gains.length]
  })
  const [name, path] = assets.image(a.suit, a.slot)
  const rarity = a.rarity ?? 5
  const full = a.hits.length > 0
  return new Item(
    Number(number),
    a.suit,
    name,
    SLOTS[a.slot],
    a.main.replace(/%+$/, ''),
    (rarity === 4 ? MAIN4 : MAIN)[a.main][full ? 1 : 0],
    full ? rarity * 4 : 0,
    a.initial,
    rows,
    path,
    rarity,
  )
}
