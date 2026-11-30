/**
 * world-link / lib/wishes.mjs
 * -------------------------------------------------------------------------
 * 愿望层：把「可用动作 + 需求 + 主人建议」压成一个此刻的愿望。
 *
 * 主人的建议在这一层只是「带来源和权重的卡片」，不是命令：
 *   · 卡片有有效期（默认 90 游戏分钟），过期就不算数
 *   · 权重会乘以她的「听劝度」（太饿、今天已经被建议几次，都会打折）
 *   · 她可以不去做，但必须留下理由，面板能显示「为什么没听」
 *
 * 这一层不执行动作、不改状态，只回答「她现在到底想干什么」。
 */

import { ACTIONS, usableActions, blockReason, durationOf } from './actions.mjs';
import { bestFood } from './needs.mjs';

const num = (v, d = 0) => (Number.isFinite(Number(v)) ? Number(v) : d);

/**
 * 她当前的主目标。愿望必须能回答「这是为了什么」，不然就退化成随机闲逛。
 * 一个目标只挑一件事，做完就换下一个——这就是「一天怎么过」的骨架。
 *
 * @returns {{id:string, label:string, item?:string, zone?:string, why:string}}
 */
export function goalOf(state) {
  const f = num(state.fullness, 100);
  const bag = state.inv || {};
  const food = bestFood(bag);
  const wood = num(bag.wood, 0);

  if (f < 45) {
    if (food) return { id: 'feed', label: '先吃点东西', why: `饿到 ${Math.round(f)}%` };
    // 没吃的又没钱：去能换钱的地方，别站在镇上空等
    if (num(state.coins, 0) < 3) {
      return { id: 'feed', label: '去弄点能换钱的', zone: 'forest', why: `饿到 ${Math.round(f)}%，背包里没吃的，也没钱买` };
    }
    return { id: 'feed', label: '去杂货铺买口吃的', why: `饿到 ${Math.round(f)}%，背包里没吃的` };
  }
  if (num(state.houseCount, 0) === 0 && wood < 10) {
    return { id: 'wood', label: '攒够 10 根木头盖屋', item: 'wood', zone: 'forest', why: `还差 ${10 - wood} 根木头` };
  }
  if (num(state.houseCount, 0) === 0) {
    return { id: 'house', label: '盖一间自己的屋', zone: 'town', why: '木头够了，找个地方盖' };
  }
  if (num(state.coins, 0) < 15) {
    // 手上没货可卖就先出去弄点货，别在镇上空转
    const nothingToSell = (state.sellable || []).length === 0;
    return nothingToSell
      ? { id: 'coin', label: '出去弄点能卖钱的', zone: 'forest', why: `手上只有 ${Math.round(num(state.coins, 0))} 金币，背包里没货` }
      : { id: 'coin', label: '把货换成钱', why: `手上只有 ${Math.round(num(state.coins, 0))} 金币` };
  }
  if (num(state.planterCount, 0) === 0) {
    return { id: 'plot', label: '凑材料围个花圃', zone: 'meadow', why: '还没有地可种' };
  }
  return { id: 'live', label: '把今天过好', why: '该有的都有了，按需要来' };
}

/** 建议文本 → 动作。只做关键词映射，认不出来就只当情绪，不产生权重 */
export const ADVICE_KEYWORDS = [
  { words: ['钓鱼', '钓'], actions: ['fish'] },
  { words: ['吃饭', '吃点', '吃', '饿'], actions: ['eat', 'buy'] },
  { words: ['买'], actions: ['buy'] },
  { words: ['卖', '换钱', '赚'], actions: ['sell'] },
  { words: ['睡', '休息', '歇'], actions: ['sleep', 'sit'] },
  { words: ['种', '播种'], actions: ['plant', 'harvest'] },
  { words: ['收', '摘'], actions: ['harvest'] },
  { words: ['砍', '木', '采集', '采'], actions: ['mine', 'pickup'] },
  { words: ['盖', '建', '房子', '家'], actions: ['build'] },
  { words: ['牵手', '牵'], actions: ['request_handhold'] },
  { words: ['跳舞', '舞'], actions: ['request_dance'] },
  { words: ['回家', '回镇', '回去'], actions: ['move_to'] },
  { words: ['喝水', '水边'], actions: ['drink'] },
  { words: ['做饭', '烤'], actions: ['cook'] },
  { words: ['请', '来做客'], actions: ['invite'] },
];

export const DEFAULT_CARD = {
  weight: 2,
  ttlMin: 90,
  /** 今天最多听几条；超了要打折，不然建议会变成隐形命令 */
  maxPerDay: 3,
};

/** 从一句建议里认出她想让你做的事（认不出返回 []） */
export function actionsFromAdvice(text) {
  const t = String(text || '');
  const hit = new Set();
  for (const row of ADVICE_KEYWORDS) {
    if (row.words.some((w) => t.includes(w))) row.actions.forEach((a) => hit.add(a));
  }
  return [...hit];
}

