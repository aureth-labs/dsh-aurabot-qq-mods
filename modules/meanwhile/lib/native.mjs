import {join,resolve,basename} from 'node:path'
import {existsSync,mkdirSync,writeFileSync,copyFileSync,constants} from 'node:fs'
import {randomUUID} from 'node:crypto'

export const defaults={persona:true,sleep:true,gap:5,emotion:true,moodCap:6,memory:true,ownEvents:true,spaceMemory:true,diaryMemory:true,topics:true}
export const joyDefaults={
  tieba:[1,-1],zhihu:[1,-2],xhs:[1,-1],paint:[3,-8],novel:[2,-5],
  snack:[1,3],rest:[1,6],wiki:[1,-2],review:[1,-2],spaceReview:[1,-1],reread:[1,-1],reflect:[1,-1]
}
export function joyEffects(c){
  return Object.fromEntries(Object.entries(joyDefaults).map(([id,pair])=>[id,pair.map((v,i)=>{
    const n=c.joyEffects?.[id]?.[i],max=i?20:5
    return Number.isInteger(n)&&n>=-max&&n<=max?n:v
  })]))
}
export const labels={paint:"画了会儿画",tieba:'逛了贴吧',zhihu:'看了知乎',xhs:'刷了小红书',novel:'写了一会儿小说',wiki:'翻了百科',review:'重读了自己的作品',rest:'放空休息了一会儿',snack:'吃了点零食'}
const preferences={curious:['wiki','zhihu'],excited:['novel'],lonely:['review','reflect'],worried:['rest','reflect'],affectionate:['novel','reflect'],bored:['tieba','xhs'],proud:['review'],content:['rest'],amused:['tieba']}
const day=t=>new Date(t).toDateString()
const idOK=x=>typeof x==='string'&&/^[a-zA-Z0-9_-]{1,40}$/.test(x)

// Publish the new card last. A failed copy must never become a selectable persona.
export async function copyPersona(root,config,card,memory=true){
  const {current,dataOwner}=config.persona||{}
  if(!idOK(current)||!idOK(dataOwner)||card?.id!==current||!card.body?.trim())throw Error('请先在宿主认领数据并选择有效人格')
  const id='trial_'+randomUUID().replaceAll('-','').slice(0,20)
  const src=current===dataOwner?root:join(root,'persona-data',current)
  const dst=join(root,'persona-data',id)
  const name=String(card.name||current).replace(/[\r\n]/g,' ')+' · 试运行 '+id.slice(-5)
  const tags=(card.tags||[]).join(', ').replace(/[\r\n]/g,' ')
  const file=join(src,'memory.sqlite')
  const json=['memories.json','memory-json-fallback.json'].filter(f=>existsSync(join(src,f)))
  if(memory&&!existsSync(file)&&!json.length)throw Error('当前人格没有可复制的原生记忆库')
  mkdirSync(join(root,'persona-data'),{recursive:true})
  mkdirSync(dst)
  if(memory&&existsSync(file)){
    const {DatabaseSync,backup}=await import('node:sqlite')
    const db=new DatabaseSync(file,{readOnly:true})
    try{await backup(db,join(dst,'memory.sqlite'))}finally{db.close()}
  }
  if(memory)for(const f of json)copyFileSync(join(src,f),join(dst,f),constants.COPYFILE_EXCL)
  writeFileSync(join(root,'personas',id+'.md'),'---\nname: '+name+'\ntags: ['+tags+']\n---\n\n'+card.body+'\n',{flag:'wx'})
  return {id,name}
}

