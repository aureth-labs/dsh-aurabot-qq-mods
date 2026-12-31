export const speechDefaults={proactiveGapMin:10,replayMinSec:10,replayMaxSec:20,replayBatch:2}
export function speechSettings(settings={}){
  function num(key,max){
    const v=Number(settings[key])
    return Number.isFinite(v)&&v>0?Math.min(max,Math.max(1,Math.round(v))):speechDefaults[key]
  }
  const min=num('replayMinSec',60),max=Math.max(min,num('replayMaxSec',60))
  return {gap:num('proactiveGapMin',1440)*60000,limit:num('replayBatch',10),
    delay:()=>Math.round((min+Math.random()*(max-min))*1000)}
}

// Reserve before awaiting the host. A timeout does not prove non-delivery.
export function speechGuard(settings,now=Date.now,ledger){
  let busy=false,last=ledger?.last()??-Infinity
  return async (run,skipped)=>{
    if(busy||now()-last<speechSettings(settings()).gap)return skipped
    ledger?.reserve(now())
    busy=true
    try{return await run()}finally{last=now();busy=false}
  }
}
