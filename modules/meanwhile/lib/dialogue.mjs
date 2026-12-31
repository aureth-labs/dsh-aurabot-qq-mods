import {listQQSessionsAsync,readSessionAsync,visible} from './debug-session.mjs'

// Read only the current persona's owner conversation. Never write simulated replies to QQ history.
export async function ownerRows(api,days,limit=36){
  const cfg=api.config(),scope=api.nativeScope(),owner=String(cfg.ownerQQ||'')
  if(!owner)return []
  const id='private:'+owner
  const rows=days.flatMap(day=>api.core.hub.chatLogOf(day)||[]).filter(r=>
    r.chatId===id&&!r.forgottenAt&&r.who!=='系统'&&r.text&&!/^\s*[／/]/.test(r.text)).slice(-limit)
  const simulated=rows.filter(r=>r.who!=='bot'&&(String(r.mid||'').startsWith('trial-')||cfg.dryRun))
  if(!simulated.length||cfg.debug)return rows
  try{
    const session=(await listQQSessionsAsync(undefined,cfg.persona)).find(s=>s.chatKey===id)
    if(!session)return rows
    const {records}=await readSessionAsync(session.file)
    if(scope!==api.nativeScope())return []
    return mergeReplies(rows,simulated,records,limit)
  }catch{return rows}
}

export function mergeReplies(rows,simulated,records,limit=36){
  const out=[...rows]
  let pending=false
  const used=new Set()
  for(const x of records){
    if(x.type==='turn/start'||x.type==='turn/end'){pending=false;continue}
    const d=x.data||{},content=d.message?.content??d.content
    if(x.type==='user/message'&&d.source?.kind==='aurabot'){
      const text=visible(content)
      const matches=simulated.filter(r=>!used.has(r)&&x.time>=r.t&&x.time-r.t<120000&&text.includes(r.text))
      for(const row of matches)used.add(row)
      pending=matches.length>0
      continue
    }
    if(!pending||x.type!=='assistant/message'||!Number.isFinite(x.time))continue
    const text=(typeof content==='string'?content:Array.isArray(content)?content.filter(b=>b.type==='text').map(b=>b.text).join(' '):'')
      .replace(/<voice[^>]*>|<\/voice>/gi,'').trim()
    if(!text)continue
    pending=false
    if(rows.some(r=>r.who==='bot'&&Math.abs(r.t-x.time)<120000))continue
    out.push({chatId:rows[0].chatId,t:x.time,who:'bot',preview:true,text:text.slice(0,500)})
  }
  return out.sort((a,b)=>a.t-b.t).slice(-limit)
}
