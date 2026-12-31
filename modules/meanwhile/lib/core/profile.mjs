import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import {current,profilePath,init,read,put,sizes,profiles} from './storage.mjs'
import {migrate} from './migration.mjs'
import {settingsFor} from './settings.mjs'
import {lifetime,panelRoute,panelBody} from './tasks.mjs'
import {capture,drop,install,prepare,rollback,recoverSwap,snapshots} from './snapshot.mjs'
import {editor} from './editor.mjs'

export function mountProfiles(raw,start){
  const base=raw.dataDir()
  migrate(raw,base)
  let live,disposed=false
  function stop(){
    if(!live)return
    const old=live
    try{old.app?.dispose?.()}finally{old.tasks.stop()}
    put(join(old.dir,'manifest.json'),{...old.meta,clean:true,saved:Date.now()})
    live=null
  }
  function boot(expectedBuffs){
    const scope=current(raw.config()),dir=profilePath(base,scope)
    recoverSwap(base,scope)
    const meta=init(dir,scope)
    const session=live={id:randomUUID(),scope,dir,meta,valid:()=>live===session&&scope===current(raw.config())}
    const tasks=session.tasks=lifetime(raw,session)
    const file=join(dir,'manifest.json')
    const recovery=meta.clean===false?'检测到上次运行中断，已检查未完成任务':'正常载入'
    Object.assign(meta,{clean:false,started:Date.now(),recovery})
    put(file,meta)
    const ledger=join(base,'speech-'+String(raw.config().botQQ||'default').replace(/\D/g,'')+'.json')
    const api={...tasks.api,speechLedger:{last:()=>read(ledger)?.last,reserve:last=>put(ledger,{last})},...settingsFor(raw,base,dir,session.valid),sharedDir:base,
      dataDir:(...parts)=>join(dir,...parts),config:()=>raw.config(),
      copyLife:(id,options)=>copy(session,id,options)}
    try{
      session.app=start(api)
      session.edit=editor(api,session.app)
      session.app.flushProfile()
      if(expectedBuffs){
        // Only compare unexpired effects. AuraBot owns mood independently of this save.
        const now=Date.now(),active=rows=>JSON.stringify(rows.filter(b=>b&&b.until>now))
        const disk=read(join(dir,'physiology/state.json'))
        for(const state of [disk,session.app.editProfile.body.bodyState()]){
          if(active(state.careBuffs)!==active(expectedBuffs))throw Error('照护状态与快照不一致')
        }
      }
    }catch(e){tasks.stop();live=null;throw e}
  }
  function swap(){
    stop();boot()
    live.app.editProfile.refresh()
  }
  function sync(){
    if(!disposed&&current(raw.config())!==live?.scope)swap()
  }
  const cards=()=>raw.core?.personas?.list?.()||[]
  function copy(s,id,opts){
    if(s.app.busyProfile())throw Error('后台仍有任务')
    if(!s.valid()||!/^[a-z0-9_-]+$/i.test(id))throw Error('人格已切换或无效')
    const target=id+'@'+String(raw.config().ownerQQ||'')
    if(target===s.scope)throw Error('不能覆盖当前人格')
    recoverSwap(base,target)
    if(read(join(profilePath(base,target),'manifest.json')))throw Error('目标已有存档，不能直接覆盖')
    s.app.flushProfile()
    const snap=capture(base,s.scope,'复制前',undefined,true)
    install(base,target,prepare(base,s.scope,snap,target,opts))
  }
  function info(s){
    const m=read(join(base,'migration-v9.json'))
    return {ok:true,id:s.id,scope:s.scope,meta:s.meta,files:sizes(s.dir),dropped:m.dropped,
      profiles:profiles(base),cards:cards().map(({id,name})=>({id,name})),snapshots:snapshots(base,s.scope),
      paused:!!s.paused,busy:s.tasks.busy()||s.app.busyProfile(),exports:join(base,'exports')}
  }
  panelRoute(raw,'/profiles',async req=>{
    try{
      if(req?.headers?.['sec-fetch-site']==='cross-site')throw Error('请从设置面板操作')
      sync()
      const s=live
      if(req?.method!=='POST')return info(s)
      const b=panelBody(req)
      if(s!==live||b.profileId!==s.id||b._profile&&b._profile!==s.id)throw Error('存档已切换，请刷新')
      if(b.action==='list')return s.edit.list(b)
      if(b.action==='pause'||b.action==='resume'){
        s.paused=b.action==='pause'
        return {...info(s),message:s.paused?'已暂停新定时任务，请等待正在执行的任务结束':'定时任务已恢复'}
      }
      if(s.tasks.busy()||s.app.busyProfile())throw Error('请等待后台任务或面板请求结束再操作')
      s.app.flushProfile()
      let message='已立即保存'
      switch(b.action){
        case 'save':break
        case 'rebuild':
          capture(base,s.scope,'重建作品索引前',undefined,true)
          s.app.editProfile.art.existing()
          message='已核对当前小说章节，补齐有正文的缺失条目';break
        case 'copy':
          if(!cards().some(p=>p.id===b.target))throw Error('请先创建目标人格')
          copy(s,b.target,{content:true});message='已复制到目标人格';break
        case 'snapshot':case 'export':{
          const r=capture(base,s.scope,b.note,b.action==='export'?'exports':'backups')
          message='已保存到 '+r.path;break
        }
        case 'delete':drop(base,s.scope,b.root,b.id);message='快照已删除';break
        case 'restore':{
          const stage=prepare(base,s.scope,b)
          const buffs=read(join(stage,'physiology/state.json'))?.careBuffs||[]
          capture(base,s.scope,'恢复前自动备份',undefined,true)
          stop()
          const resume=error=>{
            boot()
            live.paused=s.paused
            live.app.editProfile.refresh()
            return {...info(live),ok:false,rolledBack:true,message:'恢复失败，已重新载入原档。'+error.message}
          }
          try{
            // Write the staged manifest after stop(). Only a successful stop marks a clean handoff.
            put(join(stage,'manifest.json'),{...init(s.dir,s.scope),restored:Date.now()})
            install(base,s.scope,stage)
          }catch(e){return resume(e)}
          try{boot(buffs)}catch(e){
            if(rollback(base,s.scope))return resume(e)
            throw Error('新档加载失败，已尝试恢复原档。'+e.message)
          }
          live.paused=s.paused
          live.app.editProfile.refresh()
          message='已恢复，原进度已备份';break
        }
        case 'edit':case 'remove':case 'clear':case 'reset':case 'add':
          s.edit.change(b,()=>capture(base,s.scope,'数据调整前',undefined,true))
          message='已更新当前存档';break
        default:throw Error('未知操作')
      }
      return {...info(live),message}
    }catch(e){return {ok:false,message:e.message}}
  })
  boot()
  raw.on('config',sync)
  function dispose(){if(!disposed){disposed=true;stop()}}
  raw.onDispose(dispose)
  const exposed={dispose}
  for(const key of Object.keys(live.app)){
    if(['dispose','busyProfile','flushProfile','editProfile','bodyState','saveBody'].includes(key))continue
    if(typeof live.app[key]==='function')exposed[key]=(...args)=>live?.app[key](...args)
    else Object.defineProperty(exposed,key,{enumerable:true,get:()=>live?.app[key]})
  }
  return exposed
}
