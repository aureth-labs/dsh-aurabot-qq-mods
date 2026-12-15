// 圣遗物游戏逻辑：抽卡、强化、重塑、仓库、批量丢弃。
// 规则和文案移植自 astrbot_plugin_artifact，玩家数据按 QQ 跨群共享。

import { randomBytes } from 'node:crypto'
import { Assets, Notice } from './assets.mjs'
import {
  COST,
  CROWNS,
  FOUR_ONLY,
  LOW_ONLY,
  SLOTS,
  TIER,
  draw,
  enhance,
  toItem,
} from './rules.mjs'

export { Notice }

export const PRIVATE_GROUP = '私聊'

export const HELP = [
  '圣遗物 · 刷取与管理（群聊、私聊通用）\n/刷 魔女　随机一件\n/升级 2　2 号升满（/强化 同义）\n/仓库　按双爆分排名，满级带光边\n/丢弃 3　删除 3 号；也可 丢弃 3 7 12（最多 20 个）\n/圣遗物 套装　查看套装\n/刷 魔女 四星　紫色 +16，不能重塑。灰字按等级激活，圆圈表示强化次数。最多 200 件。',
  '羽毛 · 重塑满级圣遗物\n/羽毛 2 14　定规 2 号第 1、4 条（/重塑 同义）\n/羽毛 总量　查余额\n/羽毛 保底　查下次档位\n每天 +10，花羽用 1，沙杯冠用 2。\n普通、高阶、谕告合计保底 2、3、4 次。保留旧值也扣费。',
]

const COMMAND_RE =
  /^\/?(?:(圣遗物|查看圣遗物|刷|升级|强化|羽毛|重塑|仓库)(?:\s|$)|(丢弃)(?:\s|$|\d+(?:\s|$)))/

/** 判断一条消息是不是圣遗物口令；是则返回去掉斜杠、补好空格后的命令文本。 */
export function parseCommand(text) {
  const source = String(text ?? '').trim()
  if (!COMMAND_RE.test(source)) return ''
  let cmd = source.replace(/^\/+/, '')
  // 「丢弃15 17 23」这种编号前漏空格的写法，补成「丢弃 15 17 23」。
  if (/^丢弃\d/.test(cmd)) cmd = cmd.replace(/^(丢弃)(?=\d)/, '$1 ')
  return cmd
}

function digit(x) {
  return /^[0-9]{1,15}$/.test(x) && Number(x) > 0
}

function number(x) {
  if (!digit(x)) throw new Notice('请输入正整数编号。例：/升级 2')
  return String(Number(x))
}

function tier(p, cost) {
  if (p.points + cost < 6) return 2
  return p.stage === 2 ? 4 : 3
}

/**
 * 执行一条命令，直接修改玩家对象 p。
 * 返回 [kind, data]，kind 为 text / card / pages / forward。
 */
