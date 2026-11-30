/**
 * world-link / lib/actions.mjs
 * -------------------------------------------------------------------------
 * 动作注册表 + 世界状态归一化。
 *
 * 以前 25 个动作散在提示词和解析里，加第 26 个就要改好几处。这里把每个动作的
 * 「什么时候值得做 / 有多想做 / 硬前置 / 花多久 / 做成之后怎么叙述」集中成一张表，
 * 上层（愿望选择器、面板、day-sim）只认这张表。
 *
 * 注意：这张表管「想不想做」，不管「服务端准不准」。真正的裁决仍在服务端，
 * check() 里的失败码只是照着服务端的那套码先自己判一遍，避免白跑一趟。
 *
 * 表里每个动作：
 *   id        动作名（必须和 link.mjs 的 ACTION_LIST 一致）
 *   label     中文名
 *   kind      travel | food | work | trade | social | home | rest | talk
 *   need      对应哪类需求（hunger / coin / material / comfort / social / home / none）
 *   time      大概花多少游戏分钟（= 现实秒），也可写成函数
 *   when(s)   现在做有没有意义
 *   score(s)  想法强度 0–100（不是收益，是「她此刻有多想」）
 *   check(s)  硬前置，返回失败码或 null
 *   reason(s) 一句话说明为什么要做（面板「她最想要什么」直接用）
 *   log(s,r)  做成之后的一句叙述
 *   cooldownMin 两次之间至少隔多少游戏分钟（防刷）
 */

import { ACTION_LIST } from './link.mjs';
import {
  HUNGER, FOOD_VALUE, FOOD_IDS, SHOP_ITEMS, SELL_PRICES, BUILD_RECIPES, CRAFT_RECIPES,
  PLANT_SEEDS, LAKE, LIMITS, SHOP_POS, dist, shoreGap, zoneById,
} from './data.mjs';
import { bestFood, dayPhase, hungerLevel, isHungry } from './needs.mjs';

const clamp100 = (v) => Math.max(0, Math.min(100, Math.round(v)));
const arr = (v) => (Array.isArray(v) ? v.filter(Boolean) : []);
const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);
const byDist = (a, b) => num(a && a.dist, 1e9) - num(b && b.dist, 1e9);

/** 背包里能卖的东西总价值 */
function sellableValue(inv = {}) {
  let sum = 0;
  for (const [id, n] of Object.entries(inv || {})) {
    if (Number(n) > 0 && SELL_PRICES[id]) sum += SELL_PRICES[id] * Number(n);
  }
  return sum;
}

/** 能拿去卖的货：目标要用的东西先留着，除非已经饿到 45% 以下 */
function sellableFor(s) {
  const keep = s.goal && s.goal.item;
  if (!keep || num(s.fullness, 100) <= 45) return s.sellable || [];
  return (s.sellable || []).filter((x) => x.item !== keep);
}

/** 杂货铺里最便宜的那口吃的（她至少要买得起这个，才算「能买东西」） */
function cheapestFood() {
  const prices = FOOD_IDS.map((id) => Number(SHOP_ITEMS[id] || 0)).filter((p) => p > 0);
  return prices.length ? Math.min(...prices) : Infinity;
}

/** 背包里能卖的东西（按单价从高到低） */
function sellableItems(inv = {}) {
  return Object.entries(inv || {})
    .filter(([id, n]) => Number(n) > 0 && SELL_PRICES[id])
    .map(([item, count]) => ({ item, count: Number(count), price: SELL_PRICES[item] }))
    .sort((a, b) => b.price - a.price);
}

/**
 * 把服务端的一次感知压成决策用的状态。所有字段都有兜底，
 * 传空对象也不会炸（离线测试就靠这个）。
 */
