import { Lunar, Solar } from 'lunar-javascript';
import { LUNAR_FESTIVALS, matchLunarFestival } from './lib/lunar-data.js';
import { SOLAR_FESTIVALS } from './lib/solar-data.js';

const MODULE_ID = 'festival-holiday-query';
const DAY_MS = 86400000;
const DATE_RE = /^(\d{1,2})[-/.月](\d{1,2})(?:日)?$/;
const TIMEZONE_HINT_RE = /^UTC([+-])(\d{1,2})(?::?(\d{2}))?$/;

const DEFAULTS = {
  timezone: 'Asia/Shanghai',
  enableCountdown: true,
  dataSources: 'lunar-javascript + builtin-catalog'
};

function parseTimezone(value) {
  const raw = String(value || '').trim();
  if (!raw || raw.toLowerCase() === 'auto') return undefined;
  const utc = raw.match(TIMEZONE_HINT_RE);
  if (utc) {
    const sign = utc[1] === '-' ? -1 : 1;
    const hours = Math.min(23, Number(utc[2]));
    const minutes = Math.min(59, Number(utc[3] || 0));
    return sign * (hours * 60 + minutes);
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: raw });
    return raw;
  } catch {
    return undefined;
  }
}

function todayParts(timezone) {
  if (typeof timezone === 'number') {
    const shifted = new Date(Date.now() + timezone * 60000);
    return {
      year: shifted.getUTCFullYear(),
      month: shifted.getUTCMonth() + 1,
      day: shifted.getUTCDate()
    };
  }
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone || 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit'
  }).formatToParts(new Date());
  const read = (type) => Number(parts.find((p) => p.type === type).value);
  return { year: read('year'), month: read('month'), day: read('day') };
}

function solarDate(year, month, day) {
  return Solar.fromYmd(year, month, day);
}

function lunarFor(solar) {
  return solar.getLunar();
}

function isLeapYear(year) {
  return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
}

function daysInMonth(year, month) {
  if (month === 2) return isLeapYear(year) ? 29 : 28;
  return [4, 6, 9, 11].includes(month) ? 30 : 31;
}

function parseDateArg(text) {
  const raw = String(text || '').trim();
  if (!raw || raw === '今天' || raw.toLowerCase() === 'today' || raw === '今日') {
    return { kind: 'today', month: null, day: null };
  }
  if (raw.toLowerCase() === '明天' || raw.toLowerCase() === 'tomorrow') {
    return { kind: 'offset', offset: 1 };
  }
  const match = raw.match(DATE_RE);
  if (match) {
    const month = Number(match[1]);
    const day = Number(match[2]);
    if (month < 1 || month > 12 || day < 1 || day > daysInMonth(2001, month)) return null;
    return { kind: 'md', month, day };
  }
  return null;
}

function formatLunarDate(solar) {
  const lunar = lunarFor(solar);
  return `农历${lunar.getMonthInChinese()}月${lunar.getDayInChinese()}`;
}

function solarFixedOn(solar) {
  const month = solar.getMonth();
  const day = solar.getDay();
  return SOLAR_FESTIVALS.filter((f) => f.month === month && f.day === day);
}

function lunarOn(solar) {
  const lunar = lunarFor(solar);
  const tomorrow = solar.nextDay(1);
  const tomorrowLunar = tomorrow ? tomorrow.getLunar() : null;
  return LUNAR_FESTIVALS.filter((f) => matchLunarFestival(lunar, f, tomorrowLunar));
}

// 按目标公历日期查询：农历节日经 Lunar 转换后匹配，公历固定节日按 MM-DD 匹配。
function findByDate(year, month, day) {
  const solar = solarDate(year, month, day);
  return {
    year, month, day,
    dateLabel: `${year}年${month}月${day}日（${formatLunarDate(solar)}）`,
    lunar: lunarOn(solar),
    solar: solarFixedOn(solar)
  };
}

function catalog() {
  return [
    ...LUNAR_FESTIVALS.map((f) => ({ ...f, group: 'lunar' })),
    ...SOLAR_FESTIVALS.map((f) => ({ ...f, group: 'solar' }))
  ];
}

