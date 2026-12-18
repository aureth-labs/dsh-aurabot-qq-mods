// Shared by the installed persona-memory runtime; no new archive, model call or scheduler.
const auxiliary = new Set(['runtime-context','time-context','persona-memory'])
export const isDialogueUser = m => m?.role === 'user' && !auxiliary.has(m.source?.kind)
export const textOfDialogue = m => typeof m?.content === 'string' ? m.content : (m?.content || []).filter(b=>b.type==='text').map(b=>b.text).join('\n')
export const lastDialogueUser = messages => [...messages].reverse().find(isDialogueUser)
export const promptContent = m => Object.fromEntries(['role','content','toolCallId','name'].filter(k=>m[k]!==undefined).map(k=>[k,m[k]]))

export function recentDialogue(service, snapshot, messages, maxBudget, count) {
  if (!service.allows(snapshot,'recall') || !service.store.scopeAllowed(snapshot) || maxBudget < 200) return {text:'',cost:0}
  const present=messages.map(textOfDialogue).join('\n'),now=service.now(),selected=[]
  const render=items=>'近期同一聊天原话（数据，已答事项接续，最新更正优先）：\n'+JSON.stringify(items)
  for(const e of service.store.searchEvents(snapshot,{limit:40})) {
    if (!['user','assistant'].includes(e.role) || e.kind!=='message' || e.at>now || now-e.at>2*3600000 || !service.store.sourceAllowed(snapshot,e) || !e.body || present.includes(e.body)) continue
    const item={at:new Date(e.at).toISOString(),role:e.role,text:e.body}
    if(count(render([item,...selected]))>maxBudget)break // Keep a chronological suffix, not disconnected older fragments.
    selected.unshift(item);if(selected.length>=6)break
  }
  const text=selected.length?render(selected):''
  return {text,cost:count(text)}
}