export function deriveState(perception = {}, extra = {}) {
  const p = perception || {};
  const self = p.self || {};
  const env = p.env || {};
  const inv = { ...(p.inv || {}) };
  const minute = num(env.minute, 0);
  const phase = dayPhase(minute);
  const x = num(self.x, 0);
  const z = num(self.z, 0);

  const shop = p.shop || {};
  const shopDist = Number.isFinite(Number(shop.dist)) ? Number(shop.dist) : dist(x, z, SHOP_POS.x, SHOP_POS.z);
  const objects = arr(p.objects);
  const drops = arr(p.drops);
  const planters = arr(p.planters);
  const houses = arr(p.houses);
  const entities = arr(p.entities);
  const social = arr(extra.social);

  const nearestObject = objects.slice().sort(byDist)[0] || null;
  const nearestDrop = drops.slice().sort(byDist)[0] || null;
  const nearestPlanter = planters.slice().sort(byDist)[0] || null;
  const nearestOther = entities.filter((e) => Number(e.dist) <= LIMITS.interact + 1).sort(byDist)[0] || null;
  const fire = p.fireNear || null;
  const shore = shoreGap(x, z);

  const fullness = Number.isFinite(Number(self.fullness)) ? Number(self.fullness) : HUNGER.max;
  const food = {};
  for (const id of FOOD_IDS) if (Number(inv[id] || 0) > 0) food[id] = Number(inv[id]);
  const best = bestFood(inv);

  const freeSlotPlanter = planters.find((q) => arr(q.slots).some((s) => !s)) || null;
  const ripePlanter = planters.find((q) => arr(q.slots).some((s) => s && s.ripe)) || null;

  const planterOwned = Number(p.planterCount || 0) || planters.filter((q) => q.mine !== false).length;

  return {
    /* 时间 */
    minute, day: num(env.day, 1), hour: phase.hour, phase: phase.id, phaseLabel: phase.label,
    weather: String(env.weather || ''),

    /* 身体 */
    x, z, fullness, food, bestFood: best, hungry: isHungry(fullness), hungerLevel: hungerLevel(fullness),
    insideHouse: p.insideHouse || '', linkedWith: self.linkedWith || '', pose: self.pose || 'idle',
    terrain: self.terrain || '',

    /* 口袋 */
    coins: num(shop.wallet, num(extra.coins, 0)),
    inv, sellable: sellableItems(inv), sellableValue: sellableValue(inv),
    rod: !!(p.tools && p.tools.rod),

    /* 位置关系 */
    shop: { x: num(shop.x, SHOP_POS.x), z: num(shop.z, SHOP_POS.z), dist: shopDist, name: shop.name || SHOP_POS.name },
    atShop: shopDist <= LIMITS.interact,
    shoreGap: shore, nearWater: shore <= LAKE.band,
    fire: fire ? { id: fire.id, type: fire.type, x: num(fire.x, x), z: num(fire.z, z), dist: num(fire.dist, 99) } : null,
    nearFire: !!(fire && num(fire.dist, 99) <= LIMITS.interact + 1),

    /* 视野 */
    objects, drops, planters, houses, entities, social,
    nearestObject: nearestObject
      ? { id: nearestObject.id, type: nearestObject.type || '', item: nearestObject.item || '', dist: num(nearestObject.dist, 99), x: num(nearestObject.x, x), z: num(nearestObject.z, z) }
      : null,
    nearestDrop: nearestDrop ? { item: nearestDrop.item || '', dist: num(nearestDrop.dist, 99), x: num(nearestDrop.x, x), z: num(nearestDrop.z, z) } : null,
    nearestPlanter: nearestPlanter ? { id: nearestPlanter.id, dist: num(nearestPlanter.dist, 99), x: num(nearestPlanter.x, x), z: num(nearestPlanter.z, z) } : null,
    freeSlotPlanter, ripePlanter,
    nearestOther: nearestOther ? { id: nearestOther.id, name: nearestOther.name || '', dist: num(nearestOther.dist, 99) } : null,
    talkedTo: p.talkedTo || null,
    chatRecent: arr(p.chat).slice(-3),

    /* 家 */
    houseCount: num(p.houseCount, 0),
    houseLimit: num(p.houseLimit, LIMITS.houseLimit),
    myHouses: houses.filter((h) => h && h.mine),
    planterCount: planterOwned,
    buildings: num(p.buildingCount, 0),

    /* 外部注入（day-sim / 面板可以用） */
    lastDo: extra.lastDo || {},
  };
}

/* ---------------------------------------------------------------- 注册表 */

