import {bondDefaults} from '../controls.mjs'
import {join} from 'node:path'
import {read,put} from './storage.mjs'
const personal=new Set(['herGender','userGender','herMbti','userMbti'])
export function settingsFor(raw,base,dir,valid){
  const file=join(dir,'identity.json')
  const saved=read(file)
  const identity=Object.fromEntries([...personal].map(k=>[k,saved?.[k]??bondDefaults[k]]))
  identity.cycleAnchor=saved?.cycleAnchor||''
  if(!saved)put(file,identity)
  const global=read(join(base,'migration-v9.json'),{}).pool||{}
  function settings(){
    const all={...raw.settings()}
    for(const k of personal)delete all[k]
    const {cycleAnchor=''}=identity
    const traits=Object.fromEntries([...personal].filter(key=>key in identity).map(key=>[key,identity[key]]))
    return {joySwitches:global,...all,...traits,physiology:{...all.physiology,cycleAnchor}}
  }
  function saveSettings(patch){
    if(!valid())throw Error('存档已切换')
    const shared={},next={...identity}
    for(const [key,value] of Object.entries(patch)){
      if(key==='physiology'){
        const {cycleAnchor,...rules}=value
        if(cycleAnchor!=null)next.cycleAnchor=cycleAnchor
        shared.physiology=rules
      }else if(personal.has(key))next[key]=value
      else shared[key]=value
    }
    if(Object.keys(shared).length)raw.saveSettings(shared)
    if(JSON.stringify(identity)!==JSON.stringify(next)){
      put(file,next)
      Object.assign(identity,next)
    }
    return settings()
  }
  return {settings,saveSettings}
}
