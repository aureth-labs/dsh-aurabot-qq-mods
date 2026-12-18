import assert from 'node:assert/strict';
import { Solar } from 'lunar-javascript';
import mod from '../index.js';
import { LUNAR_FESTIVALS, matchLunarFestival } from './lunar-data.js';
import { SOLAR_FESTIVALS } from './solar-data.js';

const seen = [];
const api = {
  settings: () => ({ timezone: 'Asia/Shanghai', enableCountdown: true, dataSources: 'lunar-javascript + builtin-catalog' }),
  command: (command) => seen.push(command),
  sendText: (text) => seen.push(text),
  log: { info: () => {} }
};
await mod.setup(api);
const run = seen.find((c) => c && c.run).run;
const texts = () => seen.filter((x) => typeof x === 'string');

const runCase = (text) => {
  seen.length = 0;
  run(text);
  return texts().join('\n');
};

assert.equal(mod.id, 'festival-holiday-query');
assert.ok(seen.some((c) => c && c.name === '节日'));

const today = runCase('今天');
assert.match(today, /农历节日/);
assert.match(today, /公历固定节日\/纪念日/);
assert.match(today, /倒计时/);

const nationalDay = runCase('10-01');
assert.match(nationalDay, /国庆节/);
assert.match(nationalDay, /公历固定节日\/纪念日/);

const memorial = runCase('12-13');
assert.match(memorial, /国家公祭日/);
assert.match(memorial, /农历节日：无/);

const midAutumn = runCase('中秋');
assert.match(midAutumn, /农历/);
assert.match(midAutumn, /月饼|团圆/);

const next = runCase('下一个节日');
assert.match(next, /还有 \d+ 天/);

const countdown = runCase('国庆 倒计时');
assert.match(countdown, /国庆节还有 \d+ 天/);

// 农历节日换算：抽查几个年份的中秋与春节公历日期。
const findLunarSolar = (key, year) => {
  const item = LUNAR_FESTIVALS.find((f) => f.key === key);
  for (let t = Date.UTC(year, 0, 1); t <= Date.UTC(year, 11, 31); t += 86400000) {
    const solar = Solar.fromDate(new Date(t));
    if (solar.getYear() !== year) continue;
    if (matchLunarFestival(solar.getLunar(), item, solar.nextDay(1).getLunar())) return `${solar.getYear()}-${String(solar.getMonth()).padStart(2, '0')}-${String(solar.getDay()).padStart(2, '0')}`;
  }
  return null;
};
assert.equal(findLunarSolar('mid-autumn-festival', 2025), '2025-10-06');
assert.equal(findLunarSolar('mid-autumn-festival', 2026), '2026-09-25');
assert.equal(findLunarSolar('spring-festival', 2026), '2026-02-17');

assert.ok(SOLAR_FESTIVALS.some((f) => f.key === 'national-memorial-day' && f.month === 12 && f.day === 13));
console.log('festival-holiday-query self-test passed');
