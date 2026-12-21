import { writeFile, rename, mkdir, unlink } from 'node:fs/promises';
import { preserveFailedPreference, readPreference } from './preference-file.mjs';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { pinyin } from '../vendor/pinyin-pro/index.mjs';

const fold = text => text.normalize('NFKC').toLowerCase().normalize('NFD').replace(/u\u0308/g, 'v').replace(/[\u0300\u0301\u0304\u030c]/g, '');
const readingOf = text => fold(text).trim().replace(/[0-5]/g, ' ').replace(/[\s'’-]+/g, ' ').trim();
const latinName = text => /^[a-z]+(?:[ '’-]+[a-z]+)*$/.test(fold(text));
export const wakePinyin = text => latinName(text) ? readingOf(text)
  : pinyin(text, { toneType: 'none', type: 'array', v: true }).join(' ').toLowerCase();

const isHan = text => /^[\p{Script=Han}]+$/u.test(text);

function validateReading(reading, name) {
  if (typeof reading !== 'string') throw new Error('称呼读音必须是文字。');
  if (!reading.trim()) return '';
  const normalized = readingOf(reading);
  const automatic = wakePinyin(name);
  if (isHan(name) && normalized === automatic.replaceAll(' ', '')) return automatic;
  if (!isHan(name) || normalized.split(' ').length !== [...name].length || !/^[a-z]+(?: [a-z]+)*$/.test(normalized)) {
    throw new Error('称呼读音请为每个汉字填写一个无声调拼音，用空格分隔。');
  }
  return normalized;
}

export function wakeReadings({ names, primaryPinyin, pronunciations }) {
  return names.map((name, index) => pronunciations?.[index] || (index === 0 && primaryPinyin) || wakePinyin(name));
}

export const DEFAULT_WAKE_CONFIG = Object.freeze({
  names: Object.freeze(['小伴']),
  greetingNames: Object.freeze([]),
  acknowledgement: '我在',
});

export function validateWakeConfig(value) {
  if (!value || !Array.isArray(value.names) || !Array.isArray(value.greetingNames) ||
      !value.names.length || value.names.length + value.greetingNames.length > 30) throw new Error('请填写有效的家庭称呼，最多30个。');
  const names = value.names.map(v => typeof v === 'string' ? v.trim() : '');
  const greetingNames = value.greetingNames.map(v => typeof v === 'string' ? v.trim() : '');
  const all = [...names, ...greetingNames];
  if (all.some(v => !/^[\p{L}\p{N}]{2,16}$/u.test(v) &&
    !(v.length <= 40 && latinName(v) && /^[a-z]{2,16}$/.test(readingOf(v).replaceAll(' ', '')))) || new Set(all).size !== all.length) {
    throw new Error('称呼需为2至16个文字或数字，且不能重复。');
  }
  const reply = value.acknowledgement;
  if (reply !== undefined && (typeof reply !== 'string' || reply.trim().length > 160)) {
    throw new Error('称呼应答最多160字。');
  }
  if (value.pronunciations !== undefined) {
    if (!Array.isArray(value.pronunciations) || value.pronunciations.length !== names.length) {
      throw new Error('请用逗号分隔读音，与称呼逐项对应。');
    }
  }
  const pronunciations = value.pronunciations?.map((reading, index) => {
    if (reading === wakePinyin(names[index])) return '';
    return validateReading(reading, names[index]);
  });
  const primaryPinyin = value.pronunciations === undefined ? validateReading(value.primaryPinyin ?? '', names[0]) : '';
  return { names, greetingNames, acknowledgement: reply?.trim() || DEFAULT_WAKE_CONFIG.acknowledgement,
    ...(pronunciations?.some(Boolean) ? { pronunciations } : {}),
    ...(primaryPinyin ? { primaryPinyin } : {}) };
}

export class WakePreference {
  constructor(file) { this.file = file; this.value = validateWakeConfig(DEFAULT_WAKE_CONFIG); this.queue = Promise.resolve(); }
  get() {
    const { names, greetingNames, pronunciations } = this.value;
    return { ...this.value, names: [...names], greetingNames: [...greetingNames],
      ...(pronunciations ? { pronunciations: [...pronunciations] } : {}) };
  }
  async open() {
    const result = await readPreference(this.file, '家庭称呼', data => {
      if (data?.schema !== 1) throw new Error();
      return validateWakeConfig(data);
    });
    this.value = result.value ?? validateWakeConfig(DEFAULT_WAKE_CONFIG);
    this.error = result.error;
    this.saved = result.value !== undefined;
    return this.get();
  }
  save(value, expected) {
    let next, baseline;
    try {
      next = validateWakeConfig(value);
      if (expected !== undefined) baseline = JSON.stringify(validateWakeConfig(expected));
    } catch (error) { return Promise.reject(error); }
    const operation = this.queue.then(async () => {
      if (baseline !== undefined && baseline !== JSON.stringify(this.value)) {
        throw Object.assign(new Error('称呼设置已更新，请核对后再保存。'), { code: 'WAKE_SETTINGS_CHANGED' });
      }
      if (value.acknowledgement === undefined) next.acknowledgement = this.value.acknowledgement;
      if (value.pronunciations === undefined) {
        if (this.value.pronunciations) {
          const readings = next.names.map(name => this.value.pronunciations[this.value.names.indexOf(name)] || '');
          if (value.primaryPinyin !== undefined) readings[0] = next.primaryPinyin || '';
          if (readings.some(Boolean)) next.pronunciations = readings;
          delete next.primaryPinyin;
        }
        if (value.primaryPinyin === undefined && next.names[0] === this.value.names[0] && this.value.primaryPinyin) next.primaryPinyin = this.value.primaryPinyin;
      }
      const temporary = this.file + '.tmp-' + randomUUID();
      try {
        await mkdir(dirname(this.file), { recursive: true });
        await writeFile(temporary, JSON.stringify({ schema: 1, ...next }), { mode: 0o600, flag: 'wx' });
        await preserveFailedPreference(this.file, this.error);
        await rename(temporary, this.file);
      } catch {
        await unlink(temporary).catch(() => {});
        throw new Error('家庭称呼设置未能保存，原设置保持不变。');
      }
      this.value = next;
      this.error = undefined;
      this.saved = true;
      return this.get();
    });
    this.queue = operation.catch(() => {});
    return operation;
  }
}

export function matchWakePrefix(clean, value = DEFAULT_WAKE_CONFIG) {
  const match = describeWakeMatch(clean, value);
  return match.matched ? [match.prefix] : null;
}

const compact = text => String(text || '').replace(/[\s，。！？、,.!?：:]/g, '');

// A cloud transcript can join the tail of previous audio to a repeated request.
// Require an earlier, independently valid invocation, never just a name in conversation.
export function describeRecordWake(record, records, config) {
  const clean = compact(record.query);
  const normal = describeWakeMatch(record.query, config);
  if (normal.matched || !clean.includes('播放')) return normal;
  for (const prior of records) {
    const age = record.time - prior.time;
    if (age <= 0 || age > 30000) continue;
    const request = compact(prior.query);
    if (!request || !clean.endsWith(request)) continue;
    const extra = clean.slice(0, -request.length);
    if (!/^(?:[啊呀哎诶嗯哦喂]{1,4}|\p{Script=Han}{4})$/u.test(extra)) continue;
    // Keep negations, conditions, quotations and requests about another speaker intact.
    if (/[我你他她它不别没勿让叫说问听喊想请给帮要禁停莫否未句例]|取消|拒绝|关闭|如果|假如|假设|倘若|万一|除非|曾经|刚才|昨天|看到|撤销|终止|打断|阻止|而是|比如/u.test(extra)) continue;
    const match = describeWakeMatch(prior.query, config);
    if (!match.matched || !/^播放.+/u.test(request.slice(match.prefix.length))) continue;
    return { ...match, prefix: extra + match.prefix, skippedPrefix: [...extra].length };
  }
  return normal;
}

// Keep separators until after testing the word boundary. The command parser
// consumes the original spelling, including accents, tone digits and hyphens.
function latinPrefix(raw, reading, joinedAlias) {
  const target = reading.replaceAll(' ', '');
  if (!/^[a-z]+$/.test(target)) return null;
  const boundaries = new Set();
  let size = 0;
  for (const syllable of reading.split(' ')) boundaries.add(size += syllable.length);
  let at = 0, consumed = 0;
  while (consumed < target.length) {
    const part = /^[\p{Script=Latin}\p{M}]+/u.exec(raw.slice(at))?.[0];
    if (!part) return null;
    const letters = fold(part);
    if (!letters || !target.startsWith(letters, consumed)) return null;
    const start = consumed;
    consumed += letters.length;
    at += part.length;
    const tone = /^[0-5０-５]/u.test(raw.slice(at));
    if (tone) {
      if ([...boundaries].some(end => start < end && end < consumed)) return null;
      at++;
    }
    if (consumed === target.length) break;
    if (!joinedAlias && !boundaries.has(consumed)) return null;
    const separator = /^[\s'’\-]+/u.exec(raw.slice(at))?.[0];
    if (!separator && !tone) return null;
    at += separator?.length || 0;
  }
  if (/^(?:[\p{Script=Latin}\p{M}\p{N}_@'’\-]|[.．][a-z0-9])/iu.test(raw.slice(at))) return null;
  return compact(raw.slice(0, at));
}

export function describeWakeMatch(query, value = DEFAULT_WAKE_CONFIG) {
  const raw = String(query || '');
  const clean = compact(raw);
  const config = validateWakeConfig(value);
  const { names } = config;
  const readings = wakeReadings(config);
  const groups = new Map();
  const aliases = new Map();
  for (const [index, name] of names.entries()) {
    const reading = readings[index];
    if (latinName(name)) {
      aliases.set(reading.replaceAll(' ', ''), index);
      continue;
    }
    const length = [...name].length;
    if (!groups.has(length)) groups.set(length, { exact: new Map(), phonetic: new Map() });
    const { exact, phonetic } = groups.get(length);
    exact.set(name, reading);
    if (isHan(name) && !phonetic.has(reading)) phonetic.set(reading, name);
  }
  const lengths = [...groups.keys()].sort((a, b) => b - a);
  for (const hardware of ['小爱同学', '你好小爱', '']) {
    if (!clean.startsWith(hardware)) continue;
    const tail = clean.slice(hardware.length);
    for (const greeting of ['你好', '您好', '嗨', '']) {
      if (!tail.startsWith(greeting)) continue;
      const rest = tail.slice(greeting.length);
      const spoken = [...rest];
      if (/^\p{Script=Latin}/u.test(rest)) {
        let at = 0, skip = hardware.length + greeting.length;
        while (at < raw.length && (skip || !compact(raw[at]))) {
          if (compact(raw[at])) skip--;
          at++;
        }
        let best;
        for (const [i, name] of names.entries()) {
          const alias = latinName(name);
          if (!isHan(name) && !alias) continue;
          const reading = readings[i];
          const heard = latinPrefix(raw.slice(at), reading, alias && !reading.includes(' '));
          if (heard && (!best || heard.length > best.length)) best = { length: heard.length, name, reading, heard };
        }
        if (best) return { matched: true, prefix: hardware + greeting + best.heard,
          name: best.name, heardPinyin: best.reading, targetPinyin: best.reading };
      }
      let bestHan;
      for (const length of lengths) {
        if (spoken.length < length) continue;
        const heard = spoken.slice(0, length).join('');
        const heardPinyin = wakePinyin(heard);
        const { exact, phonetic } = groups.get(length);
        const name = exact.has(heard) ? heard : isHan(heard) ? phonetic.get(heardPinyin) : undefined;
        if (name) {
          bestHan = { matched: true, prefix: hardware + greeting + heard, name, heardPinyin, targetPinyin: exact.get(name) };
          break;
        }
      }
      if (aliases.size && /^\p{Script=Han}/u.test(rest)) {
        const max = Math.min(16, [...rest.match(/^\p{Script=Han}+/u)[0]].length);
        for (let n = max; n >= 2 && n > (bestHan ? bestHan.prefix.length - hardware.length - greeting.length : 0); n--) {
          const heard = spoken.slice(0, n).join('');
          const heardPinyin = wakePinyin(heard);
          const i = aliases.get(heardPinyin.replaceAll(' ', ''));
          if (i !== undefined) return { matched: true, prefix: hardware + greeting + heard, name: names[i], heardPinyin, targetPinyin: readings[i] };
        }
      }
      if (bestHan) return bestHan;
    }
  }
  const spoken = clean.replace(/^(?:小爱同学|你好小爱)/u, '').replace(/^(?:你好|您好|嗨)/u, '');
  return { matched: false, heardPinyin: wakePinyin([...spoken].slice(0, [...names[0]].length).join('')),
    targetPinyin: [...new Set(readings)].join('，') };
}
