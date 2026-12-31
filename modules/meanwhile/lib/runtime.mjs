// Background jobs revalidate when leaving the queue. Panel actions run separately.
export function balanceSource(provider){
  if(provider==='deepseek-account')return 'deepseek-account'
  return ['deepseek','deepseek-official'].includes(provider)?'api-key':''
}
export function runtime(api,cfg,body){
  function provider(vision=false){
    const model=api.config().model
    let selected=vision&&model?.visionModel?.model?model.visionModel:model
    if(!selected?.provider||!selected.model){
      try{selected=api.dsh?.get?.('agentDefaultModel')?.currentSelection?.()}catch{}
    }
    return String(selected?.provider||'').toLowerCase()
  }
  function modelBlocked(vision=false){
    if(!api.rice?.empty?.())return false
    const mode=cfg().rice?.binding||'auto'
    if(mode==='off')return false
    if(mode==='linked'&&(!vision||!api.config().model?.visionModel?.model))return true
    return balanceSource(provider(vision))===api.rice.source()
  }
  function reason(name){
    const host=api.config()
    if(!cfg().enabled||host.enabled===false)return '总开关关闭'
    if(host.debug||host.dryRun)return [host.debug&&'调试',host.dryRun&&'试运行'].filter(Boolean).join('、')
    if(modelBlocked())return '关联的米缸已断粮'
    if(name==='睡前日记')return body().status()==='pendingSleep'?'':'未准备入睡'
    if(name==='睡梦')return body().status()==='asleep'?'':'未入睡'
    if(!body().ready())return '睡眠或暂离中'
    if(name==='自主生活'&&api.rice?.economy())return '米缸红线节流'
    return ''
  }
  return {provider,modelBlocked,reason,automatic:name=>!reason(name)}
}