const A = (o) => ({
  kind: 'work', need: 'none', time: 1, cooldownMin: 0, fail: {},
  when: () => false, score: () => 0, check: () => null,
  reason: () => '', log: () => '',
  ...o,
});

export const ACTIONS = {
  move_to: A({
    id: 'move_to', label: '走过去', kind: 'travel', need: 'none',
    time: (s) => Math.max(1, Math.round(num(s.moveMinutes, 2))),
    when: () => true,
    score: (s) => {
      // 目标在别的区（比如「攒木头」在森林），就先走过去，别在原地瞎转
      const g = s.goal || {};
      const zone = g.zone ? zoneById(g.zone) : null;
      if (zone) {
        const d = dist(s.x, s.z, zone.cx, zone.cz);
        if (d > 12) return 34;
      }
      return zone ? 10 : 6;          // 没有目的地就别乱走，让「坐一会儿」有机会赢
    },
    reason: (s) => {
      const g = s.goal || {};
      const zone = g.zone ? zoneById(g.zone) : null;
      return zone ? `要去${zone.name}（${g.label}）` : '换个地方看看';
    },
    log: (s) => `走向${s.dest || '新的地方'}`,
  }),

  idle: A({
    id: 'idle', label: '待一会儿', kind: 'rest', need: 'none', time: 2, cooldownMin: 5,
    when: (s) => s.fullness > 40,
    score: () => 3,
    reason: () => '没什么特别想做的',
    log: () => '站着看了一会儿',
  }),

  say: A({
    id: 'say', label: '说一句', kind: 'talk', need: 'social',
    when: (s) => !!(s.talkedTo || s.chatRecent.length || s.nearestOther),
    score: (s) => (s.talkedTo ? 26 : s.chatRecent.length ? 16 : 12),
    cooldownMin: 10,
    reason: (s) => (s.talkedTo ? `${s.talkedTo.from || '别人'}刚跟她说话` : '想跟人道一句'),
    log: (s, r) => `说了一句「${r.say || '...'}」`,
  }),

  request_handhold: A({
    id: 'request_handhold', label: '牵手', kind: 'social', need: 'social',
    when: (s) => !!s.nearestOther && !s.linkedWith,
    score: (s) => (s.nearestOther ? 22 : 0),
    cooldownMin: 30,
    check: (s) => (!s.nearestOther ? 'TOO_FAR' : s.linkedWith ? 'ALREADY_LINKED' : null),
    fail: { TOO_FAR: '得先走到 3 米内', ALREADY_LINKED: '已经牵着别人了' },
    reason: (s) => (s.nearestOther ? `${s.nearestOther.name}就在旁边` : ''),
    log: (s, r) => `向 ${r.target || '旁边的鱼'} 伸手`,
  }),

  request_dance: A({
    id: 'request_dance', label: '跳舞', kind: 'social', need: 'social',
    when: (s) => !!s.nearestOther,
    score: () => 18,
    cooldownMin: 60,
    check: (s) => (!s.nearestOther ? 'TOO_FAR' : null),
    fail: { TOO_FAR: '得先走到 3 米内' },
    reason: (s) => (s.nearestOther ? `想和 ${s.nearestOther.name} 跳一支` : ''),
    log: (s, r) => `邀请 ${r.target || '旁边的鱼'} 跳舞`,
  }),

  accept_social: A({
    id: 'accept_social', label: '答应请求', kind: 'social', need: 'social',
    when: (s) => s.social.length > 0,
    score: (s) => (s.social[0] && /dance/.test(String(s.social[0].kind)) ? 74 : 88),
    check: (s) => (s.social.length ? null : 'REQUEST_TIMEOUT'),
    fail: { REQUEST_TIMEOUT: '这个请求已经过期了' },
    reason: (s) => (s.social[0] ? `${s.social[0].from_name || '有人'} 在等她回应` : ''),
    log: (s, r) => `答应了 ${r.from || '对方'} 的请求`,
  }),

  reject_social: A({
    id: 'reject_social', label: '拒绝请求', kind: 'social', need: 'social',
    when: (s) => s.social.length > 0,
    score: () => 30,                               // 心情差 / 正忙时才该赢；默认低于 accept
    fail: { REQUEST_TIMEOUT: '这个请求已经过期了' },
    reason: () => '现在不太想',
    log: (s, r) => `婉拒了 ${r.from || '对方'}`,
  }),

  release_social: A({
    id: 'release_social', label: '松手', kind: 'social', need: 'social',
    when: (s) => !!s.linkedWith,
    score: () => 10,
    check: (s) => (s.linkedWith ? null : 'NOT_LINKED'),
    fail: { NOT_LINKED: '现在没牵着谁' },
    reason: () => '牵着有一会儿了',
    log: () => '松开了手',
  }),

  mine: A({
    id: 'mine', label: '采东西', kind: 'work', need: 'material', time: 3,
    when: (s) => !!s.nearestObject,
    score: (s) => {
      const want = s.goal && s.goal.item;
      let sc = 18;
      if (want) sc += (s.nearestObject && s.nearestObject.item === want) ? 26 : -10;
      else if (num(s.inv.wood, 0) < BUILD_RECIPES.house.wood) sc += 10;
      return clamp100(sc);
    },
    // 距离不算「做不成」：执行器会先补一段 move_to 把她带到 3 米内
    check: (s) => (s.nearestObject ? null : 'NO_SUCH_TARGET'),
    fail: { NO_SUCH_TARGET: '附近没有能采的东西', TOO_FAR: '还得走近一点（3 米内）' },
    reason: (s) => (s.nearestObject ? `旁边有${s.nearestObject.type || '东西'}（${s.nearestObject.item || '材料'}）` : ''),
    log: (s, r) => `敲了${r.item || '一下'}`,
  }),

  pickup: A({
    id: 'pickup', label: '捡起来', kind: 'work', need: 'material', time: 1,
    when: (s) => !!s.nearestDrop,
    score: () => 45,                               // 地上有东西先捡，几乎总是划算
    check: (s) => (s.nearestDrop ? null : 'NO_SUCH_TARGET'),
    fail: { NO_SUCH_TARGET: '地上没东西', TOO_FAR: '得走近到 3 米内' },
    reason: (s) => (s.nearestDrop ? `地上掉了${s.nearestDrop.item}` : ''),
    log: (s, r) => `捡起了${r.item || '一件东西'}`,
  }),

  place: A({
    id: 'place', label: '放下东西', kind: 'home', need: 'home',
    when: (s) => !!s.insideHouse && !!s.bestFood,
    score: () => 4,
    cooldownMin: 30,
    reason: () => '想把东西摆出来',
    log: (s, r) => `放下了 ${r.item || '一件东西'}`,
  }),

  craft: A({
    id: 'craft', label: '加工材料', kind: 'work', need: 'material', time: 3,
    when: (s) => num(s.inv.wood, 0) >= 2 || num(s.inv.stone, 0) >= 2 || num(s.inv.fiber, 0) >= 3,
    score: (s) => 12 + (num(s.inv.plank, 0) < 4 ? 10 : 0),
    check: (s) => {
      const ok = Object.entries(CRAFT_RECIPES).some(([, need]) => Object.entries(need).every(([id, n]) => num(s.inv[id], 0) >= n));
      return ok ? null : 'NOT_ENOUGH_MATERIAL';
    },
    fail: { NOT_ENOUGH_MATERIAL: '原料不够（plank 要 wood×2、brick 要 stone×2+clay、rope 要 fiber×3）' },
    reason: () => '手上原料够搓一块',
    log: (s, r) => `搓出了 ${r.item || '加工件'}`,
  }),

  build: A({
    id: 'build', label: '盖东西', kind: 'home', need: 'home', time: 5,
    when: (s) => Object.entries(BUILD_RECIPES).some(([, need]) => Object.entries(need).every(([id, n]) => num(s.inv[id], 0) >= n)),
    score: (s) => {
      const canHouse = Object.entries(BUILD_RECIPES.house).every(([id, n]) => num(s.inv[id], 0) >= n);
      if (canHouse && s.houseCount < s.houseLimit) return s.goal && s.goal.id === 'house' ? 72 : 60;
      const canPlanter = Object.entries(BUILD_RECIPES.planter).every(([id, n]) => num(s.inv[id], 0) >= n);
      if (canPlanter && !s.planterCount) return 46;
      return 26;
    },
    check: (s) => {
      const canHouse = Object.entries(BUILD_RECIPES.house).every(([id, n]) => num(s.inv[id], 0) >= n);
      if (canHouse && s.houseCount >= s.houseLimit) return 'HOUSE_LIMIT';
      return null;
    },
    fail: { HOUSE_LIMIT: '房子到上限了，想搬家先拆旧的（材料全退）', NOT_ENOUGH_MATERIAL: '材料不够' },
    reason: (s) => {
      const canHouse = Object.entries(BUILD_RECIPES.house).every(([id, n]) => num(s.inv[id], 0) >= n);
      return canHouse && s.houseCount < s.houseLimit ? `木头够盖一间小屋了（${num(s.inv.wood, 0)} 根）` : '想给这块地添点东西';
    },
    log: (s, r) => `盖好了 ${r.recipe || '一间东西'}`,
  }),

  buy: A({
    id: 'buy', label: '买东西', kind: 'trade', need: 'hunger', time: 2,
    when: (s) => s.coins >= cheapestFood() && (!s.bestFood || s.coins >= 12),
    score: (s) => {
      if (!s.bestFood) return clamp100((100 - s.fullness) * 0.9 + 22);
      return clamp100((100 - s.fullness) * 0.35 + (s.rod ? 0 : 12));
    },
    // 不在柜台不算「做不成」：走位由执行器补 move_to，这里只看钱够不够买最便宜的那样
    check: (s) => (s.coins < cheapestFood() ? 'NOT_ENOUGH_COIN' : null),
    fail: { TOO_FAR: '得走到柜台 3 米内', NOT_ENOUGH_COIN: '金币不够，先去弄点钱' },
    reason: (s) => (!s.bestFood ? '背包里没吃的了' : s.rod ? '想吃点现成的' : '还缺根鱼竿'),
    log: (s, r) => `在杂货铺买了 ${r.item || '点东西'}（−${r.coins || 0}）`,
  }),

  eat: A({
    id: 'eat', label: '吃东西', kind: 'food', need: 'hunger', time: 2,
    when: (s) => !!(s.bestFood && s.fullness < 72),
    score: (s) => clamp100((100 - s.fullness) * 1.35 + (s.fullness < HUNGER.hungryAt ? 22 : 0)),
    check: (s) => {
      if (s.fullness >= HUNGER.max - 1) return 'ALREADY_FULL';
      return s.bestFood ? null : 'NO_FOOD';
    },
    fail: { ALREADY_FULL: '已经很饱了，等饿一点', NO_FOOD: '背包里没吃的' },
    reason: (s) => `饿到 ${Math.round(s.fullness)}%，背包里有${s.bestFood ? s.bestFood.item : '?'}`,
    log: (s, r) => `吃了${r.label || '点东西'}（饱食 ${Math.round(r.fullness || s.fullness)}%）`,
  }),

  sell: A({
    id: 'sell', label: '卖东西', kind: 'trade', need: 'coin', time: 2,
    // 目标要用的东西（比如攒木头盖屋时的 wood）先留着，除非真的饿了
    when: (s) => sellableFor(s).length > 0,
    score: (s) => clamp100(10 + (s.coins < 20 ? 22 : 0) + (s.goal && s.goal.id === 'coin' ? 12 : 0) + Math.min(20, s.sellableValue)),
    check: (s) => (sellableFor(s).length ? null : 'NOT_SELLABLE'),
    fail: { TOO_FAR: '得走到柜台 3 米内', NOT_SELLABLE: '杂货铺不收这个' },
    reason: (s) => {
      const list = sellableFor(s);
      return list[0] ? `背包里 ${list[0].item}×${list[0].count} 能换钱` : '';
    },
    log: (s, r) => `卖掉了 ${r.item || '一批货'}（+${r.coins || 0}）`,
  }),

  plant: A({
    id: 'plant', label: '种下种子', kind: 'work', need: 'food', time: 2,
    when: (s) => !!(s.freeSlotPlanter && Object.keys(PLANT_SEEDS).some((k) => num(s.inv[k], 0) > 0)),
    score: () => 24,
    check: (s) => (s.freeSlotPlanter ? null : 'NO_FREE_SLOT'),
    fail: { NO_FREE_SLOT: '花圃三个坑都种满了，先收一收', TOO_FAR: '得走近到花圃边上' },
    reason: () => '手里有种子，花圃还空着',
    log: (s, r) => `种下 ${r.seed || '一把种子'}`,
  }),

  harvest: A({
    id: 'harvest', label: '收作物', kind: 'work', need: 'food', time: 2,
    when: (s) => !!s.ripePlanter,
    score: () => 30,
    check: (s) => (s.ripePlanter ? null : 'NOTHING_RIPE'),
    fail: { NOTHING_RIPE: '还没熟，再等等', TOO_FAR: '得走近到花圃边上' },
    reason: () => '花圃里那棵熟了',
    log: (s, r) => `收了 ${r.crop || '一茬作物'}`,
  }),

  cook: A({
    id: 'cook', label: '做顿饭', kind: 'food', need: 'hunger', time: 4,
    when: (s) => !!(s.fire && (num(s.inv.fish_common, 0) > 0 || num(s.inv.fish_rare, 0) > 0)),
    score: (s) => 26 + (s.fullness < 45 ? 8 : 0),
    check: (s) => {
      if (!s.fire) return 'NOT_NEAR_FIRE';
      const raw = num(s.inv.fish_common, 0) + num(s.inv.fish_rare, 0);
      return raw > 0 ? null : 'NOT_COOKABLE';
    },
    fail: { NOT_NEAR_FIRE: '得先有个篝火或灶台，站旁边才做得成', NOT_COOKABLE: '只能烤生鱼' },
    reason: () => '手里有生鱼，火就在旁边',
    log: (s, r) => `烤了 ${r.count || 1} 条鱼`,
  }),

  drink: A({
    id: 'drink', label: '喝口水', kind: 'food', need: 'hunger', time: 1,
    when: (s) => s.nearWater && s.fullness < 50,
    score: (s) => clamp100(14 + (50 - s.fullness) * 0.6),
    check: () => null,
    fail: { NOT_AT_WATER: '得走到湖边水边' },
    reason: () => '就在水边，渴了',
    log: () => '喝了口水（饱食 +6）',
  }),

  door: A({
    id: 'door', label: '开关门', kind: 'home', need: 'home', time: 1,
    when: (s) => s.myHouses.some((h) => num(h.dist, 99) <= 10),
    score: () => 3,                                 // 低价值动作：别让它占满一天
    cooldownMin: 120,
    reason: () => '想让人能进来或锁上门',
    log: (s, r) => (r.open ? '把门开着，谁都能进' : '把门锁上了'),
  }),

  invite: A({
    id: 'invite', label: '请人回家', kind: 'social', need: 'social', time: 2,
    when: (s) => s.myHouses.some((h) => num(h.dist, 99) <= 10) && !!s.nearestOther,
    score: () => 18,
    cooldownMin: 120,
    reason: (s) => (s.nearestOther ? `想请 ${s.nearestOther.name} 来坐坐` : ''),
    log: (s, r) => `请 ${r.name || '朋友'} 进家了`,
  }),

  sit: A({
    id: 'sit', label: '坐一会儿', kind: 'rest', need: 'comfort', time: 5,
    when: (s) => !!s.insideHouse || ['evening', 'late'].includes(s.phase),
    score: (s) => (s.insideHouse ? 9 : 5),
    cooldownMin: 30,
    reason: (s) => (s.insideHouse ? '屋里待着舒服' : '走累了'),
    log: () => '坐下歇了会儿',
  }),

  sleep: A({
    id: 'sleep', label: '睡一觉', kind: 'rest', need: 'comfort', time: 480,
    // 有房子就能想着「回家睡」，走位由执行器补一步；没房才会露宿
    when: (s) => (!!s.insideHouse || s.myHouses.some((h) => num(h.dist, 99) <= 60))
      && (['late', 'night'].includes(s.phase) || s.fullness < 25),
    score: (s) => (['late', 'night'].includes(s.phase) ? 72 : 40),
    check: (s) => (s.myHouses.length || s.insideHouse ? null : 'NOT_INSIDE_HOUSE'),
    fail: { NOT_INSIDE_HOUSE: '得先走进屋里再睡' },
    reason: (s) => (['late', 'night'].includes(s.phase) ? '天黑了，该睡了' : '太累了'),
    log: () => '睡下了，一觉到第二天早上 7 点',
  }),

  fish: A({
    id: 'fish', label: '钓鱼', kind: 'work', need: 'coin', time: 4,
    when: (s) => s.rod && s.nearWater,
    score: (s) => clamp100(24 + (s.coins < 15 ? 8 : 0)),
    check: (s) => (s.rod ? null : 'NO_ROD'),
    fail: { NO_ROD: '还没有鱼竿，杂货铺 12 金币一根', NOT_AT_SHORE: '得站到岸边 8 米内' },
    reason: (s) => (s.rod ? '岸边就在眼前' : '还没有鱼竿'),
    log: (s, r) => `钓上来 ${r.item === 'fish_rare' ? '一条稀有的鱼' : '一条鱼'}`,
  }),

  // 26 号动作：换日结账时交维护费。她自己永远不会「想」交钱，所以 when 恒 false；
  // 真正的调用在 index.mjs 的 settleDay 里，通过 link.act('upkeep') 发出去。
  upkeep: A({
    id: 'upkeep', label: '交维护费', kind: 'money', need: 'none', time: 1,
    when: () => false,
    score: () => 0,
    check: () => null,
    fail: { NO_UPKEEP: '这一天没有需要维护的设施' },
    reason: () => '换日了，把这一天的维护费结掉',
    log: (s, r) => `交了 ${num(r && r.detail && r.detail.paid, 0)} 枚维护费`,
  }),
};