export function operate(p, parts, group, res, now, boosted = false) {
  const [rawOp, ...args] = parts
  const op = rawOp === '强化' ? '升级' : rawOp === '重塑' ? '羽毛' : rawOp
  const bag = p.bag
  const pending = p.pending

  if (op === '圣遗物') {
    if (args.length === 1 && args[0] === '套装') {
      const names = new Set()
      for (const choices of res.alias.values()) {
        for (const name of choices) if (!LOW_ONLY.has(name)) names.add(name)
      }
      const text = [...names]
        .sort()
        .map((s) =>
          CROWNS.has(s)
            ? `${s}(${res.files(s)[4] ? 1 : 0}/1)`
            : `${s}(${Object.keys(res.files(s)).length}/5)`,
        )
        .join('、')
      return ['text', '可刷套装（已配图数）\n' + text]
    }
    return ['forward', HELP]
  }

  if (op === '刷') {
    if (
      args.length < 1 ||
      args.length > 2 ||
      (args.length === 2 && !['四星', '4星', '五星', '5星'].includes(args[1]))
    ) {
      throw new Notice('例：/刷 魔女 或 /刷 魔女 四星。部位随机。')
    }
    if (Object.keys(bag).length >= 200) {
      throw new Notice('仓库已满（200/200），请先 /丢弃 编号')
    }
    const suit = res.resolve(args[0])
    if (LOW_ONLY.has(suit)) throw new Notice(`${suit}最高三星，暂不支持。`)
    let rarity = null
    if (args.length === 2) rarity = ['四星', '4星'].includes(args[1]) ? 4 : 5
    if (FOUR_ONLY.has(suit) && rarity === 5) {
      throw new Notice(`${suit}最高四星，请发 /刷 ${suit}`)
    }
    const a = draw(suit, rarity, { boosted })
    const key = String(p.next)
    bag[key] = a
    p.next += 1
    return ['card', [key, a, '']]
  }

  if (op === '仓库') {
    if (Object.keys(bag).length === 0) throw new Notice('仓库是空的，试试 /刷 魔女')
    const pages = Math.ceil(Object.keys(bag).length / 20)
    if (args.length && (args.length !== 1 || !digit(args[0]) || Number(args[0]) > pages)) {
      throw new Notice(`请输入页码 1～${pages}。例：/仓库 1`)
    }
    return ['pages', args.length ? [Number(args[0])] : Array.from({ length: pages }, (_, i) => i + 1)]
  }

  if (op === '羽毛') {
    if (args.length === 1 && args[0] === '总量') {
      return ['text', `还有 ${p.dust} 根羽毛，每天 +10。`]
    }
    if (args.length === 1 && args[0] === '保底') {
      const [a, b] = [1, 2].map((c) => TIER[tier(p, c)])
      const mode = a === b ? `下次${a}重塑` : `花羽${a}重塑，沙杯冠${b}重塑`
      return ['text', `进度 ${p.points}/6，${mode}。本轮已触发高阶 ${p.stage} 次。`]
    }
    if (args.length && ['采用', '保留'].includes(args[0])) {
      if (args.length !== 2) throw new Notice('请带上候选码。例：/羽毛 采用 12abcd')
      for (const [key, q] of Object.entries(pending)) {
        if (q.group === group && q.code === args[1]) {
          delete pending[key]
          if (args[0] === '采用') bag[key] = q.new
          return [
            'text',
            `${key} 号已${args[0] === '采用' ? '采用新结果' : '保留原结果'}，还剩 ${p.dust} 根羽毛。`,
          ]
        }
      }
      throw new Notice('未找到本群待选结果，可能已过期或已处理。')
    }
    if (!args.length) throw new Notice('例：/羽毛 2 14，或 /羽毛 总量、/羽毛 保底')
  }

  if (!['羽毛', '升级', '丢弃', '查看圣遗物'].includes(op)) {
    throw new Notice('请用 /圣遗物 查看帮助')
  }

  if (op === '丢弃') {
    if (!args.length) {
      throw new Notice('用法：/丢弃 编号 [编号 ...]，最多 20 个。例：/丢弃 3 7 12')
    }
    if (args.length > 20) throw new Notice('一次最多丢弃 20 个编号。')
    const keys = []
    for (const x of args) {
      const key = number(x)
      if (keys.includes(key)) throw new Notice(`编号 ${key} 重复了，请检查。`)
      keys.push(key)
    }
    const missing = keys.filter((k) => !(k in bag))
    if (missing.length) {
      throw new Notice('找不到你的 ' + missing.join('、') + ' 号，请用 /仓库 查看。')
    }
    const blocked = keys.filter((k) => k in pending)
    if (blocked.length) {
      throw new Notice('请先处理待选的重塑结果：' + blocked.join('、') + '。')
    }
    if (keys.length === 1) {
      const key = keys[0]
      const a = bag[key]
      delete bag[key]
      return ['text', `已丢弃 ${key} 号 · ${a.suit} ${SLOTS[a.slot]}。`]
    }
    const names = keys.map((k) => `${k} 号 · ${bag[k].suit} ${SLOTS[bag[k].slot]}`).join('、')
    for (const k of keys) delete bag[k]
    return ['text', `已丢弃 ${keys.length} 个：${names}。`]
  }

  if (!args.length || (op !== '羽毛' && args.length !== 1)) {
    throw new Notice(`用法：/${op} 2`)
  }
  const key = number(args[0])
  if (!(key in bag)) throw new Notice(`找不到你的 ${key} 号，请用 /仓库 查看。`)
  const a = bag[key]
  if (op === '查看圣遗物') return ['card', [key, a, '']]
  if (op === '升级') {
    if (a.hits.length && (a.rarity ?? 5) === 4) {
      throw new Notice('四星圣遗物已达到16级，不能重塑。')
    }
    if (a.hits.length) {
      throw new Notice(`已达到20级，重塑请用 /羽毛 ${key} 14，还剩 ${p.dust} 根。`)
    }
    bag[key] = enhance(a, [], 0, { boosted })
    return ['card', [key, bag[key], '']]
  }
  if ((a.rarity ?? 5) === 4) throw new Notice('羽毛只可重塑满级五星圣遗物，未扣除羽毛。')
  if (!a.hits.length) throw new Notice(`${key} 号还没满级，请先 /升级 ${key}`)
  if (key in pending) {
    const q = pending[key]
    if (q.group !== group) {
      const where = q.group === PRIVATE_GROUP ? '私聊' : '原群'
      throw new Notice(`请回${where}处理重塑结果，超时保留原值。`)
    }
  } else {
    if (args.length === 1) {
      throw new Notice(`未定规词条。例：/羽毛 ${key} 14，选第 1、4 条。`)
    }
    const valid = /^[1-4]{2}$/.test(args[1] || '') && args[1][0] !== args[1][1]
    if (args.length !== 2 || !valid) {
      throw new Notice('请从 1～4 选两个不同的行号，例如 24。')
    }
    const cost = COST[a.slot]
    if (p.dust < cost) throw new Notice(`本次需要 ${cost} 根，还剩 ${p.dust} 根。`)
    const minimum = tier(p, cost)
    const newItem = enhance(a, [Number(args[1][0]) - 1, Number(args[1][1]) - 1], minimum)
    p.dust -= cost
    p.points += cost
    if (minimum > 2) {
      p.points -= 6
      p.stage = (p.stage + 1) % 3
    }
    let code = randomBytes(3).toString('hex')
    while (Object.values(pending).some((old) => old.code === code)) {
      code = randomBytes(3).toString('hex')
    }
    pending[key] = {
      new: newItem,
      group,
      code,
      expires: now + 120,
      title: `${TIER[minimum]}重塑 · 定规 ${args[1]} · 已用 ${cost} 根`,
    }
  }
  const q = pending[key]
  const oldCv = toItem(key, a, res).cv()
  const newCv = toItem(key, q.new, res).cv()
  const msg =
    `\n${q.title}，余额 ${p.dust} 根\n双爆分 ${oldCv.toFixed(1)} → ${newCv.toFixed(1)}` +
    `\n候选码 ${q.code} · ${Math.trunc(q.expires - now)} 秒内引用回复「采用」或「保留」` +
    `\n也可发 /羽毛 采用 ${q.code}，超时保留，不返还羽毛。`
  return ['card', [key, q.new, msg]]
}

