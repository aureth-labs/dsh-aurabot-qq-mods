import {join,basename} from 'node:path'
import {existsSync,renameSync,mkdirSync} from 'node:fs'
import {hash,current,profilePath,read,put,list,walk,duplicate,init} from './storage.mjs'

export function migrate(raw,base){
  const done=join(base,'migration-v9.json')
  if(existsSync(done))return
  const old=read(join(base,'meanwhile.json'),{}),art=read(join(base,'art/works.json'),{})
  const backup=join(base,'backups','original-v8')
  // Keep the live browser and public search databases in place. They are not save data.
  const legacy=list(base).filter(n=>/^(meanwhile\.json|art|novel|physiology|readings|(?:tieba|xhs|zhihu|usage-v8|slot-[\w-]+|audit-[\da-f]+)\.json)$/.test(n))
  const copy=(rel,dest)=>{
    const src=join(base,rel)
    if(!existsSync(src))return
    if(rel.endsWith('.json'))duplicate(src,join(dest,rel))
    else walk(src,(f,k)=>duplicate(f,join(dest,rel,k)))
  }
  for(const rel of [...legacy,'knowledge/beliefs'])copy(rel,backup)
  const settings=raw.config(),scopes=new Set([current(settings)])
  for(const row of [...old.entries||[],...old.history||[],...old.ideas||[],...art.works||[],...old.links||[],{scope:old.diaryOrigin}]){
    if(/^[a-z0-9_-]+@\d+$/i.test(row.scope))scopes.add(row.scope)
  }
  for(const p of raw.core?.personas?.list?.()||[])if(p.id)scopes.add(current({...settings,persona:{current:p.id}}))
  const report={at:Date.now(),kept:{},dropped:{},pool:Object.fromEntries((old.pool||[]).map(p=>[p.id,p.on]))}
  const stage=join(base,'migration-'+report.at)
  // A crash after rename but before writing the marker leaves a complete tree.
  const committed=existsSync(join(base,'profiles'))
  for(const scope of scopes){
    const dir=profilePath(stage,scope)
    const life={}
    for(const k of ['entries','history','ideas','links','careEvents']){
      life[k]=(old[k]||[]).filter(x=>(x.scope||(k==='entries'&&old.diaryOrigin))===scope).map(x=>({...x,scope}))
      report.kept[k]=(report.kept[k]||0)+life[k].length
    }
    if(old.night?.scope===scope)life.night=old.night
    const works=(art.works||[]).filter(w=>w.scope===scope)
    report.kept.works=(report.kept.works||0)+works.length
    const archive='readings/'+hash(scope)
    const audit='audit-'+hash(scope).slice(0,24)+'.json'
    if(!works.length&&!Object.values(life).some(a=>a?.length)&&!existsSync(join(base,archive))&&!existsSync(join(base,audit))&&scope!==current(settings))continue
    if(committed)continue
    if(works.length){
      for(const w of works)if(w.image&&/^[a-f0-9-]{36}$/.test(w.id)){
        const name=w.id+'.'+(['jpeg','webp'].includes(w.ext)?w.ext:'png')
        if(existsSync(join(base,'art',name)))duplicate(join(base,'art',name),join(dir,'art',name))
        else w.image=false
      }
      put(join(dir,'art/works.json'),{works,attempts:[]})
      for(const key of ['novel','novelLong']){
        const book=old[key],rows=book?.chapters||book?.parts
        if(!rows?.length||!rows.every(r=>works.some(w=>w.book&&w.at===r.at)))continue
        life[key]=book
        for(const row of rows)if(row.file&&basename(row.file)===row.file&&row.file.endsWith('.docx')){
          const name='novel/'+row.file
          if(existsSync(join(base,name)))duplicate(join(base,name),join(dir,name))
        }
      }
    }
    copy(archive,dir);copy(audit,dir)
    put(join(dir,'meanwhile.json'),life)
    put(join(dir,'manifest.json'),init(dir,scope))
  }
  for(const k in report.kept)report.dropped[k]=((k==='works'?art:old)[k]?.length||0)-report.kept[k]
  if(!committed)renameSync(join(stage,'profiles'),join(base,'profiles'))
  put(done,report)
}
