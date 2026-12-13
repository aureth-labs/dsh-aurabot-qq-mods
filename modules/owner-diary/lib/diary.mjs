import { calendar, excerpt, formatDiary, request, rowLimit, validTime } from './material.mjs'
import { openStore, validId } from './store.mjs'

const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))
const usage = '发送 /主人日记 设置 [HH:mm] 预览计划，或用 /主人日记 关闭 停止记录并清除本会话素材。'

function scopeOf(msg) {
  if (msg.kind === 'private' && msg.chatId === 'private:' + msg.userId) return '私聊'
  if (msg.kind === 'group' && validId(msg.groupId) && msg.chatId === 'group:' + msg.groupId) {
    return '群' + msg.groupId
  }
}

export function createDiary(api, now = Date.now) {
  const { plans, save, remove } = openStore(api)
  const pending = new Map()
  const running = new Set()
  let disposed = false

  function current(plan) {
    return !disposed && plans.get(plan.chatId) === plan && api.isOwner(plan.owner)
  }

  function refresh() {
    const { today, yesterday } = calendar(now())
    for (const [id, draft] of pending) {
      if (draft.expires <= now() || !api.isOwner(draft.owner)) pending.delete(id)
    }
    const limit = rowLimit(api.settings())
    for (const [id, plan] of plans) {
      if (!api.isOwner(plan.owner)) {
        remove(id)
        continue
      }
      let changed = false
      for (const [day, rows] of Object.entries(plan.days)) {
        if (day !== today && day !== yesterday) {
          delete plan.days[day]
          changed = true
        } else if (rows.length > limit) {
          plan.days[day] = rows.slice(-limit)
          changed = true
        }
      }
      if (changed) save(plan)
    }
  }

  function command(arg, msg) {
    if (disposed || !validId(msg?.userId) || !api.isOwner(msg.userId)) return ''
    if (msg.raw?.simulated) return '模拟测试不会更改日记计划。' + usage
    const scope = scopeOf(msg)
    if (!scope) return ''
    const id = msg.chatId
    const owner = String(msg.userId)
    refresh()
    const plan = plans.get(id)
    const draft = pending.get(id)
    const input = arg.trim()
    if (input === '关闭') {
      pending.delete(id)
      remove(id)
      return '已关闭' + scope + '日记，并清除本会话的计划和素材。'
    }
    const setup = /^设置(?:\s+(\S+))?$/.exec(input)
    if (setup) {
      const at = setup[1] ?? api.settings().defaultTime
      if (!validTime(at)) return '请填写北京时间 HH:mm，例如 /主人日记 设置 08:30。'
      const confirm = '确认 ' + at + ' ' + scope
      pending.set(id, { owner, at, confirm, expires: now() + 300_000 })
      const source = msg.kind === 'group' ? '只取主人在本群的发言，日记全群可见' : '只取本次私聊的双方对话，日记仅发给你'
      return [
        scope + '日记，每天北京时间 ' + at + ' 发送前一天的日记。',
        source + '。聊天片段会暂存本机并交给宿主配置的模型。',
        '请在 5 分钟内在这里发送 /主人日记 ' + confirm,
      ].join('\n')
    }
    if (input.startsWith('确认')) {
      if (!draft || draft.owner !== owner || input !== draft.confirm) {
        return '确认已过期或时间、范围不匹配，请重新发送 /主人日记 设置。'
      }
      // 换一个计划对象，旧计划即使还在等模型也不能再发。
      save({ ...plan, chatId: id, owner, at: draft.at, since: plan?.since ?? now(), days: plan?.days ?? {} })
      pending.delete(id)
      return '已开启' + scope + '日记，每天北京时间 ' + draft.at + ' 发送前一天的日记，无素材时跳过。'
    }
    if (input && input !== '状态') return usage
    const status = plan ? '已开启，每天北京时间 ' + plan.at + ' 发送前一天的日记。' : '未开启。'
    return [scope + '日记' + status, plan?.result, draft && '待确认：/主人日记 ' + draft.confirm, usage].filter(Boolean).join('\n')
  }

  function record(row) {
    const plan = plans.get(row?.chatId)
    if (!plan || !current(plan)) return
    const time = now()
    const part = excerpt(row, plan, time)
    if (!part) return
    const day = calendar(row.t).today
    const { today, yesterday } = calendar(time)
    if ((day !== today && day !== yesterday) || plan.attempted === day) return
    const rows = plan.days[day] ?? []
    plan.days[day] = [...rows, part].slice(-rowLimit(api.settings()))
    save(plan)
  }

  function due(plan, day) {
    if (!current(plan) || plan.attempted === day) return false
    const { yesterday, time } = calendar(now())
    const delay = minutes(time) - minutes(plan.at)
    return day === yesterday && delay >= 0 && delay < 5
  }

  async function deliver(plan, day) {
    const rows = plan.days[day]
    if (running.has(plan.chatId) || !rows?.length || !due(plan, day)) return
    if (!rows.some(row => row.speaker === '主人')) return
    if (plan.retry?.day === day && (plan.retry.count >= 3 || now() < plan.retry.after)) return
    running.add(plan.chatId)
    try {
      let text
      try {
        text = formatDiary(day, await api.ask(request(day, rows)))
      } catch {
        // 模型异常可能带入聊天内容，不输出异常详情。
      }
      if (!due(plan, day)) return
      if (!text) {
        const count = plan.retry?.day === day ? plan.retry.count + 1 : 1
        plan.retry = { day, count, after: now() + 60_000 }
        plan.result = day + ' 日记生成失败。'
        save(plan)
        return
      }
      // 先落盘再交给宿主。网关超时或进入宿主补发队列时，模块不能自行重发。
      plan.attempted = day
      plan.result = day + ' 日记未确认送达。'
      delete plan.retry
      delete plan.days[day]
      save(plan)
      const receipt = await api.sendText(plan.chatId, text)
      if (current(plan) && receipt?.message_id && !String(receipt.message_id).startsWith('sim-')) {
        plan.result = day + ' 日记已发送。'
        save(plan)
      }
    } catch {
      api.log.warn('主人日记保存或发送失败，请查看本会话的日记状态。')
    } finally {
      running.delete(plan.chatId)
    }
  }

  async function tick() {
    if (disposed) return
    refresh()
    const { yesterday } = calendar(now())
    await Promise.all([...plans.values()].map(plan => deliver(plan, yesterday)))
  }

  refresh()
  return { command, record, refresh, tick, dispose() { disposed = true } }
}
