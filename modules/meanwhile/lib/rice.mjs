import {balanceSource} from './runtime.mjs'
import {readFileSync,writeFileSync,renameSync,existsSync} from 'node:fs'
import {join} from 'node:path'
import {AsyncLocalStorage} from 'node:async_hooks'
import {policy} from './scene.mjs'
import {groupLevel} from './group.mjs'

export const emergency=new AsyncLocalStorage()
const defaults={source:'auto',binding:'auto',enabled:false,seconds:60,yellow:20,red:10,currency:'CNY',wait:60,hours:12,group:false,wake:15,mood:true,economy:false,
  text:'米缸空了……我得下线了555'}
const minute=60000
export function parseBalance(data,o){
  const row=data?.balance_infos?.find(x=>x?.currency===o.currency)
  const amount=v=>typeof v==='string'&&/^-?\d+(\.\d+)?$/.test(v)&&Number.isFinite(+v)?+v:null
  const total=amount(row?.total_balance)
  if(total===null||typeof data.is_available!=='boolean')throw Error('invalid')
  return {source:'api-key',confirmedUnavailable:data.is_available===false,total,grant:amount(row.granted_balance),currency:o.currency,
    stage:!data.is_available?'断粮':total<=o.red?'红线':total<=o.yellow?'偏低':'充足'}
}
class BalanceError extends Error {}
export function accountBalance(res,o){
  if(!res)throw new BalanceError('请先在 DSH 登录 DeepSeek 账号')
  if(res.status!=='ready')throw new BalanceError('登录额度暂不可用，请检查 DSH 登录状态或稍后重试')
  let count=0,total=0,grant=0
  for(const key of ['value','bonusWallets']){
    const wallets=res[key]??[]
    if(!Array.isArray(wallets))throw new BalanceError('登录钱包格式异常')
    for(const wallet of wallets){
      if(!wallet)throw new BalanceError('登录钱包数据不完整')
      if(String(wallet.currency||'CNY').trim().toUpperCase()!==o.currency)continue
      const v=wallet.balance
      const n=typeof v==='string'&&/^-?\d+(\.\d+)?$/.test(v.trim())?Number(v):v
      if(!Number.isFinite(n))throw new BalanceError('登录钱包金额格式异常')
      total+=n
      if(key==='bonusWallets')grant+=n
      count++
    }
  }
  if(!count)throw new BalanceError('没有可读取的 '+o.currency+' 登录钱包，请检查账户币种')
  total=Math.round(total*1e6)/1e6
  grant=Math.round(grant*1e6)/1e6
  if(!Number.isFinite(total)||!Number.isFinite(grant))throw new BalanceError('登录钱包金额异常')
  return {source:'deepseek-account',total,grant,currency:o.currency,confirmedUnavailable:false,
    stage:total<=o.red?'红线':total<=o.yellow?'偏低':'充足'}
}

async function queryAccount(api,o){
  let svc,timer
  try{svc=api.dsh?.get?.('deepseekAccount')}catch{}
  if(typeof svc?.getBalance!=='function')throw new BalanceError('当前 DSH 未提供 DeepSeek 账号余额服务')
  try{
    const result=await Promise.race([
      svc.getBalance({
        version:process.env.DSH_CLIENT_VERSION||process.env.DSH_VERSION||'unknown',
        locale:process.env.DSH_LOCALE||'zh_CN',
        timezoneOffsetSeconds:-new Date().getTimezoneOffset()*60
      }),
      new Promise((_,reject)=>{
        timer=setTimeout(()=>reject(new BalanceError('登录额度查询超时（12 秒）')),12000)
        timer.unref?.()
      })
    ])
    return accountBalance(result,o)
  }finally{clearTimeout(timer)}
}

