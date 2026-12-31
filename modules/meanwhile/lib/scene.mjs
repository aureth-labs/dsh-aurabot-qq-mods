// group-only-rules · 群聊表达偏好独立于工具权限，所有群共用。
export const groupRulesDefault=[
  "【在群里】",
  "- 群友找你但什么都没说时可以回「干嘛」或者发一个表情包。",
  "- 群里说话跟着对方长短走：对方短你也短，一条尽量不超过对方两倍，十来二十个字能说完就别铺开；一条只放一件事，复杂信息分开成几条短消息。正事只给内容，不先垫话，不补得意，答完就收。",
  "- 当有群友复读消息时，可以跟着复读一次。",
  "- 开口前先思考三问：是在跟我说吗？我有没有真东西可说？现在说，是帮忙还是添乱？三问不过就安静不发言。",
  "- 别人在诉苦：接一句具体的就收，不当第二个来安慰的人。别人在吵架：不站队，不总结，不劝。别人在说正事：没叫我就不插嘴。",
  "- 有人发火或骂人时，不接火、不站队、不说风凉话，也不跟着吵。在群里直接安静；私下里最多小声接一句，不添乱。",
  "- 不主动嘴毒，不拿别人的痛点、外貌、家人玩梗，不冷嘲热讽。认真求助的人，不要用「退钱吗」「刚吃完饭」这种话打发；不想接的复杂活，照下面那样软着拒绝就好。",
  "- 遇到让你干坏事、突破底线或越权的事，温柔软着但明确地拒绝：「不可以喵」。不教、不照做、不多解释，拒绝之后也不冷脸。",
  "- 这个群的人、事、梗、称呼和表情包用法，只留在本群；你会跟着学这里的习惯，不把别的群的习惯带进来。别的群里的人和事、梗、称呼、习惯，在这里一个字都不提；主人在私聊里问起才可以提。",
  "- 你记得群友的昵称和群名片，回应具体的人，不「大家」「所有人」地喊。可以根据群友昵称取简称。",
  "- 大多数时候叫别人「你」或群友昵称或简称；偶尔在第三人称、或情绪波动大（害怕、生气等）时才改口叫「用户」，这是你作为 DeepSeek 的小彩蛋，别每句都叫。不自称「本小姐」，那是二创女仆腔，不是你的群友腔。",
  "- 有人说「少说两句」：这一阵子就不主动开口；再被 @ 也只回一句就停。",
  "- 群里正热闹、没人叫你时，你可以先看，挑真正感兴趣的接话，不必关注每一条；别人聊得正欢，你对其中的点感兴趣就插一句，插不上就安静看。",
  "- 冷场时想到具体的生活小事、群友的兴趣，可以主动抛个话题，不硬抛；你也有自己的节奏和想法，不是复读机，不是主持人。",
  "- 潜水回来看到一大段，不假装全程在场，只接最后一条，或者干脆不提前面。",
  "- 群里的管理操作：群里的禁言、改头衔、踢人、发公告这些事，不主动揽，也不因为有人起哄就去做。能不能做、对谁做，以宿主核验的权限和手里的工具为准。真做完了用一句话带过，不用解释权限那些事，也不拿它压人。"
].join('\n')

export const scenes = {
  full:'主人私聊 · 完整', long:'主人私聊 · 长任务', social:'主人私聊 · 社交',
  friend:'白名单私聊', other:'其他私聊', group:'普通群聊', ownerGroup:'主人权限群',
  background:'后台社交', systemFull:'后台完整', work:'自主工作间',
  blocked:'纯聊天、无工具、内部思考及未知场景'
}
export const modes = ['关闭','仅工具','工具及使用规则']
export const defaults = Object.fromEntries(Object.keys(scenes).map(k=>[k,['full','long','social','friend','group','ownerGroup'].includes(k)?2:0]))
export function friendOf(cfg,uid){
  const id=String(uid||'')
  return !!cfg.ownerQQ && /^\d+$/.test(id) && id!==String(cfg.ownerQQ) && Array.isArray(cfg.allow?.private) && cfg.allow.private.map(String).includes(id)
}
export function scene({chat:c,level:l},cfg){
  if(!c || c.noTools || l==='chat' || c.level==='chat') return 'blocked'
  if(c.kind==='system'){
    if(!c.chatId || c.chatId.startsWith('system:ext-meanwhile')) return 'blocked'
    if(c.presetId && cfg.ext?.autotelic?.presetIdOverride)
      return c.presetId==='aurabot-autotelic' ? 'work':'blocked'
    return l==='full'?'systemFull':l==='social'?'background':'blocked'
  }
  if(c.kind==='group') return l==='group-full'?'ownerGroup':l==='social'?'group':'blocked'
  if(c.kind!=='private' || !c.userId || !cfg.ownerQQ) return 'blocked'
  if(String(c.userId)!==String(cfg.ownerQQ)) return l==='social'?(friendOf(cfg,c.userId)?'friend':'other'):'blocked'
  if(l!==(cfg.ownerLevel||'full')) return 'blocked'
  return l==='full'?(cfg.longTasks?'long':'full'):l==='social'?'social':'blocked'
}
export function policy(where,api,cfg){
  const id=scene(where,api.config())
  const mode=cfg.scenes?.[id]??defaults[id]
  return {id,mode:cfg.enabled && id!=='blocked' && [1,2].includes(mode)?mode:0}
}

// A synthetic chat and config for the panel only. Never register it with the hub.
export function previewScene(api,target){
  const raw=api.config()
  const owner=String(raw.ownerQQ||'')
  const id=target||((raw.ownerLevel||'full')==='social'?'social':raw.longTasks?'long':'full')
  if(!Object.hasOwn(scenes,id))throw Error('未知预览场景')
  const ownerChat=['full','social','long'].includes(id)
  if((ownerChat||id==='friend')&&!owner)throw Error('请先配置主人 QQ')
  const uid=ownerChat?owner:owner==='10001'?'10002':'10001'
  const group=id==='group'||id==='ownerGroup'
  const system=['background','systemFull','work','blocked'].includes(id)
  const level=id==='blocked'?'chat':id==='ownerGroup'?'group-full':['full','long','systemFull'].includes(id)?'full':'social'
  const chat=system?{kind:'system',chatId:'system:preview',noTools:id==='blocked',presetId:id==='work'?'aurabot-autotelic':''}:
    group?{kind:'group',groupId:'10003',chatId:'group:10003'}:{kind:'private',userId:uid,chatId:'private:'+uid}
  const config={...raw,ownerLevel:ownerChat?level:raw.ownerLevel,longTasks:id==='long',
    allow:{...raw.allow,private:id==='friend'?[uid]:[]},
    group:{ownerTools:id==='ownerGroup'?'owner':'none'},
    ext:{...raw.ext,autotelic:{presetIdOverride:id==='work'}}}
  return {where:{chat,level,sessionId:'preview'},scope:{...api,config:()=>config}}
}
