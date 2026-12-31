// Local, on-demand inspection. Estimate visible text only, never billing usage.
const categories={
  relationship_hint:'关系',life_recall:'生活',joy_list:'生活',joy_do:'生活',love_advice:'关系',group_feed:'投喂',private_feed:'投喂',
  social_read:'阅读',social_read_list:'阅读',search_meme_wiki:'知识库',moegirl_search:'知识库',moegirl_page:'知识库',
  real_life_status:'生理',real_life_interact:'生理',real_life_routine:'生理'
}
const reference=new RegExp('\\b(?:'+Object.keys(categories).join('|')+'|qq_[a-z][a-z0-9_]*|real_life_[a-z][a-z0-9_]*|recall_history|diary_read|lookup_person|chat_impression|modlens_read_image|save_good_line|mark_bot_comment)\\b','g')
function estimate(s){
  let n=0
  for(const ch of s){
    if(ch.codePointAt(0)>=0x2e80)n++
    else if(/[A-Za-z0-9_]/.test(ch))n+=1/3.6
    else n+=/\s/.test(ch) ? 0.05 : 0.8
  }
  return Math.round(n)
}
const plain=x=>typeof x==='string'?x:typeof x?.text==='string'?x.text:JSON.stringify(x??'')
export function inspectPrompt({layers={},tools,mode,baseline,tableLabel='实际工具表',scan=true}){
  const counts=new Map(),issues=[],seen=new Set(),lines=new Map()
  const add=(name,text)=>{
    if(!text)return
    counts.set(name,(counts.get(name)||0)+estimate(text))
  }
  function flag(source,reason,needle='',text='',pos=text.indexOf(needle)){
    const key=source+'|'+reason+'|'+needle
    if(seen.has(key))return
    seen.add(key)
    if(issues.length<40)issues.push({source,reason,needle,before:text.slice(Math.max(0,pos-55),pos),after:text.slice(pos+needle.length,pos+needle.length+65)})
  }
  const known=Array.isArray(tools)
  const rows=known?tools.map(t=>t?.function||t||{}):[]
  const names=new Set(rows.map(t=>t.name).filter(Boolean))
  function check(source,text){
    if(!scan||!text)return
    if(known)for(const m of text.matchAll(reference)){
      if(!names.has(m[0]))flag(source,'提到了工具表中缺少的名称',m[0],text,m.index)
    }
    for(const line of text.split(/\r?\n/)){
      const s=line.trim()
      if(s.length<16||s.length>500||!/(调用|工具|禁止|必须|不要|不得|只允许|务必|使用规则)/.test(s))continue
      if(lines.has(s))flag(source,'重复规则，首次出现在「'+lines.get(s)+'」',s,text)
      else lines.set(s,source)
    }
  }
  for(const [source,value] of Object.entries(layers)){
    const text=Array.isArray(value)?value.map(plain).join('\n'):plain(value)
    add(source,text)
    if(!['历史消息','本轮输入'].includes(source))check(source,text)
  }
  const visited=new Set()
  for(const t of rows){
    const name=t.name
    const own=Object.hasOwn(categories,name)
    const description=typeof t.description==='string'?t.description:''
    const json=JSON.stringify(t)
    add('工具 · '+(own?categories[name]:'其他'),json)
    if(!name)continue
    if(visited.has(name))flag(tableLabel,'工具名称重复',name,json)
    visited.add(name)
    if(own&&mode===0)flag(tableLabel,'场景关闭但仍有工具',name,json)
    else if(own&&mode!==undefined&&description.includes('使用规则：')!==(mode===2))
      flag(tableLabel,mode===2?'缺少使用规则':'当前模式不应包含使用规则',name,json)
    check(tableLabel,description)
  }
  if(known&&baseline){
    for(const name of baseline.names)if(!names.has(name))flag('构建对照','最近构建有，本次请求未提供，可能被过滤或状态已变化',name,name)
    for(const name of names)if(Object.hasOwn(categories,name)&&!baseline.names.includes(name))flag(tableLabel,'请求有，最近构建没有，请核对场景或旧工具缓存',name,name)
  }
  const parts=[...counts].filter(([,n])=>n>0).sort((a,b)=>b[1]-a[1])
  return {parts,total:parts.reduce((sum,[,n])=>sum+n,0),issues,count:seen.size,known,baseline:baseline?.at}
}
export function inspectView(view,baseline){
  const {实际工具表:tools,模型返回:output,"此前工具表（参考）":reference,...layers}=view.detail
  return inspectPrompt({layers,tools,baseline:view.index===view.total-1?baseline:null})
}
export function inspectCall(input){
  const layers={}
  for(const [k,label] of Object.entries({system:'系统提示',text:'用户输入',prompt:'任务提示',userText:'续聊提示'})){
    if(input[k])layers[label]=input[k]
  }
  return inspectPrompt({layers,scan:false})
}