/**
 * 做一张心愿卡。
 * @param {string} text 原话
 * @param {object} opts { now, from, weight, ttlMin, actions }
 */
export function makeAdviceCard(text, opts = {}) {
  const now = Number(opts.now || 0);
  const ttl = Number(opts.ttlMin || DEFAULT_CARD.ttlMin);
  const actions = Array.isArray(opts.actions) && opts.actions.length ? opts.actions : actionsFromAdvice(text);
  return {
    kind: 'advice',
    text: String(text || '').slice(0, 80),
    from: opts.from || '主人',
    actions,
    weight: Number(opts.weight || DEFAULT_CARD.weight),
    createdAt: now,
    // ttlMin 是「分钟」，过期时间必须换算成毫秒；之前直接加 ttl，卡 90 毫秒就死了
    expiresAt: now + ttl * 60_000,
    heard: false,
  };
}

export const cardAlive = (card, now) => !!card && Number(now) < Number(card.expiresAt || 0);

/** 听劝度：0–1。太饿、今天建议太多、心情差都会打折 */
export function receptivity(state, { adviceToday = 0 } = {}) {
  let r = 1;
  if (Number(state.fullness) < 30) r *= 0.6;            // 饿急眼了，先管肚子
  if (adviceToday > DEFAULT_CARD.maxPerDay) r *= 0.5;    // 建议太多就变成唠叨
  if (Number(state.hoursAwake) > 16) r *= 0.75;          // 熬太久了
  return Math.max(0.15, Math.min(1, r));
}

/**
 * 生成此刻的候选愿望。返回按分数降序的数组，每项带来源。
 * source: '自身需求' | '主人建议'
 */
export function makeWishes(state, opts = {}) {
  const now = Number(opts.now || 0);
  const goal = opts.goal || goalOf(state);
  const st = { ...state, goal };
  const advice = (Array.isArray(opts.advice) ? opts.advice : []).filter((c) => cardAlive(c, now));
  const rec = receptivity(st, { adviceToday: Number(opts.adviceToday || 0) });
  const streak = opts.streak || null;              // { id, n }：同一个动作连着做太多次要减分

  const wishes = [];
  for (const u of usableActions(st, { now })) {
    const a = ACTIONS[u.id];
    const card = advice.find((c) => Array.isArray(c.actions) && c.actions.includes(u.id));
    let score = u.score;
    if (streak && streak.id === u.id && Number(streak.n) > 0) {
      score = Math.max(0, score - Math.min(40, Number(streak.n) * 8));
    }
    if (card) score = Math.min(100, score + card.weight * 10 * rec);
    wishes.push({
      action: u.id,
      label: a ? a.label : u.id,
      score: Math.round(score),
      baseScore: u.score,
      source: card ? '主人建议' : '自身需求',
      card: card || null,
      reason: a && a.reason ? a.reason(st) || '' : '',
      minutes: durationOf(u.id, st),
      serves: goal.id,
    });
  }
  return wishes.sort((x, y) => y.score - x.score);
}

/**
 * 选一个愿望，并解释「为什么没听建议」。
 * @returns {{wish:object|null, top:array, refused:array, advice:array}}
 */
export function chooseWish(state, opts = {}) {
  const now = Number(opts.now || 0);
  const advice = Array.isArray(opts.advice) ? opts.advice : [];
  const top = makeWishes(state, { ...opts, now });
  const wish = top[0] || null;

  const refused = [];
  for (const card of advice) {
    if (!cardAlive(card, now)) {
      refused.push({ text: card.text, code: 'EXPIRED', because: '这条建议已经过时了' });
      continue;
    }
    if (!card.actions.length) {
      refused.push({ text: card.text, code: 'UNCLEAR', because: '她没听懂具体要做哪件事' });
      continue;
    }
    if (wish && card.actions.includes(wish.action)) { card.heard = true; continue; }
    const blocked = card.actions
      .map((id) => ({ id, why: blockReason(id, state) }))
      .filter((x) => x.why);
    const allBlocked = blocked.length === card.actions.length;
    refused.push({
      text: card.text,
      code: allBlocked ? 'BLOCKED' : 'PREFERENCE',
      because: allBlocked
        ? `${blocked.map((b) => (ACTIONS[b.id] ? ACTIONS[b.id].label : b.id)).join('、')}现在做不成：${blocked[0].why}`
        : `她更想先${wish ? wish.label : '忙别的'}${wish && wish.reason ? '（' + wish.reason + '）' : ''}`,
    });
  }
  return { wish, top, refused, advice };
}

/** 面板上的一句话：她现在最想要什么、为什么不听你的 */
export function wishLine(choice) {
  if (!choice || !choice.wish) return '她现在没什么特别想做的';
  const head = `她现在最想：${choice.wish.label}${choice.wish.reason ? '（' + choice.wish.reason + '）' : ''}`;
  if (!choice.refused || !choice.refused.length) return head;
  return head + `；没听你的建议：「${choice.refused[0].text}」——${choice.refused[0].because}`;
}
