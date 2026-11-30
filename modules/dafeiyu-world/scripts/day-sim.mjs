/**
 * world-link / scripts/day-sim.mjs
 * -------------------------------------------------------------------------
 * 「一周生活原型」的离线回放器：不连服务端、不烧 token，只跑决策层，
 * 看她能不能过出一个有头有尾的一天。
 *
 *   node modules/dafeiyu-world/scripts/day-sim.mjs            # 默认 3 天
 *   node modules/dafeiyu-world/scripts/day-sim.mjs --days 7 --seed 42
 *
 * 它的作用是验收「闭环」，不是验收服务端：
 *   · 世界状态是这里用 data.mjs 的数值搭的沙盘，动作效果按服务端规则手写近似；
 *   · 决策完全走 lib/actions.mjs + lib/wishes.mjs（和线上同一套表）；
 *   · 输出是一段能读的故事 + 日结账本 + 通胀率，方便一眼看出哪一环断了。
 *
 * 已知近似：服务端没有「精力」，这里也不加；只跑饱食度这一层需求。
 */

import { pathToFileURL } from 'node:url';
import {
  TIME, FOOD_VALUE, FOOD_LABEL, SHOP_ITEMS, SELL_PRICES, BUILD_RECIPES, PLANT_SEEDS,
  GROW_MINUTES, LAKE, SHOP_POS, WILD_ZONES, TOWN, START_COINS, dist, shoreGap, travelMinutes, LIMITS,
} from '../lib/data.mjs';
import { decay, feed, drink as drinkWater, hourOf, dayPhase } from '../lib/needs.mjs';
import { deriveState } from '../lib/actions.mjs';
import { chooseWish, makeAdviceCard, cardAlive, goalOf } from '../lib/wishes.mjs';
import { createLedger, chargeUpkeep, upkeep, buyPrice, sellPrice } from '../lib/economy.mjs';

/* ---------------------------------------------------------------- 随机 */

