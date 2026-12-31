import {recall} from './life-recall.mjs'
import {groupLevel} from './group.mjs'
import realLife from './body/index.mjs'
import {mkdirSync} from 'node:fs'
import {join} from 'node:path'
import {policy,friendOf} from './scene.mjs'

const labels={disabled:'生理未启用',awake:'清醒',away:'暂离',asleep:'睡眠',pendingAway:'准备暂离',pendingSleep:'准备入睡',resuming:'正在处理积压消息'}
export function attachBody(api,dir,cfg,refresh,life){
  const folder=join(dir,'physiology')
  mkdirSync(folder,{recursive:true})
  const settings=()=>({...realLife.defaults,...cfg().physiology})
  const periodLocked=()=>cfg().herGender==='male'
  const effective=()=>({...settings(),...(periodLocked()?{periodEnabled:false}:{}),bodyContact:cfg().bodyContact===true,joyDebug:cfg().joyDebug,enabled:!!cfg().enabled&&settings().enabled===true})
  const commit=patch=>api.saveSettings({physiology:{...settings(),...patch}})
  let tools,context
  const body=realLife.setup({
    ...api,beforeNight:info=>api.beforeNight?.(info),riceReply:msg=>api.rice?.reply(msg),onAvailabilityChange:()=>queueMicrotask(()=>{
      if(lastReady!==ready()){lastReady=ready();refresh()}
    }),config:()=>api.config(),
    command:c=>api.command({...c,run:(...args)=>effective().enabled?c.run(...args):'生理功能未启用'}),
    settings:effective,saveSettings:commit,dataDir:()=>folder,
    route:(path,fn)=>api.route('/body'+path,fn),
    context:fn=>{context=fn},tool:fn=>{tools=fn},
    isOwner:uid=>!!api.config().ownerQQ&&String(uid)===String(api.config().ownerQQ)
  })
  const status=()=>body.availability()
  const ready=()=>['disabled','awake'].includes(status())
  let lastReady=ready()
  api.route('/physiology',async req=>{
    if(req?.method==='POST'){
      const {patch}=await api.core.http.body(req)
      const changes={}
      for(const [k,v] of Object.entries(patch||{})){
        if(!Object.hasOwn(realLife.defaults,k))continue
        const d=realLife.defaults[k]
        if(typeof d==='number'&&v!==''&&Number.isFinite(+v))changes[k]=+v
        else if(typeof d===typeof v)changes[k]=v
        else return {ok:false,message:'生理参数无效 '+k}
      }
      if(changes.awayOutboundMode!==undefined&&!['queue','drop'].includes(changes.awayOutboundMode))return {ok:false,message:'外发策略无效'}
      commit(changes)
      if(changes.awayOutboundMode==='drop')body.clearOutboundQueue()
      refresh()
    }
    return {ok:true,settings:settings(),periodLocked:periodLocked()}
  })
  // 宿主私聊上下文不提供本轮来源，不能把正常来信一律当成主动任务。
  function restHint(chat,scope=api){
    if(chat?.kind!=='private'||!chat.userId||!effective().enabled||cfg().native?.sleep===false)return ''
    const c=scope.config(),owner=String(chat.userId)===String(c.ownerQQ)
    if(!owner&&!friendOf(c,chat.userId))return ''
    const mode=status()
    if(mode!=='away'&&mode!=='asleep')return ''
    const state=owner?(mode==='asleep'?'正在睡觉':'正在暂离'):'暂时不便聊天'
    return '【重要状态】你此刻'+state+'。仅当本轮是系统发起的主动搭话或追问时，只输出 [沉默]，不要调用工具、发送消息或解释原因。'
  }
  function describe(args,scope=api){
    const chat=args.chat
    if(!chat||chat.kind==='system'||!effective().enabled)return ''
    const owner=chat.kind==='private'&&String(chat.userId)===String(scope.config().ownerQQ)
    const friend=chat.kind==='private'&&friendOf(scope.config(),chat.userId)
    if(!owner&&!friend&&chat.kind!=='group')return ''
    const level=owner?(scope.config().ownerLevel||'full'):friend?'social':groupLevel(chat,scope.config())
    if(!policy({...args,level},scope,cfg()).mode)return ''
    if(!owner){
      if(!(friend?settings().friendEnabled:settings().groupEnabled))return ''
      if(!ready())return '当前无法聊天，请保持沉默。'
      const topic=(friend?settings().friendTopics:settings().groupTopics)&&cfg().recallLife?recall(life,String(args.previewText??api.core.hub.lastTextOf?.(args.sessionId)??''),{scope:api.nativeScope(),audience:friend?'friend':'group'}):''
      return [context({...args,previewFriend:friend}),topic].filter(Boolean).join('\n')
    }
    return context(args)
  }
  function build(where,mode,allowed){
    if(!effective().enabled||where.level!=='full'||where.chat.kind!=='private'||String(where.chat.userId)!==String(api.config().ownerQQ))return []
    const basic={real_life_status:'查询此刻精力、水分、饥饿等身体数值与作息状态。',real_life_interact:'记录饮食与照顾。',real_life_routine:'执行或调整作息行动。'}
    return tools(where).map(t=>({...t,description:mode===2?'使用规则：'+t.description:basic[t.name],
      execute:(...args)=>effective().enabled&&allowed()&&['awake','pendingAway','pendingSleep'].includes(status())?t.execute(...args):{ok:false,message:'当前生理状态或权限不允许操作'}}))
  }
  return {readSettings:effective,giftsEnabled:friend=>{const c=effective();return c.enabled&&c.dietEnabled&&(friend?c.friendEnabled&&c.friendFeed:c.groupEnabled&&c.groupFeed)},body,ready,restHint,generation:body.generation,describe,build,status,enabled:()=>effective().enabled,
    sleep:()=>effective().enabled&&settings().sleepEnabled!==false,
    label:()=>labels[status()]||'暂不可用'}
}
