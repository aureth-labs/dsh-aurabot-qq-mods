import {mkdirSync,readFileSync,renameSync,writeFileSync,readdirSync,existsSync,lstatSync,copyFileSync,linkSync} from 'node:fs'
import {join,dirname} from 'node:path'
import {createHash,randomUUID} from 'node:crypto'

export const hash=s=>createHash('sha256').update(s).digest('hex')
export const current=c=>(c.persona?.current||'')+'@'+String(c.ownerQQ||'')
export const profilePath=(base,scope)=>join(base,'profiles',hash(scope))
export function read(file,fallback){
  if(!existsSync(file))return fallback
  return JSON.parse(readFileSync(file,'utf8').replace(/^\uFEFF/,''))
}
export function atomic(file,data){
  mkdirSync(dirname(file),{recursive:true})
  const tmp=file+'.tmp-'+randomUUID()
  writeFileSync(tmp,data,{flush:true})
  renameSync(tmp,file)
}
export const put=(file,value)=>atomic(file,JSON.stringify(value))
export const list=dir=>existsSync(dir)?readdirSync(dir):[]
export function walk(dir,visit,rel=''){
  for(const name of list(dir)){
    if(name.includes('.tmp-')||name.endsWith('.tmp'))continue
    const src=join(dir,name),s=lstatSync(src)
    if(s.isSymbolicLink())throw Error('不支持链接目录或链接文件')
    const key=rel+name
    if(s.isDirectory())walk(src,visit,key+'/')
    else if(s.isFile())visit(src,key,s.size)
  }
}
export function duplicate(src,dst,link=false){
  mkdirSync(dirname(dst),{recursive:true})
  if(link)try{linkSync(src,dst);return}catch{}
  copyFileSync(src,dst)
}
export function profiles(base){
  return list(join(base,'profiles')).filter(k=>/^[a-f0-9]{64}$/.test(k)).flatMap(k=>{
    const m=read(join(base,'profiles',k,'manifest.json'))
    return m&&hash(m.scope)===k?[m]:[]
  })
}
export function init(dir,scope){
  const file=join(dir,'manifest.json')
  const previous=read(file)
  if(previous&&(previous.scope!==scope||previous.version!==9))throw Error('存档归属或版本不符')
  const m=previous||{scope,version:9,created:Date.now()}
  return m
}
export function sizes(dir){
  const totals={}
  walk(dir,(_,key,n)=>{const name=key.split('/')[0];totals[name]=(totals[name]||0)+n})
  return totals
}
