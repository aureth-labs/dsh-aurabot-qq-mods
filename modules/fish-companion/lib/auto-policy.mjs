export const autoDefaults = {
  autoEnabled: false,
  autoStart: '09:00',
  autoEnd: '22:00',
  autoInterval: 240,
  autoStartDelay: 0,
  manualResetsInterval: true,
  autoLimit: 1,
  autoTopic: '',
  autoRecipient: '',
  replySentences: 3,
  replyContext: 2,
}

const clock = /^(?:[01]\d|2[0-3]):[0-5]\d$/
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3))

export function validateAutoPolicy(policy) {
  if (typeof policy.autoEnabled !== 'boolean' || !clock.test(policy.autoStart) || !clock.test(policy.autoEnd)) {
    throw Error('请选择有效的自动开关和起止时间')
  }
  if(typeof policy.autoTopic!=='string'||policy.autoTopic.length>200)throw Error('自动聊天话题最多 200 字')
  if(typeof policy.autoRecipient!=='string'||policy.autoRecipient.length>64)throw Error('请选择有效的自动聊天对象')
  if(typeof policy.manualResetsInterval!=='boolean')throw Error('请选择手动写信是否顺延自动聊天')
  for (const [key, label, min, max] of [
    ['autoInterval', '最短间隔', 5, 1440],
    ['autoStartDelay', '开始后等待时间', 0, 1439],
    ['autoLimit', '自动每日次数', 0, 999],
    ['replySentences', '回信句数', 1, 6],
    ['replyContext', '参考旧信数', 0, 5],
  ]) {
    if (!Number.isInteger(policy[key]) || policy[key] < min || policy[key] > max) {
      throw Error(label + '须为 ' + min + ' 至 ' + max + ' 的整数')
    }
  }
  const duration = (minutes(policy.autoEnd)-minutes(policy.autoStart)+1440)%1440 || 1440
  if(policy.autoStartDelay>=duration)throw Error('开始后等待时间须短于允许时段')
}

export function autoStatus({ policy, today, now, background, enabled, lastContact, lastAutomatic, hostPaused = false, retryUntil = 0 }) {
  const used = today.filter((entry) => entry.source === 'system').length
  const autoRemaining = Math.max(0, policy.autoLimit - used)
  const at = now.getHours() * 60 + now.getMinutes()
  const start = minutes(policy.autoStart)
  const end = minutes(policy.autoEnd)
  const inWindow = start === end || (start < end ? at >= start && at < end : at >= start || at < end)
  const last = Date.parse((policy.manualResetsInterval ? lastContact : lastAutomatic) || '')
  const intervalUntil = Number.isFinite(last) ? last + policy.autoInterval * 60_000 : 0
  const boundary = (offset,time) => {
    const date=new Date(now)
    date.setDate(date.getDate()+offset)
    date.setHours(Math.floor(time/60),time%60,0,0)
    return date.getTime()
  }
  const windowOffset = start>=end && at<start ? -1 : 0
  const windowReady = boundary(windowOffset,start) + policy.autoStartDelay*60_000
  let reason = ''
  if (!enabled) reason = '养宠物总开关已关闭'
  else if (hostPaused) reason = '肥鱼总开关已关闭或处于调试／试运行'
  else if (!policy.autoEnabled) reason = '自动聊天已关闭'
  else if (policy.mode !== 'letter' && !background) reason = '后台子智能体权限未开启'
  else if (autoRemaining === 0) reason = '今日自动次数已用完'
  else if (!inWindow) reason = '当前不在自动聊天时段'
  else if (now.getTime() < windowReady) reason = '允许时段已开始，正在等开场延迟'
  else if (now.getTime() < retryUntil) reason = '上次自动通信失败，正在等待重试'
  else if (now.getTime() < intervalUntil) reason = '距离上次通信未满最短间隔'
  let nextAt = null
  if(enabled&&!hostPaused&&policy.autoEnabled&&policy.autoLimit>0&&(policy.mode==='letter'||background)){
    const earliest=Math.max(now.getTime(),intervalUntil,retryUntil,autoRemaining===0?boundary(1,0):0)
    for(let offset=-1;offset<=3;offset++){
      const candidate=Math.max(earliest,boundary(offset,start)+policy.autoStartDelay*60_000)
      if(candidate<boundary(offset+(start>=end?1:0),end)){nextAt=candidate;break}
    }
  }
  return { ready: !reason, reason, used, autoRemaining, intervalUntil, nextAt }
}
