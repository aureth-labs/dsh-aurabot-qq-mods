const {useState,useEffect}=React
const sections=['形象与档案','子代理人设卡','信箱','聊天记录','使用说明','主人设置']
const colors=['#94d8ff','#ceb6ff','#f5cc89','#a6d1ff','#9edbdc','#d8bdff']
function letterContext(row){
  const c=row.context
  if(!c)return null
  const mood=[c.mood?.心情,c.mood?.主要情绪].filter(Boolean).join(' · ')
  return h('details',null,h('summary',null,'这封信的背景'),
    c.fact&&h('p',null,'写信素材　'+c.fact),
    c.mood&&h('p',null,'写信时心情　'+mood+(Number.isFinite(c.mood.数值)?'（'+c.mood.数值+'）':'')),
    h('p',null,'回信时提供的旧信　'+c.previous+' 封'))
}
function History({roster}){
  const [page,setPage]=useState(1),[tests,showTests]=useState(false),[result,setResult]=useState(null),[error,fail]=useState(''),[revision,reload]=useState(0)
  const [petId,filterPet]=useState('')
  useEffect(()=>{
    let live=true
    setResult(null);fail('')
    call('/history',{page,includeTests:tests,petId}).then(r=>{
      if(!live)return
      if(r?.ok)setResult(r);else fail(r?.message||'无法读取聊天记录')
    }).catch(e=>{if(live)fail(e.message)})
    return ()=>{live=false}
  },[page,tests,revision,petId])
  const message=(who,text)=>h('div',{className:'fc-message'},h('strong',null,who),h('p',null,text))
  return h(React.Fragment,null,h('h3',null,'聊天记录'),
    h('div',{className:'fc-history-controls'},h('label',null,'按宠物筛选',h('select',{value:petId,onChange:e=>{filterPet(e.target.value);setPage(1)}},h('option',{value:''},'全部宠物'),...roster.map(pet=>h('option',{key:pet.id,value:pet.id},pet.name)))),
      h('label',{className:'fc-inline'},h('input',{type:'checkbox',checked:tests,onChange:e=>{showTests(e.target.checked);setPage(1)}}),'包含测试信'),h('button',{className:'fc-button',onClick:()=>reload(n=>n+1)},'刷新记录')),
    error?h('p',{role:'alert'},error):!result?h('p',null,'正在读取…'):result.total===0?h('p',null,'还没有通信记录。'):
    h(React.Fragment,null,h('small',null,'共 '+result.total+' 封 · 最新在前'),...result.items.map(row=>h('article',{key:row.id,className:'fc-guide'},
      h('small',null,(row.at?new Date(row.at).toLocaleString():'时间未知')+(row.test?' · 测试信':'')+({owner:' · 主人私聊',panel:' · 面板写信',system:' · 自动'}[row.source]||'')+' · '+row.status),
      message('来信',row.text),row.reply?message((row.petName||'宠物')+' 的回信',row.reply):h('small',null,'暂无回信'),letterContext(row))),
      result.pages>1&&h('div',{className:'fc-row'},h('button',{className:'fc-button',disabled:result.page<=1,onClick:()=>setPage(result.page-1)},'上一页'),h('span',null,result.page+' / '+result.pages),h('button',{className:'fc-button',disabled:result.page>=result.pages,onClick:()=>setPage(result.page+1)},'下一页'))))
}
return function Companion(){
  const [data,setData]=useState(null),[section,select]=useState(0),[edits,edit]=useState({}),[prefs,change]=useState({})
  const [letter,compose]=useState(''),[busy,lock]=useState(false),[notice,tell]=useState(''),[photo,show]=useState('')
  async function request(path,body){const r=await call(path,body);if(!r?.ok)throw Error(r?.message||'请求失败');return r}
  async function refresh(){setData(await request('/status'))}
  async function run(fn){lock(true);tell('');try{await fn()}catch(e){tell(e.message)}finally{lock(false)}}
  useEffect(()=>{run(refresh)},[])
  const [policyDraft,setPolicyDraft]=useState({}),[receipt,setReceipt]=useState('')
  const [adding,setAdding]=useState(false),[newName,setNewName]=useState(''),[newPreset,setNewPreset]=useState('whale')
  const [archiveTarget,setArchiveTarget]=useState('')
  const [guideDraft,setGuideDraft]=useState(null)
  const [locations,setLocations]=useState({})
  const imageId=data?.studio.portrait
  useEffect(()=>{let live=true;show('');if(imageId)request('/picture',{id:imageId}).then(r=>{if(live)show(r.value)}).catch(e=>{if(live)tell(e.message)});return()=>{live=false}},[imageId])
  const accent=colors[section]
  const button=(text,fn,disabled=false)=>h('button',{type:'button',className:'fc-button',disabled:busy||disabled,onClick:()=>run(fn)},text)
  function checkDrafts(){
    if(Object.keys(edits).length || prefs.card!==undefined || letter.trim())throw Error('请先保存档案、人设卡或发出当前草稿，再切换宠物。')
  }
  async function switchTo(id){
    checkDrafts()
    await request('/pets/select',{id})
    setReceipt('');await refresh();tell('已切换宠物')
  }
  async function readLocations(){setLocations(await request('/local-locations'))}
  const showLocations=e=>{if(e.currentTarget.open)run(readLocations)}
  async function save(key){await request('/studio',{petId:data.studio.petId,changes:{[key]:prefs[key]}});change(old=>{const next={...old};delete next[key];return next});await refresh();if(key==='mailbox')await readLocations();tell('已保存')}
  async function upload(file){
    if(!file)return
    const snapshot=data.studio.petId
    if(file.size>12582912)throw Error('图片须在 12 MB 以内')
    const data=await new Promise((ok,fail)=>{const reader=new FileReader();reader.onload=()=>ok(reader.result);reader.onerror=()=>fail(Error('读取图片失败'));reader.readAsDataURL(file)})
    await request('/upload',{data,petId:snapshot});await refresh();tell('形象已更新')
  }
  const note=h('div',{role:'status',className:'fc-note'},busy?'正在处理…':notice)
  if(!data)return h('div',null,note,button('重新读取',refresh))
  const current=data.presets.find(p=>p.id===data.studio.preset)||data.presets[0]
  const owned=data.roster.filter(pet=>!pet.archived)
  const archived=data.roster.filter(pet=>pet.archived)
  const presetFor=id=>data.presets.find(preset=>preset.id===id)
  const scheme=data.studio.theme==='auto'?current.theme:data.studio.theme
  const hue={blue:208,green:144,orange:27}[scheme]??208
  const css=`
.fc-compose,.fc-mail-list,.fc-location-fields{display:grid;gap:12px}.fc-compose h3,.fc-mail-list h3{margin:0}.fc-compose-footer{display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap}.fc-location-fields{margin-top:10px}.fc-location{font:inherit;overflow-wrap:anywhere;color:hsl(var(--pet-hue) 30% 82%)}
.fc-roster{padding:14px 16px;border-bottom:1px solid hsl(var(--pet-hue) 32% 28%);display:grid;gap:12px}.fc-roster>.fc-row{justify-content:space-between}.fc-roster select{min-width:min(12em,100%)}.fc-inline{display:flex!important;align-items:center;gap:8px}.fc-history-controls{display:flex;align-items:end;gap:12px;flex-wrap:wrap}.fc-history-controls select{min-width:10em}.fc-status-group{display:grid;gap:5px}.fc-status-group p{margin:0}.fc-hero-actions{margin-left:auto}.fc-add{display:grid;align-items:end;grid-template-columns:minmax(110px,1fr) minmax(100px,1fr) auto;gap:10px}@media(max-width:580px){.fc-add{grid-template-columns:1fr}.fc-hero-actions{margin-left:0}.fc-head{flex-wrap:wrap}}
.fc-roster h3,.fc-roster h4,.fc-roster p{margin:0}.fc-pets{display:grid;gap:10px;grid-template-columns:repeat(auto-fill,minmax(min(230px,100%),1fr))}.fc-pet{display:grid;gap:8px;padding:12px;border:1px solid hsl(var(--pet-hue) 32% 35%);border-radius:10px;background:hsl(var(--pet-hue) 38% 17%)}.fc-pet[data-current=true]{border-color:var(--t)}.fc-pet small{display:block;color:hsl(var(--pet-hue) 45% 82%)}.fc-catalog{display:grid;gap:8px;grid-template-columns:repeat(auto-fit,minmax(min(150px,100%),1fr))}.fc-catalog button{text-align:left}.fc-catalog button[aria-pressed=true]{outline:2px solid var(--t);outline-offset:-2px}.fc-roster .fc-add{grid-template-columns:minmax(140px,1fr) auto}.fc-section-copy{color:hsl(var(--pet-hue) 45% 83%)}
.fc-room{--ink:hsl(var(--pet-hue) 100% 97%);color:var(--ink);background:hsl(var(--pet-hue) 48% 13%);border:1px solid hsl(var(--pet-hue) 31% 27%);border-radius:22px;overflow:hidden;font:15px/1.5 "Segoe UI","Microsoft YaHei",sans-serif}
.fc-room input[type=checkbox]{width:1em;height:1em;flex:none;margin:0}.fc-room input{accent-color:hsl(var(--pet-hue) 100% 70%)}.fc-room *{box-sizing:border-box}.fc-head{display:flex;align-items:center;gap:16px;padding:18px clamp(16px,4vw,42px);background:linear-gradient(110deg,hsl(var(--pet-hue) 66% 26%),hsl(var(--pet-hue) 53% 19%) 58%,hsl(var(--pet-hue) 38% 20%))}
.fc-photo{width:72px;height:72px;border-radius:22px;background:hsl(var(--pet-hue) 59% 37%);display:grid;place-items:center;overflow:hidden;font-size:44px}.fc-photo img{width:100%;height:100%;object-fit:cover}
.fc-head h2,.fc-main h3{margin:0;color:var(--ink)}.fc-head h2{font-size:30px}.fc-head p,.fc-room small{color:hsl(var(--pet-hue) 45% 81%)}.fc-head p{margin:3px 0}
.fc-tabs{display:flex;flex-wrap:wrap;padding:0 16px;border-bottom:1px solid hsl(var(--pet-hue) 32% 28%)}.fc-tabs button{border:0;background:transparent;padding:14px;color:hsl(var(--pet-hue) 45% 81%);cursor:pointer}.fc-tabs button[aria-pressed=true]{color:var(--t);box-shadow:inset 0 -3px var(--t)}
.fc-main{padding:18px clamp(16px,4vw,42px);display:grid;gap:16px}.fc-room label{display:grid;gap:5px}.fc-row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}.fc-room input,.fc-room textarea,.fc-room select{width:100%;background:hsl(var(--pet-hue) 45% 18%);color:var(--ink);border:1px solid hsl(var(--pet-hue) 30% 36%);border-radius:9px;padding:9px 12px;font:inherit}.fc-room textarea{resize:vertical}
.fc-button,.fc-upload{border:1px solid hsl(var(--pet-hue) 32% 41%);border-radius:9px;padding:8px 15px;background:hsl(var(--pet-hue) 46% 24%);color:var(--ink);cursor:pointer}.fc-button:disabled{opacity:.48;cursor:default}.fc-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(230px,100%),1fr));gap:12px 20px}
.fc-room details{background:hsl(var(--pet-hue) 46% 19%);padding:10px 14px;border-radius:8px}.fc-note{color:var(--t);min-height:1em}.fc-room summary{cursor:pointer}.fc-room small{overflow-wrap:anywhere}
.fc-room{box-shadow:0 14px 40px hsl(var(--pet-hue) 71% 8% / 0.33)}.fc-head{position:relative;isolation:isolate;overflow:hidden}.fc-head:before{content:'';position:absolute;inset:-30% -10%;z-index:-1;background:radial-gradient(ellipse at 73% 45%,hsl(var(--pet-hue) 65% 56% / 0.21),transparent 39%);animation:fc-tide 10s ease-in-out infinite alternate}
.fc-photo{box-shadow:0 0 0 1px hsl(var(--pet-hue) 100% 77% / 0.27),0 8px 22px hsl(var(--pet-hue) 85% 8% / 0.33)}.fc-tabs button,.fc-button{transition:background .18s,color .18s,transform .18s}.fc-button:not(:disabled):hover,.fc-tabs button:hover{background:hsl(var(--pet-hue) 39% 32%)}.fc-room fieldset{animation:fc-arrive .22s ease-out}.fc-guide{border-left:3px solid var(--t);padding:4px 16px;background:linear-gradient(100deg,hsl(var(--pet-hue) 43% 20%),hsl(var(--pet-hue) 45% 16%));border-radius:0 12px 12px 0}.fc-guide h4{margin:8px 0}.fc-guide p{margin:6px 0 12px;color:hsl(var(--pet-hue) 44% 83%)}.fc-room :focus-visible{outline:2px solid var(--t);outline-offset:3px}
.fc-message{margin:10px 0}.fc-message p{white-space:pre-wrap;overflow-wrap:anywhere}
@keyframes fc-tide{to{transform:translateX(5%)}}@keyframes fc-arrive{from{opacity:.65;transform:translateY(4px)}to{opacity:1;transform:none}}
@media(prefers-reduced-motion:reduce){.fc-room *,.fc-room *:before{animation:none!important;transition:none!important}}
`
  function guide(title,content){return h('article',{className:'fc-guide'},h('h4',null,title),h('p',null,content))}
  const panel=section===3?h(History,{roster:data.roster}):section===4?h(React.Fragment,null,h('h3',null,'第一次给宠物写信'),
    guide('选一只宠物','用顶部名单切换宠物或领养同种的新宠物。每只宠物各自保存档案、形象和人设卡。'),
    guide('先用省流模式','打开养宠物总开关。第一次可以保留默认头像、人设和信箱。在「信箱」写一句“今天过得怎么样？”，点「投信并叫醒一次」，展开今日通信看回信。'),
    guide('选权限','省流由模型直接回信，受限档可让子代理查这只宠物最近几封信。两档都可以在主人设置调整参考旧信的数量。'),
    guide('次数怎么算','在「主人设置」调整每日自动次数，0 表示暂停自动聊天。主人手动写信不占自动次数。'),
    guide('想改形象或信箱','在「形象与档案」上传图片，在「子代理人设卡」修改口吻。在「信箱」填写绝对路径，来信保存在 in，回信保存在 out。'),
    guide('什么时候要开后台？','省流模式不用开。面板和后台要启动子代理，需到 AuraBot → 系统 → 权限打开「后台子智能体」并保存。这个权限对其他符合条件的模块也有效。'))
    :section===0?h(React.Fragment,null,
    h('label',null,'界面配色',h('select',{value:data.studio.theme,disabled:busy,onChange:e=>{const theme=e.target.value;run(async()=>{await request('/studio',{changes:{theme}});await refresh()})}},
      ...[['auto','跟随宠物'],['blue','海湾蓝'],['green','嫩叶绿'],['orange','暖阳橘']].map(([value,label])=>h('option',{key:value,value},label)))),
    h('h3',null,'宠物形象'),h('div',{className:'fc-row'},h('label',{className:'fc-upload'},'上传形象图',h('input',{type:'file',accept:'image/png,image/jpeg,image/webp',disabled:busy,onChange:e=>{const f=e.target.files[0];e.target.value='';run(()=>upload(f))}})),h('small',null,'PNG、JPEG、WebP · 最大 12 MB')),
    data.images.length>0&&h('label',null,'形象收藏',h('select',{value:imageId||'',disabled:busy,onChange:e=>{const portrait=e.target.value;run(async()=>{await request('/studio',{petId:data.studio.petId,changes:{portrait}});await refresh()})}},h('option',{value:''},'默认形象'),...data.images.map(id=>h('option',{key:id,value:id},'形象 · '+id.slice(0,8))))),
    h('h3',null,'生活档案'),h('div',{className:'fc-grid'},...data.fields.map(field=>h('label',{key:field},field,h('input',{value:edits[field]??data.profile[field]??'',maxLength:180,onChange:e=>edit({...edits,[field]:e.target.value})})))),
    h('div',null,button('保存档案',async()=>{await request('/profile',{petId:data.studio.petId,changes:edits});edit({});await refresh();tell('档案已保存')},!Object.keys(edits).length)))
    :section===1?h(React.Fragment,null,h('h3',null,data.profile.名字+' 的人设卡'),h('small',null,'可以直接修改这只宠物的人设。改动从下一封信起生效。'),
    h('aside',{className:'fc-guide'},h('h4',null,'宠物人设建议'),
      h('p',null,'你和肥鱼共用这份参考，编辑后不会改动单只宠物的人设卡。'),
      !guideDraft ? button('查看与编辑',async()=>{const result=await request('/persona-guide');setGuideDraft({text:result.text,original:result.text,revision:result.revision})}) :
        h('div',{className:'fc-location-fields'},
          h('label',null,'建议正文（Markdown）',h('textarea',{rows:10,value:guideDraft.text,onChange:e=>{const text=e.target.value;setGuideDraft(draft=>({...draft,text}))}})),
          h('div',{className:'fc-row'},
            button('保存建议',async()=>{const result=await request('/persona-guide',{text:guideDraft.text,revision:guideDraft.revision});setGuideDraft({text:result.text,original:result.text,revision:result.revision});tell('人设建议已保存')},guideDraft.text===guideDraft.original),
            button(guideDraft.text===guideDraft.original?'收起':'放弃修改',()=>setGuideDraft(null))))),
    h('label',null,'角色设定',h('textarea',{rows:9,maxLength:4000,value:prefs.card??data.studio.card,onChange:e=>change({...prefs,card:e.target.value})})),
    h('div',null,button('保存人设卡',()=>save('card'),!prefs.card?.trim())))
    :h(React.Fragment,null,
      h('section',{className:'fc-compose','aria-label':'写信'},h('h3',null,'写信给 '+data.profile.名字),
        h('textarea',{rows:4,maxLength:600,value:letter,'aria-label':'来信正文',placeholder:'想和它说点什么？',onChange:e=>compose(e.target.value)}),
        h('div',{className:'fc-compose-footer'},button('寄信',async()=>{try{setReceipt('');const result=await request('/letter',{text:letter,recipient:data.studio.petId});compose('');setReceipt(result.reply);tell('已收到回信')}finally{await refresh()}},(data.policy.mode!=='letter'&&!data.background)||!letter.trim()),h('small',null,letter.length+' / 600 字')),
        data.policy.mode!=='letter'&&!data.background&&h('small',null,'面板寄信需要开启「后台子智能体」，也可以从主人 QQ 私聊写信。'),
        receipt&&h('article',{className:'fc-guide','aria-live':'polite'},h('h4',null,data.profile.名字+' 的回信'),h('p',null,receipt))),
      h('section',{className:'fc-mail-list'},h('h3',null,'今日往来'),h('small',null,'自动来信可参考当天完成的画作、公开日记和当前心情。展开新信可看当次背景。'),...data.petToday.map(item=>h('details',{key:item.letterId},h('summary',null,new Date(item.at).toLocaleTimeString()+' · '+item.status),h('p',null,'来信　'+item.text),item.reply&&h('p',null,'回信　'+item.reply),letterContext(item))),!data.petToday.length&&h('small',null,'今天还没有通信。')),
      h('details',{onToggle:showLocations},h('summary',null,'信箱设置'),h('div',{className:'fc-location-fields'},
        h('div',null,h('small',null,data.studio.defaultMailbox?'跟随 AuraBot 工作区':'自定义位置'),locations.mailbox&&h('div',null,h('code',{className:'fc-location'},locations.mailbox))),
        h('label',null,'更换文件夹',h('input',{type:'text',autoComplete:'off',value:prefs.mailbox??'',placeholder:'输入本机文件夹路径',onChange:e=>change({...prefs,mailbox:e.target.value})})),
        h('div',{className:'fc-row'},button('保存位置',()=>save('mailbox'),!prefs.mailbox?.trim()),
          !data.studio.defaultMailbox&&button('恢复默认',async()=>{await request('/studio',{changes:{mailbox:null}});change(old=>({...old,mailbox:undefined}));await refresh();await readLocations();tell('已恢复默认位置')})),
        h('small',null,'更换位置后，旧信仍可以在聊天记录里查看。'))))
  return h('section',{className:'fc-room',style:{'--pet-hue':hue,'--t':section===0?'hsl('+hue+' 80% 77%)':accent}},h('style',null,css),
    h('header',{className:'fc-head'},h('div',{className:'fc-photo'},photo?h('img',{src:photo,alt:data.profile.名字+'的形象'}):h('span',{'aria-label':'默认宠物形象'},current.icon)),
    h('div',{className:'fc-status-group'},h('h2',null,data.profile.名字),h('p',null,[data.profile.物种,data.profile.样貌].filter(Boolean).join(' · ')),h('small',null,!data.studio.enabled?'养宠物已暂停':data.policy.autoEnabled?'今日自动剩余 '+data.automatic.autoRemaining+' 次':'自动聊天已关闭')),
    h('div',{className:'fc-hero-actions'},button('写信',()=>select(2),!data.studio.enabled))),
    h('section',{className:'fc-roster','aria-label':'肥鱼养的宠物'},
      h('div',{className:'fc-row'},h('h3',null,'肥鱼养的宠物 · '+owned.length+' 只'),
        h('div',{className:'fc-row'},Object.keys(edits).length+Number(prefs.card!==undefined)+Number(Boolean(letter.trim()))>0&&button('清除未保存内容',()=>{edit({});change(old=>({...old,card:undefined}));compose('');tell('未保存内容已清除')}),
          button(adding?'收起可领养类型':'查看可领养类型',()=>setAdding(!adding),owned.length>=12&&!adding))),
      h('div',{className:'fc-pets'},...owned.map(pet=>{
        const preset=presetFor(pet.preset)
        const selected=pet.id===data.studio.petId
        return h('article',{key:pet.id,className:'fc-pet','data-current':selected},
          h('div',null,h('strong',null,(preset?.icon||'')+' '+pet.name),h('small',null,(preset?.title||pet.preset)+(selected?' · 正在查看':''))),
          archiveTarget===pet.id?h('div',{className:'fc-row'},button('确认移出',async()=>{checkDrafts();await request('/pets/archive',{id:pet.id});setArchiveTarget('');setReceipt('');await refresh();tell('已移出 '+pet.name+'，旧信仍可查')}),button('取消',()=>setArchiveTarget(''))):
            h('div',{className:'fc-row'},!selected&&button('查看这只',()=>switchTo(pet.id)),button('移出名单',()=>setArchiveTarget(pet.id),owned.length<=1)))
      })),
      archived.length>0&&h('details',null,h('summary',null,'已移出 '+archived.length+' 只'),...archived.map(pet=>h('p',{key:pet.id,className:'fc-row'},h('span',null,pet.name),button('恢复到名单',async()=>{await request('/pets/restore',{id:pet.id});await refresh();tell('已恢复 '+pet.name)},owned.length>=12)))),
      adding&&h('section',{className:'fc-pet'},h('h4',null,'帮肥鱼领养'),h('p',{className:'fc-section-copy'},'以下是可领养的类型。选预设并起名，确认后才会加入肥鱼的名单。'),
        h('div',{className:'fc-catalog'},...data.presets.map(pet=>h('button',{key:pet.id,type:'button',className:'fc-button','aria-pressed':pet.id===newPreset,onClick:()=>setNewPreset(pet.id)},pet.icon+' '+pet.title,pet.savedName&&h('small',null,'已保存预设：'+pet.savedName)))),
        h('form',{className:'fc-add',onSubmit:e=>{e.preventDefault();run(async()=>{checkDrafts();await request('/pets/add',{preset:newPreset,name:newName});setNewName('');setAdding(false);setReceipt('');await refresh();tell('已领养新宠物')})}},
          h('label',null,'给 '+(presetFor(newPreset)?.title||'新宠物')+' 起名',h('input',{value:newName,required:true,maxLength:30,onChange:e=>setNewName(e.target.value)})),
          h('button',{className:'fc-button',type:'submit',disabled:busy||!newName.trim()},'领养这只')))),
    h('nav',{className:'fc-tabs','aria-label':'宠物管理'},...sections.map((s,i)=>h('button',{key:s,'aria-pressed':section===i,onClick:()=>select(i)},s))),
    h('div',{className:'fc-main'},section===5&&h('section',{className:'fc-guide'},h('h3',null,'主人设置'),h('label',{className:'fc-inline'},h('input',{type:'checkbox',role:'switch',checked:data.studio.enabled,disabled:busy,onChange:e=>{const enabled=e.target.checked;run(async()=>{await request('/enabled',{enabled});await refresh()})}}),'养宠物总开关'),
      h('h4',null,'自动聊天'),
      h('p',null,data.automatic.running?'正在通信':data.automatic.reason||'已满足自动聊天条件'),
      h('small',null,'今日已自动 '+data.automatic.used+' 次 · 还可自动 '+data.automatic.autoRemaining+' 次'),
      data.lastContact&&h('p',null,'上次通信 '+new Date(data.lastContact).toLocaleString()),
      data.automatic.lastError&&h('p',{role:'alert'},data.automatic.lastError),
      h('label',{className:'fc-row',style:{display:'flex'}},h('input',{type:'checkbox',checked:policyDraft.autoEnabled??data.policy.autoEnabled,onChange:e=>setPolicyDraft({...policyDraft,autoEnabled:e.target.checked})}),'允许肥鱼主动找宠物'),
      h('div',{className:'fc-grid'},...[
        ['autoStart','允许时段开始'],['autoEnd','允许时段结束']
      ].map(([key,label])=>h('label',{key},label,h('input',{type:'time',value:policyDraft[key]??data.policy[key],onChange:e=>setPolicyDraft({...policyDraft,[key]:e.target.value})}))),
      ...[
        ['autoInterval','自动聊天最短间隔（分钟）',5,1440],
        ['autoStartDelay','每天开窗后先等几分钟',0,1439],
        ['autoLimit','每天自动聊天上限（0 表示暂停自动）',0,999]
      ].map(([key,label,min,max])=>h('label',{key},label,h('input',{type:'number',min,max,step:1,value:policyDraft[key]??data.policy[key],onChange:e=>setPolicyDraft({...policyDraft,[key]:e.target.value})})))),
      h('p',null,'主人手动写信不占自动次数。时段按本机时间，起止相同表示全天，可跨午夜。'),
      h('label',{className:'fc-inline'},h('input',{type:'checkbox',checked:policyDraft.manualResetsInterval??data.policy.manualResetsInterval,onChange:e=>setPolicyDraft({...policyDraft,manualResetsInterval:e.target.checked})}),'手动写信后重新计算自动聊天间隔'),
      h('label',null,'自动聊天对象',h('select',{value:policyDraft.autoRecipient??data.policy.autoRecipient,onChange:e=>setPolicyDraft({...policyDraft,autoRecipient:e.target.value})},
        h('option',{value:''},'跟随当前宠物'),...data.roster.map(pet=>h('option',{key:pet.id,value:pet.id,disabled:pet.archived},pet.name+(pet.archived?'（已移出）':''))))),
      h('label',null,'自动聊天话题（选填）',h('textarea',{rows:2,maxLength:200,value:policyDraft.autoTopic??data.policy.autoTopic,onChange:e=>setPolicyDraft({...policyDraft,autoTopic:e.target.value})})),
      h('div',{className:'fc-grid'},
        h('label',null,'每封回信最多几句',h('select',{value:policyDraft.replySentences??data.policy.replySentences,onChange:e=>setPolicyDraft({...policyDraft,replySentences:Number(e.target.value)})},...[1,2,3,4,5,6].map(n=>h('option',{key:n,value:n},n+' 句')))),
        h('label',null,'最多参考几封旧信',h('select',{value:policyDraft.replyContext??data.policy.replyContext,onChange:e=>setPolicyDraft({...policyDraft,replyContext:Number(e.target.value)})},...[0,1,2,3,4,5].map(n=>h('option',{key:n,value:n},n===0?'只看当前来信':n+' 封'))))),
      !data.automatic.ready&&data.automatic.nextAt&&h('p',null,'最早可自动写信 '+new Date(data.automatic.nextAt).toLocaleString()),
      h('div',{className:'fc-guide'},h('h4',null,'聊天模型 · 跟随肥鱼'),h('p',null,data.chatModel?data.chatModel.provider+' / '+data.chatModel.model:'还未取得私聊模型'),h('small',null,'每次寄信都读取主人私聊的聊天模型。肥鱼选择「跟随 DSH 默认」时，宠物也会跟随。')),
      h('label',null,'权限档位',h('select',{value:policyDraft.mode??data.policy.mode,onChange:e=>setPolicyDraft({...policyDraft,mode:e.target.value})},
        h('option',{value:'letter'},'省流模式 · 只读当前来信'),h('option',{value:'restricted'},'受限模式 · 子代理仅读最近通信'))),
      h('small',null,(policyDraft.mode??data.policy.mode)==='restricted'?'启动独立子代理，工具白名单仅包含最近通信查询，不开放命令或通用文件操作。':'只请求一次文字回复，不启动子代理。'),
      (policyDraft.mode??data.policy.mode)==='restricted'&&h('div',{className:'fc-grid'},...[
        ['timeout','等待回信（秒）',15,300]
      ].map(([key,label,min,max])=>h('label',{key},label,h('input',{type:'number',min,max,step:1,value:policyDraft[key]??data.policy[key],onChange:e=>setPolicyDraft({...policyDraft,[key]:e.target.value})})))),
      button('保存主人设置',async()=>{await request('/owner-policy',{...data.policy,...policyDraft,...Object.fromEntries(['timeout','autoInterval','autoStartDelay','autoLimit'].map(key=>[key,policyDraft[key]===''?null:Number(policyDraft[key]??data.policy[key])]))});setPolicyDraft({});await refresh();tell('主人设置已保存')},!Object.keys(policyDraft).length)),
    section!==5&&h('fieldset',{key:section,disabled:section<3&&(!data.studio.enabled||busy),style:{border:0,padding:0,margin:0,minWidth:0,display:'grid',gap:15}},panel),h('div',{className:'fc-row'},button('刷新',refresh),note)))
}
