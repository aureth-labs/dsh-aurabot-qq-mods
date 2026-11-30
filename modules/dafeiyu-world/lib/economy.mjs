/**
 * world-link / lib/economy.mjs
 * -------------------------------------------------------------------------
 * 经济层：价钱、每日维护费、收支账本。
 *
 * 三条硬规矩：
 *   1. 所有金币和物品变动都要过账本（faucet 收入 / sink 支出），否则后面加互赠、交易、
 *      装修就会立刻出现复制和通胀，查都查不出来。
 *   2. 维护费是「金币出口」，不是惩罚：收不动就把设施停用，绝不没收房子。
 *   3. 价钱先走表价，动态价格接口（quote）留好但默认不启用；要开的时候从 quote 里换实现。
 */

import {
  SHOP_ITEMS, SELL_PRICES, BUILD_RECIPES, CRAFT_RECIPES, HUNGER, clamp,
} from './data.mjs';

/* ---------------------------------------------------------------- 价钱 */

export const buyPrice = (item) => Number(SHOP_ITEMS[item] || 0);
export const sellPrice = (item) => Number(SELL_PRICES[item] || 0);

/**
 * 报价接口：以后接动态供需时只改这里，调用方不用动。
 * 现在返回表价；给了 zone/home 也只是预留，不影响结果。
 * @returns {{price:number, side:'buy'|'sell', item:string, source:'table'}}
 */
export function quote({ item, side = 'buy', stock = null, refStock = null, zone = '', home = '' } = {}) {
  const base = side === 'buy' ? buyPrice(item) : sellPrice(item);
  // 动态价位的开关：stock / refStock 都给了才算，否则一律表价
  let price = base;
  let source = 'table';
  if (Number.isFinite(Number(stock)) && Number.isFinite(Number(refStock)) && Number(refStock) > 0) {
    const ratio = clamp(Number(stock) / Number(refStock), 0.2, 5);
    const k = Math.pow(1 / ratio, 0.5);          // 库存越少越贵
    const pref = zone && home && zone === home ? 0.92 : 1.0;
    price = base * k * pref;
    source = 'stock';
  }
  return {
    price: side === 'buy' ? Math.max(1, Math.ceil(price)) : Math.max(1, Math.floor(price)),
    side, item, source,
  };
}

/** 背包里这些货能卖多少钱 */
export function sellValue(bag = {}) {
  let sum = 0;
  for (const [id, n] of Object.entries(bag)) sum += sellPrice(id) * Number(n || 0);
  return sum;
}

/** 净资产：金币 + 背包折现（不算房子，房子是沉没成本） */
export function netWorth({ coins = 0, bag = {} } = {}) {
  return Number(coins || 0) + sellValue(bag);
}

/** 能不能负担一份材料表（材料表形如 { wood: 10 }） */
export function canAfford(bag = {}, need = {}) {
  return Object.entries(need).every(([id, n]) => Number(bag[id] || 0) >= Number(n));
}

/* ---------------------------------------------------------------- 维护费 */

/**
 * 维护费单价（金币 / 游戏一天）。数值是这一轮的提议值，改动只需改这张表。
 * 房子 3 / 花圃 1 / 路灯 1：一间房一天 3 枚，八块地全种上也就 8 枚，不会把人逼死。
 */
export const UPKEEP = {
  house: 3,
  planter: 1,
  lamp_post: 1,
  /** 维护费最多吃掉当日收入的这么多，超了就只收这么多（宁可少收，也不让她挂机死锁） */
  maxShareOfIncome: 0.15,
  /** 一分钱都没有时的兜底：先欠着，设施降级，不没收 */
  graceDays: 2,
};

/**
 * @param {{house?:number, planter?:number, lamp_post?:number}} owned 拥有的设施数量
 * @param {number|null} incomeToday 今天赚了多少（null = 不设上限）
 * @returns {{raw:number, fee:number, capped:boolean, detail:object}}
 */