/** 北京时间的日序号；只用于每天补 10 根羽毛的比较。 */
function dayOf(now) {
  return Math.floor((now + 8 * 3600) / 86400) + 719163
}

export class Game {
  constructor({ store, bundleDir, dataDir, log = null }) {
    this.store = store
    this.bundleDir = bundleDir
    this.dataDir = dataDir
    this.log = log
    this.seen = new Map() // `${qq}:${group}:${messageId}` -> 时间（秒）
  }

  #pruneSeen(now) {
    for (const [key, at] of this.seen) {
      if (at < now - 86400) this.seen.delete(key)
    }
  }

  /** 执行一条口令。返回 {kind, ...}；Notice 等错误由调用方兜底。 */
  run(qq, group, nick, cmd, mid = '', now = Date.now() / 1000, boosted = false) {
    try {
      return this.#run(qq, group, nick, cmd, mid, now, boosted)
    } catch (error) {
      if (error instanceof Notice) return { kind: 'text', text: error.message }
      throw error
    }
  }

  #run(qq, group, nick, cmd, mid, now, boosted) {
    const res = new Assets(this.bundleDir, this.dataDir)
    const day = dayOf(now)
    const parts = String(cmd).trim().replace(/^\/+/, '').split(/\s+/).filter(Boolean)
    if (!parts.length) throw new Notice('请用 /圣遗物 查看帮助')

    const seenKey = mid ? `${qq}:${group}:${mid}` : ''
    if (seenKey) {
      this.#pruneSeen(now)
      if (this.seen.has(seenKey)) return { kind: 'skip' }
    }

    const stored = this.store.get(qq)
    const p = stored
      ? structuredClone(stored)
      : {
          next: 1,
          dust: 10,
          day,
          points: 0,
          stage: 0,
          bag: {},
          pending: {},
        }
    if (day > p.day) {
      p.dust += (day - p.day) * 10
      p.day = day
    }
    p.pending = Object.fromEntries(
      Object.entries(p.pending || {}).filter(([, q]) => q.expires > now),
    )

    const [kind, data] = operate(p, parts, group, res, now, boosted)
    this.store.set(qq, p)
    if (seenKey) this.seen.set(seenKey, now)

    const cleanNick = String(nick || qq).trim().split(/\s+/).filter(Boolean).join(' ').slice(0, 60)
    if (kind === 'card') {
      const [, a, note] = data
      const item = toItem(data[0], a, res)
      const place = group === PRIVATE_GROUP ? '私聊' : `群 ${group}`
      return { kind: 'card', item, note: note || '', nick: cleanNick, qq, place }
    }
    if (kind === 'pages') {
      const entries = Object.entries(p.bag)
        .map(([key, a]) => toItem(key, a, res))
        .sort((x, y) => y.cv() - x.cv() || x.num - y.num)
      return { kind: 'warehouse', entries, pages: data, total: entries.length, nick: cleanNick, qq }
    }
    if (kind === 'forward') return { kind: 'help', pages: data }
    return { kind: 'text', text: data }
  }
}
