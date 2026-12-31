import {homedir} from 'node:os'
import {readFileSync} from 'node:fs'
import {read,put} from './core/storage.mjs'
import {spawn} from 'node:child_process'
import {readFile,stat,realpath} from 'node:fs/promises'
import {join,resolve,relative,isAbsolute} from 'node:path'
import {randomInt} from 'node:crypto'
import {setTimeout as wait} from 'node:timers/promises'
import {policy} from './scene.mjs'
import {groupLevel} from './group.mjs'

import {modelPath} from './core/model-path.mjs'
const refDir=dir=>dir?join(modelPath(dir),'refs'):''
const names={cpp:'Breeze.cpp Q8',torch:'Breeze 官方 PyTorch'}
const profile={instruction:'',scale:2,seed:42,random:false,ref:'',transcript:''}
export const defaults={modelDir:'',enabled:false,dynamic:true,limit:60,engine:'cpp',autoStart:false,idle:10,timeout:90,record:false,
  cpp:{...profile,port:8780,voiceId:''},torch:{...profile,port:8772}}
function options(input={}){
  const out={}
  for(const [k,v] of Object.entries(defaults)){
    if(typeof v==='object'){
      out[k]={}
      for(const [field,val] of Object.entries(v))out[k][field]=input[k]?.[field]??val
    }else out[k]=input[k]??v
  }
  return out
}
function validate(o){
  o.modelDir=modelPath(o.modelDir)
  const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max
  if(!Object.hasOwn(names,o.engine)||!integer(o.limit,10,120)||!integer(o.idle,0,120)||!integer(o.timeout,10,180))throw Error('请检查引擎、语气长度、空闲时间或超时')
  for(const k of ['enabled','dynamic','autoStart','record'])if(typeof o[k]!=='boolean')throw Error('开关格式错误')
  if(o.cpp.port===o.torch.port)throw Error('两个引擎的端口不能相同')
  for(const key of Object.keys(names)){
    const p=o[key]
    if(!integer(p.port,1024,65535)||!integer(p.seed,0,2147483647)||typeof p.random!=='boolean'||!Number.isFinite(p.scale)||p.scale<1||p.scale>5)throw Error('请检查端口、CFG 和种子')
    for(const field of ['ref','instruction','transcript'])if(typeof p[field]!=='string'||p[field].length>500)throw Error('音色字段限 500 字')
    if(key==='cpp'&&!/^[\w.-]{0,100}$/.test(p.voiceId))throw Error('音色 ID 仅允许字母、数字、点、下划线和短横线')
    if(!p.voiceId&&!!p.ref.trim()!==!!p.transcript.trim())throw Error('参考音频与转录需成对填写或一起留空')
  }
  return o
}
async function reference(ref,dir){
  const refs=refDir(dir)
  if(!refs)throw Error('请先在语音 → 模型填写语音根目录')
  if(!ref||!ref.toLowerCase().endsWith('.wav')||/^[\\/]{2}/.test(ref))throw Error('请填写参考目录内的 WAV 文件')
  const base=await realpath(refs),file=await realpath(resolve(base,ref)),rel=relative(base,file)
  if(isAbsolute(rel)||rel.startsWith('..')||!(await stat(file)).isFile()||(await stat(file)).size>12*1024*1024)throw Error('请选择参考目录内 12 MB 以内的 WAV')
  const data=await readFile(file)
  if(data.toString('ascii',0,4)!=='RIFF'||data.toString('ascii',8,12)!=='WAVE')throw Error('参考音频没有 WAV 头')
  return data
}
export function asWav(pcm,rate){
  if(!Number.isInteger(rate)||rate<8000||rate>96000||pcm.length<400||pcm.length%2)throw Error('无效 PCM 或采样率')
  const h=Buffer.alloc(44)
  h.write('RIFF');h.writeUInt32LE(36+pcm.length,4);h.write('WAVEfmt ',8)
  h.writeUInt32LE(16,16);h.writeUInt16LE(1,20);h.writeUInt16LE(1,22)
  h.writeUInt32LE(rate,24);h.writeUInt32LE(rate*2,28);h.writeUInt16LE(2,32);h.writeUInt16LE(16,34)
  h.write('data',36);h.writeUInt32LE(pcm.length,40)
  return Buffer.concat([h,pcm])
}
const url=port=>'http://127.0.0.1:'+port
async function probe(port){
  try{
    const r=await fetch(url(port)+'/health',{signal:AbortSignal.timeout(1600),redirect:'error'})
    if(!r.ok)return {status:r.status===503?'加载中':'端口已占用'}
    const v=await r.json()
    if(v.status!=='ok'||!Number.isInteger(v.sample_rate))return {status:'未知服务'}
    return {status:v.busy?'忙碌':'就绪',online:true,busy:!!v.busy,rate:v.sample_rate}
  }catch(e){return {status:e.cause?.code==='ECONNREFUSED'?'离线':'探测失败'}}
}
function launch(key,port,dir){
  const root=modelPath(dir)
  if(!root)throw Error('请先在语音 → 模型填写语音根目录')
  const args=['--host','127.0.0.1','--port',String(port)]
  const flags={windowsHide:true,stdio:'ignore',shell:false}
  if(key==='cpp'){
    const cwd=join(root,'Breeze-TTS-2.cpp')
    return spawn(join(cwd,'breeze-server.exe'),[join(cwd,'models','breeze-tts-2-q8_0.gguf'),...args,'--parallel','1'],{...flags,cwd})
  }
  const cwd=join(root,'breeze-tts')
  return spawn(join(cwd,'.venv/Scripts/python.exe'),['-m','breeze_infer.api',join(root,'models/breeze-tts-2'),...args],
    {...flags,cwd,env:{...process.env,PATH:join(root,'tools/sox/sox-14.4.2')+';'+process.env.PATH,HF_HUB_OFFLINE:'1',
      TRANSFORMERS_OFFLINE:'1',PYTHONUTF8:'1',PYTHONUNBUFFERED:'1',TOKENIZERS_PARALLELISM:'false'}})
}
export function createBreeze(api,cfg,body,art,refresh){
  // Partial host upgrades may keep Breeze playback but lose tone parsing.
  let supportsTone=true
  const logFile=api.sharedDir&&join(api.dataDir(),'voice-log.json')
  if(logFile)try{
    const source=readFileSync(join(homedir(),'.dsh/profiles/desktop/node_modules/dsh-aurabot-qq/src/chat/reply.js'),'utf8')
    supportsTone=/\btone\b/.test(source)
  }catch{supportsTone=false}
  const settings=()=>options(cfg().breeze)
  let owned=null,busy=false,closed=false,last=0,timer,abort,rows=logFile?read(logFile,[]):[],lastError=''
  const active=()=>!closed&&cfg().enabled&&settings().enabled&&api.config().voice?.enabled===true&&!!api.use('voice')
  const available=()=>!busy&&!owned
  function hint(where,scope=api){
    const o=settings(),c=scope.config()
    if(!supportsTone||!active()||!o.dynamic||!body.ready()||where.chat?.kind==='system')return ''
    const chat=where.chat
    const level=where.level||chat?.level||(chat?.kind==='group'?groupLevel(chat,c):String(chat?.userId)===String(c.ownerQQ)?c.ownerLevel||'full':'social')
    if(policy({chat,level},scope,cfg()).mode!==2)return ''
    return '发语音时可用 <voice tone="简短演绎描述">正文</voice>。结合当下气氛、身体和说话意图，自然描述语速、轻重、停顿或情绪转折，限'+o.limit+'字，不写动作、剧情、引号或标签。自然说话可省略 tone。'
  }
  function stop(){
    if(!owned)return
    if(busy)throw Error('有任务正在运行')
    if(!owned.child.killed&&!owned.child.kill())throw Error('停止失败')
  }
  function schedule(){
    clearTimeout(timer)
    const idle=settings().idle
    if(!owned||!idle||closed)return
    timer=setTimeout(async()=>{
      const task=owned
      if(!task||closed)return
      const info=await probe(task.port)
      if(task!==owned||busy||info.busy||Date.now()-last<idle*60000)return schedule()
      try{stop()}catch{schedule()}
    },idle*60000)
    timer.unref?.()
  }
  api.onDispose(()=>{closed=true;clearTimeout(timer);abort?.abort();owned?.child.kill();rows=[]})
  async function ready(key,o,start,deadline){
    const port=o[key].port
    if(owned&&(owned.dir!==o.modelDir||owned.key!==key||owned.port!==port))throw Error('请先停止插件已启动的另一个服务')
    let state=await probe(port)
    if(closed)throw Error('插件已卸载')
    if(state.online)return state
    if(!start)throw Error('本地服务'+state.status+'，请先启动或开启自动启动')
    if(!owned&&state.status==='离线'){
      const child=launch(key,port,o.modelDir)
      owned={child,key,port,dir:o.modelDir}
      const reset=()=>{if(owned?.child===child)owned=null}
      child.once('error',reset);child.once('exit',reset)
    }
    if(!owned&&state.status!=='加载中')throw Error(state.status+'，未启动新进程')
    const expected=owned
    while(!closed&&Date.now()<deadline){
      await wait(600)
      if(closed||expected&&owned!==expected)throw Error('服务启动失败或已退出，请检查本地模型路径')
      state=await probe(port)
      if(state.online)return state
    }
    throw Error('等待模型启动超时')
  }
  async function exclusive(fn){
    if(closed||busy||art.busy())throw Error('正在合成或画室忙碌')
    busy=true;clearTimeout(timer)
    try{return await fn()}finally{busy=false;last=Date.now();schedule()}
  }
  async function synth(text,tone,o,preview){
    const at=Date.now(),key=o.engine,p=o[key],deadline=at+o.timeout*1000
    text=String(text||'').trim()
    const raw=typeof tone==='string'?tone.slice(0,120):''
    const style=o.dynamic?raw.replace(/[<>"|\r\n]/g,' ').trim().slice(0,o.limit):''
    const instruction=[p.instruction.trim(),style].filter(Boolean).join('。')
    const seed=p.random?randomInt(2147483647):p.seed
    const row={at,key,text:text.slice(0,1200),raw,instruction,seed,port:p.port,scale:p.scale,ref:p.voiceId||p.ref||'文字设计',preview}
    try{
      if(!text||text.length>1200)throw Error('语音正文限 1～1200 字')
      return await exclusive(async()=>{
        const state=await ready(key,o,o.autoStart,deadline)
        if(state.busy)throw Error('模型正在处理其他请求')
        const data=new FormData()
        data.set('text',text);data.set('cfg_scale',String(p.scale));data.set('seed',String(seed))
        if(instruction)data.set('instruction',instruction)
        if(p.voiceId)data.set('voice_id',p.voiceId)
        else if(p.ref.trim()){
          data.set('ref_audio',new Blob([await reference(p.ref.trim(),o.modelDir)],{type:'audio/wav'}),'reference.wav')
          data.set('ref_text',p.transcript.trim())
        }
        if(closed||Date.now()>=deadline||!preview&&!active())throw Error('合成已取消或超时')
        abort=new AbortController()
        const signal=AbortSignal.any([abort.signal,AbortSignal.timeout(Math.max(1,deadline-Date.now()))])
        const res=await fetch(url(p.port)+'/v1/audio/speech',{method:'POST',body:data,redirect:'error',signal})
        if(!res.ok)throw Error(res.status===409?'服务忙碌':'合成失败 HTTP '+res.status)
        if(!res.headers.get('content-type')?.startsWith('audio/pcm'))throw Error('服务没有返回 PCM')
        const chunks=[]
        let bytes=0
        for await(const chunk of res.body){
          bytes+=chunk.length
          if(bytes>12*1024*1024)throw Error('合成音频过大')
          chunks.push(chunk)
        }
        if(closed||!preview&&!active())throw Error('合成已取消')
        const wav=asWav(Buffer.concat(chunks),Number(res.headers.get('x-sample-rate')||state.rate))
        lastError=''
        return {wav,engine:names[key]}
      })
    }catch(e){
      row.error=lastError=e.name==='TimeoutError'?'合成超时':String(e.message).slice(0,160)
      throw Error(lastError)
    }finally{
      row.ms=Date.now()-at
      if(!closed&&settings().record){rows=[row,...rows].slice(0,12);if(logFile)put(logFile,rows)}
    }
  }
  const audio=buf=>'data:audio/wav;base64,'+buf.toString('base64')
  api.route('/breeze',async req=>{
    try{
      if(req?.headers?.['sec-fetch-site']==='cross-site')throw Error('请从面板操作')
      const b=req?.method==='POST'?await api.core.http.body(req):{}
      const o=b.settings&&b.action!=='stop'?validate(options(b.settings)):settings()
      let sample,health,message
      if(b.action==='save'){
        if(busy||owned&&(owned.dir!==o.modelDir||owned.key!==o.engine||owned.port!==o[owned.key].port))throw Error('请等待任务结束，并先停止旧服务再切换')
        api.saveSettings({breeze:o});if(!o.record){rows=[];if(logFile)put(logFile,rows)}
        schedule();refresh();message='已保存语音设置'
      }else if(b.action==='reference')sample=audio(await reference(o[o.engine].ref,o.modelDir))
      else if(b.action==='preview')sample=audio((await synth(b.text,b.tone,o,true)).wav)
      else if(b.action==='start')await exclusive(()=>ready(o.engine,o,true,Date.now()+o.timeout*1000))
      else if(b.action==='stop'){stop();message='已请求停止插件管理的进程'}
      else if(b.action==='clear'){rows=[];if(logFile)put(logFile,rows);lastError=''}
      if(['status','start','stop'].includes(b.action))health=Object.fromEntries(await Promise.all(Object.keys(names).map(async k=>[k,await probe(o[k].port)])))
      return {ok:true,supportsTone,settings:o,health,sample,message,refs:refDir(o.modelDir),rows,lastError,busy,owned:owned?.key,
        native:!!api.config().voice?.enabled,module:!!api.use('voice'),active:active(),names}
    }catch(e){return {ok:false,message:String(e.message||e).slice(0,180)}}
  },{access:'panel'})
  return {active,hint,available,speak:(text,meta)=>synth(text,meta?.tone,validate(settings()),false)}
}
