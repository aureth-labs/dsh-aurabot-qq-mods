import {outcome} from './core/delivery.mjs'
import {dayStr} from './bond/runtime.mjs'
import {friendOf,policy} from './scene.mjs'
import {groupLevel} from './group.mjs'

export function chatAllowed(api,links,to){
  const c=api.config(),hub=api.core.hub,[kind,id]=to.split(':')
  if(api.core.mutes?.muted?.(to)||hub?.turnRunning?.(to))return false
  if(kind==='private')return id===String(c.ownerQQ)||friendOf(c,id)&&!links.recent(id)
  if(kind!=='group'||c.group?.moduleOnlyGroups?.map(String).includes(id)||!c.allow?.groups?.map(String).includes(id))return false
  const p={...c.group,...c.group?.overrides?.[id]},now=Date.now(),h=new Date(now).getHours()
  const [a,b]=p.quietHours||[1,8]
  if(p.proactiveEnabled===false||p.interjectChance===0||(a<b?h>=a&&h<b:a>b&&(h>=a||h<b)))return false
  const span=Math.max(3600,p.cooldownSec??90)*1000
  const rows=[...new Set([dayStr(now),dayStr(now-span)])].flatMap(day=>hub?.chatLogOf?.(day)||[])
    .filter(r=>r.chatId===to&&r.who==='bot'&&now-r.t<span)
  return rows.filter(r=>now-r.t<3600000).length<(p.maxPerHour??6)&&!rows.some(r=>now-r.t<(p.cooldownSec??90)*1000)
}
export function pickChat(api,c,links,body,factor,random=Math.random){
  const host=api.config(),settings=body.readSettings(),choices=[]
  function add(chance,list){
    if(!chance)return
    const score=Math.min(100,chance*factor)-100*random()
    if(score<=0)return
    const allowed=list.filter(to=>chatAllowed(api,links,to))
    if(allowed.length)choices.push({score,allowed})
  }
  if(host.ownerQQ)add(c.shareChance,['private:'+host.ownerQQ])
  for(const prefix of ['group','friend']){
    if(!settings.enabled||!settings[prefix+'Enabled']||!settings[prefix+'Topics']||!c[prefix+'ShareChance'])continue
    const group=prefix==='group'
    const ids=(host.allow?.[group?'groups':'private']||[]).map(String).filter(id=>{
      const chat=group?{kind:'group',groupId:id}:{kind:'private',userId:id}
      return /^\d+$/.test(id)&&(group||friendOf(host,id))&&policy({chat,level:group?groupLevel(chat,host):'social'},api,c).mode
    })
    add(c[prefix+'ShareChance'],ids.map(id=>(group?'group:':'private:')+id))
  }
  const list=choices.sort((a,b)=>b.score-a.score)[0]?.allowed
  return list?.[Math.floor(random()*list.length)]
}
export const sharingOn=c=>c.autoShare!==false

export function shareBlock(api,cfg,life,links,last=0){
  const host=api.config()
  if(host.enabled===false||host.debug||host.dryRun||!cfg().enabled)return '暂停主动分享'
  if(life.delegation)return '等待上次代发结果'
  if(links.recent())return '近期已有主动消息'
  if(Date.now()-Math.max(last,life.state.lastShareAt||0)<cfg().shareGapMin*60000)return '分享冷却中'
  return ''
}

// Reserve only after winning the common speech lock. Unknown delivery must not be retried.
export function submitShare(api,life,save,send){
  return api.lifeSpeechGuard(()=>{
    life.state.lastShareAt=Date.now()
    save(true)
    return send()
  },'cooldown')
}

export function dailySharing(api,cfg,st,links,journal,available,physiology,save){
  return async (item, feel) => {
    const c = cfg()
    if(!sharingOn(c)||!available())return {state:'kept',why:'暂停分享'}
    const pj = st.state.perJoy[item.id] || {}
    if ((pj.sharedToday || 0) >= 2) return { state: 'kept', why: '这个今天已经说过了' }
    const why=shareBlock(api,cfg,st,links)
    if(why)return {state:'kept',why}
    const text = `${feel || ''}`.replace(/下次[:：].*$/m, '').trim()
    if (!text||/\[CQ:/i.test(text)) return { state: 'kept', why: '没憋出话' }
    try {
      if(!available())return {state:'kept',why:physiology.label()}
      const review=item.id==='reread'
      const chance=c.rereadShare??70
      const channels=review?{...c,shareChance:c.shareChance?chance:0,groupShareChance:c.groupShareChance?Math.min(c.groupShareChance,chance):0,friendShareChance:c.friendShareChance?Math.min(c.friendShareChance,chance):0}:c
      const chat=pickChat(api,channels,links,physiology,journal.shareFactor())
      if(!chat)return {state:'kept',why:'没有选中可用渠道'}
      const sent=await submitShare(api,st,save,()=>api.sendText(chat,text,{proactive:true}))
      if(sent==='cooldown')return {state:'kept',why:'主动发言冷却中'}
      if(String(sent?.message_id||'').startsWith('delegated-')){
        st.delegation={id:sent.message_id.slice(10),scope:links.scope(),at:Date.now(),joy:item.id}
        save()
        return {state:'queued',why:'已交宿主代发，不重试'}
      }
      if(outcome(sent)!=='sent')return {state:'kept',why:'外发未确认'}
      links.sent()
      pj.sharedToday = (pj.sharedToday || 0) + 1
      return {state:'sent',why:'已提交至 '+chat,text}
    } catch (e) {
      return {state:'failed',why:String(e?.message||e).slice(0,80)}
    }
  }
}