// 从基准日逐日向前扫描，找到该节日的下一次公历日期。
// 农历节日用 Lunar 转换后匹配，公历固定节日直接按 MM-DD 匹配。
function nextOccurrence(item, from, years) {
  const year = from.year ?? from.getYear();
  const month = from.month ?? from.getMonth();
  const day = from.day ?? from.getDay();
  const start = Date.UTC(year, month - 1, day);
  const end = Date.UTC(year + years, month - 1, day);
  for (let time = start; time <= end; time += DAY_MS) {
    const solar = Solar.fromDate(new Date(time));
    if (item.group === 'lunar') {
      const tomorrowLunar = solar.nextDay(1).getLunar();
      if (matchLunarFestival(solar.getLunar(), item, tomorrowLunar)) return solar;
    } else if (solar.getMonth() === item.month && solar.getDay() === item.day) {
      return solar;
    }
  }
  return null;
}

function solarOrdinal(solar) {
  return solar.getYear() * 10000 + solar.getMonth() * 100 + solar.getDay();
}

function nextFestival(from, includeLunar = true) {
  const all = includeLunar ? catalog() : catalog().filter((f) => f.group === 'solar');
  let best = null;
  for (const item of all) {
    const solar = nextOccurrence(item, from, 3);
    if (!solar) continue;
    if (!best || solarOrdinal(solar) < solarOrdinal(best.date)) best = { item, date: solar };
  }
  return best;
}

function diffDays(fromSolar, toSolar) {
  const a = Date.UTC(fromSolar.getYear(), fromSolar.getMonth() - 1, fromSolar.getDay());
  const b = Date.UTC(toSolar.getYear(), toSolar.getMonth() - 1, toSolar.getDay());
  return Math.round((b - a) / DAY_MS);
}

function findByName(name) {
  const needle = String(name || '').trim().toLowerCase();
  if (!needle) return [];
  const exact = catalog().filter((f) => f.name.toLowerCase() === needle || f.key.toLowerCase() === needle);
  if (exact.length) return exact;
  return catalog().filter((f) => f.name.toLowerCase().includes(needle) || f.key.toLowerCase().includes(needle));
}

function formatFestivalLine(item, solar) {
  const type = item.group === 'lunar' ? '农历' : '公历';
  const date = `${solar.getMonth()}月${solar.getDay()}日`;
  return `${item.name}（${type} ${date}）：${item.origin}`;
}

function renderDateResult(result, countdown, fromSolar) {
  const lines = [`【${result.dateLabel}】`];
  lines.push(result.lunar.length ? '农历节日：' : '农历节日：无');
  for (const f of result.lunar) lines.push(`  · ${f.name}：${f.origin}`);
  lines.push(result.solar.length ? '公历固定节日/纪念日：' : '公历固定节日/纪念日：无');
  for (const f of result.solar) lines.push(`  · ${f.name}：${f.origin}`);
  if (countdown) {
    const targetSolar = solarDate(result.year, result.month, result.day);
    const delta = diffDays(fromSolar, targetSolar);
    if (delta === 0) lines.push('倒计时：就是今天');
    else if (delta > 0) lines.push(`倒计时：还有 ${delta} 天`);
    else lines.push(`倒计时：已过去 ${-delta} 天`);
  }
  return lines.join('\n');
}

function help() {
  return [
    '节日与纪念日查询（农历 / 公历分开显示）',
    '/节日 今天              查今天的节日',
    '/节日 10-01             查指定公历日期的节日',
    '/节日 中秋              按名称查日期与来历',
    '/节日 下一个节日         查下一个节日（默认含农历）',
    '/节日 国庆 倒计时        查某节日还有几天',
    '/节日历 10-01           同上（别名）',
    '配置：时区、是否开启倒计时、数据来源见模块面板。'
  ].join('\n');
}