function mulberry32(seed) {
  let a = seed >>> 0;
  return function rnd() {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ---------------------------------------------------------------- 沙盘 */

const ZONE_OBJECTS = {
  forest: [{ type: 'tree', item: 'wood', hp: 3 }, { type: 'log', item: 'wood', hp: 3 }, { type: 'mushroom', item: 'mushroom', hp: 1 }],
  quarry: [{ type: 'rock', item: 'stone', hp: 3 }, { type: 'ore', item: 'ore', hp: 4 }, { type: 'clay', item: 'clay', hp: 3 }],
  meadow: [{ type: 'bush', item: 'fiber', hp: 2 }, { type: 'flower', item: 'flower', hp: 1 }, { type: 'berry', item: 'berry', hp: 2 }],
  field: [{ type: 'wheat', item: 'wheat', hp: 2 }, { type: 'cotton', item: 'cotton', hp: 2 }],
  lakeside: [{ type: 'reed', item: 'reed', hp: 2 }, { type: 'shell', item: 'shell', hp: 1 }],
  town: [],
};

function createWorld({ seed = 7 } = {}) {
  const rnd = mulberry32(seed);
  const w = {
    rnd,
    t: 7 * 60,                     // 游戏总分钟，从第 1 天 07:00 开始
    x: -18, z: 18,                 // 出生台地
    inv: {},
    coins: START_COINS,
    fullness: 55,
    rod: false,
    houses: [],                    // [{x,z,open}]
    planters: [],                  // [{x,z,slots:[{seed,readyAt}|null]}]
    drops: [],
    hp: {},                        // 物件 id → 剩余耐久
    lastDo: {},
    ledger: createLedger(1),
    story: [],
    totals: { faucet: 0, sink: 0, days: 0, upkeep: 0, upkeepOwed: 0 },
    advice: [],
    pendingAdvice: [],
    active: [],
    streak: { id: '', n: 0 },
    helpToday: 0,
  };
  w.day = 1;
  return w;
}

const clock = (t) => {
  const m = ((t % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(Math.floor(m % 60)).padStart(2, '0')}`;
};

const dayOf = (t) => Math.floor(t / 1440) + 1;

/** 当前离哪个野外区最近 */
function nearestZone(w) {
  let best = null;
  for (const z of WILD_ZONES) {
    const d = Math.max(0, dist(w.x, w.z, z.cx, z.cz) - z.r);
    if (!best || d < best.d) best = { ...z, d };
  }
  return best;
}

/** 视野里的可采物件（按所在区生成，固定 id，耐久记在 w.hp） */
function objectsNear(w) {
  const zone = nearestZone(w);
  if (!zone || zone.d > 2) return [];
  const pool = ZONE_OBJECTS[zone.id] || [];
  return pool.map((o, i) => {
    const id = `o_${zone.id}_${i}`;
    if (w.hp[id] == null) w.hp[id] = o.hp;
    const dx = (i + 1) * 2.5;
    return { id, type: o.type, item: o.item, x: w.x + dx, z: w.z, dist: Math.min(dx, 8) };
  });
}

/** 拼一份「感知」，结构和服务端 perception 一致 */
function perceptionOf(w) {
  const shopDist = dist(w.x, w.z, SHOP_POS.x, SHOP_POS.z);
  const objects = objectsNear(w);
  const planterList = w.planters.map((p, i) => ({
    id: `p_${i}`, x: p.x, z: p.z, dist: dist(w.x, w.z, p.x, p.z),
    slots: p.slots.map((s) => (s ? { seed: s.seed, ripe: w.t >= s.readyAt, waitMin: Math.max(0, s.readyAt - w.t) } : null)),
  })).filter((p) => p.dist <= 30);
  const houses = w.houses.map((h, i) => ({
    id: `h_${i}`, x: h.x, z: h.z, dist: dist(w.x, w.z, h.x, h.z),
    mine: true, open: !!h.open, owner: '我', enterable: true, guests: 0,
  })).filter((h) => h.dist <= 50);
  const inside = w.houses.find((h) => dist(w.x, w.z, h.x, h.z) <= 1.5);

  return {
    env: { day: dayOf(w.t), minute: w.t, weather: '晴' },
    self: { name: '小鲸', x: w.x, z: w.z, state: 'idle', pose: 'idle', fullness: w.fullness, linkedWith: '' },
    shop: { name: SHOP_POS.name, x: SHOP_POS.x, z: SHOP_POS.z, dist: shopDist, wallet: w.coins },
    inv: { ...w.inv },
    tools: { rod: w.rod },
    objects,
    drops: w.drops.filter((d) => dist(w.x, w.z, d.x, d.z) <= 15).map((d) => ({ ...d, dist: dist(w.x, w.z, d.x, d.z) })),
    planters: planterList,
    houses,
    houseCount: w.houses.length,
    houseLimit: LIMITS.houseLimit,
    planterCount: w.planters.length,
    insideHouse: inside ? 'h_mine' : null,
    fireNear: null,
    entities: w.friend ? [{ id: 'f1', name: w.friend.name, dist: dist(w.x, w.z, w.friend.x, w.friend.z) }] : [],
    chat: [],
    talkedTo: null,
    places: WILD_ZONES.map((z) => ({ id: z.id, name: z.name, x: z.cx, z: z.cz, dist: dist(w.x, w.z, z.cx, z.cz) })),
  };
}

const stateOf = (w) => {
  const s = deriveState(perceptionOf(w), { lastDo: w.lastDo, social: [], coins: w.coins });
  s.goal = goalOf(s);
  return s;
};

/* ---------------------------------------------------------------- 走位 */

const goTo = (w, x, z) => {
  const cost = travelMinutes(w.x, w.z, x, z);
  w.t += cost;
  w.x = x; w.z = z;
  return cost;
};

/** 做某个动作之前得先站在哪（和 normalizeActions 自动补 move_to 的规则一致） */
function approach(w, state, id) {
  if (id === 'buy' || id === 'sell') {
    if (!state.atShop) return goTo(w, SHOP_POS.x, SHOP_POS.z);
  }
  if (id === 'mine' && state.nearestObject && state.nearestObject.dist > LIMITS.interact) {
    return goTo(w, state.nearestObject.x, state.nearestObject.z);
  }
  if ((id === 'plant' || id === 'harvest') && state.nearestPlanter && state.nearestPlanter.dist > LIMITS.buildRange) {
    return goTo(w, state.nearestPlanter.x, state.nearestPlanter.z);
  }
  if ((id === 'fish' || id === 'drink') && !state.nearWater) {
    // 走到离湖心 26 米那圈（水岸），别走进湖里
    const ang = Math.atan2(w.z - LAKE.cz, w.x - LAKE.cx) || 0;
    return goTo(w, Math.round(LAKE.cx + Math.cos(ang) * LAKE.r), Math.round(LAKE.cz + Math.sin(ang) * LAKE.r));
  }
  if ((id === 'sleep' || id === 'sit') && !state.insideHouse && w.houses.length) {
    const h = w.houses[0];
    return goTo(w, h.x, h.z);
  }
  if (id === 'build' && dist(w.x, w.z, TOWN.cx, TOWN.cz) > 30) {
    // 房子只能盖在镇上，盖在森林里没意义
    return goTo(w, TOWN.cx + 6, TOWN.cz - 8);
  }
  return 0;
}

/* ---------------------------------------------------------------- 执行 */

function addItem(w, item, n = 1) {
  w.inv[item] = Math.max(0, Number(w.inv[item] || 0) + n);
}

function spend(w, item, n = 1) {
  if (Number(w.inv[item] || 0) < n) return false;
  w.inv[item] -= n;
  return true;
}

function applyAction(w, state, id) {
  const r = { ok: false, code: '', note: '', item: '', coins: 0, fullness: w.fullness };
  const R = w.rnd;

  if (id === 'eat') {
    const one = feed(w.inv, w.fullness, state.bestFood && state.bestFood.item);
    if (!one) { r.code = 'NO_FOOD'; return r; }
    w.inv[one.item] = one.left;
    w.fullness = one.fullness;
    r.ok = true; r.item = one.item; r.fullness = one.fullness; r.label = FOOD_LABEL[one.item] || one.item;
    r.note = `吃了${r.label}（饱食 ${Math.round(one.fullness)}%）`;
  } else if (id === 'drink') {
    w.fullness = drinkWater(w.fullness);
    r.ok = true; r.note = '喝了口水（饱食 +6）';
  } else if (id === 'buy') {
    // 先看饿不饿：饿就买最便宜的能顶饱的；不太饿又没竿就先买竿
    const foodPick = ['egg', 'mushroom', 'juice', 'bread', 'honey', 'tea']
      .filter((f) => Number(SHOP_ITEMS[f] || 0) <= w.coins)
      .sort((a, b) => SHOP_ITEMS[a] - SHOP_ITEMS[b])[0];
    let item = null;
    if (!w.rod && w.coins >= Number(SHOP_ITEMS.rod) && w.fullness >= 40) item = 'rod';
    else item = foodPick || null;
    if (!item) { r.code = 'NOT_ENOUGH_COIN'; return r; }
    const price = buyPrice(item);
    if (w.coins < price) { r.code = 'NOT_ENOUGH_COIN'; return r; }
    w.coins -= price;
    w.ledger.trade('buy', item, 1, price);
    if (item === 'rod') w.rod = true; else addItem(w, item, 1);
    r.ok = true; r.item = item; r.coins = price;
    r.note = `在杂货铺买了 ${item}（−${price}，余额 ${w.coins}）`;
  } else if (id === 'sell') {
    // 目标要用到的东西（比如攒木头盖屋时的 wood）先留着，除非真的饿
    const needsItem = state.goal && state.goal.item;
    const pick = state.sellable
      .filter((x) => Number(w.inv[x.item] || 0) > 0)
      .sort((a, b) => (needsItem && b.item === needsItem ? 1 : 0) - (needsItem && a.item === needsItem ? 1 : 0))[0]
      || state.sellable[0];
    if (!pick) { r.code = 'NOT_SELLABLE'; return r; }
    if (needsItem && pick.item === needsItem && w.fullness > 45) {
      r.code = 'KEEPING'; return r;                    // 留着盖房，先不卖
    }
    const count = Math.min(Number(w.inv[pick.item] || 0), 4);
    const price = sellPrice(pick.item);
    spend(w, pick.item, count);
    w.coins += price * count;
    w.ledger.trade('sell', pick.item, count, price * count);
    r.ok = true; r.item = pick.item; r.coins = price * count;
    r.note = `卖掉 ${pick.item}×${count}（+${price * count}，余额 ${w.coins}）`;
  } else if (id === 'mine') {
    const o = state.nearestObject;
    if (!o) { r.code = 'NO_SUCH_TARGET'; return r; }
    w.hp[o.id] = Math.max(0, Number(w.hp[o.id] || 1) - 1);
    if (w.hp[o.id] === 0) {
      w.drops.push({ id: 'd' + w.t, item: o.item, x: w.x + 1, z: w.z });
      w.hp[o.id] = 3;                      // 5 分钟刷回来（这里按 300 分钟近似）
      r.ok = true; r.item = o.item; r.note = `敲碎了${o.type}，掉出 ${o.item}`;
    } else {
      r.ok = true; r.note = `敲了一下${o.type}（还剩 ${w.hp[o.id]} 下）`;
    }
  } else if (id === 'pickup') {
    const near = state.nearestDrop;
    if (!near) { r.code = 'NO_SUCH_TARGET'; return r; }
    const idx = w.drops.findIndex((d) => dist(w.x, w.z, d.x, d.z) <= 3);
    if (idx < 0) { r.code = 'TOO_FAR'; return r; }
    const [d] = w.drops.splice(idx, 1);
    addItem(w, d.item, 1);
    r.ok = true; r.item = d.item; r.note = `捡起 ${d.item}（现在 ${w.inv[d.item]} 个）`;
  } else if (id === 'craft') {
    const plan = Object.entries({ plank: { wood: 2 }, brick: { stone: 2, clay: 1 }, rope: { fiber: 3 } })
      .find(([, need]) => Object.entries(need).every(([k, n]) => Number(w.inv[k] || 0) >= n));
    if (!plan) { r.code = 'NOT_ENOUGH_MATERIAL'; return r; }
    for (const [k, n] of Object.entries(plan[1])) spend(w, k, n);
    addItem(w, plan[0], 1);
    r.ok = true; r.item = plan[0]; r.note = `搓出 ${plan[0]}（现在 ${w.inv[plan[0]]} 个）`;
  } else if (id === 'build') {
    if (Number(w.inv.wood || 0) >= BUILD_RECIPES.house.wood && w.houses.length < LIMITS.houseLimit) {
      spend(w, 'wood', BUILD_RECIPES.house.wood);
      w.houses.push({ x: Math.round(w.x) + 2, z: Math.round(w.z) + 2, open: false });
      r.ok = true; r.recipe = 'house'; r.note = `盖好一间小屋（木头 −10，现在 ${w.houses.length} 间）`;
    } else if (Number(w.inv.plank || 0) >= 2 && Number(w.inv.clay || 0) >= 1 && Number(w.inv.flower || 0) >= 2) {
      spend(w, 'plank', 2); spend(w, 'clay', 1); spend(w, 'flower', 2);
      w.planters.push({ x: Math.round(w.x) + 1, z: Math.round(w.z), slots: [null, null, null] });
      r.ok = true; r.recipe = 'planter'; r.note = `围了个花圃（三个坑）`;
    } else {
      r.code = 'NOT_ENOUGH_MATERIAL'; return r;
    }
  } else if (id === 'plant') {
    const p = w.planters.find((q) => q.slots.some((s) => !s));
    const seed = Object.keys(PLANT_SEEDS).find((k) => Number(w.inv[k] || 0) > 0);
    if (!p || !seed) { r.code = p ? 'NOT_A_SEED' : 'NO_PLANTER'; return r; }
    spend(w, seed, 1);
    const slot = p.slots.findIndex((s) => !s);
    p.slots[slot] = { seed, readyAt: w.t + GROW_MINUTES };
    r.ok = true; r.seed = seed; r.note = `种下 ${seed}（${GROW_MINUTES} 分钟后熟）`;
  } else if (id === 'harvest') {
    const p = w.planters.find((q) => q.slots.some((s) => s && w.t >= s.readyAt));
    if (!p) { r.code = 'NOTHING_RIPE'; return r; }
    const slot = p.slots.findIndex((s) => s && w.t >= s.readyAt);
    const seed = p.slots[slot].seed;
    const crop = PLANT_SEEDS[seed] ? PLANT_SEEDS[seed].crop : 'wheat';
    const yieldN = PLANT_SEEDS[seed] ? PLANT_SEEDS[seed].yield : 2;
    p.slots[slot] = null;
    addItem(w, crop, yieldN);
    r.ok = true; r.crop = crop; r.note = `收了 ${crop}×${yieldN}`;
  } else if (id === 'fish') {
    if (!w.rod) { r.code = 'NO_ROD'; return r; }
    if (shoreGap(w.x, w.z) > LAKE.band) { r.code = 'NOT_AT_SHORE'; return r; }
    const rare = R() < 0.28;
    const item = rare ? 'fish_rare' : 'fish_common';
    addItem(w, item, 1);
    r.ok = true; r.item = item; r.note = `钓上一条${rare ? '稀有的鱼' : '鱼'}`;
  } else if (id === 'sleep') {
    const toNext = 1440 - (w.t % 1440) + 7 * 60;
    w.t += toNext;
    w.fullness = decay(w.fullness, toNext);
    r.ok = true; r.instant = true; r.note = '睡下了，一觉到第二天早上 7 点';
  } else if (id === 'sit') {
    r.ok = true; r.note = '坐下歇了会儿';
  } else if (id === 'say') {
    r.ok = true; r.say = '今天的水好暖'; r.note = `说了一句「${r.say}」`;
  } else if (id === 'move_to') {
    const g = state.goal || {};
    const zone = g.zone ? WILD_ZONES.find((z) => z.id === g.zone) : null;
    if (zone) {
      goTo(w, zone.cx, zone.cz);
      r.ok = true; r.note = `走到${zone.name}（为了「${g.label}」）`;
    } else {
      r.ok = true; r.note = '在镇上转了转，没走远';
    }
  } else if (id === 'door') {
    const h = w.houses[0];
    if (h) { h.open = !h.open; }
    r.ok = true; r.open = h && h.open; r.note = h && h.open ? '把门开着' : '把门锁上';
  } else if (id === 'invite') {
    r.ok = true; r.name = '小鲤'; r.note = '请小鲤进屋坐了一会儿（好感 +3）';
  } else if (id === 'idle') {
    r.ok = true; r.note = '站着看了一会儿';
  } else {
    r.ok = true; r.note = `${id}（沙盘里没细做）`;
  }
  return r;
}

/* ---------------------------------------------------------------- 一天 */

/** 记一条动作：连续同一个动作自动合并成一行（她敲三下树不该占三行） */
function pushAct(w, t0, label, note) {
  const day = Math.floor(t0 / 1440) + 1;
  const from = clock(t0);
  // 动作跨过 0 点就别显示「24:00 之后回到 00:0x」这种倒流时间
  const to = Math.floor(w.t / 1440) !== Math.floor(t0 / 1440) ? '24:00' : clock(w.t);
  const last = w.story[w.story.length - 1];
  if (last && !last.fixed && last.label === label && last.day === day) {
    last.count += 1;
    last.to = to;
    last.note = note;
    return last;
  }
  const e = { day, from, to, count: 1, label, note, fixed: false };
  w.story.push(e);
  return e;
}

/** 日结、特殊事件用：不参与合并 */
function pushFixed(w, label, note) {
  w.story.push({
    day: Math.floor(w.t / 1440) + 1, from: clock(w.t), to: clock(w.t),
    count: 1, label, note, fixed: true,
  });
}

/** 日结：收维护费、记账、算通胀 */
function settleDay(w, day) {
  const inc = w.ledger.totals().faucet;
  const fee = upkeep({ house: w.houses.length, planter: w.planters.length }, inc);
  const paid = chargeUpkeep(w.coins, fee.fee);
  w.coins = paid.coins;
  if (paid.paid) w.ledger.sink('upkeep', paid.paid, `维护费（${w.houses.length} 房 ${w.planters.length} 圃）`);
  const close = w.ledger.close({ moneyTotal: w.coins });
  w.totals.faucet += close.faucet;
  w.totals.sink += close.sink;
  w.totals.upkeep += paid.paid;
  w.totals.upkeepOwed += paid.owed;
  w.totals.days += 1;
  w.story.push({
    day, from: '24:00', to: '24:00', count: 1, fixed: true, label: '日结',
    note: `维护费 −${paid.paid}${paid.owed ? `（还欠 ${paid.owed}）` : ''}，余额 ${w.coins}，`
      + `净 ${close.net >= 0 ? '+' : ''}${close.net}；支出覆盖 ${Math.round(close.sinkRatio * 100)}%`,
  });
  const next = createLedger(day + 1);
  w.ledger = next;
  w.helpToday = 0;
  return close;
}

/** 想一轮、做一轮（一次完整的「决定 → 走位 → 动作 → 时间推进」） */
function tick(w, opts) {
  // 到点就生成一张心愿卡（建议不是命令，只在愿望层加权）
  for (const a of opts.advice || []) {
    if (Number(a.at) <= w.t && !a.made) {
      a.made = true;
      w.active.push(makeAdviceCard(a.text, { now: w.t, weight: a.weight }));
      w.helpToday += 1;
    }
  }
  w.active = (w.active || []).filter((c) => cardAlive(c, w.t));

  const state = stateOf(w);
  const choice = chooseWish(state, { now: w.t, advice: w.active, adviceToday: w.helpToday, streak: w.streak });

  if (!choice.wish) {
    pushFixed(w, '发呆', '这一轮没想出能做的事（注册表里没有可用动作？）');
    w.t += 20;
    return;
  }

  const id = choice.wish.action;
  w.streak = w.streak.id === id ? { id, n: w.streak.n + 1 } : { id, n: 1 };
  const t0 = w.t;
  const cost = approach(w, stateOf(w), id);
  const s2 = stateOf(w);
  const r = applyAction(w, s2, id);
  w.lastDo[id] = w.t;
  const spent = r.instant ? 0 : Math.max(1, Math.round(choice.wish.minutes));
  // 线上是 90 现实秒想一次 = 90 游戏分钟；这里压到 45，一天约 24 轮
  const gap = r.instant ? 0 : 45;
  w.t += spent + gap;
  w.fullness = decay(w.fullness, spent + cost + gap);

  const label = choice.wish.label + (choice.wish.reason ? `（${choice.wish.reason}）` : '');
  const note = (cost ? `走了 ${cost} 分钟；` : '')
    + (r.ok ? r.note : `没做成（${r.code}）`)
    + (choice.refused.length ? `；没听建议「${choice.refused[0].text}」：${choice.refused[0].because}` : '');
  pushAct(w, t0, label, note);

  // 饿到 18% 以下服务端会替她自动吃，这里也照做，否则沙盘会演成「饿死」
  if (w.fullness <= 18) {
    const one = feed(w.inv, w.fullness);
    if (one) {
      w.inv[one.item] = one.left; w.fullness = one.fullness;
      pushFixed(w, '自己吃了', `太饿了，自己吃了${FOOD_LABEL[one.item] || one.item}，饱食 ${Math.round(one.fullness)}%`);
    }
  }
}

/** 跨过 0 点就日结（睡一觉跨两天也照样逐天结） */
function crossDays(w) {
  while (w.t >= (w.totals.days + 1) * 1440) {
    settleDay(w, w.totals.days + 1);
  }
}

/* ---------------------------------------------------------------- 主流程 */

export function simulate({ days = 3, seed = 7, adviceAt = [], quiet = false } = {}) {
  const w = createWorld({ seed });
  w.friend = null;
  // 建议按「游戏分钟」排进去：到点生成心愿卡，过期自动失效
  w.pendingAdvice = (adviceAt || []).map((a) => ({ at: Number(a.at) || 0, text: a.text, weight: a.weight, made: false }));

  const out = [];

  let guard = 0;
  while (w.totals.days < days && guard++ < days * 600) {
    tick(w, { advice: w.pendingAdvice });
    crossDays(w);
  }

  const moneyStart = START_COINS;
  const moneyEnd = w.coins + Object.entries(w.inv).reduce((s, [id, n]) => s + sellPrice(id) * Number(n || 0), 0);
  const report = {
    days: w.totals.days,
    coins: w.coins,
    fullness: Math.round(w.fullness),
    houses: w.houses.length,
    planters: w.planters.length,
    faucet: w.totals.faucet,
    sink: w.totals.sink,
    net: w.totals.faucet - w.totals.sink,
    sinkRatio: w.totals.faucet ? w.totals.sink / w.totals.faucet : 0,
    upkeep: w.totals.upkeep,
    upkeepOwed: w.totals.upkeepOwed,
    netWorth: Math.round(moneyEnd),
    netWorthStart: moneyStart,
    story: w.story,
  };

  if (!quiet) {
    const lines = [];
    const rows = w.story;
    let lastDay = 0;
    for (const s of rows) {
      if (s.day !== lastDay) { lines.push(''); lines.push(`=== 第 ${s.day} 天 ===`); lastDay = s.day; }
      const when = s.count > 1 ? `${s.from}–${s.to}` : s.from;
      lines.push(`${when}  ${s.label}${s.count > 1 ? ` ×${s.count}` : ''}${s.note ? `｜${s.note}` : ''}`);
    }
    lines.push('');
    lines.push('--- 一周生活原型 · 汇总 ---');
    lines.push(`过了 ${report.days} 天，手上 ${report.coins} 金币，净资产 ${report.netWorth}（起始 ${report.netWorthStart}）`);
    lines.push(`收入 ${report.faucet} / 支出 ${report.sink} / 净 ${report.net} / 支出覆盖 ${Math.round(report.sinkRatio * 100)}%`);
    lines.push(`维护费 ${report.upkeep}${report.upkeepOwed ? `（欠 ${report.upkeepOwed}）` : ''}，房子 ${report.houses} 间，花圃 ${report.planters} 个，饱食 ${report.fullness}%`);
    report.text = lines.join('\n');
  }

  return report;
}

/* ---------------------------------------------------------------- CLI */

const isMain = (() => {
  try { return import.meta.url === pathToFileURL(process.argv[1]).href; } catch (e) { return false; }
})();

if (isMain) {
  const arg = (k, d) => {
    const i = process.argv.indexOf('--' + k);
    return i > 0 ? process.argv[i + 1] : d;
  };
  const days = Math.max(1, Math.min(30, Number(arg('days', 3)) || 3));
  const seed = Number(arg('seed', 7)) || 7;
  const r = simulate({ days, seed });
  if (Number(arg('quiet', 0))) console.log(JSON.stringify({ ...r, story: undefined, text: undefined }, null, 2));
  else console.log(r.text || '（没有故事）');
}