export function upkeep(owned = {}, incomeToday = null) {
  const detail = {};
  let raw = 0;
  for (const key of ['house', 'planter', 'lamp_post']) {
    const n = Math.max(0, Number(owned[key] || 0));
    const unit = Number(UPKEEP[key] || 0);
    if (!n) continue;
    detail[key] = { count: n, unit, sum: n * unit };
    raw += n * unit;
  }
  let fee = raw;
  let capped = false;
  if (incomeToday !== null && incomeToday !== undefined
    && Number.isFinite(Number(incomeToday)) && Number(incomeToday) >= 0) {
    // 加个 1e-6：0.15×100 在浮点里是 14.9999999，floor 会吃掉一块钱
    const cap = Math.max(0, Math.floor(Number(incomeToday) * UPKEEP.maxShareOfIncome + 1e-6));
    if (fee > cap) { fee = cap; capped = true; }
  }
  return { raw, fee: Math.max(0, fee), capped, detail };
}

/**
 * 收维护费：钱够就扣，不够扣到 0 并记欠账（设施停用由上层处理，这里不删东西）。
 * @returns {{paid:number, owed:number, coins:number}}
 */
export function chargeUpkeep(coins, fee) {
  const c = Math.max(0, Number(coins) || 0);
  const f = Math.max(0, Number(fee) || 0);
  const paid = Math.min(c, f);
  return { paid, owed: f - paid, coins: c - paid };
}

/* ---------------------------------------------------------------- 账本 */

/** 收入分类（钱从哪来） */
export const FAUCET = ['gather', 'sell', 'harvest', 'fish', 'gift_in'];
/** 支出分类（钱花到哪） */
export const SINK = ['buy', 'upkeep', 'build', 'seed', 'furniture', 'public', 'gift_out'];

/**
 * 日账本：一天一条，用来算「印了多少钱 / 收回来多少 / 净增多少 / 通胀率」。
 * 只做记账，不改金币；金币由上层动。
 */
export function createLedger(day = 1) {
  const rows = [];
  const add = (type) => (category, amount, note = '') => {
    const a = Number(amount);
    if (!Number.isFinite(a) || a === 0) return;
    rows.push({ type, category, amount: Math.abs(a), note: String(note || ''), day });
  };
  const ledger = {
    day,
    rows,
    faucet: add('faucet'),
    sink: add('sink'),
    /** 一次交易同时记两头（买：sink 金币 + faucet 物品不算钱） */
    trade(side, item, count, coins, note = '') {
      if (side === 'buy') add('sink')('buy', coins, `${item}×${count}`);
      else add('faucet')('sell', coins, `${item}×${count}`);
    },
    totals() {
      const by = { faucet: {}, sink: {} };
      let faucet = 0;
      let sink = 0;
      for (const r of rows) {
        by[r.type][r.category] = (by[r.type][r.category] || 0) + r.amount;
        if (r.type === 'faucet') faucet += r.amount; else sink += r.amount;
      }
      return { faucet, sink, net: faucet - sink, by };
    },
    /**
     * 日结。moneyTotal 传「全世界/她自己手上的钱」，用来算通胀率。
     * inflation = 净增 / 货币总量：连着几天 +3% 就该调阀门了。
     */
    close({ moneyTotal = 0 } = {}) {
      const t = ledger.totals();
      const money = Math.max(1, Number(moneyTotal) || 0);
      return {
        ...t,
        moneyTotal: money,
        inflation: t.net / money,
        /** 支出覆盖率：支出 / 收入，低于 0.5 说明「只赚不花」 */
        sinkRatio: t.faucet > 0 ? t.sink / t.faucet : 0,
      };
    },
  };
  return ledger;
}

/* ---------------------------------------------------------------- 配方小工具 */

export const recipeOf = (kind, name) => (kind === 'craft' ? CRAFT_RECIPES[name] : BUILD_RECIPES[name]) || null;

/** 这份材料表还差什么（空对象 = 够了） */
export function missingFor(bag = {}, need = {}) {
  const out = {};
  for (const [id, n] of Object.entries(need || {})) {
    const have = Number(bag[id] || 0);
    if (have < Number(n)) out[id] = Number(n) - have;
  }
  return out;
}

/** 建筑的基础维护档位（房子以外的摆放物默认不收维护费，避免「摆一格就掉钱」） */
export const upkeepKind = (type) => (UPKEEP[type] ? type : null);

/** 饱食度到 0 时服务端会让走路变慢，这里给上层一个提醒用 */
export const starving = (fullness) => Number(fullness) <= HUNGER.weakAt;
