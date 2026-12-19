// 读取各个可选模块公开导出的虚拟生活数据，归一成一份简单快照。
// 这里只用 api.use()，不直接读写别的模块的数据文件。
import { oneLine } from './text.mjs'

const GAME_NAMES = { '2048': '2048', snake: '贪吃蛇', minesweeper: '扫雷' }
const MAX_FOCUS = 60

export function cleanFocus(value) {
  return oneLine(value, MAX_FOCUS)
}

function finite(value) {
  if (value === '' || value == null) return null
  const n = Number(value)
  return Number.isFinite(n) ? n : null
}

function formatNumber(n) {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100)
}

function useModule(api, id) {
  try { return api.use(id) || null } catch { return null }
}

async function ask(fn) {
  try { return await fn() } catch { return null }
}

function addSource(life, name) {
  if (!life.sources.includes(name)) life.sources.push(name)
}

function addBalance(life, label, value, source) {
  const text = oneLine(value, 80)
  if (!text || life.balances.some((b) => b.label === label && b.value === text)) return
  life.balances.push({ label, value: text, source })
}

function addFeeling(life, label, value, source, max = 100) {
  const v = finite(value)
  if (v == null || life.feelings.some((f) => f.label === label)) return
  life.feelings.push({ label, value: `${formatNumber(v)}/${max}`, source })
}

function addFood(life, label, value) {
  const text = oneLine(value, 80)
  if (!text) return
  life.foods.push({ label, value: text })
}

function addCraving(life, value) {
  const text = oneLine(value, 60)
  if (!text || life.cravings.includes(text)) return
  life.cravings.push(text)
}

/**
 * 读取当前虚拟生活数据。
 * 每个来源都尽力而为：模块没装、接口报错、没有数据，都只跳过这一项。
 */
