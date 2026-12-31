// Adapted from auto-check-prompt/session.mjs (local AuraBot session reader).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { createInterface } from 'node:readline'
import { pipeline } from 'node:stream/promises'


export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
const formats = ['session.v4.jsonl.zstd', 'session.v4.jsonl']
const SESSION_ID_RE = /^[A-Za-z0-9_-]{1,100}$/
const QQ_CHAT_KEY_RE = /^(?:private|group|system):/
const QQ_PRESET_RE = /^aurabot-/

/**
 * 哪些会话算「AuraBot 的 QQ 会话」：
 * 必须登记在当前人格的 sessions.json `chats` 里，chatKey 是 QQ 的 private:/group:/system:，
 * 并且 AuraBot 使用的 preset（aurabot-*）。其它目录里的 DSH 编程/工作会话一概不进入候选。
 */
function qqMappedSessions(map) {
  const byId = new Map()
  const chats = map && typeof map.chats === 'object' && map.chats ? map.chats : {}
  for (const [chatKey, v] of Object.entries(chats)) {
    if (!v || typeof v !== 'object') continue
    const id = v.sessionId == null ? '' : String(v.sessionId)
    if (!SESSION_ID_RE.test(id) || byId.has(id)) continue
    const preset = String(v.preset || '')
    if (!QQ_CHAT_KEY_RE.test(chatKey) || !QQ_PRESET_RE.test(preset)) continue
    byId.set(id, { chatKey, title: String(v.title || chatKey), preset })
  }
  return byId
}

function isInside(root, file) {
  const rel = path.relative(root, file)
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel)
}

function sessionItem(id, file, stat, m) {
  return { file, mtimeMs: stat.mtimeMs, size: stat.size, sessionId: id,
    title: m.title, preset: m.preset, chatKey: m.chatKey }
}

function sortSessions(list) {
  return list.sort((a, b) => b.mtimeMs - a.mtimeMs || String(a.sessionId).localeCompare(String(b.sessionId)))
}

function sessionPath(home, persona) {
  const base = path.join(home, '.dsh', 'plugins-data', 'aurabot')
  // Mirror AuraBot personaDataDir. Never fall back to a different persona's map.
  const safeId=id=>String(id||'').replace(/[^a-zA-Z0-9_-]/g,'').slice(0,40)
  const owner=safeId(persona?.dataOwner),current=safeId(persona?.current)
  const dir=owner&&current&&owner!==current?path.join(base,'persona-data',current):base
  const map = readJson(path.join(dir, 'sessions.json'), {}) || {}
  return { root: path.join(home, '.dsh', 'sessions'), byId: qqMappedSessions(map) }
}

/** 当前人格可检查的全部 QQ 会话，按最近更新排序。同步版本。 */
export async function listQQSessionsAsync(home = os.homedir(), persona) {
  const { root, byId } = sessionPath(home, persona)
  if (!byId.size) return []
  const list = dir => fs.promises.readdir(dir, { withFileTypes: true }).catch(() => [])
  const out = []
  for (const ws of await list(root)) {
    if (!ws.isDirectory()) continue
    const wsDir = path.join(root, ws.name)
    for (const d of await list(wsDir)) {
      if (!d.isDirectory() || !byId.has(d.name)) continue
      const dir = path.join(wsDir, d.name)
      for (const name of formats) {
        const file = path.join(dir, name)
        if (!isInside(root, file)) continue
        const stat = await fs.promises.lstat(file).catch(() => null)
        if (!stat || !stat.isFile()) continue
        out.push(sessionItem(d.name, file, stat, byId.get(d.name)))
        break
      }
    }
  }
  return sortSessions(out)
}


export async function readSessionAsync(file) {
  const compressed = /\.zstd$/i.test(file)
  if (compressed && !zlib.createZstdDecompress) throw new Error('当前运行环境不支持 zstd 解压')
  const stages = [fs.createReadStream(file)]
  if (compressed) stages.push(zlib.createZstdDecompress())
  const records = []
  let size=0
  let badLines = 0
  const consume = async input => {
    const lines=createInterface({input,crlfDelay:Infinity})
    for await (const line of lines) {
      if ((size+=line.length)>32000000) throw Error("会话超过 3200 万字符，请选择较小的会话")
      if (!line.trim()) continue
      try { records.push(JSON.parse(line.replace(/^\uFEFF/, ''))) } catch { badLines++ }
    }
  }
  await pipeline(...stages, consume)
  return { records, badLines }
}
export function visible(content){
  if(!Array.isArray(content))return typeof content==='string'?content:''
  return content.map(b=>{
    if(typeof b==='string')return b
    if(b?.type==='text'||(!b?.type&&b?.text))return b.text
    if(/^(tool_use|tool_result|tool-call|tool-result|toolCall|toolResult|function_call)$/.test(b?.type))return JSON.stringify(b)
    return '[已省略非文本内容]'
  }).join('\n')
}

