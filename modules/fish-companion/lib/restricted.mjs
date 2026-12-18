import {fishModel} from './model.mjs'
import {randomUUID} from 'node:crypto'

// DSH publishes agent/created before queuing the first message. Keep the message
// unavailable until the exact child has installed its tool filter.
export async function restrictedTurn(api, prompt, previous, seconds) {
  const dsh=api.dsh
  const service=dsh?.get?.('subagents')
  if(!service?.startActivation || !dsh.agents?.create || !dsh.on) throw Error('当前 DSH 不支持受限子代理')
  const childId=randomUUID()
  const toolName='pet_read_recent_mail'
  const agentOptions=fishModel(api)
  const parent=await dsh.agents.create({sessionId:randomUUID(),agentOptions,setup:async ctx=>{ctx.tools.restrict({allow:[]})}})
  const audit=message=>api.log?.info?.('受限子会话 '+childId+' · '+message)
  let ready=false,activation,off
  try {
    off=dsh.on('agent/created',({agent})=>{
      if(agent.id!==childId)return
      agent.ctx.tools.restrict({allow:[]})
      agent.ctx.tools.register(api.defineTool({
        name:toolName,description:'读取主人允许的本宠物近期通信。',properties:{},
        execute:async()=>{audit('执行 '+toolName+'，返回 '+previous.length+' 封已完成通信');return {ok:true,message:JSON.stringify(previous)}}
      }))
      const registry=agent.ctx.tools
      const visible=[...registry.view(agent).visible.keys()]
      if(visible.length!==1 || visible[0]!==toolName)throw Error('子会话工具核验失败：'+visible.join(','))
      audit('宿主可见工具='+visible.join(',')+'；命令与通用文件工具均不可见')
      ready=true
    })
    activation=await service.startActivation({
      provider:'spawn',agentOptions,parent:parent.agent,childId,agentPreset:'aurabot-social',maxDepth:1,
      label:'宠物 · 受限通信',delivery:'caller',signal:AbortSignal.timeout(seconds*1000),
      get prompt(){
        if(!ready)throw Error('宿主尚未确认工具白名单，已停止受限委派')
        return [{type:'text',text:prompt}]
      }
    })
    const result=await activation.result
    if(!ready || result.error || result.stopReason!=='completed')throw Error('受限子代理未完成回信')
    return (result.output||[]).filter(x=>x.type==='text').map(x=>x.text).join('').trim()
  } finally {
    try {await activation?.dispose()} finally {try {off?.()} finally {await parent.dispose()}}
  }
}
