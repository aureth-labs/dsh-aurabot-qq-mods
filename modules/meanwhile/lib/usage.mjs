import {PRICING,classifyBeijingTime,costBreakdown} from './pricing.mjs'
import {profiles,profilePath,read} from './core/storage.mjs'
import {AsyncLocalStorage} from 'node:async_hooks'
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

const day=(at=Date.now())=>new Date(at+8*3600000).toISOString().slice(0,10)
const estimate=text=>(String(text||'').match(/[^\x00-\x7f]|[\x00-\x7f]{1,4}/g)||[]).length
const counters=['calls','failed','ms','input','output','eligible','adopted','expired']
// Use only the host's per-request ledger. Character estimates lack model/cache metadata.
export function ledgerPrice(row){
  const model=String(row.model||'').split('/').at(-1).toLowerCase()
  const id=['deepseek-v4.1-flash','deepseek-v4.1-flash-1214'].includes(model)?'deepseek-flash':
    model==='deepseek-v4-pro-0813'?'deepseek-v4-pro':model
  if(!Object.hasOwn(PRICING.models,id)||!Number.isSafeInteger(row.at)||row.at<=0||row.at>8640000000000000)return null
  if(![row.in,row.out,row.cached??0,row.written??0].every(n=>Number.isSafeInteger(n)&&n>=0))return null
  const time=classifyBeijingTime(new Date(row.at))
  const rates=PRICING.models[id][time.period]
  const cost=costBreakdown({inputTokens:row.in,outputTokens:row.out,cacheReadTokens:row.cached,cacheWriteTokens:row.written},rates)
  return {period:time.period,calendarKnown:time.calendarKnown,...cost}
}

export function usage(api){
  const folder=api.dataDir(),file=join(folder,'usage-v8.json'),source=new AsyncLocalStorage()
  let data={},error='',timer,dirty=false,closed=false
  try{
    if(existsSync(file)){
      data=JSON.parse(readFileSync(file,'utf8'))
      if(!data||typeof data!=='object'||Array.isArray(data))throw Error()
    }
  }catch{data={};error='本地用量文件异常，暂时只记录在内存中'}
  function flush(){
    clearTimeout(timer);timer=null
    if(!dirty||error)return
    try{
      for(const key of Object.keys(data).sort().slice(0,-30))delete data[key]
      writeFileSync(file+'.tmp',JSON.stringify(data));renameSync(file+'.tmp',file);dirty=false
    }catch{error='本地用量无法保存，本次仅记录在内存中'}
  }
  api.onDispose(()=>{closed=true;flush()})
  function add(task,values,key=day(),kind=source.getStore()||'运行'){
    if(closed)return
    try{
      const rows=data[key]??={}
      const row=rows[kind+'|'+task]??={kind,task}
      for(const [k,v] of Object.entries(values))row[k]=(row[k]||0)+v
      dirty=true
      if(!timer)timer=setTimeout(flush,2000).unref()
    }catch{error='本地用量记录异常'}
  }
  async function measure(task,input,run){
    const at=Date.now(),key=day(),kind=source.getStore()||'运行'
    const vector=task==='向量检索与索引'
    add(task,{calls:1,input:vector?0:estimate(input)},key,kind)
    let ok=false,out=0
    try{
      const result=await run()
      ok=!!result
      if(!vector)out=estimate(result)
      return result
    }finally{add(task,{failed:ok?0:1,ms:Date.now()-at,output:out},key,kind)}
  }
  api.route('/usage',async req=>{
    const b=req?.method==='POST'?await api.core.http.body(req):{}
    const days=[1,7,30].includes(b.days)?b.days:1
    const min=day(Date.now()-(days-1)*86400000),max=day(),items=new Map()
    const reports=[data]
    if(b.allCards&&api.sharedDir)for(const {scope} of profiles(api.sharedDir)){
      const dir=profilePath(api.sharedDir,scope)
      if(dir!==folder)reports.push(read(join(dir,'usage-v8.json'),{}))
    }
    for(const report of reports)for(const [date,rows] of Object.entries(report)){
      if(date<min||date>max)continue
      for(const row of Object.values(rows||{})){
        if(!row?.task||b.source&&row.kind!==b.source)continue
        const r=items.get(row.task)||{task:row.task}
        for(const k of counters)r[k]=(r[k]||0)+(Number(row[k])||0)
        items.set(row.task,r)
      }
    }
    const total={records:0,in:0,out:0,cached:0,written:0}
    const fees={peak:0,offPeak:0,priced:0,unpriced:0,hit:0,miss:0,output:0,calendarUnknown:false,
      snapshot:PRICING.checkedAt,schedule:PRICING.schedule,current:classifyBeijingTime().label}
    let warning=''
    try{
      const ledger=JSON.parse(await readFile(join(api.sharedDir||folder,'..','..','usage.json'),'utf8'))
      for(const [date,rows] of Object.entries(ledger.days)){
        if(date<min||date>max)continue
        if(!Array.isArray(rows)){warning='账本包含旧版汇总，无法逐条计价';continue}
        for(const r of rows){
          if(!r)continue
          if(r.chat ? !/^system:ext-meanwhile(?::|$)/.test(r.chat)||r.module==='对话整理' : r.module!=='meanwhile')continue
          total.records++
          const bill=ledgerPrice(r)
          if(bill){
            fees.priced++
            fees[bill.period]+=bill.totalCost
            fees.hit+=bill.cacheHitCost
            fees.miss+=bill.cacheMissCost
            fees.output+=bill.outputCost
            if(!bill.calendarKnown)fees.calendarUnknown=true
          }else fees.unpriced++
          for(const key of ['in','out','cached','written'])total[key]+=Number(r[key])||0
        }
      }
    }catch{warning='宿主账本暂不可读，实际用量未知'}
    return {ok:true,days,total,fees,warning,error,items:[...items.values()].sort((a,b)=>b.calls-a.calls)}
  },{access:'panel'})
  return {flush,measure,add,manual:fn=>source.run('手动',fn)}
}
