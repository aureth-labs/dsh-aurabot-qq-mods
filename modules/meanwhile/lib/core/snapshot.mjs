import {join,basename} from 'node:path'
import {existsSync,renameSync,rmSync,mkdirSync,lstatSync,readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
import {profilePath,read,put,list,walk,duplicate,hash,init} from './storage.mjs'

const uuid=/^[0-9a-f-]{36}$/
const roots=['backups','exports']
const receiptKeys=['spacePublished','spaceResult','result','pending','published']
const digest=f=>hash(readFileSync(f))
const media=key=>/^(art\/[0-9a-f-]{36}\.(png|jpeg|webp)|novel\/[^\/\\]+\.docx)$/.test(key)
function check(dir,scope){
  const life=read(join(dir,'meanwhile.json')),art=read(join(dir,'art/works.json'))
  if(!life||!Array.isArray(life.entries)||!Array.isArray(life.history)||!life.state?.perJoy||
    (art&&(!Array.isArray(art.works)||!Array.isArray(art.attempts))))throw Error('存档结构无效')
  if(!Array.isArray(life.ideas||[])||!Array.isArray(life.links||[])||typeof life.state.perJoy!=='object')throw Error('生活记录格式错误')
  for(const k of ['entries','history','ideas','links','careEvents'])for(const row of life[k]||[]){
    if(!row||row.scope&&row.scope!==scope)throw Error('记录归属不符')
  }
  const body=read(join(dir,'physiology/state.json'))
  if(body&&(!['awake','away','asleep'].includes(body.mode)||!Number.isFinite(body.energy)||!Number.isFinite(body.hunger)))throw Error('生理状态不完整')
  for(const w of art?.works||[])if(w.scope!==scope||!uuid.test(w.id))throw Error('作品归属异常')
  for(const b of [life.novel,life.novelLong])for(const row of b?.chapters||b?.parts||[]){
    if(row.file&&(basename(row.file)!==row.file||!row.file.endsWith('.docx')))throw Error('章节路径异常')
  }
  return {life,art}
}
export function snapshots(base,scope){
  return roots.flatMap(root=>list(join(base,root)).filter(id=>uuid.test(id)).flatMap(id=>{
    try{
      const {files,...info}=read(join(base,root,id,'snapshot.json'))
      return info.scope===scope?[{...info,root,id}]:[]
    }catch{return []}
  })).sort((a,b)=>b.at-a.at)
}
function location(base,root,id){
  if(!roots.includes(root)||!uuid.test(id))throw Error('快照无效')
  const dir=join(base,root,id)
  if(lstatSync(dir).isSymbolicLink())throw Error('无效快照目录')
  return dir
}
export function drop(base,scope,root,id){
  const dir=location(base,root,id)
  if(read(join(dir,'snapshot.json'))?.scope!==scope)throw Error('快照归属不符')
  rmSync(dir,{recursive:true})
}
export function capture(base,scope,note,root='backups',auto=false){
  const dir=profilePath(base,scope),id=randomUUID(),dest=join(base,root,id)
  check(dir,scope)
  const meta={version:9,scope,at:Date.now(),auto,note:String(note||'手动存档').slice(0,80),files:{},bytes:0}
  walk(dir,(src,key,n)=>{
    if(key==='manifest.json'||key==='schedule.json'||key==='physiology/outbound-queue.json'||key==='receipts.json'||key==='usage-v8.json'||key.endsWith('/vectors.json'))return
    const out=join(dest,'data',key)
    duplicate(src,out,root==='backups'&&media(key))
    meta.files[key]=digest(out);meta.bytes+=n
  })
  put(join(dest,'snapshot.json'),meta)
  if(auto)for(const x of snapshots(base,scope).filter(x=>x.auto&&x.root==='backups').slice(5))drop(base,scope,x.root,x.id)
  return {id,path:dest,root}
}
// A directory swap can stop after either rename. Keep the previous complete tree until commit.
export function recoverSwap(base,scope){
  const dir=profilePath(base,scope),old=dir+'.previous'
  if(!existsSync(dir)&&existsSync(old))renameSync(old,dir)
}
export function rollback(base,scope){
  const dir=profilePath(base,scope),old=dir+'.previous'
  if(!existsSync(old))return false
  if(existsSync(dir))renameSync(dir,dir+'.failed-'+randomUUID())
  renameSync(old,dir)
  return true
}
export function install(base,scope,stage){
  const dir=profilePath(base,scope),old=dir+'.previous'
  recoverSwap(base,scope)
  if(existsSync(old))rmSync(old,{recursive:true})
  if(existsSync(dir))renameSync(dir,old)
  try{renameSync(stage,dir)}catch(e){recoverSwap(base,scope);throw e}
}
export function prepare(base,scope,{root,id},target=scope,options={}){
  const source=location(base,root,id),meta=read(join(source,'snapshot.json'))
  if(meta?.version!==9||meta.scope!==scope)throw Error('请导入当前人格的 v9 快照')
  const dest=profilePath(base,target),stage=dest+'.new-'+randomUUID(),copy=target!==scope
  const data=join(source,'data')
  if(lstatSync(data).isSymbolicLink())throw Error('无效快照目录')
  let count=0
  walk(data,(src,key)=>{
    if(digest(src)!==meta.files[key]||(!media(key)&&!key.endsWith('.json')))throw Error('快照文件异常 '+key)
    count++
    if(copy&&(/^(audit-|debug-|trial|voice-)/.test(key)&&!options.logs||!options.content&&/^(novel|art|readings)\//.test(key)))return
    const out=join(stage,key.replace('readings/'+hash(scope)+'/','readings/'+hash(target)+'/'))
    if(media(key)){duplicate(src,out);return}
    const obj=read(src)
    if(copy)rebind(obj,scope,target)
    put(out,obj)
  })
  if(count!==Object.keys(meta.files).length)throw Error('快照缺少文件')
  const {life,art}=check(stage,target)
  delete life.delegation
  delete life.pendingArt
  if(copy){
    if(!options.content){
      life.entries=[];life.ideas=[];life.novel={title:'',parts:[]};delete life.novelLong
      life.history=[];delete life.night
      for(const n of ['tieba','xhs','zhihu'])put(join(stage,n+'.json'),[])
    }
    if(!options.memory)for(const row of life.entries)delete row.refs
    for(const row of life.history){delete row.pending;delete row.memoryId}
  }
  put(join(stage,'meanwhile.json'),life)
  const body=read(join(stage,'physiology/state.json'))
  if(body){
    Object.assign(body,{pendingAway:null,pendingSleep:null,awayQueue:[],missedWhileAsleep:[],resumeJobs:[]})
    put(join(stage,'physiology/state.json'),body)
  }
  if(art){
    delete art.pendingArt
    const now=read(join(dest,'art/works.json'),{})
    for(const w of art.works){
      const live=now.works?.find(v=>v.id===w.id)
      if(live)for(const k of receiptKeys)if(k in live)w[k]=live[k]
      w.pending=false
    }
    for(const k of ['spaceDay','spaceScope','spaceStatus','sent','shareDay','autoCount'])if(now[k]!=null)art[k]=now[k]
    put(join(stage,'art/works.json'),art)
  }
  for(const k of ['usage-v8.json','receipts.json'])if(existsSync(join(dest,k)))duplicate(join(dest,k),join(stage,k))
  if(copy)put(join(stage,'manifest.json'),{...init(dest,target),restored:Date.now()})
  return stage
}
function rebind(o,from,to){
  if(!o||typeof o!=='object')return
  for(const [k,v] of Object.entries(o)){
    if(['scope','spaceScope','diaryOrigin'].includes(k)&&v===from)o[k]=to
    else rebind(v,from,to)
  }
}