/* ---------------------------------------------------------------- 查询 */

/** 协议里允许的动作名（就是 link.mjs 的那张表，导出成常量方便外部比对） */
export const ACTION_LIST_IDS = ACTION_LIST;

/** 注册表是否覆盖了协议里的全部动作（单测会守） */
export function registryCoverage() {
  const missing = ACTION_LIST.filter((id) => !ACTIONS[id]);
  const extra = Object.keys(ACTIONS).filter((id) => !ACTION_LIST.includes(id));
  return { ok: missing.length === 0 && extra.length === 0, missing, extra };
}

/** 现在可用的动作（when 成立、check 为 null、冷却已过） */
export function usableActions(state, { now = 0 } = {}) {
  const out = [];
  for (const id of ACTION_LIST) {
    const a = ACTIONS[id];
    if (!a) continue;
    let ok = false;
    try { ok = !!a.when(state); } catch (e) { ok = false; }
    if (!ok) continue;
    const code = a.check ? a.check(state) : null;
    if (code) continue;
    const last = Number((state.lastDo || {})[id] || -1e9);
    const cd = Number(a.cooldownMin || 0);
    if (cd && now - last < cd) continue;
    out.push({ id, score: clamp100(a.score(state)), action: a });
  }
  return out.sort((x, y) => y.score - x.score);
}

/** 这个动作现在做不成的原因（做不成返回一句话，能成就返回 null） */
export function blockReason(id, state) {
  const a = ACTIONS[id];
  if (!a) return `不认识的动作 ${id}`;
  // 先看硬前置：钱不够、没鱼竿这类「为什么做不了」比「为什么不想做」更该被说出来
  const code = a.check ? a.check({
    ...state,
    goal: state.goal || null,
  }) : null;
  if (code) return (a.fail && a.fail[code]) || code;
  if (!a.when(state)) return (a.reason && a.reason(state)) || '现在做这件事没意义';
  return null;
}

/** 时长（游戏分钟） */
export function durationOf(id, state) {
  const a = ACTIONS[id];
  if (!a) return 1;
  const t = a.time;
  return Math.max(1, Math.round(typeof t === 'function' ? t(state) : Number(t) || 1));
}

export { clamp100, sellableItems, sellableValue };