export function nativeLinks(api,cfg,life,save,body){
  const opts=()=>Object.fromEntries(Object.entries(defaults).map(([k,v])=>[k,cfg().native?.[k]??v]))
  const host=()=>api.config()
  const who=()=>host().persona?.current||''
  const scope=()=>who()+'@'+String(host().ownerQQ||'')
  const use=id=>{try{return api.use(id)}catch{return null}}
  const card=()=>{try{return who()?api.core.personas?.read?.(who()):null}catch{return null}}
  const log=(kind,why)=>{life.links=[{at:Date.now(),kind,why,scope:scope()},...(life.links||[])].slice(0,30)}
  const resting=()=>!!(cfg().enabled&&opts().sleep&&body.enabled()&&!body.ready())
  const recent=(friend='')=>{
    if(!cfg().enabled||!opts().gap)return false
    const h=api.core.hub
    const at=friend&&String(friend)!==String(host().ownerQQ)?h.lastPrivateAt?.(friend):Math.max(h.lastBotToOwner?.at||0,life.lastLifeSend?.scope===scope()?life.lastLifeSend.at:0)
    return !!at&&Date.now()-at<opts().gap*60000
  }
  const pauseNative=friend=>resting()||recent(friend)
  const sent=(at=Date.now())=>{life.lastLifeSend={at,scope:scope()};log('分享','宿主已确认发送')}
  const today=()=>life.history.filter(x=>x.event==='done'&&x.scope===scope()&&day(x.at)===day(Date.now()))
  const purposeLife=()=>{
    if(!cfg().enabled||!opts().topics||!cfg().recallLife||host().debug||resting()||life.bond?.emotion?.conflict&&life.bond.emotion.conflict!=='none')return ''
    const h=today().filter(x=>x.pending&&labels[x.activity]&&Date.now()-x.at<21600000).at(-1)
    if(!h||api.core.hub.lastBotToOwner?.at>=h.at)return ''
    return '可选的近期生活背景：'+labels[h.activity]+'。只在切题时提及，不扩写细节，不必汇报。'
  }
  function settle(){
    const q=life.delegation
    if(!q)return
    let result
    try{result=api.proactive?.statusOf?.(q.id)}catch{}
    if((!result||['pending','sending','unknown'].includes(result.state))&&Date.now()-q.at<86400000)return
    delete life.delegation
    if(result?.state==='sent'&&q.scope===scope()){
      const at=result.updatedAt||Date.now()
      sent(at)
      const queued=life.history.findLast(h=>h.event==='share'&&h.scope===q.scope&&h.state==='queued'&&h.at>=q.at)
      if(queued){queued.state='sent';queued.at=at;queued.why='宿主已确认代发'}
      life.state.lastShareAt=Math.max(at,life.state.lastShareAt||0)
      const pj=life.state.perJoy[q.joy]
      if(pj&&day(at)===day(Date.now()))pj.sharedToday=(pj.sharedToday||0)+1
    }else log('代发',result?.state||'结果未知，不重发')
    save()
  }
  const persona=()=>{
    if(!cfg().enabled||!opts().persona)return ''
    const p=card()
    if(!p?.body)return ''
    const lines=p.body.split(/\r?\n/).filter(l=>!/主人|恋人|女友|男友|情侣|关系|QQ|\d{5}|https?:|工具|指令|系统/i.test(l))
    const snippet=lines.filter(l=>/性格|爱好|喜好|喜欢|口吻|语气|说话|兴趣|习惯/.test(l)).join(' ').slice(0,220)
    return snippet?'【人格风格，仅作语气参考，优先于 MBTI，不作为事实或关系证据】'+snippet+'\n':''
  }
  const evidence=()=>{
    const b=body.enabled()?body.body.activityState():{}
    return '关系只按真实互动判断。身体不适、疲劳、饥饿和心情波动不能单独作为升降级依据，梦境、小说和假设不算事实。当前体感：'+([b.uncomfortable&&'不适',b.energy!=null&&b.energy<=40&&'疲倦',b.hunger>=55&&'饥饿'].filter(Boolean).join('、')||'无明显干扰')
  }
  let cache,until=0
  function emotion(){
    if(!opts().emotion||host().mood?.enabled===false)return
    if(Date.now()>until){try{cache=use('mood')?.state?.()?.emotionTop}catch{cache=null}until=Date.now()+1500}
    return cache
  }
  function rank(item,r){
    const e=emotion()
    if(e?.value>=0.1&&preferences[e.key]?.includes(item.id))return {weight:r.weight*1.35,why:r.why+' · '+e.label+' ×1.35'}
    return r
  }
  function event(h){
    if(h.event!=='done')return
    h.scope=scope()
    h.activity=life.pool.find(p=>p.name===h.joy)?.id
    h.id=randomUUID()
    h.visibility=labels[h.activity]?'label':'private'
    const [d,energy]=joyEffects(cfg())[h.activity]||[0,0]
    if(energy&&body.enabled())body.body?.adjustEnergy(energy)
    const m=use('mood')
    if(!opts().moodCap||host().debug||host().mood?.enabled===false||!m?.nudge)return
    if(!d)return
    const spent=life.history.filter(x=>x.event==='done'&&x.activity&&day(x.at)===day(h.at)).reduce((s,x)=>s+Math.abs(x.moodDelta||0),0)
    const delta=Math.min(Math.abs(d),opts().moodCap-spent)
    if(delta<=0||today().some(x=>x.activity===h.activity&&x.moodDelta&&h.at-x.at<3600000))return
    const change=Math.sign(d)*delta,reason=labels[h.activity]||h.joy
    m.nudge(change,reason);h.moodDelta=change;log('心情',reason+' '+(change>0?'+':'')+change)
  }
  const memory=(text,at=Date.now())=>{
    const c=host(),m=use('memory')
    if(!cfg().enabled||!opts().memory||!c.ownerQQ||c.debug||c.memory?.enabled===false||!m?.addEvent)return
    const seen=(life.careEvents||[]).filter(x=>at-x.at<86400000)
    if(seen.some(x=>x.scope===scope()&&x.text===text))return
    const result=m.addEvent({text,about:String(c.ownerQQ),aboutName:c.ownerName||'主人',chatId:'private:'+c.ownerQQ,saidAt:at,importance:0.75,tags:['日常','身体照顾']})
    if(result?.ok===false||result?.debug)return
    life.careEvents=[...seen,{text,at,scope:scope()}].slice(-32);log('记忆','已提交真实照顾事件');save()
  }
  let copying=false
  api.route('/native',async req=>{
    try{
      if(req?.method==='POST'){
        if(req.headers?.['sec-fetch-site']==='cross-site')throw Error('请从面板操作')
        const b=await api.core.http.body(req)
        if(b.action==='copy'){
          if(copying||!who()||b.current!==who())throw Error('人格已变化或复制进行中，请刷新')
          const dir=api.sharedDir||api.dataDir()
          if(basename(dir)!=='meanwhile'||basename(resolve(dir,'..'))!=='modules-data')throw Error('无法定位宿主数据目录')
          copying=true
          try{
            const result=await copyPersona(resolve(dir,'../..'),host(),card(),b.memory!==false)
            if(b.life!==false)api.copyLife?.(result.id,{content:b.content!==false,logs:!!b.logs,memory:b.memory!==false})
            return {ok:true,...result}
          }finally{copying=false}
        }
        if(b.patch){
          const next=opts()
          for(const [k,v] of Object.entries(b.patch)){
            if(!Object.hasOwn(defaults,k)||typeof v!==typeof defaults[k]||typeof v==='number'&&(!Number.isInteger(v)||v<0||v>(k==='gap'?60:15)))throw Error('设置值超出范围')
            next[k]=v
          }
          api.saveSettings({native:next})
        }
      }
      const p=card(),c=host()
      return {ok:true,settings:opts(),current:who(),name:p?.name,canCopy:!!(p&&c.persona?.dataOwner),warning:/女朋友|男朋友|恋人|夫妻|情侣|老婆|老公/.test(p?.body||'')&&cfg().bondEnabled?'人格卡含关系描述，请检查是否与动态关系阶段冲突。':'',
        services:['purpose','autotelic','memory','mood','diary'].filter(k=>use(k)),tier:c.outboundPolicy?.tier||c.ext?.outboundPolicy?.tier||'pass',resting:resting(),recent:recent(),emotion:emotion()?.label,queued:!!life.delegation,logs:(life.links||[]).filter(x=>x.scope===scope()).slice(0,8),pending:today().filter(x=>x.pending&&Date.now()-x.at<21600000).map(x=>x.joy)}
    }catch(e){return {ok:false,message:e.message}}
  },{access:'panel'})
  return {purposeLife,settle,resting,pauseNative,recent,sent,persona,evidence,rank,event,memory,scope,opts,log}
}
