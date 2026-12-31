import {dayStr} from './bond/runtime.mjs'
import {labels} from './native.mjs'

const categories={tieba:'阅读',zhihu:'阅读',xhs:'阅读',wiki:'阅读',novel:'创作',paint:'创作',spaceReview:'空间回忆（往事）',reread:'旧日记回忆（往事）',review:'重读与思考',reflect:'重读与思考',snack:'饮食',rest:'休息'}
const clock=at=>new Date(at).toTimeString().slice(0,5)
const today=(life,scope,day)=>(life.history||[]).filter(h=>h.scope===scope&&dayStr(h.at)===day)
const clip=(s,n)=>String(s||'').replace(/\s+/g,' ').trim().slice(0,n)

// Public projection accepts only known IDs. No free text, titles, times or counts.
export function dailyLabels(life,scope,day){
  return [...new Set(today(life,scope,day).filter(h=>h.event==='done'&&Object.hasOwn(labels,h.activity)).map(h=>labels[h.activity]))]
}
export function dailyPost(hints,pick){
  const items=Array.isArray(pick.items)?pick.items.filter(n=>Number.isInteger(n)&&n>0&&n<=hints.length):[]
  const selected=new Set(items.length?items.slice(0,3):[hints.length])
  return '今天'+hints.filter((_,i)=>selected.has(i+1)).join('，还')+(['。','～','！'].includes(pick.end)?pick.end:'。')
}

// Keep all events. Shorten individual notes on busy days instead of dropping the morning.
export function dayNotes(life,scope,contains,body,rice,bond){
  const groups=new Map()
  const add=(kind,at,text)=>{
    if(!groups.has(kind))groups.set(kind,[])
    groups.get(kind).push({at,text})
  }
  const history=life.history.filter(h=>h.scope===scope&&contains(h.at))
  const done=history.filter(h=>h.event==='done'||h.event==='reading')
  const limit=Math.min(240,Math.floor(7500/Math.max(1,done.length)))
  for(const h of done){
    const title=clip(h.detail,limit)
    const text=[h.joy,title,h.reflection&&'感想 '+clip(h.reflection,Math.min(limit,120)),h.opinion&&'观点 '+clip(h.opinion,55),
      h.excerpt&&'虚构片段 '+clip(h.excerpt,limit),h.moodDelta&&'心情变化 '+h.moodDelta].filter(Boolean).join(' · ')
    add(categories[h.activity]||'其他活动',h.at,text)
  }
  for(const h of history){
    if(h.event==='share'&&h.state==='sent')add('分享',h.at,'分享了'+h.joy+'的近况')
    if(h.event==='published')add('分享',h.at,clip(h.detail,80))
  }
  const events=(body.events||[]).filter(e=>contains(e.at))
  for(const e of events){
    if(!['入睡','醒来','暂离','归来','投喂','进食','照顾','贪凉痛经','极限保底','指令锁','解禁'].includes(e.tag))continue
    if(e.tag==='进食'&&events.some(x=>x.tag==='自主加餐'&&x.at===e.at)&&done.some(h=>h.activity==='snack'&&Math.abs(h.at-e.at)<5000))continue
    add(['进食','投喂'].includes(e.tag)?'饮食':'作息与体感',e.at,e.tag+' · '+clip(e.text,90))
  }
  for(const d of body.dreams||[])if(contains(d.at)&&d.summary)add('梦境（非现实）',d.at,clip(d.summary,180))
  if(rice)add('米缸',0,rice)
  const check=bond?.lastCheck
  if(check?.ok&&contains(check.at)&&check.to!==check.from&&check.trigger!=='manual-set')add('关系变化',check.at,clip(check.message,140))
  return [...groups].map(([k,rows])=>'【'+k+'】'+rows.sort((a,b)=>a.at-b.at).map(x=>(x.at?clock(x.at)+' ':'')+x.text).join('；')).join('\n')
}

