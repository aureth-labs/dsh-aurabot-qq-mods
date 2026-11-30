import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  HUNGER, LIMITS, shoreGap, travelMinutes, clamp,
} from '../lib/data.mjs';
import { decay, bestFood, feed, drink, efficiency, dayPhase, isHungry } from '../lib/needs.mjs';
import { ACTIONS, ACTION_LIST_IDS, registryCoverage, deriveState, usableActions, blockReason } from '../lib/actions.mjs';
import { goalOf, makeAdviceCard, makeWishes, chooseWish, wishLine } from '../lib/wishes.mjs';
import { upkeep, chargeUpkeep, createLedger } from '../lib/economy.mjs';
import { simulate } from '../scripts/day-sim.mjs';

/* 注册表 -------------------------------------------------------------- */

test('动作注册表覆盖协议里的每一个动作，不多不少', () => {
  const cov = registryCoverage();
  assert.equal(cov.ok, true, `缺 ${cov.missing} / 多 ${cov.extra}`);
  assert.equal(Object.keys(ACTIONS).length, ACTION_LIST_IDS.length);
});

test('每个动作都有叙述、时长、失败码表', () => {
  for (const [id, a] of Object.entries(ACTIONS)) {
    assert.equal(typeof a.label, 'string', `${id} 缺 label`);
    assert.ok(a.time !== undefined, `${id} 缺 time`);
    assert.equal(typeof a.when, 'function', `${id} 缺 when`);
    assert.equal(typeof a.score, 'function', `${id} 缺 score`);
    assert.equal(typeof a.fail, 'object', `${id} 缺 fail`);
  }
});

/* 状态归一化 ---------------------------------------------------------- */

test('空感知不会炸，且给出安全的默认值', () => {
  const s = deriveState();
  assert.equal(s.fullness, HUNGER.max);
  assert.equal(s.coins, 0);
  assert.equal(s.rod, false);
  assert.equal(s.atShop, false);
  assert.ok(Number.isFinite(s.x) && Number.isFinite(s.z));
});

test('感知能正确映射成决策状态（钱包、饱食、柜台距离）', () => {
  const s = deriveState({
    env: { day: 2, minute: 9 * 60 },
    self: { x: 12, z: 56, fullness: 40 },
    shop: { wallet: 37, dist: 1.4 },
    inv: { bread: 1, wood: 6 },
    tools: { rod: true },
    houseCount: 1,
  });
  assert.equal(s.coins, 37);
  assert.equal(s.fullness, 40);
  assert.equal(s.atShop, true);
  assert.equal(s.hour, 9);
  assert.equal(s.bestFood.item, 'bread');
  assert.equal(s.sellableValue, 6);
  assert.equal(s.goal, undefined);      // goal 由愿望层注入，而不是状态层
});

/* 需求 ---------------------------------------------------------------- */

test('饱食度一天掉约 23 点，且不会被扣成负数', () => {
  assert.ok(Math.abs(decay(100, 1440) - 76.96) < 1e-6);
  assert.equal(decay(1, 1440), 0);
  assert.equal(decay(3, -5), 3);        // 时间倒退不扣
});

test('吃东西优先挑补得最多的，吃完封顶 100', () => {
  assert.equal(bestFood({ bread: 1, cake: 1 }).item, 'cake');
  const one = feed({ bread: 1, cake: 1 }, 90, 'cake');
  assert.equal(one.fullness, 100);
  assert.equal(one.left, 0);
  assert.equal(feed({}, 20), null);
  assert.equal(drink(98), HUNGER.max);
});

test('饿到 35% 以下才降效，10% 以下固定 0.55', () => {
  assert.equal(efficiency(50), 1);
  assert.equal(efficiency(35), 1);
  assert.equal(efficiency(10), 0.55);
  assert.ok(efficiency(20) > 0.55 && efficiency(20) < 1);
  assert.equal(isHungry(30), true);
  assert.equal(isHungry(35), false);
});

test('时段划分覆盖一天，且不会越界', () => {
  assert.equal(dayPhase(7 * 60).id, 'morning');
  assert.equal(dayPhase(13 * 60).id, 'noon');
  assert.equal(dayPhase(23 * 60).id, 'late');
  assert.equal(dayPhase(2 * 60).id, 'night');
  assert.equal(dayPhase(-60).id, 'late');       // 负数也按一天一圈算
});

/* 经济 ---------------------------------------------------------------- */

test('维护费按设施数量累加，并卡在当日收入的 15%', () => {
  const r = upkeep({ house: 2, planter: 8 }, 60);
  assert.equal(r.raw, 2 * 3 + 8 * 1);            // 14
  assert.equal(r.fee, 9);                        // 60 × 15%
  assert.equal(r.capped, true);
  // 收入高的时候不该反而多收
  assert.equal(upkeep({ house: 2, planter: 8 }, 1000).fee, 14);
  const r2 = upkeep({ house: 1 }, null);
  assert.equal(r2.fee, 3);
  assert.equal(r2.capped, false);
});

test('钱不够时维护费只欠不收，不没收东西', () => {
  const poor = chargeUpkeep(2, 9);
  assert.equal(poor.paid, 2);
  assert.equal(poor.owed, 7);
  assert.equal(poor.coins, 0);
});

