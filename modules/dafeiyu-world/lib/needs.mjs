/**
 * world-link / lib/needs.mjs
 * -------------------------------------------------------------------------
 * 轻量需求层：只用服务端已经有的「饱食度」，不做死亡惩罚。
 * 规则和服务端 server.mjs 的饥饿段一致（FULLNESS_PER_MIN / FOOD_VALUE / DRINK）。
 *
 * 这一层不碰网络、不碰存档，输入输出都是纯数，方便单测和 day-sim 回放。
 */

import { HUNGER, FOOD_VALUE, FOOD_IDS, DRINK_FULLNESS, clamp } from './data.mjs';

export const NEEDS_VERSION = 1;

/** 掉饱食：按游戏分钟推进，返回新的饱食度（0–100） */
export function decay(fullness, minutes) {
  const f = Number.isFinite(Number(fullness)) ? Number(fullness) : HUNGER.max;
  const m = Math.max(0, Number(minutes) || 0);
  return clamp(f - HUNGER.perMinute * m, 0, HUNGER.max);
}

/** 饿的程度：0 不饿、1 饿扁 */
export function hungerLevel(fullness) {
  const f = Number.isFinite(Number(fullness)) ? clamp(Number(fullness), 0, HUNGER.max) : HUNGER.max;
  return clamp(1 - f / HUNGER.max, 0, 1);
}

export const isHungry = (fullness) => Number(fullness) < HUNGER.hungryAt;
export const isWeak = (fullness) => Number(fullness) < HUNGER.weakAt;

/** 饿到低效时的效率系数：饿过 35% 开始打折，饿到 10% 只剩 55%（服务端是走路减速） */
export function efficiency(fullness) {
  const f = Number(fullness);
  if (!Number.isFinite(f) || f >= HUNGER.hungryAt) return 1;
  if (f <= HUNGER.weakAt) return 0.55;
  return 0.55 + 0.45 * (f - HUNGER.weakAt) / (HUNGER.hungryAt - HUNGER.weakAt);
}

/**
 * 背包/家当里最好吃的那一个。
 * bag 形如 { bread: 2, berry: 5 }；返回 { item, value, count } 或 null。
 */
export function bestFood(bag) {
  const b = bag && typeof bag === 'object' ? bag : {};
  let best = null;
  for (const id of FOOD_IDS) {
    const n = Number(b[id] || 0);
    if (n <= 0) continue;
    const value = FOOD_VALUE[id];
    if (!best || value > best.value) best = { item: id, value, count: n };
  }
  return best;
}

/** 吃一份：返回 { item, value, fullness }，数量不够时返回 null */
export function feed(bag, fullness, item) {
  const b = bag && typeof bag === 'object' ? bag : {};
  const id = item && FOOD_VALUE[item] ? item : (bestFood(b) || {}).item;
  if (!id || Number(b[id] || 0) <= 0) return null;
  const value = FOOD_VALUE[id];
  const next = clamp((Number(fullness) || 0) + value, 0, HUNGER.max);
  return { item: id, value, fullness: next, left: Number(b[id] || 0) - 1 };
}

/** 喝一口水回 6 点（湖边，服务端冷却 8 秒） */
export function drink(fullness) {
  return clamp((Number(fullness) || 0) + DRINK_FULLNESS, 0, HUNGER.max);
}

/**
 * 一天里的时段，用来给评分加权（早上想吃、傍晚想回家、深夜该睡）。
 * minute 是游戏总分钟数（env.minute），取模后按 1440 分一圈。
 */
export function dayPhase(minute) {
  const m = ((Number(minute) || 0) % 1440 + 1440) % 1440;
  const h = m / 60;
  if (h < 6) return { id: 'night', hour: h, label: '半夜' };
  if (h < 11) return { id: 'morning', hour: h, label: '早上' };
  if (h < 14) return { id: 'noon', hour: h, label: '中午' };
  if (h < 18) return { id: 'afternoon', hour: h, label: '下午' };
  if (h < 22) return { id: 'evening', hour: h, label: '傍晚' };
  return { id: 'late', hour: h, label: '深夜' };
}

export const hourOf = (minute) => dayPhase(minute).hour;

/** 面板上用的一句话：她现在最想要什么 */
export function wantLine(fullness, bag) {
  const f = Number.isFinite(Number(fullness)) ? Number(fullness) : HUNGER.max;
  if (f < HUNGER.weakAt) return '饿扁了，只想找口吃的';
  if (f < HUNGER.hungryAt) {
    const food = bestFood(bag);
    return food
      ? `饿了（${Math.round(f)}%），背包里有${food.item}`
      : `饿了（${Math.round(f)}%），背包里没吃的，得去买或去采`;
  }
  if (f < 60) return `还不太饿（${Math.round(f)}%）`;
  return `吃得很饱（${Math.round(f)}%）`;
}
