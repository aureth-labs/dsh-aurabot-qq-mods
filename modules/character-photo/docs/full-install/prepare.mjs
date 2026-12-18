import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs'
import {dirname,isAbsolute,join,relative,resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

const [official,destination,sdkDirectory,moduleDirectory]=process.argv.slice(2)
if(!official||!destination||!sdkDirectory||process.argv.length>6)throw Error('用法：node prepare.mjs <官方源码目录> <新建的输出目录> <新 DSH 配置实例的 @deepseek-ai 目录> [模拟人生市场模块目录]')
const [major,minor]=process.versions.node.split('.').map(Number)
if(major!==24||minor<18)throw Error('请使用 Node.js 24.18 或更新的 24.x')
const here=dirname(fileURLToPath(import.meta.url))
const output=resolve(destination)
const sources={'character-photo':realpathSync(moduleDirectory||join(here,'../..')),'persona-memory':realpathSync(join(here,'memory/persona-memory'))}
const programs=JSON.parse(readFileSync(join(here,'programs.json')))
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const run=(file,args)=>execFileSync(process.execPath,[join(here,file),...args],{stdio:'inherit'})
const sdk=realpathSync(sdkDirectory)
run('sdk/install.mjs',['check',sdk])
const selected=[]
for(const [id,entries] of Object.entries(programs)){
  for(const [name,expected] of Object.entries(entries)){
    if(!/^[a-zA-Z0-9_.\-/]+$/.test(name)||name.split('/').some(c=>!c||c==='.'||c==='..'))throw Error('无效的程序清单')
    const input=realpathSync(join(sources[id],name))
    const boundary=relative(sources[id],input)
    if(isAbsolute(boundary)||boundary.startsWith('..'))throw Error('程序文件不在模块目录内：'+name)
    const bytes=readFileSync(input)
    if(hash(bytes)!==expected)throw Error('模块程序与 0.8.4 配套清单不符：'+name)
    selected.push({id,name,bytes})
  }
}
const game=JSON.parse(readFileSync(join(sources['character-photo'],'module.json')))
if(game.id!=='character-photo'||game.version!=='0.8.4'||game.author!=='Yobak')throw Error('请选择 Yobak 发布的模拟人生5 0.8.4')
const marketMetadata=JSON.parse(readFileSync(join(here,'game-metadata.json')))
selected.push({id:'character-photo',name:'module.json',bytes:Buffer.from(JSON.stringify(marketMetadata,null,2)+'\n')})
mkdirSync(output)
const host=join(output,'aurabot')
run('host/build.mjs',[realpathSync(official),host])
const data=join(output,'aurabot-data')
for(const {id,name,bytes} of selected){
  const path=join(data,'modules',id,name)
  mkdirSync(dirname(path),{recursive:true})
  writeFileSync(path,bytes,{flag:'wx'})
}
const activityFiles=['src/modules/imagegen/index.js','src/modules/song/index.js','src/bili/duty.js']
const entries=activityFiles.map(file=>({file,root:'host',status:'adapted',sha256:hash(readFileSync(join(host,file)))}))
writeFileSync(join(data,'persona-memory-activity-adapters.json'),JSON.stringify({api:1,entries},null,2)+'\n',{flag:'wx'})
run('sdk/install.mjs',['apply',sdk,join(output,'sdk-backup')])
console.log('准备完成。宿主源码在 aurabot，两项模块在 aurabot-data/modules。按 README 安装本地宿主并启动独立实例。')