test('日账本能算出净额、通胀率和支出覆盖', () => {
  const l = createLedger(1);
  l.faucet('sell', 30, 'wood');
  l.faucet('harvest', 10, 'wheat');
  l.sink('buy', 12, 'egg');
  l.sink('upkeep', 6, '屋');
  const c = l.close({ moneyTotal: 400 });
  assert.equal(c.faucet, 40);
  assert.equal(c.sink, 18);
  assert.equal(c.net, 22);
  assert.equal(c.inflation, 22 / 400);
  assert.equal(c.sinkRatio, 18 / 40);
});

/* 愿望 ---------------------------------------------------------------- */

test('饿了且有存粮时，第一愿望是吃', () => {
  const s = { ...deriveState({ self: { x: 0, z: 0, fullness: 20 }, inv: { bread: 2 } }) };
  const g = goalOf(s);
  assert.equal(g.id, 'feed');
  const w = makeWishes({ ...s, goal: g }, { now: 600 });
  assert.equal(w[0].action, 'eat');
  assert.ok(w[0].score > 60);
});

test('没房没木头时，目标是攒木头并指向森林', () => {
  const s = deriveState({ self: { fullness: 80 }, houseCount: 0, inv: { wood: 3 } });
  const g = goalOf(s);
  assert.equal(g.id, 'wood');
  assert.equal(g.zone, 'forest');
});

test('主人建议只是加权：做不成的建议会被记录成「没听」，而不是硬塞', () => {
  const s = { ...deriveState({ self: { x: 0, z: 0, fullness: 30 }, inv: { bread: 1 } }), goal: { id: 'feed' } };
  const card = makeAdviceCard('你去钓鱼吧', { now: 600, weight: 3 });
  const choice = chooseWish(s, { now: 600, advice: [card] });
  assert.equal(choice.wish.action, 'eat');
  const ref = choice.refused.find((r) => r.text === '你去钓鱼吧');
  assert.ok(ref, '应该记录拒绝');
  assert.equal(ref.code, 'BLOCKED');
  assert.ok(ref.because.includes('鱼竿'), ref.because);
  assert.ok(wishLine(choice).includes('没听'));
  // 鱼竿都没有，fish 连候选都不该出现
  assert.equal(usableActions(s, { now: 600 }).some((x) => x.id === 'fish'), false);
});

test('建议过期后不再影响选择', () => {
  const s = { ...deriveState({ self: { fullness: 80 }, inv: {} }) };
  const card = makeAdviceCard('去盖章', { now: 0, ttlMin: 60 });
  // ttl 是分钟：61 分钟之后才算过期（之前这里按毫秒算，卡 60 毫秒就死了）
  const choice = chooseWish(s, { now: 61 * 60_000, advice: [card] });
  assert.equal(choice.refused[0].code, 'EXPIRED');
});

test('做不成的动作能说清原因（钱不够 / 没鱼竿）', () => {
  const s = deriveState({ self: { x: 12, z: 56, fullness: 20 }, shop: { wallet: 2, dist: 1 } });
  assert.ok(/金币/.test(blockReason('buy', s)));
  const s2 = deriveState({ self: { x: 0, z: 0 } });
  assert.ok(/鱼竿/.test(blockReason('fish', s2)));
});

/* 工具函数 ------------------------------------------------------------ */

test('坐标与距离：世界边界内夹住，走位时间有下限', () => {
  assert.equal(clamp(200, -LIMITS.bound, LIMITS.bound), LIMITS.bound);
  assert.equal(travelMinutes(0, 0, 0, 0), 1);
  assert.ok(travelMinutes(0, 0, 20, 0) > 1);
  assert.ok(shoreGap(34, -30) > 0);              // 湖心不在水岸带上
  assert.ok(shoreGap(34, -4) <= 8);              // 离湖心 26 米 ≈ 岸边
});

/* 世界回放 ------------------------------------------------------------ */

test('一周生活原型：三天的账本对得上，且她没有卡死在穷循环里', () => {
  const r = simulate({ days: 3, seed: 7, quiet: true });
  assert.ok(Number.isFinite(r.coins) && r.coins >= 0, '金币不能为负');
  assert.equal(r.days, 3);
  assert.ok(r.story.length > 10, '至少要有十几条动作');
  assert.ok(r.houses >= 1, '三天内应该盖起一间屋');
  assert.ok(Number.isFinite(r.net) && Number.isFinite(r.sinkRatio));
  // 账本净额 = 收入 − 支出，且最后一天不会凭空多钱
  assert.equal(r.net, r.faucet - r.sink);
  for (const row of r.story) {
    assert.ok(row.label, '每条记录都要有动作名');
    assert.ok(!/NaN|undefined/.test(row.note || ''), `叙述里混进了空值：${row.note}`);
  }
});

test('回放是确定性的：同 seed 同结果', () => {
  const a = simulate({ days: 2, seed: 11, quiet: true });
  const b = simulate({ days: 2, seed: 11, quiet: true });
  assert.equal(a.coins, b.coins);
  assert.equal(a.story.length, b.story.length);
});
