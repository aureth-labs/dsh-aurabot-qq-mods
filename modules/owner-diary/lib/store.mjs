import { readFileSync, readdirSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { validTime } from './material.mjs'

export const validId = id => /^[1-9]\d{0,14}$/.test(id)

function validRows(rows) {
  return Array.isArray(rows) && rows.length <= 100 && rows.every(row =>
    ['主人', '机器人'].includes(row?.speaker) && typeof row.text === 'string' && row.text.length <= 320)
}

export function openStore(api) {
  const root = api.dataDir()
  const plans = new Map()
  const fileOf = chatId => join(root, chatId.replace(':', '-') + '.json')

  for (const file of readdirSync(root)) {
    if (/^(private|group)-[1-9]\d{0,14}\.json\.tmp$/.test(file)) {
      unlinkSync(join(root, file))
      continue
    }
    const match = /^(private|group)-([1-9]\d{0,14})\.json$/.exec(file)
    if (!match) continue
    const chatId = match[1] + ':' + match[2]
    try {
      const plan = JSON.parse(readFileSync(fileOf(chatId), 'utf8'))
      if (plan.chatId !== chatId || !validId(plan.owner) || !validTime(plan.at)
        || (match[1] === 'private' && plan.owner !== match[2])
        || !Number.isSafeInteger(plan.since) || !plan.days || Array.isArray(plan.days)
        || typeof plan.days !== 'object' || !Object.values(plan.days).every(validRows)) {
        throw new Error('invalid plan')
      }
      plans.set(chatId, plan)
    } catch {
      api.log.warn('主人日记跳过了损坏的会话文件，请在原会话重新设置。')
    }
  }

  function save(plan) {
    const file = fileOf(plan.chatId)
    const temp = file + '.tmp'
    try {
      writeFileSync(temp, JSON.stringify(plan), { mode: 0o600, flag: 'wx' })
      renameSync(temp, file)
    } catch (err) {
      try { unlinkSync(temp) } catch { /* 可能尚未创建 */ }
      throw err
    }
    plans.set(plan.chatId, plan)
  }

  function remove(chatId) {
    plans.delete(chatId)
    const file = fileOf(chatId)
    for (const name of [file, file + '.tmp']) {
      try { unlinkSync(name) } catch (err) { if (err.code !== 'ENOENT') throw err }
    }
  }

  return { plans, save, remove }
}
