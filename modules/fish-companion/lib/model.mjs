export function fishModel(api) {
  const userId=String(api.config().ownerQQ)
  const selected=api.core.hub.modelFor({kind:'private',userId,chatId:'private:'+userId})
  if(!selected?.provider || !selected?.model)throw Error('尚未取得肥鱼的私聊模型')
  return {provider:selected.provider,model:selected.model}
}
