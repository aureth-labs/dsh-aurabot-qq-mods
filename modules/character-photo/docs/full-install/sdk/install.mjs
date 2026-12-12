import {createHash,randomUUID} from 'node:crypto'
import {chmodSync,chownSync,existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,renameSync,statSync,unlinkSync,writeFileSync} from 'node:fs'
import {basename,dirname,join,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const [mode,target,backup]=process.argv.slice(2)
if (!['check','apply','restore'].includes(mode)||!target||(mode!=='check'&&!backup)) throw Error('用法: node install.mjs check|apply|restore <@deepseek-ai目录> [本次专用备份目录]')
const root=dirname(fileURLToPath(import.meta.url)), sdk=realpathSync(target), sha=b=>createHash('sha256').update(b).digest('hex')
const manifest=JSON.parse(readFileSync(join(root,'manifest.json')))
const rows=Object.entries(manifest).map(([relative,m])=>{
  const packageRoot=realpathSync(join(sdk,relative.split('/')[0]))
  const pkg=JSON.parse(readFileSync(join(packageRoot,'package.json')))
  if(pkg.name!==m.name||pkg.version!==m.version)throw Error('SDK 名称或版本不符: '+m.name)
  const path=join(packageRoot,'lib','index.js')
  if(realpathSync(path)!==path||!lstatSync(path).isFile())throw Error('无法核对 SDK 普通文件: '+m.name)
  const body=readFileSync(path), current=sha(body), payload=readFileSync(join(root,relative))
  if(![m.sourceSha256,m.targetSha256].includes(current)||sha(payload)!==m.targetSha256)throw Error('SDK 文件含其他修改或配套文件不完整: '+m.name)
  return {name:m.name,path,previous:body,current,source:m.sourceSha256,target:m.targetSha256,payload}
})
function replace(row,original,destination) {
  if(sha(readFileSync(row.path))!==original)throw Error('SDK 在核验后发生变化: '+row.name)
  const tmp=join(dirname(row.path),'.sim-life-sdk-'+randomUUID())
  try{
    const stat=statSync(row.path)
    writeFileSync(tmp,destination,{flag:'wx',mode:stat.mode})
    if(process.platform!=='win32'&&typeof process.getuid==='function'){
      const t=statSync(tmp)
      if(t.uid!==stat.uid||t.gid!==stat.gid)chownSync(tmp,stat.uid,stat.gid)
    }
    chmodSync(tmp,stat.mode)
    renameSync(tmp,row.path)
  }finally{if(existsSync(tmp))unlinkSync(tmp)}
}
if(mode==='check')console.log(JSON.stringify(rows.map(r=>({package:r.name,patched:r.current===r.target}))))
else {
  const dir=resolve(backup)
  let plans=[]
  if(mode==='apply'){
    plans=rows.filter(r=>r.current!==r.target).map(r=>({row:r,body:r.payload}))
    if(!plans.length){console.log('SDK 配套文件已安装');process.exit(0)}
    mkdirSync(dir,{mode:0o700})
    const meta={}
    for(const r of rows){
      const file=basename(dirname(dirname(r.path)))+'.js'
      writeFileSync(join(dir,file),r.previous,{flag:'wx',mode:0o600})
      meta[r.name]={file,sha256:r.current}
    }
    writeFileSync(join(dir,'restore.json'),JSON.stringify(meta),{flag:'wx',mode:0o600})
  }else{
    const meta=JSON.parse(readFileSync(join(dir,'restore.json')))
    for(const r of rows){
      const m=meta[r.name],file=basename(dirname(dirname(r.path)))+'.js'
      if(m?.file!==file||![r.source,r.target].includes(m.sha256))throw Error('SDK 备份清单不匹配: '+r.name)
      const b=readFileSync(join(dir,file))
      if(sha(b)!==m.sha256)throw Error('SDK 备份内容不匹配: '+r.name)
      if(r.current!==m.sha256)plans.push({row:r,body:b})
    }
  }
  const done=[]
  try{for(const op of plans){replace(op.row,op.row.current,op.body);done.push(op)}}
  catch(failure){
    const errors=[failure]
    for(const op of done.reverse())try{replace(op.row,sha(op.body),op.row.previous)}catch(e){errors.push(e)}
    if(errors.length>1)throw new AggregateError(errors,'SDK 恢复不完整，备份已保留')
    throw failure
  }
  console.log(mode==='apply'?'SDK 已安装':'SDK 已恢复')
}
