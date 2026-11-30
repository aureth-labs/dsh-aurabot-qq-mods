/**
 * world-link / lib/engine.mjs
 * -------------------------------------------------------------------------
 * 运行时接线层：把「感知」喂给决策层（data/needs/actions/wishes/economy），
 * 再把选出来的愿望翻译成服务端认的 action + params。
 *
 * 为什么单独一层：day-sim 只关心「她做了什么」，而运行时还必须知道「这件事
 * 用哪个动作名、带哪些参数发给服务端」。参数构造集中在这里，加第 26 个动作
 * 时只需要在 PARAMS 里补一行。
 *
 * 能力边界：这一层不做裁决，参数对不对最终仍由服务端说了算；它只保证
 * 「能构造出参数的动作才选」，构造不出来的动作直接跳过，不会发空包。
 */

import { deriveState } from './actions.mjs'
import { goalOf, chooseWish, makeAdviceCard, cardAlive } from './wishes.mjs'
import { upkeep } from './economy.mjs'
import { SHOP_ITEMS, SELL_PRICES, WILD_ZONES, zoneById } from './data.mjs'

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d)

/**
 * 「离这个地标够不够近」：买卖要在柜台 3 米内才成，否则服务端回 TOO_FAR。
 * 感知里没有这个地标（或没有 dist）时返回 true——不预判，交给服务端裁决。
 */
function nearPlace(p, id, max = 3) {
  const list = p && Array.isArray(p.places) ? p.places : []
  const t = list.find((q) => q && q.id === id)
  if (!t) return true
  const d = Number(t.dist)
  return Number.isFinite(d) ? d <= max : true
}

/**
 * 参数构造表：动作名 → (state, perception) => params | null
 * 返回 null 表示「这轮没法安全构造」，调用方会跳过它换下一个愿望。
 */
const PARAMS = {
  idle: () => ({ }),

  // 服务端 move_to 只认数字坐标 x、z（place/object_id 都会被拒），所以这里必须把
  // 「想去哪儿」换算成地图上的点：先查感知里的地标/野外区，再退回内置地图，最后才用
  // 最近的东西身上。算不出坐标就返回 null，让她换下一个愿望，绝不发半截包。
  move_to: (s, p = {}) => {
    const goal = s.goal || {};
    const places = Array.isArray(p.places) ? p.places : [];
    const zones = Array.isArray(p.zones) ? p.zones : [];
    const byId = (list, id) => (id ? list.find((q) => q && q.id === id) : null);
    const fin = (v) => (Number.isFinite(Number(v)) ? Number(v) : null);

    let t = null;
    if (goal.zone) t = byId(places, goal.zone) || byId(zones, goal.zone);
    if (!t && goal.id === 'coin') t = byId(places, 'shop');
    if (!t && goal.id) t = byId(places, goal.id) || byId(zones, goal.id);
    if (!t) {
      const z = zoneById(goal.zone);
      if (z) t = { x: z.cx, z: z.cz };
    }
    if (!t && s.nearestObject) t = s.nearestObject;
    if (!t && fin(goal.x) !== null && fin(goal.z) !== null) t = { x: goal.x, z: goal.z };
    if (!t) return null;
    const x = fin(t.x);
    const z = fin(t.z);
    if (x === null || z === null) return null;
    return { x, z };
  },

  mine: (s) => {
    const o = s.nearestObject
    if (!o || num(o.dist, 99) > 3) return null
    return { object_id: o.id }
  },

  pickup: () => ({ }),

  eat: (s) => ({ item: (s.bestFood && s.bestFood.item) || 'auto' }),

  drink: () => ({ }),
  fish: () => ({ }),
  sleep: () => ({ }),
  sit: () => ({ }),
  harvest: () => ({ }),

  buy: (s, p = {}) => {
    if (!nearPlace(p, 'shop')) return null           // 柜台 3 米内才买得成，先走过去
    // 先买鱼竿，再买最便宜的那口吃的
    if (!s.rod) return num(s.coins) >= num(SHOP_ITEMS.rod) ? { item: 'rod', count: 1 } : null
    if (s.bestFood) return null                      // 口袋里还有吃的，先别花
    const cheapest = Object.keys(SHOP_ITEMS)
      .filter((id) => id !== 'bait')
      .sort((a, b) => num(SHOP_ITEMS[a]) - num(SHOP_ITEMS[b]))[0]
    if (!cheapest) return null
    if (num(s.coins) < num(SHOP_ITEMS[cheapest])) return null
    return { item: cheapest, count: 1 }
  },

  sell: (s, p = {}) => {
    if (!nearPlace(p, 'shop')) return null           // 站远了自己先走，别白发一单被拒
    const keep = s.goal && s.goal.item
    const list = (s.sellable || []).filter((x) => !keep || x.item !== keep || num(s.fullness) <= 45)
    const top = list.sort((a, b) => b.price - a.price)[0]
    if (!top) return null
    return { item: top.item, count: 1 }
  },

  // 房子有上限（服务端 4 间/人），满了再发 build 只会被 HOUSE_LIMIT 拒回来，白费一轮
  build: (s) => {
    const recipe = (s.goal && s.goal.recipe) || 'house'
    if (recipe === 'house' && num(s.houseCount, 0) >= num(s.houseLimit, 4)) return null
    return { recipe, x: Math.round(num(s.x)) + 2, z: Math.round(num(s.z)) + 2 }
  },

  craft: () => ({ recipe: 'plank', count: 1 }),

  plant: (s) => {
    const seed = (s.goal && s.goal.seed) || 'seed_wheat'
    return { seed }
  },

  cook: (s) => {
    const inv = s.inv || {}
    if (num(inv.fish_common) > 0) return { item: 'fish_common' }
    if (num(inv.fish_rare) > 0) return { item: 'fish_rare' }
    return null
  },

  door: (s) => ({ open: !(s.myHouses || []).some((h) => h && h.open) }),

  invite: (s) => {
    const other = s.nearestOther
    if (!other || !other.name) return null
    return { name: other.name }
  },
}

