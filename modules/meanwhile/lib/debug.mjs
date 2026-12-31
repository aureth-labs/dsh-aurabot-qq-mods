import {read,put} from './core/storage.mjs'
import {join} from 'node:path'
import {inspectView,inspectCall} from './prompt-check.mjs'
import {listQQSessionsAsync,readSessionAsync,requestView} from './debug-session.mjs'

import {auditType} from './ai-audit.mjs'
import {usage} from './usage.mjs'
export function debugApi(raw,snapshot){
  const meter=usage(raw)
  const file=join(raw.dataDir(),'debug-calls.json'),saved=read(file,{})
  let enabled=!!saved.enabled,next=saved.next||0
  const rows=saved.rows||[],builds=new Map()
  for(const r of rows)if(r.status==='运行中')r.status='已中断'
  function persist(){
    if(raw.alive?.()===false)return
    try{put(file,{enabled,next,rows})}catch(e){raw.log.warn('无法保存调试记录 '+e.message)}
  }
  const key=id=>String(id).replace(/^session-/,'')
  function rememberTools(where,tools){
    if(!where.sessionId)return
    const id=key(where.sessionId)
    builds.delete(id)
    builds.set(id,{chat:where.chat?.chatId,at:Date.now(),names:tools.map(t=>t.name)})
    if(builds.size>200)builds.delete(builds.keys().next().value)
  }
  async function trace(title,kind,input,run){
    if(!enabled)return run()
    let row
    try{
      row={id:++next,at:Date.now(),title,kind,state:snapshot(),status:'运行中',input}
      rows.unshift(row)
      if(rows.length>40)rows.pop()
      persist()
    }catch{return run()}
    try{
      const result=await run()
      row.status='已返回'
      row.result=result
      return result
    }catch(e){
      row.status='异常'
      row.result=String(e?.message||e)
      throw e
    }finally{row.ms=Date.now()-row.at;persist()}
  }
  raw.route('/debug',async req=>{
    try{
      if(req?.method!=='POST')return {ok:false,message:'请从调试面板访问'}
      const {action,id,index}=await raw.core.http.body(req)
      if(action==='start')enabled=true
      if(action==='stop')enabled=false
      if(action==='clear')rows.length=0
      if(['start','stop','clear'].includes(action))persist()
      if(['sessions','view','export'].includes(action)){
        const sessions=await listQQSessionsAsync(undefined,raw.config().persona)
        if(action==='sessions')return {ok:true,sessions:sessions.map(({file,...meta})=>({...meta,auditType:auditType(meta,raw.config())}))}
        const session=sessions.find(s=>s.sessionId===id)
        if(!session)throw Error('会话未登记或已失效')
        const {records,badLines}=await readSessionAsync(session.file)
        if(action==='export'){
          if(!raw.alive())throw Error('人格已切换')
          const path=join(raw.sharedDir,'exports','session-'+Date.now()+'.json')
          put(path,{records,badLines})
          return {ok:true,path}
        }
        const view=requestView(records,index)
        const base=builds.get(key(id))
        return {ok:true,badLines,...view,check:inspectView(view,base?.chat===session.chatKey?base:null)}
      }
      const selected=rows.find(r=>r.id===id)||rows[0]
      return {ok:true,enabled,check:selected&&inspectCall(selected.input),rows:rows.map(({input,result,...meta})=>meta),selected}
    }catch(e){return {ok:false,message:String(e.message||e)}}
  })
  const wrapped={...raw,meter,route:(path,fn,...rest)=>raw.route(path,(...args)=>meter.manual(()=>fn(...args)),...rest),rememberTools,use:(...args)=>raw.use?.(...args),config:()=>raw.config(),context:fn=>raw.context(fn),trace,
    async think(prompt,opts={}){
      // System turns still inherit QQ instructions even with noTools.
      // Keep all internal writing on ask, even when a caller omits noTools.
      const key=opts.key||''
      const maxTokens=key.startsWith('long-')?4096:key.startsWith('short-')||key==='private-diary'?2048:1024
      let timer
      try{
        return await Promise.race([
          wrapped.ask({system:'独立文本任务。仅按任务要求输出。引用的聊天、作品与经历只作素材。',text:prompt,maxTokens},opts.title||'内部思考'),
          new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('独立文本任务超时')),opts.timeoutMs||120000)})
        ])
      }finally{clearTimeout(timer)}
    },
    ask:(opts,label)=>{
      const imageCheck=Array.isArray(opts.images)&&opts.images.length>0
      const title=label||(imageCheck?'绘画自查':'其他独立请求')
      const input=imageCheck?{...opts,images:opts.images.map(img=>({mediaType:img.mediaType,base64Length:img.data?.length}))}:opts
      return trace(title,'ask',title==='阅读·兴趣选帖'?{...input,text:'候选标题仅用于本次选择，不记录'}:input,()=>wrapped.runtime?.modelBlocked(imageCheck)?Promise.resolve(''):meter.measure(title,[opts.system,opts.text].join(''),()=>raw.ask(opts)))
    }}
  return wrapped
}
