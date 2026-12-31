// Krea2 graph and ComfyUI client adapted from idle-paint (LICENSE-idle-paint).
import {spawn} from 'node:child_process'
import {join} from 'node:path'
import {modelPath} from './core/model-path.mjs'
import {existsSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
export const recipe=
{
  "krea2Unet": "krea2_turbo_int8_convrot.safetensors",
  "krea2Clip": "qwen3vl_4b_fp8_scaled.safetensors",
  "krea2Vae": "qwen_image_vae.safetensors",
  "krea2Steps": 8,
  "krea2Cfg": 1,
  "krea2Sampler": "euler",
  "krea2Scheduler": "simple",
  "krea2Negative": "",
  "styleFix": "masterpiece, best quality, score_9, score_8, highres, absurdres, anime illustration, official art",
  "loraList": "# Krea-2 配方。一行一个，格式：路径:强度\nKrea2/botanKrea2_turboBf16V00_r128.safetensors:0.68\nKrea2/krea2_z3zz4-k2-5_c1-st6000.safetensors:0.60\nKrea2/krea2_houtei9_style_8000.safetensors:0.50\nKrea2/krea2_SushiSpin-Style.safetensors:0.45\nKrea2/krea2_AddMicroDetails_Krea2_v1.safetensors:0.40",
  "size": "832x1216"
}
function installation(dir){
  const root=modelPath(dir)
  return {root,python:join(root,'venv/Scripts/python.exe'),main:join(root,'ComfyUI/main.py')}
}
const comfyUrl='http://127.0.0.1:8188'
const fetch=(url,opts)=>globalThis.fetch(url,{...opts,redirect:'error'})
export async function status(dir){
  const {root,python,main}=installation(dir)
  const installed=!!root&&existsSync(python)&&existsSync(main)
  try{
    const r=await fetch(comfyUrl+'/queue',{signal:AbortSignal.timeout(2500)})
    const q=await r.json()
    if(!r.ok||!Array.isArray(q.queue_running)||!Array.isArray(q.queue_pending))throw Error()
    return {installed,online:true,idle:!q.queue_running.length&&!q.queue_pending.length}
  }catch{return {installed,online:false,idle:false}}
}
// Do not send embedded workflow, prompts or model filenames to QQ or vision.
export function stripMetadata(buf){
  if(buf.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('需要 PNG 输出')
  const chunks=[buf.subarray(0,8)]
  for(let i=8;i+12<=buf.length;){
    const end=i+12+buf.readUInt32BE(i),name=buf.toString('ascii',i+4,i+8)
    if(end>buf.length)break
    if(!['tEXt','zTXt','iTXt','eXIf'].includes(name))chunks.push(buf.subarray(i,end))
    if(name==='IEND')return Buffer.concat(chunks)
    i=end
  }
  throw Error('PNG 不完整')
}
export function localPainter(api){
    function parseLoraList(text) {
      const out = []
      for (const raw of String(text || '').split('\n')) {
        const line = raw.trim()
        if (!line || line.startsWith('#')) continue
        let name = line
        let strength = 1
        const i = line.lastIndexOf(':')
        if (i > 0) {
          const num = Number(line.slice(i + 1).split(',')[0].trim())
          if (Number.isFinite(num)) { name = line.slice(0, i).trim(); strength = num }
        }
        if (!name) continue
        name = name.replace(/\\/g, '/').replace(/^models\/loras\//i, '').replace(/^loras\//i, '')
        if (!/\.(safetensors|ckpt|pt)$/i.test(name)) name += '.safetensors'
        out.push({ name, strength })
      }
      return out
    }

    // ComfyUI 的 lora_name 必须是它自己清单里的原样字符串（Windows 上是 Krea2\\xxx.safetensors），
    // 所以先拿一次它的清单，把写的名字对齐过去：分隔符、大小写、带不带子目录都能对上。
    // 拿不到清单就原样提交（让 ComfyUI 自己报错，日志里能看见）。
    let loraChoices = { at: 0, list: [] }
    async function comfyLoraChoices(s) {
      if (Date.now() - loraChoices.at < 5 * 60_000 && loraChoices.list.length) return loraChoices.list
      try {
        const r = await fetch(`${s.comfyUrl.replace(/\/+$/, '')}/object_info/LoraLoaderModelOnly`, { signal: AbortSignal.timeout(20000) })
        const j = await r.json()
        const list = (j && j.LoraLoaderModelOnly && j.LoraLoaderModelOnly.input && j.LoraLoaderModelOnly.input.required
          && j.LoraLoaderModelOnly.input.required.lora_name && j.LoraLoaderModelOnly.input.required.lora_name[0]) || []
        if (list.length) loraChoices = { at: Date.now(), list }
        return loraChoices.list
      } catch { return loraChoices.list }
    }
    const canonKey = (x) => String(x).replace(/[\\/]+/g, '/').toLowerCase()
    function pickLoraName(name, choices) {
      if (!choices || !choices.length) return name
      const k = canonKey(name)
      const exact = choices.find((c) => canonKey(c) === k)
      if (exact) return exact
      const base = k.split('/').pop()
      const byBase = choices.find((c) => canonKey(c).split('/').pop() === base)
      return byBase || name
    }

    async function buildWorkflow(s, prompt, seed) {
      const [w0, h0] = String(s.size || '832x1216').toLowerCase().split('x')
      const w = Math.max(64, Math.round((Number(w0) || 832) / 8) * 8)
      const h = Math.max(64, Math.round((Number(h0) || 1216) / 8) * 8)
      const pos = [s.styleFix, prompt].filter(Boolean).join(', ')
      const wf = {}

        // ===== Krea-2 Turbo 配方=====
        // krea2_turbo_int8_convrot + qwen3vl CLIP(type=krea2) + 多 LoRA + cfg1 / euler / simple
        wf[1] = { class_type: 'UNETLoader', inputs: { unet_name: s.krea2Unet, weight_dtype: 'default' } }
        wf[2] = { class_type: 'CLIPLoader', inputs: { clip_name: s.krea2Clip, type: 'krea2', device: 'default' } }
        wf[3] = { class_type: 'VAELoader', inputs: { vae_name: s.krea2Vae } }

        // LoRA 链：一个接一个挂（只改底模，不动 qwen3vl 的 CLIP）
        const loras = parseLoraList(s.loraList)
        const choices = await comfyLoraChoices(s)
        if (loras.length && !choices.length) api.log.warn('拿不到 ComfyUI 的 LoRA 清单，按写的名字直接提交')
        const names = []
        let prev = ['1', 0]
        let n = 20
        for (const lo of loras) {
          const nm = pickLoraName(lo.name, choices)
          names.push(`${nm}:${lo.strength}`)
          wf[n] = { class_type: 'LoraLoaderModelOnly', inputs: { model: prev, lora_name: nm, strength_model: lo.strength } }
          prev = [String(n), 0]
          n++
        }
        if (loras.length) api.log.info(`LoRA 链（${loras.length}）：${names.join(' | ')}`)

        wf[4] = { class_type: 'CLIPTextEncode', inputs: { text: pos, clip: ['2', 0] } }
        wf[5] = { class_type: 'CLIPTextEncode', inputs: { text: String(s.krea2Negative || ''), clip: ['2', 0] } }
        wf[6] = { class_type: 'EmptyLatentImage', inputs: { width: w, height: h, batch_size: 1 } }
        wf[7] = { class_type: 'KSampler', inputs: {
          seed,
          steps: Math.max(1, Number(s.krea2Steps) || 8),
          cfg: Number(s.krea2Cfg) || 1,
          sampler_name: s.krea2Sampler || 'euler',
          scheduler: s.krea2Scheduler || 'simple',
          denoise: 1,
          model: prev, positive: ['4', 0], negative: ['5', 0], latent_image: ['6', 0],
        } }
        api.log.info(`Krea2 配方：底模 ${s.krea2Unet}｜${loras.length} 个 LoRA｜${wf[7].inputs.steps} 步 cfg${wf[7].inputs.cfg}｜${w}x${h}`)
      wf[8] = { class_type: 'VAEDecode', inputs: { samples: ['7', 0], vae: ['3', 0] } }
      wf[9] = { class_type: 'PreviewImage', inputs: { images: ['8', 0] } }
      return wf
    }

    async function runPrompt(s, workflow) {
      const url = s.comfyUrl.replace(/\/+$/, '')
      const clientId = `meanwhile_${Date.now()}_${Math.floor(Math.random() * 1e6)}`
      const r = await fetch(`${url}/prompt`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: workflow, client_id: clientId }),
        signal: AbortSignal.timeout(30000),
      })
      const txt = await r.text()
      if (!r.ok) throw new Error(`排队失败 ${r.status}：${txt.slice(0, 300)}`)
      const queued = JSON.parse(txt)
      if (queued.node_errors && Object.keys(queued.node_errors).length) {
        throw new Error(`工作流有误：${JSON.stringify(queued.node_errors).slice(0, 300)}`)
      }
      const id = queued.prompt_id
      if (!id) throw new Error('ComfyUI 没返回 prompt_id')

      const deadline = Date.now() + Math.max(60, Number(s.timeoutSec) || 420) * 1000
      while (Date.now() < deadline) {
        await sleep(2000)
        const h = await fetch(`${url}/history/${id}`, { signal: AbortSignal.timeout(15000) })
        if (!h.ok) continue
        const hist = await h.json()
        const entry = hist?.[id]
        if (!entry) continue
        if (entry.status?.status_str === 'error') {
          throw new Error(`出图报错：${JSON.stringify(entry.status).slice(0, 300)}`)
        }
        for (const nodeOut of Object.values(entry.outputs || {})) {
          const img = nodeOut?.images?.[0]
          if (img?.filename) return { url, img }
        }
      }
      throw new Error('出图超时')
    }

    async function fetchImage(url, img) {
      const u = new URL('/view', url)
      u.searchParams.set('filename', img.filename)
      u.searchParams.set('subfolder', img.subfolder || '')
      u.searchParams.set('type', img.type || 'output')
      const r = await fetch(u, { signal: AbortSignal.timeout(60000) })
      if (!r.ok) throw new Error(`取图失败 ${r.status}`)
      const buf = Buffer.from(await r.arrayBuffer())
      if (!buf.length) throw new Error('取回的图是空的')
      return buf
    }
    const CHECK_SYSTEM = `你是插画质检员，只挑「一眼就能看出画错了」的硬伤。

只挑这几类（别的一律不管）：
1. 多余的肢体：三只手、多一条腿、多一只脚、明显多出来的手臂
2. 肢体畸形：六个指头的完整手指、手指数量明显错、断肢、肢体和肢体长在一起
3. 严重的穿模：整只手臂穿进身体里、人头和躯干错位分离
4. 明显的水印或签名残留

不要管（这些是 AI 生图常态，报了也没用）：
手部细节模糊、关节不够清楚、饭碗米饭质感、背景小物件不规整、
线条不连贯、光影不统一、画风、配色、构图、好不好看、衣服褶皱。

输出格式严格照做，不要多余的话：
第一行只写 PASS 或 FAIL
只有 FAIL 才从第二行开始写具体问题（一行一个，最多 3 行，每行不超过 16 字）`

  let child=null,closed=false,timer
  async function release(){
    const owned=child
    if(!owned||owned.exitCode!==null||owned.killed)return
    const q=await status()
    if(owned!==child||drawing)return
    if(q.idle){owned.kill();return}
    // Never terminate a shared queue while another job is running.
    clearTimeout(timer)
    timer=setTimeout(()=>release().catch(()=>{}),30000)
    timer.unref()
  }
  let drawing=false
  api.onDispose(()=>{closed=true;if(!drawing)release().catch(()=>{})})
  async function start(o){
    clearTimeout(timer)
    const q=await status(o.modelDir)
    if(q.online)return
    if(!o.autoStart||!q.installed)throw Error('ComfyUI 未运行或安装路径不可用')
    if(!child){
      const {root,python,main}=installation(o.modelDir)
      const proc=spawn(python,[main,'--listen','127.0.0.1','--port','8188','--preview-method','auto','--cuda-malloc'],{cwd:join(root,'ComfyUI'),windowsHide:true,stdio:'ignore'})
      child=proc
      const reset=()=>{if(child===proc)child=null}
      proc.once('exit',reset);proc.once('error',reset)
    }
    for(let i=0;i<90;i++){
      await sleep(1000)
      if(!child||closed)throw Error('本地生图进程已退出')
      if((await status()).online)return
    }
    throw Error('ComfyUI 启动超时')
  }
  return async function draw(o,prompt,valid,reserveRequest){
    if(drawing||closed)throw Error('画室忙碌或已关闭')
    drawing=true
    try{
      if(o.localKrea)await start(o)
      const s={...o,comfyUrl}
      for(let attempt=1;attempt<=2;attempt++){
        if(closed||!valid())throw Error('状态已变，取消出图')
        let seed,buf,ext='png'
        if(o.localKrea){
          seed=Math.floor(Math.random()*1e15)
          const graph=await buildWorkflow(s,prompt,seed)
          if(!(await status()).idle)throw Error('本地队列忙，本次让位')
          if(closed||!valid())throw Error('状态已变，取消出图')
          reserveRequest()
          const {url,img}=await runPrompt(s,graph)
          buf=stripMetadata(await fetchImage(url,img))
        }else{
          const gen=api.use('imagegen')
          if(!gen?.enabled?.())throw Error('AuraBot 原生生图未就绪')
          reserveRequest()
          try{
            const result=await gen.generate(prompt,{count:1})
            buf=Array.isArray(result)?result[0]:result
          }catch{throw Error('AuraBot 原生生图失败，请检查宿主生图配置和额度')}
          if(!Buffer.isBuffer(buf))throw Error('原生生图未返回图片')
          if(buf.readUInt16BE(0)===0xffd8)ext='jpeg'
          else if(buf.toString('ascii',0,4)==='RIFF'&&buf.toString('ascii',8,12)==='WEBP')ext='webp'
          else buf=stripMetadata(buf)
        }
        let check='关闭'
        if(o.selfCheck){
          check='未确认'
          if(!closed&&valid())try{
            let deadline
            const result=await Promise.race([api.ask({system:CHECK_SYSTEM,text:'检查画面，仅按要求输出 PASS 或 FAIL 和原因。',images:[{data:buf.toString('base64'),mediaType:'image/'+ext}],maxTokens:250,temperature:0.1},attempt===1?'绘画自查':'重画复查'),new Promise(resolve=>{deadline=setTimeout(()=>resolve(''),90000)})]).finally(()=>clearTimeout(deadline))
            check=String(result).trim().match(/^(PASS|FAIL)\b/i)?.[1]?.toUpperCase()||check
          }catch{}
          if(check==='FAIL'&&attempt===1&&valid())continue
        }
        return {buf,ext,seed,attempt,check}
      }
    }finally{
      drawing=false
      if(o.localKrea&&(closed||!o.keepRunning))await release().catch(()=>{})
    }
  }
}
