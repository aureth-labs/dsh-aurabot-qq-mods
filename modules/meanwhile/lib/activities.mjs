// Only autonomous jobs use this queue. Chat and explicit panel actions never wait behind it.
export function createBackground(api,allowed){
  const waiting=[]
  let current=null,closed=false,lastChat=0,lastSkip=''
  function eligible(job){
    if(closed||Date.now()-job.at>180000)return false
    if(!allowed(job.name))return false
    if(job.name==='睡梦'||job.name==='睡前日记')return job.valid()
    const recent=Math.max(lastChat,Number(api.core.hub.lastOwnerChatAt)||0)
    return Date.now()-recent>=15000&&job.valid()
  }
  async function pump(){
    if(current)return
    while(waiting.length){
      const job=current=waiting.shift()
      try{
        if(!eligible(job)){
          lastSkip=job.name+' · 状态变化、聊天中或任务过期'
          job.resolve(false)
        }else job.resolve(await job.run())
      }catch(e){job.reject(e)}finally{current=null}
    }
  }
  function enqueue(name,run,valid=()=>true){
    if(closed||current?.name===name||waiting.some(j=>j.name===name))return Promise.resolve(false)
    return new Promise((resolve,reject)=>{
      const job={name,run,valid,resolve,reject,at:Date.now()}
      if(name==='睡梦'||name==='睡前日记')waiting.unshift(job)
      else waiting.push(job)
      pump()
    })
  }
  api.onDispose(()=>{closed=true;for(const job of waiting.splice(0))job.resolve(false)})
  return {enqueue,chat:()=>{lastChat=Date.now()},info:()=>({running:current?.name||'',waiting:waiting.map(j=>j.name),lastSkip})}
}

export function interest(item,base,body,mood,conflict,desired){
  const factors=[]
  const id=item.id==='paint'?'novel':item.id,reading=['tieba','xhs','zhihu','wiki','review','spaceReview','reread'].includes(id)
  const add=(name,n)=>factors.push([name,n])
  if(desired)add('昨日愿望',2)
  if(body.hunger>=55){
    if(id==='snack')add('饥饿',2.5)
    if(id==='novel')add('饥饿',0.55)
  }
  if(body.energy!=null&&body.energy<=40){
    if(id==='rest')add('疲倦',2)
    if(reading)add('轻量阅读',1.2)
    if(id==='novel')add('疲倦',0.4)
  }
  if(body.energy>=80&&['novel','wiki','rest'].includes(id))add('精力充沛',id==='rest'?0.6:1.4)
  if(body.uncomfortable||body.bedtime){
    const n=id==='rest'?1.7:id==='novel'?0.5:reading?1.15:1
    if(n!==1)add(body.uncomfortable?'身体不适':'临睡',n)
  }
  if(mood==='low'&&['rest','snack','reflect'].includes(id))add('心情低落',1.4)
  if(mood==='warm'&&(reading||id==='novel'))add('心情好',1.2)
  if(['coldwar','fight'].includes(conflict)&&['reflect','rest'].includes(id))add('独处',1.6)
  return {weight:factors.reduce((w,[,n])=>w*n,base),why:['基础及间隔 '+base.toFixed(2),...factors.map(([k,n])=>k+' ×'+n)].join(' · ')}
}

export function latestBook(life){
  return (life.novelLong?.chapters?.at(-1)?.at||0)>(life.novel?.parts?.at(-1)?.at||0)?life.novelLong:life.novel
}
export function bookTail(life){
  const book=latestBook(life)
  return String(book?.tail||book?.parts?.at(-1)?.text||'').slice(-300)
}
// Only public subject names leave the plugin. Never send chat, diary or novel text to the wiki.
export function wikiKeyword(life){
  const topics=['动画','漫画','轻小说','科幻','推理','音乐','摄影','奇幻','魔法','机器人','猫娘','声优','校园','绘画']
  const recent=[...(life.ideas||[]).filter(i=>i.source==='read').slice(-6).map(i=>i.text),
    ...life.history.filter(h=>h.event==='done').slice(-4).map(h=>h.joy)].join(' ')
  const hits=topics.filter(k=>recent.includes(k))
  const choices=hits.length?hits:topics
  return choices[Math.floor(Math.random()*choices.length)]
}
