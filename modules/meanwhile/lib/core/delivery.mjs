// A timeout, a silent host or a delegated send is not proof of delivery.
export function outcome(r){
  if(r==='cooldown'||r===false||r===null||r?.silent||r?.dryRun||r?.sent===false||r?.ok===false||['denied','failed','dropped'].includes(r?.state))return 'failed'
  if(String(r?.message_id||'').startsWith('delegated-')||['pending','queued','unknown'].includes(r?.state))return 'unknown'
  return r===true||r?.sent||r?.message_id||r?.ok||r?.state==='sent'?'sent':'unknown'
}
export function canRest(api){
  const c=api.config(),hub=api.core?.hub
  const destinations=[...[c.ownerQQ,...c.allow?.private||[]].filter(Boolean).map(v=>'private:'+v),...(c.allow?.groups||[]).map(v=>'group:'+v)]
  return !destinations.some(k=>hub?.turnRunning?.(k))
}