/** 这个动作这轮能不能构造出参数（不能构造的愿望会被跳过） */
export function paramsFor(id, state, perception) {
  const fn = PARAMS[id]
  if (!fn) return null
  try {
    const p = fn(state, perception)
    return p ? { ...p, __action: id } : null
  } catch { return null }
}

/**
 * 本地决策：不再让模型自由发挥，而是「目标 → 愿望打分 → 选一个 → 构造参数」。
 * 返回 { ok, action, wish, reason } 或 { ok:false, code, ... }。
 */
export function decideLocal(perception, extra = {}) {
  const state = deriveState(perception, extra)
  const goal = state.goal || goalOf(state)
  state.goal = goal

  const now = num(extra.now, Date.now())
  const advice = Array.isArray(extra.advice) ? extra.advice.filter((c) => cardAlive(c, now)) : []

  const choice = chooseWish(state, {
    now,
    advice,
    goal,
    adviceToday: num(extra.adviceToday, advice.length),
  })

  if (!choice || !choice.wish) return { ok: false, code: 'NO_WISH', goal, state }
  if (choice.refused && choice.refused.length) {
    return { ok: false, code: 'ADVICE_REFUSED', refused: choice.refused, wish: choice.wish, goal, state }
  }

  // 当前愿望构造不出参数时，按分数顺序往下试，换一个这轮真能做的
  for (const w of (choice.top || []).slice(0, 8)) {
    const params = paramsFor(w.action, state, perception)
    if (params) {
      const { __action, ...rest } = params
      return { ok: true, action: { id: w.action, params: rest }, wish: w, reason: w.reason || '', goal, state }
    }
  }
  return { ok: false, code: 'NO_PARAMS', wish: choice.wish, goal, state }
}

/** 建议（主人说的）→ 心愿卡；运行时只往里塞卡片，不直接进提示词 */
export function adviceCardFor(text, opts = {}) {
  return makeAdviceCard(text, { weight: 2, ttlMin: 90, from: '主人', ...opts })
}

/* ------------------------------------------------------------ 账本 */

/**
 * 一次动作的现金流：买卖才有变化，其余返回 null。
 * 服务端的价目表是准的，这里只是照着同一个表记账，不参与扣款。
 */
export function cashOf(actionId, params = {}, perception = {}) {
  const n = Math.max(1, num(params.count, 1))
  if (actionId === 'buy' && SHOP_ITEMS[params.item]) {
    return { kind: 'sink', coins: num(SHOP_ITEMS[params.item]) * n, item: params.item, count: n }
  }
  if (actionId === 'sell' && SELL_PRICES[params.item]) {
    return { kind: 'faucet', coins: num(SELL_PRICES[params.item]) * n, item: params.item, count: n }
  }
  return null
}

/** 她名下资产的每日维护费（只是算出来记账，真正扣钱要等服务端接口） */
export function upkeepOf(perception = {}) {
  const owned = {
    house: num(perception.houseCount, 0),
    planter: num(perception.planterCount, 0),
    lamp_post: num(perception.buildingCount, 0),
  }
  const calc = upkeep(owned, null)
  return { owned, raw: num(calc && calc.fee, 0), capped: !!(calc && calc.capped), detail: (calc && calc.detail) || {} }
}
