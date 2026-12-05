import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import mod,{createPet} from '../index.mjs'
import {autoDefaults,autoStatus} from '../lib/auto-policy.mjs'
import {lifeContext} from '../lib/companionship.mjs'
test('当天已完成的生活素材按宠物去重，心情单独读取',async t=>{
  const root=folder(t), fs=await import('node:fs'), now=new Date(2026,11,5,12)
  const art=join(root,'自主画画记录')
  fs.mkdirSync(art)
  for(const [name,status] of [['蓝莓','saved'],['未完成','pending']]){
    fs.writeFileSync(join(art,'2026-12-05-'+name+'.json'),JSON.stringify({name,status,idea:name}))
  }
  const diary={at:+now,ok:true,visibility:'all',text:'今天写了日记'}
  const api={config:()=>({workspaceDir:root}),use:key=>key==='mood'?{state:()=>({value:62,label:'平静'})}:
    {history:()=>[{...diary,visibility:'private'},{...diary,deletedAt:1},diary]}}
  const first=lifeContext(api,new Set(),now)
  assert.match(first.event.fact,/蓝莓/);assert.equal(first.mood.数值,62)
  const second=lifeContext(api,new Set([first.event.id]),now)
  assert.match(second.event.fact,/今天写了日记/)
  assert.equal(lifeContext(api,new Set([first.event.id,second.event.id]),now).event,undefined)
})
test('受限子代理直接收到两方旧信；停用记忆后当轮不带旧信',async t=>{
  const root=folder(t), calls=[]
  const pet=createPet(root,async (prompt)=>{calls.push(JSON.parse(prompt));return '后来画好了吗？'})
  pet.configure({mode:'restricted',replyContext:2})
  await pet.letter('正在画蓝莓',{})
  await pet.letter('画好了',{})
  assert.deepEqual(calls.at(-1).这只宠物的旧信,[{来信:'正在画蓝莓',回信:'后来画好了吗？'}])
  pet.configure({mode:'restricted',replyContext:0})
  await pet.letter('吃过了',{})
  assert.equal(calls.at(-1).这只宠物的旧信,undefined)
})
const setup = api => mod.setup({every:()=>{},context:()=>{},...api})
test('旧版保存的小米和锅巴仍是预设，肥鱼只养当前的蓝莓',async t=>{
  const dir=folder(t),fs=await import('node:fs')
  fs.writeFileSync(join(dir,'studio.json'),JSON.stringify({
    preset:'whale',petId:'whale',profile:{名字:'蓝莓'},variants:{
      whale:{profile:{名字:'蓝莓'}},parrot:{profile:{名字:'小米',性格:'爱说笑'}},cat:{profile:{名字:'锅巴'}},
    },
  }))
  const pet=createPet(dir,()=>assert.fail('领养不应呼叫模型'))
  assert.deepEqual(pet.status().roster.map(x=>x.name),['蓝莓'])
  assert.deepEqual(pet.room.savedTemplates().map(x=>x.snapshot.profile.名字),['小米','锅巴'])
  assert.throws(()=>pet.selectPet('parrot'),/已领养/)
  const id=pet.addPet('parrot','新芽')
  assert.equal(pet.status().profile.性格,'爱说笑')
  assert.deepEqual(pet.status().roster.map(x=>x.name),['蓝莓','新芽'])
  pet.selectPet('whale')
  assert.ok(pet.status().roster.some(x=>x.id===id))
})
test('同种宠物可独立养，点名寄信不切换当前宠物，同文来信也按宠物去重',async t=>{
  const pet=createPet(folder(t),async (prompt,source,mode,system,options,history)=>{
    const name=JSON.parse(prompt).宠物.名字
    assert.ok(history.every(item=>item.回信.startsWith(name)))
    return name+'收到。多余一句。'
  })
  pet.configure({mode:'restricted',replySentences:1})
  pet.edit({名字:'蓝莓',性格:'轻声说话'})
  const second=pet.addPet('whale','泡泡')
  assert.equal(pet.status().profile.名字,'泡泡')
  assert.equal(await pet.letter('早呀',{kind:'owner'},'蓝莓'),'蓝莓收到。')
  assert.equal(await pet.letter('早呀',{kind:'owner'},second),'泡泡收到。')
  assert.equal(await pet.letter('下午好',{kind:'owner'},second),'泡泡收到。')
  assert.equal(pet.status().profile.名字,'泡泡')
  assert.equal(pet.history({petId:second}).total,2)
  assert.equal(pet.history({petId:'whale'}).total,1)
  assert.throws(()=>pet.edit({名字:'蓝莓'}),/同名/)
  pet.selectPet('whale')
  assert.equal(pet.status().profile.性格,'轻声说话')
  pet.archivePet(second,true)
  assert.equal(pet.status().roster.find(item=>item.id===second).archived,true)
  assert.throws(()=>pet.selectPet(second),/恢复/)
  await assert.rejects(pet.letter('晚安',{kind:'owner'},second),/移出名单/)
  assert.equal(pet.history({petId:second}).total,2)
  pet.archivePet(second,false)
  pet.selectPet(second)
  assert.equal(pet.status().profile.名字,'泡泡')
})
test('肥鱼仅凭主人当前私聊里明确的类型和名字领养，一条请求只用一次',async t=>{
  const dir=folder(t)
  let prompt,factory
  const service=setup({dataDir:()=>dir,config:()=>({workspaceDir:dir}),isOwner:id=>id==='1',
    on:(event,fn)=>{if(event==='prompt')prompt=fn},route:()=>{},tool:fn=>factory=fn,defineTool:x=>x})
  const chat={kind:'private',chatId:'private:1',userId:'1'}
  const tool=factory({chat,level:'full'})
  const args={action:'领养',preset:'seal',text:'糯团'}
  assert.equal((await tool.execute(args)).ok,false)
  prompt([],{chat,queryText:'帮我领养一只小海豹，叫糯团'})
  assert.equal((await tool.execute({...args,text:'别的名字'})).ok,false)
  assert.equal((await tool.execute(args)).ok,true)
  assert.equal((await tool.execute(args)).ok,false)
  assert.equal(service.status().roster.length,2)
  assert.equal((await tool.execute({action:'查看人设建议'})).ok,true)
  assert.equal((await factory({chat:{kind:'system'},level:'full'}).execute(args)).ok,false)
})
test('自动窗口支持跨午夜，手动来信不消耗自动次数',()=>{
  const input={policy:{...autoDefaults,mode:'restricted',autoEnabled:true,autoStart:'22:00',autoEnd:'05:00'},
    today:[{source:'owner'}],now:new Date(2026,11,2,2),enabled:true,background:true}
  assert.equal(autoStatus(input).ready,true)
  assert.equal(autoStatus({...input,policy:{...input.policy,autoLimit:3}}).autoRemaining,3)
  assert.match(autoStatus({...input,today:[{source:'system'}]}).reason,/自动次数/)
  assert.match(autoStatus({...input,now:new Date(2026,11,2,12)}).reason,/时段/)
})
test('开场延迟跨午夜，手动通信可以不顺延自动间隔',()=>{
  const policy={...autoDefaults,mode:'letter',autoEnabled:true,autoStart:'23:00',autoEnd:'05:00',autoStartDelay:90,manualResetsInterval:false}
  const start=new Date(2026,11,4,0,15)
  const input={policy,today:[],now:start,enabled:true,background:true,lastContact:new Date(2026,11,4,0,10).toISOString()}
  const pending=autoStatus(input)
  assert.match(pending.reason,/开场/)
  assert.equal(pending.nextAt,new Date(2026,11,4,0,30).getTime())
  assert.equal(autoStatus({...input,now:new Date(2026,11,4,0,30)}).ready,true)
  assert.equal(autoStatus({...input,now:new Date(2026,11,4,0,30),policy:{...policy,manualResetsInterval:true}}).nextAt,new Date(2026,11,4,4,10).getTime())
  assert.match(autoStatus({...input,now:new Date(2026,11,4,0,31),retryUntil:new Date(2026,11,4,0,40).getTime()}).reason,/重试/)
})
test('定时完成一轮后有来信和回信，主人的私聊写信仍可执行',async t=>{
  const dir=folder(t), routes={}
  let tick,factory,context
  setup({dataDir:()=>dir,config:()=>({workspaceDir:dir,ownerQQ:'1'}),isOwner:id=>id==='1',
    route:(k,f)=>routes[k]=f,tool:f=>factory=f,defineTool:x=>x,context:f=>context=f,every:(_,f)=>tick=f,
    core:{http:{body:async body=>body},hub:{modelFor:()=>({provider:'test',model:'test'})}},
    ask:async opts=>opts.maxTokens===160?'今天在窗边晒太阳了吗？':'晒到了。'})
  await tick()
  assert.equal(routes['/status']().today.length,0)
  const companion=(await routes['/pets/add']({preset:'whale',name:'泡泡'})).value
  await routes['/pets/select']({id:'whale'})
  assert.equal((await routes['/owner-policy']({method:'POST',mode:'letter',autoEnabled:true,autoStart:'00:00',autoEnd:'00:00',autoRecipient:companion})).ok,true)
  await tick()
  await tick()
  assert.equal(routes['/status']().automatic.used,1)
  assert.equal(routes['/status']().today[0].status,'已回信')
  assert.equal(routes['/status']().today[0].petId,companion)
  assert.equal(routes['/status']().studio.petId,'whale')
  const chat={kind:'private',chatId:'private:1',userId:'1'}
  assert.match(context({chat}),/fish_companion/)
  assert.equal(context({chat:{kind:'private',userId:'2'}}),'')
  const tool=factory({chat,level:'full'})
  assert.equal((await tool.execute({action:'写信',text:'老大已经把那朵花记给你了。'})).message,'宠物已回信：晒到了。')
  assert.deepEqual(routes['/status']().today.map(x=>x.source),['system','owner'])
})
function folder(t) {
  const dir=mkdtempSync(join(tmpdir(),'pet-mail-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
test('新档案随最新信寄出，重启后重复投信返回已有回信',async t=>{
  const dir=folder(t),calls=[]
  let date=new Date(2026,11,1,12)
  const open=()=>createPet(dir,async prompt=>{calls.push(prompt);return '一。二。三。四。'},()=>date)
  const pet=open()
  pet.edit({名字:'栗子',样貌:'红羽',性格:'慢热'})
  assert.equal(pet.status().today.length,0)
  assert.equal(await pet.letter('第一封',{kind:'owner'}),'一。二。三。')
  assert.equal(await open().letter('第一封',{kind:'system'}),'一。二。三。')
  await open().letter('第二封',{kind:'system'})
  assert.equal(calls.length,2);assert.match(calls[1],/红羽/);assert.match(calls[1],/第一封/)
  assert.equal(await open().letter('第三封',{kind:'owner'}),'一。二。三。')
  date=new Date(2026,11,2,0,1)
  assert.equal(open().status().today.length,0)
})
test('并发与失败不会多叫醒，空信和无效档案不扣次数',async t=>{
  let fail
  const pet=createPet(folder(t),()=>new Promise((_,reject)=>{fail=reject}))
  assert.throws(()=>pet.edit({未知:'x'}))
  await assert.rejects(pet.letter(' ',{}))
  const pending=pet.letter('试试',{})
  await assert.rejects(pet.letter('再试',{}),/正在读信/)
  fail(Error('模拟失败'));await assert.rejects(pending)
  assert.equal(pet.status().today.length,1)
  await assert.rejects(pet.letter('试试',{}),/投过/)
})
test('主人和系统入口，不向群聊暴露；关闭后台不扣额度',async t=>{
  const dir=folder(t), calls=[]
  let factory,enabled=false
  const routes={}
  const service=setup({dsh:{on:()=>()=>{}},route:(k,f)=>routes[k]=f,dataDir:()=>dir,core:{http:{body:async x=>x},hub:{modelFor:()=>({provider:'test',model:'test'}),runSubagentTurn:async(...args)=>{calls.push(args);return '啾。'}}},
    ask:async()=>{calls.push('letter');return '啾。'},config:()=>({subagentBackground:enabled}),tool:f=>{factory=f},defineTool:x=>x,isOwner:id=>id==='1'})
  await routes['/owner-policy']({method:'POST',mode:'letter',autoStart:'00:00',autoEnd:'00:00'})
  assert.deepEqual(factory({chat:{kind:'group'},level:'social'}),[])
  await assert.rejects(service.writeLetter('试试'),/关闭/)
  assert.equal(service.status().today.length,0)
  const tool=factory({chat:{kind:'private',userId:'1',chatId:'private:1'},level:'full'})
  assert.equal((await tool.execute({action:'写信',text:'早'})).message,'宠物已回信：啾。')
  enabled=true;assert.equal((await routes['/letter']({text:'晚'})).ok,true)
  assert.deepEqual(service.status().today.map(c=>c.source),['owner','panel']);assert.equal(calls.length,2)
})
test('面板和鱼共用角色卡、画廊、通信位置；搬信箱保留额度和老信', async t=>{
  const dir=folder(t), routes={}, calls=[]
  let tool
  setup({dsh:{on:()=>()=>{}},dataDir:()=>dir,config:()=>({workspaceDir:dir,subagentBackground:true}),isOwner:()=>true,
    ask:async opts=>{calls.push(opts.text);return '晚安。'},core:{http:{body:async body=>body},hub:{modelFor:()=>({provider:'test',model:'test'}),runSubagentTurn:async(...args)=>{calls.push(args);return '晚安。'}}},
    route:(k,f)=>{routes[k]=f},defineTool:x=>x,tool:f=>{tool=f({chat:{kind:'private',userId:'1',chatId:'private:1'},level:'full'})}})
  await routes['/owner-policy']({method:'POST',mode:'letter',autoStart:'00:00',autoEnd:'00:00'})
  const act=(action,text)=>tool.execute({action,text})
  assert.equal(routes['/status']().studio.defaultMailbox,true)
  assert.equal(Object.hasOwn(routes['/status']().studio,'mailbox'),false)
  assert.equal((await routes['/studio']({changes:{mailbox:join(dir,'窗台/信箱')}})).ok,true)
  assert.equal((await act('改人设卡','怕水，睡前喜欢讲一件今天发现的小事。')).ok,true)
  const data='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
  const pic=await routes['/upload']({data})
  assert.equal(pic.ok,true)
  assert.equal((await routes['/picture']({id:pic.value})).value,data)
  assert.equal((await act('选形象','')).ok,true)
  assert.equal((await act('选形象',pic.value)).ok,true)
  assert.equal((await act('写信','睡前看见了什么')).ok,true)
  assert.match(calls[0],/怕水/)
  const fs=await import('node:fs')
  const filesAt=side=>fs.readdirSync(join(dir,'窗台/信箱',side))
  assert.equal(fs.readFileSync(join(dir,'窗台/信箱/in',filesAt('in')[0]),'utf8'),'睡前看见了什么')
  assert.equal(fs.readFileSync(join(dir,'窗台/信箱/out',filesAt('out')[0]),'utf8'),'晚安。')
  assert.equal((await act('换信箱',join(dir,'书桌/通信'))).ok,true)
  assert.equal(routes['/status']().today.length,1)
  assert.equal(filesAt('in').length,1)
  assert.equal((await act('换信箱','../outside')).ok,false)
  assert.equal((await routes['/upload']({data:'data:image/png;base64,YQ=='})).ok,false)
})
test('默认位置动态跟随宿主；固定绝对路径独立，旧设置可恢复，关闭阻断所有写入入口',async t=>{
  const dir=folder(t), external=folder(t), routes={}, calls=[]
  let workspace=folder(t), factory
  const service=setup({dataDir:()=>dir,config:()=>({workspaceDir:workspace,subagentBackground:true}),
    isOwner:()=>true, core:{http:{body:async x=>x},hub:{modelFor:()=>({provider:'test',model:'test'}),runSubagentTurn:async(...args)=>{calls.push(args);return '收到。'}}},
    route:(k,f)=>routes[k]=f,tool:f=>factory=f,defineTool:x=>x})
  const tool=factory({level:'full',chat:{kind:'private',userId:'1',chatId:'private:1'}})
  const state=()=>routes['/status']()
  const change=changes=>routes['/studio']({changes})
  assert.equal(state().studio.defaultMailbox,true)
  workspace=folder(t)
  assert.equal(state().studio.defaultMailbox,true)
  assert.equal((await change({mailbox:'relative/path'})).ok,false)
  assert.equal((await change({mailbox:external})).ok,true)
  workspace=folder(t)
  assert.equal(state().studio.defaultMailbox,false)
  assert.ok(!JSON.stringify(state()).includes(JSON.stringify(external).slice(1,-1)))
  await routes['/enabled']({enabled:false})
  for(const r of [await routes['/letter']({text:'x'}),await routes['/profile']({changes:{名字:'X'}}),await change({mailbox:null}),await tool.execute({action:'写信',text:'x'})])assert.equal(r.ok,false)
  await assert.rejects(service.writeLetter('x'));assert.throws(()=>service.edit({名字:'X'}));assert.equal(calls.length,0)
  assert.equal(state().today.length,0)
  await routes['/enabled']({enabled:true})
  assert.equal((await tool.execute({action:'恢复默认信箱'})).ok,true)
  assert.equal(state().studio.defaultMailbox,true)
  const fs=await import('node:fs')
  fs.writeFileSync(join(dir,'studio.json'),JSON.stringify({mailbox:'旧信箱',card:'旧角色卡'}))
  assert.equal(state().studio.defaultMailbox,false)
  assert.equal(state().studio.card,'旧角色卡')
})
test('人设建议跟随工作区，可在面板编辑且不会返回路径或覆盖外部改动',async t=>{
  const dir=folder(t), workspace=folder(t), routes={}
  const fs=await import('node:fs')
  setup({dataDir:()=>dir,config:()=>({workspaceDir:workspace}),route:(k,f)=>routes[k]=f,
    core:{http:{body:async req=>req}},tool:()=>{}})
  const get=()=>routes['/persona-guide']({method:'GET'})
  const set=(text,revision)=>routes['/persona-guide']({method:'POST',text,revision})
  const builtin=await get()
  assert.match(builtin.text,/宠物人设建议/)
  const target=join(workspace,'宠物人设建议.md')
  const first=await set('面板写入的建议',builtin.revision)
  assert.equal(first.ok,true)
  assert.equal(fs.readFileSync(target,'utf8'),'面板写入的建议')
  fs.writeFileSync(target,'别处编辑过的建议')
  assert.match((await set('旧面板草稿',first.revision)).message,/已在别处修改/)
  assert.equal((await get()).text,'别处编辑过的建议')
  assert.deepEqual(Object.keys(await get()).sort(),['ok','revision','text'])
  assert.equal(routes['/local-locations']().guide,undefined)
  assert.equal(routes['/local-locations']().mailbox,join(workspace,'小米/信箱'))
})
test('省流只走无工具文本接口；当天调额、零额度和防越权',async t=>{
  const dir=folder(t),routes={},requests=[]
  let companion
  const service=setup({dataDir:()=>dir,config:()=>({workspaceDir:dir,subagentBackground:false}),isOwner:()=>true,
    ask:async opts=>{requests.push(opts);return '文字回信。'},core:{http:{body:async b=>b},hub:{modelFor:()=>({provider:'test',model:'test'}),runSubagentTurn:()=>assert.fail('文字模式不能启动特权子代理')}},
    route:(k,f)=>routes[k]=f,defineTool:x=>x,tool:f=>companion=f({level:'full',chat:{kind:'private',userId:'1',chatId:'private:1'}})})
  assert.deepEqual(service.status().policy,{mode:'letter',timeout:90,...autoDefaults})
  const owner=body=>routes['/owner-policy']({method:'POST',...body})
  assert.equal((await routes['/letter']({text:'第一封'})).ok,true)
  assert.equal((await routes['/letter']({text:'第二封'})).ok,true)
  assert.match(requests[1].text,/第一封/)
  assert.equal((await routes['/letter']({text:'第三封'})).ok,true)
  assert.equal(JSON.parse(requests[2].text).近期通信,undefined)
  assert.ok(requests.every(x=>!('tools' in x)))
  assert.equal((await companion.execute({action:'改额度',text:'99'})).ok,false)
  assert.equal((await companion.execute({action:'改设定',field:'limit',text:'99'})).ok,false)
  await owner({mode:'letter',autoEnabled:true,autoLimit:0})
  await assert.rejects(service.writeLetter('自动信'),/自动次数/)
  assert.equal((await routes['/letter']({text:'新信'})).ok,true)
  assert.equal(service.status().today.length,4)
  assert.equal((await owner({mode:'full',autoLimit:-1})).ok,false)
  assert.deepEqual(service.status().policy,{mode:'letter',timeout:90,...autoDefaults,autoEnabled:true,autoLimit:0})
})
import {restrictedTurn} from '../lib/restricted.mjs'
test('受限档须先安装工具白名单，只能读取模块传入的通信，结束释放两个会话',async()=>{
  let listener,allow,tool,disposed=0,childReady=false
  const api={config:()=>({ownerQQ:'123'}),core:{hub:{modelFor:chat=>{assert.deepEqual(chat,{kind:'private',userId:'123',chatId:'private:123'});return {provider:'test',model:'test-model'}}}},defineTool:x=>x,dsh:{agents:{create:async opts=>{await opts.setup({tools:{restrict:()=>{}}});return {agent:{},dispose:async()=>{disposed++}}}},
    on:(_,fn)=>{listener=fn;return ()=>{listener=undefined}},get:()=>({startActivation:async spec=>{
      assert.equal(spec.agentOptions.model,'test-model');assert.throws(()=>spec.prompt,/白名单/)
      listener({agent:{id:spec.childId,ctx:{tools:{restrict:x=>{allow=x.allow},register:x=>{tool=x},view:()=>({visible:new Map([[tool.name,tool]])})}}}})
      assert.deepEqual(allow,[])
      assert.equal(spec.prompt[0].text,'本封信')
      assert.match((await tool.execute()).message,/昨日的信/)
      childReady=true
      return {result:Promise.resolve({stopReason:'completed',output:[{type:'text',text:'回信'}]}),dispose:async()=>{disposed++}}
    }})}}
  assert.equal(await restrictedTurn(api,'本封信',[{来信:'昨日的信'}],90),'回信')
  assert.ok(childReady);assert.equal(disposed,2);assert.equal(listener,undefined)
})
test('12 MiB 形象：接收大于旧上限的图片，拒绝超过新上限',async t=>{
  const pet=createPet(folder(t),()=>{})
  const image=Buffer.alloc(2*1024*1024);Buffer.from('89504e470d0a1a0a','hex').copy(image)
  assert.match(pet.room.upload('data:image/png;base64,'+image.toString('base64')),/\.png$/)
  assert.throws(()=>pet.room.upload('data:image/png;base64,'+'A'.repeat(17*1024*1024)),/12 MB/)
})
test('旧完全档降为受限，旧中档保留省流且自动默认关闭',async t=>{
  const dir=folder(t),fs=await import('node:fs')
  fs.writeFileSync(join(dir,'owner-policy.json'),JSON.stringify({mode:'memory',limit:4}))
  let opts
  const pet=createPet(dir,async(prompt,source,mode,system,options)=>{opts=options;return '鲸'.repeat(160)})
  assert.equal(pet.policy().mode,'letter')
  fs.writeFileSync(join(dir,'owner-policy.json'),JSON.stringify({mode:'full',timeout:45,autoEnabled:true}))
  assert.equal(pet.policy().mode,'restricted')
  assert.equal(pet.policy().autoEnabled,true)
  assert.equal((await pet.letter('试试',{})).length,160)
  assert.equal(opts.timeout,45)
  assert.throws(()=>pet.configure({mode:'full'}),/受限/)
})
test('三种预设拥有独立档案、人设与形象；固定配色跨切换保留，切换不叫醒',async t=>{
  const dir=folder(t), fs=await import('node:fs')
  fs.writeFileSync(join(dir,'profile.json'),JSON.stringify({名字:'原来的小米',物种:'鲸鱼'}))
  const pet=createPet(dir,()=>assert.fail('切换不应调用模型'))
  const image='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l9sAAAAASUVORK5CYII='
  const id=pet.room.upload(image)
  pet.room.change({card:'小米原来的卡',theme:'orange'})
  pet.switchPet('parrot');assert.equal(pet.status().profile.名字,'青豆');assert.match(pet.room.config().card,/鹦鹉/)
  assert.equal(pet.room.config().portrait,'');pet.edit({名字:'阿绿'})
  pet.switchPet('cat');assert.equal(pet.status().profile.名字,'锅巴');assert.match(pet.room.config().card,/纸箱/)
  pet.switchPet('whale');assert.equal(pet.status().profile.名字,'原来的小米');assert.equal(pet.room.config().portrait,id)
  assert.equal(pet.room.config().card,'小米原来的卡');assert.equal(pet.room.config().theme,'orange')
  pet.switchPet('parrot');assert.equal(pet.status().profile.名字,'阿绿');assert.equal(pet.status().today.length,0)
  for(const [preset,kind] of [['seal','小海豹'],['axolotl','小钝口螈'],['rabbit','小垂耳兔']]){
    pet.addPet(preset,kind)
    assert.equal(pet.status().profile.物种,kind)
  }
})
test('鱼通过私聊工具或自主活动改档案，面板能读到，且无权改主人额度',async t=>{
  const dir=folder(t),routes={};let tool
  const service=setup({dataDir:()=>dir,config:()=>({subagentBackground:false}),isOwner:()=>true,core:{},route:(k,f)=>routes[k]=f,tool:f=>tool=f({chat:{kind:'private',userId:'1'},level:'full'}),defineTool:x=>x})
  const invoke=(action,field,text)=>tool.execute({action,field,text})
  await invoke('改设定','性格','爱收集贝壳');assert.equal(routes['/status']().profile.性格,'爱收集贝壳')
  await invoke('改人设卡',null,'听见海浪再回信');assert.equal(routes['/status']().studio.card,'听见海浪再回信')
  assert.throws(()=>service.editActivity('预设','小橘猫'),/肥鱼养的宠物/)
  assert.equal((await tool.execute({action:'切换宠物',text:'小橘猫'})).ok,false)
  service.editActivity('名字','暖暖')
  service.editActivity('配色','green');assert.equal(routes['/status']().profile.名字,'暖暖');assert.equal(routes['/status']().studio.theme,'green')
  assert.match(service.activitySummary(),/暖暖/);assert.throws(()=>service.editActivity('limit','999'))
  assert.equal(routes['/status']().today.length,0)
})
test('历史跨日期和信箱、保留寄信时的名字及失败记录，测试信只在勾选后出现',async t=>{
  const dir=folder(t),fs=await import('node:fs'),pet=createPet(dir,()=>{})
  for(let i=1;i<=21;i++)fs.writeFileSync(join(dir,'2026-11-30-'+i+'.json'),JSON.stringify({at:new Date(2026,10,30,0,i).toISOString(),text:'鱼'+i,name:'旧名',status:i===21?'未取得回信':'已回信',reply:i===21?undefined:'回信'+i}))
  fs.mkdirSync(join(dir,'test-archive'));fs.writeFileSync(join(dir,'test-archive','2026-12-01-abc.json'),JSON.stringify({at:'2026-12-01T01:00:00Z',text:'测试',status:'已回信',reply:'收到'}))
  const first=pet.history();assert.equal(first.items.length,20);assert.equal(first.items[0].text,'鱼21');assert.equal(first.items[0].petName,'旧名');assert.equal(first.items[0].reply,undefined)
  assert.equal(pet.history({page:2}).items[0].reply,'回信1');assert.equal(pet.history({includeTests:true}).items[0].test,true);assert.equal(first.total,21)
})

test('受限工具只取得最近五次已回信的往来，跳过失败记录',async t=>{
  let previous
  const pet=createPet(folder(t),async (prompt,source,mode,system,options,history)=>{
    previous=history
    if(JSON.parse(prompt).来信==='失败')throw Error('模拟失败')
    return '回信'
  })
  pet.configure({mode:'restricted',replyContext:5})
  for(let i=1;i<=7;i++)await pet.letter('信'+i,{})
  await assert.rejects(pet.letter('失败',{}),/模拟失败/)
  await pet.letter('当前信',{})
  assert.deepEqual(previous,[3,4,5,6,7].map(i=>({来信:'信'+i,回信:'回信'})))
})
