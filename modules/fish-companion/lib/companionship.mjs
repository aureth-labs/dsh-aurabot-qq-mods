import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

// Only completed activities, scoped to the local calendar day. Missing services are normal.
export function lifeContext(api, offered, now = new Date()) {
  const day = new Intl.DateTimeFormat('sv-SE').format(now)
  const events = []
  const root = api.config().workspaceDir
  const artDir = root && join(root, '自主画画记录')
  if (artDir && existsSync(artDir)) {
    for (const file of readdirSync(artDir).filter(f => f.startsWith(day+'-') && f.endsWith('.json')).sort().reverse()) {
      try {
        const art = JSON.parse(readFileSync(join(artDir,file),'utf8'))
        if (art.status === 'saved' && art.idea && art.name)
          events.push({id:'art:'+day+':'+art.name, fact:'今天画好了一张'+(art.kind || '画')+'，当时的构思：'+String(art.idea).slice(0,180)})
      } catch { /* A drawing receipt can still be in the process of being written. */ }
    }
  }
  const diary = api.use?.('diary')?.history?.() || []
  for (const entry of diary) {
    if (entry.ok && !entry.dryRun && !entry.deletedAt && entry.visibility === 'all' &&
        entry.text && Number.isFinite(entry.at) && new Intl.DateTimeFormat('sv-SE').format(entry.at) === day)
      events.push({id:'diary:'+entry.at, fact:'今天在公开日记里写过：'+String(entry.text).slice(0,220)})
  }
  const mood = api.config().mood?.enabled === false ? null : api.use?.('mood')?.state?.()
  return {event:events.find(item=>!offered.has(item.id)), mood:mood && {心情:mood.label,数值:mood.value,主要情绪:mood.emotionTop?.label}}
}