const hint=(stage,woke,group=false)=>{
  if(group)return '最近米缸快空了，还没等到主人回应。看气氛决定是否顺口吐槽，也可以完全不提。不要透露金额、账号或私聊内容，不向群友索要钱款。'
  const detail=stage==='恢复'?'米缸又充足了，原因未知。':'米缸（可用模型余额）'+stage+'。'
  return '【私人体感】'+detail+(woke?'刚被这份担忧惊醒，梦境只当意象。':'')+'结合眼下情绪、作息和话题，自行决定是否提及、换个话题或保持沉默，不必报数或催促。'
}
export function riceJar(api,cfg,dir,body,links,life,save){
  const file=join(dir,'rice.json')
  let s={logs:[]},damaged=false
  try{
    if(existsSync(file)){
      const stored=JSON.parse(readFileSync(file,'utf8'))
      if(!Array.isArray(stored?.logs))throw Error('state')
      s=stored
      if(s.stage&&!s.source){
        s.source='api-key'
        s.confirmedUnavailable=s.stage==='断粮'
      }
      s.apiHandled??=s.source==='api-key'&&!!s.handled
    }
  }catch{damaged=true}
  const persist=()=>{writeFileSync(file+'.tmp',JSON.stringify(s));renameSync(file+'.tmp',file)}
  const log=text=>{s.logs=[{at:Date.now(),text},...s.logs].slice(0,12)}
  const opts=()=>({...defaults,...cfg().rice})
  const host=()=>api.config()
  const enabled=()=>!damaged&&cfg().enabled&&opts().enabled&&host().enabled&&!host().debug&&!host().dryRun
  const source=(o=opts())=>o.source==='auto'?balanceSource(api.runtime?.provider?.()):o.source
  const matches=row=>!!row&&row.source===source()&&row.currency===opts().currency
  const fresh=()=>matches(s)&&s.currency===opts().currency&&Date.now()-s.at<Math.max(180000,opts().seconds*3000)
  const red=()=>enabled()&&fresh()&&s.stage==='红线'
  const owner=()=>String(host().ownerQQ||'')
  const allowed=(chat,scope=api)=>policy({chat,level:chat.kind==='group'?groupLevel(chat,scope.config()):scope.config().ownerLevel||'full'},scope,cfg()).mode
  let busy=false,closed=false,error='',last=0,sample
  api.onDispose(()=>{closed=true})
  function transition(result,now,o){
    const switched=s.stage&&!matches(s)
    const prev=switched?null:s.stage
    if(result.source==='api-key'&&!result.confirmedUnavailable)s.apiHandled=false
    const previous=s.total
    Object.assign(s,result,{at:now})
    if(prev===s.stage)return
    const recovered=prev&&s.stage==='充足'&&s.total>o.yellow&&s.total>previous
    s.event=recovered?'恢复':s.stage
    s.since=now;s.handled=result.confirmedUnavailable&&!!s.apiHandled;s.cue=0;s.firstCue=0;s.answered=false;s.woke=false;s.rolled=false
    if(switched){
      s.nudge=0
      log('切换余额来源或币种，重新记录基线')
      return
    }
    log('米缸'+s.event)
    if(o.mood&&links.opts().moodCap&&host().mood?.enabled!==false&&(s.stage==='红线'||recovered)&&now-(s.nudge||0)>3600000){
      const day=t=>new Date(t).toDateString()
      const used=life.history.filter(x=>day(x.at)===day(now)).reduce((sum,x)=>sum+Math.abs(x.moodDelta||0),0)
      const mood=api.use('mood')
      if(used<links.opts().moodCap&&mood?.nudge){
        const moodDelta=recovered?1:-1
        mood.nudge(moodDelta,'米缸'+s.event)
        s.nudge=now
        life.history.push({event:'rice',activity:'rice',at:now,moodDelta,scope:links.scope()})
        save()
      }
    }
  }
  function context(chat,scope=api){
    if(!enabled()||!fresh()||!chat||!body.ready()||!allowed(chat,scope))return ''
    const o=opts(),now=Date.now()
    if(chat.kind==='group'){
      if(!o.group||!red()||!s.cue||s.answered||now-s.firstCue<o.wait*minute||
        !host().allow?.groups?.map(String).includes(String(chat.groupId)))return ''
      return hint('红线',false,true)
    }
    if(chat.kind!=='private'||!owner()||String(chat.userId)!==owner())return ''
    if(s.event==='恢复'&&now-s.since<3600000)return hint('恢复')
    if(red()&&(!s.answered||now-s.since<10*minute)||s.stage==='偏低'&&(now-s.since)%(o.hours*3600000)<5*minute)return hint(s.stage,s.woke&&now-s.since<10*minute)
    return ''
  }
  async function react(o,now){
    const uid=owner(),chatId='private:'+uid,chat={kind:'private',chatId,userId:uid}
    if(!uid||api.core.mutes?.muted?.(chatId))return
    if(s.stage==='断粮'){
      if(!enabled()||!fresh()||!s.confirmedUnavailable||s.handled)return
      s.handled=true;s.apiHandled=true;log('断粮保底已登记，本轮不重试');persist()
      try{
        const result=await emergency.run(chatId,()=>api.sendText(chatId,o.text,{proactive:true,proactiveCause:'rice-empty'}))
        log(result&&!result.silent?'保底已提交宿主':'保底被拦截或未送出')
      }catch{log('保底提交异常，送达未知')}
      persist()
      return
    }
    if(!red()||!allowed(chat)||s.answered||now-(s.cue||0)<o.hours*3600000)return
    if(body.status()==='asleep'&&!s.rolled&&now-s.since<2*minute){
      s.rolled=true;persist()
      if(Math.random()*100<o.wake){
        s.woke=true;log('担忧米缸而惊醒');persist()
        await body.body.riceWake()
      }
    }
    if(s.answered||!body.ready()||closed||!allowed(chat)||!red()||owner()!==uid||links.recent()||life.delegation)return
    const hub=api.core.hub
    if(now-(hub.lastOwnerChatAt||0)<5*minute||!hub.runTurnInChat)return
    await api.lifeSpeechGuard(async()=>{
      s.cue=Date.now();s.firstCue||=s.cue;log('交给 TA 自行决定是否联系主人');persist()
      const prompt='【内部感受，不是主人发言】'+hint('红线',s.woke&&now-s.since<10*minute)+'不想打扰时只回 [沉默]。'
      const outcome=await api.trace('米缸预警','chat',{prompt},()=>hub.runTurnInChat(chatId,prompt,{kind:'rice-alert'}))
      if(outcome?.reason==='busy'){s.cue=0;s.firstCue=0}
      log(outcome?.sent?'自主发言':outcome?.ok?'选择沉默':'未完成主动判断');persist()
    },false)
  }
  async function poll(manual=false){
    const o=opts()
    if(busy||closed||!manual&&(!enabled()||Date.now()-last<o.seconds*1000-500))return
    busy=true;last=Date.now()
    const selected=source(o),preview=!enabled()
    const stale=()=>closed||selected!==source()||JSON.stringify(o)!==JSON.stringify(opts())
    let phase='读取 DSH 凭据失败'
    try{
      if(!selected)throw new BalanceError('无法自动识别提供方，请选择余额来源并保存')
      let result
      if(selected==='deepseek-account'){
        phase='读取 DeepSeek 登录额度失败，请检查 DSH 账号与网络'
        result=await queryAccount(api,o)
      }else{
        const credentials=api.dsh?.credentials?.resolve ? api.dsh.credentials : api.dsh?.get?.('credentials')
        if(typeof credentials?.resolve!=='function'){error='DSH 凭据服务不可用';return}
        const key=(await credentials.resolve('DEEPSEEK_API_KEY'))?.value?.trim()
        if(!key){error='DSH 未配置 DeepSeek 官方 API Key';return}
        phase='连接 DeepSeek 余额接口失败，请检查网络'
        const r=await fetch('https://api.deepseek.com/user/balance',{headers:{Authorization:'Bearer '+key},redirect:'error',signal:AbortSignal.timeout(10000)})
        if(!r.ok){error='查询失败 HTTP '+r.status;return}
        phase='余额接口未返回有效 JSON'
        result=parseBalance(await r.json(),o)
      }
      if(stale())return
      error=''
      if(preview||!enabled()){sample={...result,at:Date.now()};return}
      sample=undefined
      phase='查询成功，更新米缸记录失败'
      transition(result,Date.now(),o)
      persist()
      phase='查询成功，处理预警失败'
      await react(o,Date.now())
    }catch(e){if(stale())return;error=e instanceof BalanceError?e.message:e?.message==='invalid'?'余额格式异常或找不到所选币种 '+o.currency:e?.name==='TimeoutError'?'余额查询超时（10 秒）':phase}
    finally{busy=false}
  }
  api.every(15000,()=>poll(),'米缸预警')
  api.route('/rice',async req=>{
    if(req?.method==='POST'){
      if(req.headers?.['sec-fetch-site']==='cross-site')return {ok:false,message:'请从面板操作'}
      const b=await api.core.http.body(req)
      if(b.patch){
        const n={...opts()}
        for(const k of Object.keys(defaults))if(typeof b.patch[k]===typeof defaults[k])n[k]=b.patch[k]
        n.text=n.text.trim()
        if(!['auto','api-key','deepseek-account'].includes(n.source)||!['auto','off','linked'].includes(n.binding)||!['CNY','USD'].includes(n.currency)||!n.text||n.text.length>200||!(n.yellow>n.red&&n.red>0&&Number.isFinite(n.yellow))||
          Object.entries({seconds:[15,3600],wait:[1,1440],wake:[0,100],hours:[1,72]}).some(([k,[a,z]])=>!Number.isInteger(n[k])||n[k]<a||n[k]>z))
          return {ok:false,message:'请检查范围、币种和文案，黄线须高于红线且红线大于零'}
        api.saveSettings({rice:n});sample=undefined;error='';last=0
      }
      if(b.action==='query')await poll(true)
    }
    const paused=[host().debug&&'调试',host().dryRun&&'试运行',!host().enabled&&'宿主关闭',!cfg().enabled&&'生活关闭',!opts().enabled&&'监测关闭'].filter(Boolean).join('、')
    return {ok:true,source:source(),provider:api.runtime?.provider()||'未知',settings:opts(),state:matches(s)?s:{logs:s.logs},error:damaged?'米缸记录损坏，已暂停以防重复发送':error||(!source()?'请选择余额来源并保存':''),busy,sample:!enabled()&&matches(sample)?sample:undefined,paused,active:!!enabled(),previews:[hint('红线',true),hint('红线',false,true),hint('恢复')]}
  },{access:'panel'})
  return {context,source,reply(msg){
    if(!msg.simulated&&msg.kind==='private'&&String(msg.userId)===owner()&&enabled()&&fresh()&&['红线','偏低'].includes(s.stage)&&!s.answered){s.answered=true;try{persist()}catch{}}
  },diary:(contains=at=>new Date(at).toDateString()===new Date().toDateString())=>enabled()&&matches(s)&&s.since&&contains(s.since)&&s.event!=='充足'?'米缸'+s.event:'',
  empty:()=>enabled()&&fresh()&&s.stage==='断粮'&&s.confirmedUnavailable===true,
  economy:()=>enabled()&&fresh()&&red()&&opts().economy}
}