export async function collectLifeSnapshot(api, { focus = '' } = {}) {
  const life = {
    focus: cleanFocus(focus),
    character: '',
    location: '',
    weather: '',
    mood: '',
    doing: '',
    balances: [],
    feelings: [],
    foods: [],
    cravings: [],
    bag: [],
    bagSlots: null,
    game: null,
    roomItems: [],
    sources: [],
  }

  // 1) 小屋世界：余额、背包、所在位置、心情、天气、当前活动。
  const cabin = useModule(api, 'cabinworld')
  if (cabin && typeof cabin.status === 'function') {
    const snap = await ask(() => cabin.status(8000))
    const body = snap && snap.body
    if (body && typeof body === 'object' && body.connected !== false) {
      addSource(life, 'cabinworld')
      life.character = oneLine(body.name || body.actor, 40)

      const pos = body.position && typeof body.position === 'object' ? body.position : {}
      const place = oneLine(pos.place || pos.space, 60)
      const zoneName = oneLine(pos.zoneName, 40)
      life.location = [place, zoneName && zoneName !== place ? zoneName : ''].filter(Boolean).join(' · ')

      const weather = body.weather && typeof body.weather === 'object' ? body.weather : {}
      const weatherName = oneLine(weather.name, 20)
      const temp = finite(weather.temp)
      life.weather = [weatherName, temp == null ? '' : `${formatNumber(temp)}°C`].filter(Boolean).join(' ')

      life.mood = oneLine(body.mood && (body.mood.word || body.mood.key), 40)
      life.doing = oneLine(body.doing && (body.doing.label || body.doing.name || body.doing.id), 80)

      const wallet = finite(body.wallet)
      if (wallet != null) addBalance(life, '零花钱', `${formatNumber(wallet)} 元`, '小屋世界')
      life.bagSlots = finite(body.bagSlots)

      for (const item of Array.isArray(body.bag) ? body.bag : []) {
        if (!item) continue
        const name = oneLine(item.name || item.id, 40)
        const count = finite(item.count)
        if (!name) continue
        const row = count && count > 1 ? `${name}×${formatNumber(count)}` : name
        if (life.bag.length < 8 && !life.bag.includes(row)) life.bag.push(row)
      }

      const feeling = body.feeling && typeof body.feeling === 'object' ? body.feeling : {}
      addFeeling(life, '饱食', feeling.satiety, '小屋世界')
      addFeeling(life, '开心', feeling.joy, '小屋世界')
      addFeeling(life, '精力', feeling.energy, '小屋世界')
    }
  }

  // 2) 小鱼小屋（可选）：家里攒的鱼币和家具。
  const room = useModule(api, 'room')
  if (room && typeof room.state === 'function') {
    const st = await ask(() => room.state())
    if (st && typeof st === 'object' && st.ok !== false) {
      addSource(life, 'room')
      const coins = finite(st.coins)
      if (coins != null) addBalance(life, '余额', `${formatNumber(coins)} ${oneLine(st.coinName, 20) || '鱼币'}`, '小鱼小屋')
      if (!life.mood) life.mood = oneLine(st.mood && st.mood.label, 40)
      for (const item of Array.isArray(st.items) ? st.items : []) {
        const name = oneLine(item && (item.name || item.kind), 40)
        if (name && life.roomItems.length < 8 && !life.roomItems.includes(name)) life.roomItems.push(name)
      }
    }
  }

  // 3) 喂食（可选）：最近吃过的食物和嘴馋清单。
  const feed = useModule(api, 'feed')
  if (feed && typeof feed.state === 'function') {
    const st = await ask(() => feed.state())
    if (st && typeof st === 'object') {
      addSource(life, 'feed')
      addFeeling(life, '饥饿', st.hunger, '喂食')
      const log = (Array.isArray(st.log) ? st.log : [])
        .filter((row) => row && oneLine(row.food, 80))
        .sort((a, b) => (finite(b.at) || 0) - (finite(a.at) || 0))
      if (log[0]) addFood(life, '最近吃的', log[0].food)
      for (const craving of Array.isArray(st.cravings) ? st.cravings : []) {
        addCraving(life, craving && typeof craving === 'object' ? craving.food : craving)
      }
    }
  }

  // 4) 生理模块（可选）：今天吃过的饭、嘴馋和饥饿值。
  const realLife = useModule(api, 'real-life')
  if (realLife && typeof realLife.snapshot === 'function') {
    const snapshot = await ask(() => realLife.snapshot())
    if (snapshot && typeof snapshot === 'object') {
      addSource(life, 'real-life')
      addFeeling(life, '饥饿', snapshot.hunger, '生理模块')
      const meals = snapshot.mealsToday && typeof snapshot.mealsToday === 'object' ? snapshot.mealsToday : {}
      for (const [key, label] of [['breakfast', '今天早餐'], ['lunch', '今天午餐'], ['dinner', '今天晚餐']]) {
        if (meals[key]) addFood(life, label, meals[key])
      }
      for (const craving of Array.isArray(snapshot.cravings) ? snapshot.cravings : []) {
        addCraving(life, craving && typeof craving === 'object' ? craving.food : craving)
      }
    }
  }

  // 5) 小游戏（可选）：最近一局是什么游戏、得分和输赢。
  const minigame = useModule(api, 'minigame')
  if (minigame && typeof minigame.stats === 'function') {
    const st = await ask(() => minigame.stats())
    const last = st && st.last
    if (last && typeof last === 'object') {
      addSource(life, 'minigame')
      const id = oneLine(last.id || last.game, 40)
      life.game = {
        id,
        title: GAME_NAMES[id] || oneLine(last.title, 40) || id || '小游戏',
        score: finite(last.score),
        won: typeof last.won === 'boolean' ? last.won : null,
        maxTile: finite(last.maxTile),
        at: finite(last.at) || 0,
      }
    }
  }

  // 去重并控制长度，避免生图提示词越堆越长。
  const seenFoods = new Set()
  life.foods = life.foods.filter((f) => {
    if (!f.value || seenFoods.has(f.value)) return false
    seenFoods.add(f.value)
    return true
  }).slice(0, 4)
  life.cravings = life.cravings.slice(0, 4)
  life.balances = life.balances.slice(0, 3)
  life.feelings = life.feelings.slice(0, 6)
  life.sources = life.sources.slice(0, 8)

  life.hasData = Boolean(
    life.location || life.mood || life.weather || life.doing
    || life.balances.length || life.feelings.length || life.foods.length
    || life.cravings.length || life.bag.length || life.roomItems.length || life.game
  )
  return life
}

export function describeGame(game) {
  if (!game) return ''
  const bits = [game.title || '小游戏']
  if (game.score != null) bits.push(`${formatNumber(game.score)} 分`)
  if (game.won === true) bits.push('赢了')
  else if (game.won === false) bits.push('没赢')
  if (game.maxTile != null) bits.push(`最大块 ${formatNumber(game.maxTile)}`)
  return bits.join('，')
}
