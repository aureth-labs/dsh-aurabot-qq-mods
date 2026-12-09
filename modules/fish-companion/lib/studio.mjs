import {pets} from './pets.mjs'
import { mkdirSync, readFileSync, writeFileSync, existsSync, renameSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { resolve, relative, isAbsolute, sep, join, dirname, parse, extname } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'

export function studio(dir, workspace) {
  const configFile = join(dir,'studio.json')
  const gallery = join(dir,'portraits')
  const root = () => resolve(typeof workspace === 'function' ? workspace() : workspace)
  const adoptedId = id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)
  const stored = () => existsSync(configFile) ? JSON.parse(readFileSync(configFile,'utf8')) : {}
  const defaults = {preset:'whale',theme:'auto',card:pets.whale.card, portrait:'',enabled:true}
  const config = () => {
    const state = stored()
    const defaultMailbox = !state.mailbox || state.mailbox === '小米/信箱'
    const mailbox = resolve(root(), defaultMailbox ? '小米/信箱' : state.mailbox)
    const {variants,...visible}=state
    return {...defaults,...visible,petId:state.petId || state.preset || defaults.preset,mailbox,defaultMailbox}
  }
  const images = () => existsSync(gallery)?readdirSync(gallery).filter(x=>/^[a-f0-9]{64}\.(png|jpeg|webp)$/.test(x)):[]
  function folder(value, create=true) {
    if(!isAbsolute(value) || (process.platform==='win32' && !/^[A-Za-z]:[\\/]/.test(value))) throw Error('请填写本机文件夹的完整路径')
    const target=resolve(value)
    const volume=parse(target).root
    const rel=relative(volume,target)
    if(!rel || rel.split(sep).some(x=>/[<>:"|?*]/.test(x))) throw Error('请选择普通文件夹')
    let cursor=volume
    for(const part of rel.split(sep)){
      cursor=join(cursor,part)
      if(!existsSync(cursor)){if(!create)break;mkdirSync(cursor)}
      if(!statSync(cursor).isDirectory() || relative(cursor,realpathSync(cursor))!=='')throw Error('信箱路径不能经过链接')
    }
    return target
  }
  function persist(next) {
    const tmp=configFile+'.'+randomUUID()+'.tmp'
    writeFileSync(tmp,JSON.stringify(next),{flag:'wx'});renameSync(tmp,configFile)
  }
  function choosePet(id,profile,template,adopting=false) {
    const current=config()
    if(current.petId===id)return
    const next=stored()
    const variants={...next.variants,[current.petId]:{...next.variants?.[current.petId],preset:current.preset,profile,card:current.card,portrait:current.portrait}}
    if(adopting)variants[current.petId].owned=true
    const selected=Object.hasOwn(variants,id) ? variants[id] : template
    if(!selected)throw Error('找不到这只宠物')
    if(selected.archived)throw Error('请先恢复这只宠物')
    persist({...next,variants,...selected,petId:id,preset:selected.preset||id})
  }
  function switchPet(id,profile) {
    if(!Object.hasOwn(pets,id))throw Error('未知宠物预设')
    const template=pets[id]
    const names=new Set(roster(profile).map(item=>item.name))
    const base=template.profile.名字
    let name=base
    for(let suffix=2;names.has(name);suffix++)name=base+' '+suffix
    choosePet(id,profile,{preset:id,profile:{...template.profile,名字:name},card:template.card,portrait:''})
  }
  function addPet(preset,name,profile) {
    if(!Object.hasOwn(pets,preset))throw Error('未知宠物预设')
    if(typeof name!=='string'||!name.trim()||name.trim().length>30)throw Error('宠物名字须为 1 到 30 字')
    const currentRoster=roster(profile)
    if(currentRoster.filter(pet=>!pet.archived).length>=12)throw Error('最多可养 12 只宠物')
    if(currentRoster.some(pet=>pet.name===name.trim()))throw Error('已有同名宠物，请换一个名字')
    const template=pets[preset]
    const saved=savedTemplates().find(item=>item.id===preset)?.snapshot
    const id=randomUUID()
    choosePet(id,profile,{preset,owned:true,profile:{...(saved?.profile||template.profile),名字:name.trim()},card:saved?.card||template.card,portrait:saved?.portrait||''},true)
    return id
  }
  function roster(profile) {
    const current=config()
    return Object.entries({...stored().variants,[current.petId]:{preset:current.preset,profile}})
      .filter(([id,pet])=>id===current.petId||pet.owned===true||adoptedId(id))
      .map(([id,pet])=>({id,preset:pet.preset||id,name:pet.profile?.名字||pets[pet.preset||id]?.title||'宠物',archived:pet.archived===true}))
  }
  function savedTemplates() {
    const current=config()
    return Object.entries(stored().variants||{})
      .filter(([id,pet])=>Object.hasOwn(pets,id)&&id!==current.petId&&!pet.owned)
      .map(([id,snapshot])=>({id,snapshot}))
  }
  function archivePet(id,profile,archived) {
    const current=config()
    const all=roster(profile)
    const item=all.find(pet=>pet.id===id)
    if(!item)throw Error('找不到这只宠物')
    if(item.archived===archived)return
    const active=all.filter(pet=>!pet.archived)
    if(archived&&active.length===1)throw Error('请至少保留一只宠物')
    if(!archived&&active.length>=12)throw Error('宠物名单已满')
    const state=stored()
    const variants={...state.variants,[current.petId]:{preset:current.preset,profile,card:current.card,portrait:current.portrait,owned:true}}
    variants[id]={...variants[id],owned:true,archived}
    let next={...state,variants}
    if(archived&&id===current.petId){
      const fallback=active.find(pet=>pet.id!==id)
      const selected=variants[fallback.id]
      next={...next,...selected,petId:fallback.id,preset:selected.preset||fallback.preset}
    }
    delete next.archived
    persist(next)
  }
  function recipient(target,profile,includeArchived=false) {
    const current=config()
    if(!target || target===current.petId) return {id:current.petId,profile,card:current.card}
    const matches=roster(profile).filter(item=>item.id===target||item.name===target)
    if(matches.length!==1)throw Error('请指定名单里唯一的宠物名字')
    const {id,archived}=matches[0]
    if(archived&&!includeArchived)throw Error('这只宠物已移出名单，请先恢复')
    if(id===current.petId)return {id,profile,card:current.card}
    const storedPet=stored().variants[id]
    return {id,profile:storedPet.profile,card:storedPet.card}
  }
  function writeProfile(profile){persist({...stored(),profile})}
  function change(patch) {
    const next=stored()
    for(const [key,value] of Object.entries(patch)){
      if(key==='mailbox' && value===null){delete next.mailbox;continue}
      if(key==='enabled' && typeof value==='boolean'){next.enabled=value;continue}
      if(typeof value!=='string')throw Error('设置值无效')
      if(key==='mailbox') {
        try{
          const path=folder(value.trim())
          folder(join(path,'in'));folder(join(path,'out'));next.mailbox=path
        }catch{throw Error('无法使用这个文件夹。请检查路径和读写权限，避免使用目录链接。')}
      }
      else if(key==='theme' && ['auto','blue','green','orange'].includes(value))next.theme=value
      else if(key==='card' && value.trim() && value.length<=4000)next.card=value.trim()
      else if(key==='portrait' && (!value || images().includes(value)))next.portrait=value
      else throw Error('未知设置或内容无效')
    }
    persist(next)
    return config()
  }
  function upload(data) {
    const match=typeof data==='string' && data.length<16777300 && data.match(/^data:image\/(png|jpeg|webp);base64,([a-zA-Z0-9+/=]+)$/)
    if(!match) throw Error('请选择 12 MB 以内的 PNG、JPEG 或 WebP')
    const bytes=Buffer.from(match[2],'base64')
    const ext=match[1]
    const valid=ext==='png'?bytes.subarray(0,8).toString('hex')==='89504e470d0a1a0a':ext==='jpeg'?bytes[0]===255 && bytes[1]===216 && bytes[2]===255:bytes.toString('ascii',0,4)==='RIFF' && bytes.toString('ascii',8,12)==='WEBP'
    if(!valid || bytes.length>12582912)throw Error('图片格式或大小无效')
    const id=createHash('sha256').update(bytes).digest('hex')+'.'+ext
    mkdirSync(gallery,{recursive:true})
    if(!existsSync(join(gallery,id)))writeFileSync(join(gallery,id),bytes,{flag:'wx'})
    change({portrait:id})
    return id
  }
  function importPicture(name) {
    const file=resolve(root(),name)
    const rel=relative(root(),file)
    if(isAbsolute(rel) || rel.split(sep)[0]==='..')throw Error('请选择小屋里的图片')
    folder(dirname(file),false)
    const ext=extname(file).toLowerCase()
    const mime={'.jpg':'jpeg','.jpeg':'jpeg','.webp':'webp','.png':'png'}[ext]
    if(!mime || relative(file,realpathSync(file))!=='' || !statSync(file).isFile() || statSync(file).size>12582912)throw Error('请选择小屋内 12 MB 以内的普通图片')
    return upload('data:image/'+mime+';base64,'+readFileSync(file).toString('base64'))
  }
  function picture(id) {
    if(!images().includes(id))throw Error('找不到这张形象图')
    return 'data:image/'+id.split('.').pop()+';base64,'+readFileSync(join(gallery,id)).toString('base64')
  }
  function writeLetter(box,side,id,text) {
    try{
      const path=folder(join(box,side))
      writeFileSync(join(path,id+'.txt'),text,{flag:'wx'})
    }catch{throw Error('无法写入宠物信箱，请检查文件夹和写入权限')}
  }
  return {config,switchPet,choosePet,addPet,archivePet,roster,savedTemplates,recipient,writeProfile,images,change,upload,importPicture,picture,writeLetter,location:()=>config().mailbox}
}