// Header can precede or follow the current user/context messages in a v4 log.
// DSH can log a full step without repeating the request header.
export function requestRecords(rows){
  const out=[]
  let last,hasHeader=false
  for(const row of rows){
    const type=row.type
    if(type==='turn/start'||type==='step/start')hasHeader=false
    if(type==='request/header'){
      hasHeader=true
      if(!row.inferred)last=row
    }
    if(!hasHeader&&(type==='assistant/message'||type.endsWith('/delivery-accepted'))){
      out.push({type:'request/header',inferred:true,from:last?.seq,seq:row.seq,data:last?.data})
      hasHeader=true
    }
    out.push(row)
    if(type==='assistant/message')hasHeader=false
  }
  return out
}
export function requestView(rows,index){
  const records=requestRecords(rows)
  const requests=[]
  let start=0,system='',developer='',previousDeveloper='',lastOutput=-1
  for(const [i,r] of records.entries()){
    if(r.type==='turn/start'){start=i;previousDeveloper=developer||previousDeveloper;developer=''}
    if(r.type==='system/message'||r.type==='system/prompt')system=visible(r.data?.message?.content??r.data?.content??r.data)
    if(r.type==='developer/message')developer+=(developer?'\n':'')+visible(r.data?.message?.content??r.data?.content)
    if(r.type==='request/header')requests.push({i,turn:start,start:Math.max(start,lastOutput+1),system,developer,previousDeveloper})
    if(r.type==='assistant/message')lastOutput=i
  }
  if(!requests.length)throw Error('该会话没有 request/header，无法核对实际请求')
  const n=index??requests.length-1
  const q=requests[n]
  if(!q)throw Error('请求不存在，请刷新')
  const r=records[q.i],head=r.data?.header||{}
  const detail={'系统提示':q.system,'开发者提示':q.developer,'历史消息':[],'本轮输入':[],'运行时上下文':[],'实际工具表':head.tools??'未记录','模型返回':[]}
  let answer=false
  for(let i=0;i<(requests[n+1]?.i??records.length);i++){
    const item=records[i],type=item.type,d=item.data||{},src=d.source||item.source
    if(i>q.i&&(type==='turn/start'||type==='turn/end'))break
    const text=visible(d.message?.content??d.content??d.text)
    if(i>q.i&&type==='assistant/message'){
      detail['模型返回'].push({text,usage:d.usage,stopReason:d.stopReason})
      answer=true
      continue
    }
    if(i>q.i&&/error/.test(type)){detail['模型返回'].push({error:d.error?.message||d.message?.text||text||type});continue}
    if(answer)break
    if(i>q.i&&type==='system/prompt')detail['系统提示']=text||visible(d)
    if(i>q.i&&type==='system/message')detail['系统提示']=text
    if(i>q.i&&type==='developer/message')detail['开发者提示']+='\n'+text
    if(!['user/message','assistant/message','tool/message','tool/result'].includes(type))continue
    if(src?.kind==='runtime-context'){
      if(i>=q.turn)detail['运行时上下文'].push(text||src.sections?.map(s=>s.text).join('\n'))
      continue
    }
    detail[i<q.start?'历史消息':'本轮输入'].push({role:type.split('/')[0],text})
  }
  let notice=''
  if(r.inferred){
    notice='本步未单独记录请求头，按会话日志还原。'+(r.from!=null?'模型和工具定义参考此前第 '+r.from+' 号记录，未核实本步是否变化。':'没有可参考的工具定义。')
    if(!detail.开发者提示&&q.previousDeveloper)detail['此前开发者提示（参考）']=q.previousDeveloper
    detail['此前工具表（参考）']=detail.实际工具表
    delete detail.实际工具表
  }
  return {index:n,total:requests.length,seq:r.seq,model:head.model??head.config?.model,notice,detail}
}