function handle(text, settings, today) {
  const raw = String(text || '').trim();
  const args = raw.split(/\s+/);
  const first = args[0] || '';
  const lower = first.toLowerCase();
  const from = solarDate(today.year, today.month, today.day);
  const enableCountdown = settings.enableCountdown !== false;

  if (!raw || ['help', '帮助', '-h', '--help'].includes(lower)) return help();

  if (lower === '下一个节日' || lower === 'next') {
    if (!enableCountdown) return '倒计时功能已在模块设置中关闭。';
    const found = nextFestival(from, true);
    if (!found) return '没有找到下一个节日。';
    return `下一个节日：${formatFestivalLine(found.item, found.date)}\n还有 ${diffDays(from, found.date)} 天。`;
  }

  const dateSpec = parseDateArg(first);
  if (dateSpec && !args.slice(1).some((a) => /倒计时|countdown/i.test(a))) {
    let year = today.year;
    let month;
    let day;
    if (dateSpec.kind === 'today') {
      month = today.month;
      day = today.day;
    } else if (dateSpec.kind === 'offset') {
      const shifted = new Date(Date.UTC(today.year, today.month - 1, today.day + dateSpec.offset));
      year = shifted.getUTCFullYear();
      month = shifted.getUTCMonth() + 1;
      day = shifted.getUTCDate();
    } else {
      month = dateSpec.month;
      day = dateSpec.day;
      const thisYear = solarDate(year, month, day);
      const ordinal = (s) => s.getYear() * 10000 + s.getMonth() * 100 + s.getDay();
      if (ordinal(thisYear) < ordinal(from)) year += 1;
    }
    return renderDateResult(findByDate(year, month, day), enableCountdown, from);
  }

  const joined = raw.replace(/\s+/g, '');
  const countdownMatch = joined.match(/^(.*?)(倒计时|countdown)$/i);
  if (countdownMatch) {
    if (!enableCountdown) return '倒计时功能已在模块设置中关闭。';
    const query = countdownMatch[1].trim();
    if (!query) return '请写明要查哪个节日，例如：/节日 国庆 倒计时';
    const matches = findByName(query);
    if (!matches.length) return `没找到名为「${query}」的节日。`;
    let best = null;
    for (const item of matches) {
      const solar = nextOccurrence(item, from, 3);
      if (!solar) continue;
      if (!best || solarOrdinal(solar) < solarOrdinal(best.date)) best = { item, date: solar };
    }
    if (!best) return `没找到「${query}」未来三年的日期。`;
    const delta = diffDays(from, best.date);
    if (delta === 0) return `${best.item.name}就是今天（${best.date.getMonth()}月${best.date.getDay()}日）。`;
    return `${best.item.name}还有 ${delta} 天（${best.date.getYear()}年${best.date.getMonth()}月${best.date.getDay()}日，${best.item.group === 'lunar' ? '农历' : '公历'}）。`;
  }

  const nameMatches = findByName(joined);
  if (!nameMatches.length) {
    return `没找到「${raw}」。试试 /节日 今天、/节日 10-01、/节日 中秋 或 /节日 帮助。`;
  }
  const lines = [];
  for (const item of nameMatches.slice(0, 5)) {
    const solar = nextOccurrence(item, from, 3);
    if (!solar) continue;
    const type = item.group === 'lunar' ? '农历' : '公历固定';
    lines.push(`${item.name}（${type}）：下一次 ${solar.getYear()}年${solar.getMonth()}月${solar.getDay()}日。${item.origin}`);
  }
  return lines.length ? lines.join('\n') : `找到「${raw}」，但未来三年没有对应日期。`;
}

export default {
  id: MODULE_ID,
  name: '节日与纪念日查询',
  version: '1.0.0',
  api: 1,
  description: '农历节日与公历纪念日分开维护、分开展示；支持按日期查、按名称查与倒计时。',
  defaults: DEFAULTS,
  settings: [
    { key: 'timezone', label: '时区', type: 'text', placeholder: 'Asia/Shanghai', hint: '用于判断“今天”与倒计时基准日；支持 IANA 时区名或 UTC+8 写法。' },
    { key: 'enableCountdown', label: '开启倒计时', type: 'switch', hint: '关闭后“下一个节日 / 某节日倒计时”不会返回结果。' },
    {
      key: 'dataSources', label: '数据来源', type: 'select',
      options: [
        { value: 'lunar-javascript + builtin-catalog', label: '内置节日表 + lunar-javascript（推荐）' },
        { value: 'builtin-catalog', label: '仅内置节日表（不展示农历换算）' }
      ],
      hint: '本模块不访问网络；农历换算依赖 lunar-javascript，节日与来历来自内置数据表。'
    }
  ],

  async setup(api) {
    const config = api.settings?.() || {};
    const settings = { ...DEFAULTS, ...config };
    const tz = parseTimezone(settings.timezone);
    const today = todayParts(tz === undefined ? DEFAULTS.timezone : tz);

    const run = (text) => {
      api.sendText(handle(text, settings, today));
      return null;
    };

    api.command({
      name: '节日',
      aliases: ['节日历', 'festival', 'holiday'],
      desc: '查节日：今天 / MM-DD / 名称 / 下一个节日 / 名称 倒计时',
      run
    });

    api.log?.info?.(`[${MODULE_ID}] ready`, {
      timezone: settings.timezone,
      countdown: settings.enableCountdown !== false,
      dataSources: settings.dataSources
    });
  }
};
