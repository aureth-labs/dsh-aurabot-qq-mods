import {join,basename} from 'node:path'
import {atomic,hash,read,put,list,current} from './storage.mjs'
import {makeDocx} from '../docx.mjs'
import {novelHeader} from '../studio.mjs'

const schema={
  history:{detail:1500,reflection:1500},ideas:{text:500,summary:500},
  entries:{text:3000,summary:100,wish:100},dreams:{summary:800},events:{text:1000},
  opinions:{text:500,topic:100,confidence:1},works:{title:60,text:16000,artThought:600},
  readings:{title:500,body:100000,summary:2000,reflection:2000,opinion:500},links:{why:500},
  joy:{doneCount:1000},cooldowns:{},outbound:{},sources:{}
}
const signature=row=>hash(JSON.stringify(row))
export function editor(api,app){
  const dir=api.dataDir(),{body,art,save}=app.editProfile
  const belief=join(dir,'knowledge/beliefs/beliefs.json')
  const archive=join(dir,'readings',hash(current(api.config())))
  const readingNames=()=>list(archive).filter(n=>/^\d+-[a-f0-9-]+\.json$/.test(n)).sort().reverse()
  function rows(kind){
    const life=app.st()
    switch(kind){
      case 'joy':return [life.state]
      case 'cooldowns':return life.pool.map(p=>({name:p.name,id:p.id,at:life.state.perJoy[p.id]?.lastAt||0}))
      case 'dreams':case 'events':return body.bodyState()[kind]
      case 'works':return art.db.works.filter(w=>!w.removed)
      case 'opinions':return read(belief,{items:[]}).items
      case 'readings':return readingNames()
      case 'outbound':return [...read(join(dir,'physiology/outbound-queue.json'),{}).archived||[],...body.bodyState().resumeFailures||[]]
      case 'sources':return life.careEvents||[]
      default:return life[kind]||[]
    }
  }
  function item(kind,row){
    if(kind!=='readings')return row
    const e=read(join(archive,row))
    return {...e,title:e.items?.[0]?.title,body:e.items?.[0]?.body}
  }
  function view({kind,page=0}){
    if(!Object.hasOwn(schema,kind))throw Error('无效分类')
    const all=rows(kind),fields=schema[kind]
    const indexes=all.map((_,i)=>i)
    if(['history','events'].includes(kind))indexes.reverse()
    page=Math.max(0,Math.min(Math.floor((all.length-1)/10),Number(page)|0))
    const items=indexes.slice(page*10,page*10+10).map(index=>{
      const r=item(kind,all[index])
      return {index,version:signature(r),label:r.title||r.joy||r.name||r.tag||r.day||r.kind||r.status||r.event||r.topic||r.text||r.summary||r.why||kind,
        at:r.at||r.formedAt||0,values:Object.fromEntries(Object.keys(fields).map(k=>[k,r[k]??''])),
        detail:!Object.keys(fields).length?JSON.stringify(r,null,2):undefined}
    })
    return {ok:true,page,total:all.length,items,fields}
  }
  function change({kind,index,version,values,action},beforeDestructive){
    if(!Object.hasOwn(schema,kind))throw Error('无效分类')
    const life=app.st(),all=rows(kind)
    if(action==='add'&&kind==='ideas'){
      if(!values.text?.trim())throw Error('灵感不能为空')
      life.ideas=[...all,{source:'diary',scope:current(api.config()),text:values.text.trim().slice(0,500),at:Date.now()}].slice(-(api.settings().ideaLimit||100));save();return
    }
    if(action==='clear'&&['history','ideas','entries','links','dreams','events'].includes(kind)){
      if(!all.length)throw Error('当前分类已经为空')
      beforeDestructive()
      all.length=0;save();body.saveBody();return
    }
    if(!Number.isInteger(index)||!all[index])throw Error('记录不存在')
    const r=item(kind,all[index])
    if(signature(r)!==version)throw Error('数据已更新，请刷新列表')
    if(action==='reset'){
      if(kind==='cooldowns'){
        if(!r.at&&!life.state.lastJoyAt&&!life.state.nextWakeAt)throw Error('当前没有待重置的间隔')
        beforeDestructive()
        if(life.state.perJoy[r.id])life.state.perJoy[r.id].lastAt=0
        life.state.lastJoyAt=0;life.state.nextWakeAt=0
      }else if(kind==='joy'){
        if(!life.night)throw Error('当前没有睡前判定记录')
        beforeDestructive()
        delete life.night
      }
      else throw Error('不支持重置')
      save();return
    }
    if(action==='remove'&&['history','ideas','entries','links','dreams','events'].includes(kind)){
      beforeDestructive()
      all.splice(index,1);save();body.saveBody();return
    }
    if(action!=='edit'||!Object.keys(schema[kind]).length)throw Error('请使用对应功能页操作')
    const patch={}
    for(const [key,limit] of Object.entries(schema[kind])){
      const v=values[key]
      if(['doneCount','confidence'].includes(key)){
        if(v===''||!Number.isFinite(+v)||+v<0||+v>limit||key==='doneCount'&&!Number.isInteger(+v))throw Error('数值超出范围')
        patch[key]=+v
      }else{
        if(typeof v!=='string'||v.length>limit)throw Error('请检查输入长度')
        patch[key]=v.trim()
      }
    }
    if(('text' in patch&&!patch.text&&kind!=='works')||kind==='works'&&(!patch.title||r.book&&!patch.text))throw Error('标题或正文不能为空')
    if(kind==='readings'){
      const {title,body:content,summary,reflection,opinion}=patch
      Object.assign(r.items[0],{title,body:content})
      delete r.title;delete r.body
      put(join(archive,all[index]),{...r,summary,reflection,opinion});return
    }
    if(kind==='opinions'){
      Object.assign(r,patch,{lastConfirmed:Date.now()})
      put(belief,{items:all})
      put(join(dir,'knowledge/beliefs/vectors.json'),{map:{}})
      return
    }
    if(kind==='works'){
      if(art.busy())throw Error('画室忙碌')
      Object.assign(r,patch,{public:false,pending:false,approved:false})
      if(r.book){
        for(const w of all)if(w.book===r.book)w.title=r.title
        for(const book of [life.novel,life.novelLong]){
          const parts=book?.chapters||book?.parts||[]
          if(!parts.some(x=>x.at===r.at))continue
          book.title=r.title
          for(const [i,p] of parts.entries()){
            const w=all.find(x=>x.book===r.book&&x.at===p.at)
            if(!w)continue
            p.label=novelHeader(book.title,!!book.chapters,i+1)
            if(book.chapters){p.words=w.text.length;p.excerpt=w.text.slice(0,180);if(i===parts.length-1)book.tail=w.text.slice(-240)}
            else p.text=w.text
            if(p.file&&basename(p.file)===p.file&&p.file.endsWith('.docx'))atomic(join(dir,'novel',p.file),makeDocx([p.label,...w.text.split(/\n+/)]))
          }
        }
      }
      art.persist()
    }else Object.assign(r,patch)
    if(['events','dreams'].includes(kind))body.saveBody()
    save()
  }
  return {list:view,change}
}
