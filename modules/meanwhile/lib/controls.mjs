import {DEFAULT_TEMPLATES,STAGES,CONFLICTS,MBTI_TYPES,INTENT_LABEL,FLIRT_LABEL,normalizeEmotion,ROMANTIC_FROM} from './bond/domain.mjs'
export const bondDefaults={advisorEnabled:true,checkIntervalHours:12,checkDailyLimit:2,checkIdleMinutes:30,upgradeDifficulty:60,downgradeDifficulty:60,herGender:'female',userGender:'',herMbti:'',userMbti:'',identityEnabled:false,onDemandLight:true,onDemandDeep:true,onDemandWarmAt:70,onDemandNeutralAt:50,cleanReplies:true,promptTemplates:{}}
const labels={relationLine:'基本关系',stageWrap:'阶段说明',toneWrap:'语气说明',mbtiWrap:'性格说明',mbtiHer:'她的性格',mbtiUser:'主人的性格',deepHintNoAdvice:'深入回应',deepHintLowMood:'低落时深入回应'}
for(const s of STAGES){labels['stageBrief_'+s.id]='阶段 · '+s.name;labels['stageTone_'+s.id]='语气 · '+s.name}
for(const [id,c] of Object.entries(CONFLICTS))labels['conflictTone_'+id]='冲突 · '+c.label
for(const [id,name] of Object.entries({warm:'愉快',neutral:'平稳',low:'低落'})){
  labels['moodNormal_'+id]='平时 · '+name
  labels['moodConflict_'+id]='冲突中 · '+name
}
export function registerControls(api,fields,defaults,cfg,life,save,busy,invalidate,inspect){
  const options=obj=>Object.entries(obj).map(([value,label])=>({value,label}))
  const mbti=options(Object.fromEntries(['',...MBTI_TYPES].map(k=>[k,k||'不指定'])))
  const gender=options({'':'不指定',female:'女性',male:'男性'})
  const list=fields.filter(f=>f.key!=='enabled')
  function add(group,key,label,min,max){
    list.push({group,key,label,...(Array.isArray(min)?{type:'select',options:min}:min===undefined?{type:'switch'}:{type:'number',min,max})})
  }
  add('关系','bondEnabled','关系提示与生活联动')
  add('关系','advisorEnabled','暧昧与初热恋阶段启用恋爱军师')
  add('关系','autoCheckEnabled','自动评估（需开启总开关及关系联动）')
  for(const [key,label,min,max] of [['checkIntervalHours','评估间隔（小时）',1,48],['checkDailyLimit','每日自动评估上限，0 停用',0,24],['checkIdleMinutes','私聊空闲时间（分钟）',0,720],['upgradeDifficulty','升级难度',0,100],['downgradeDifficulty','降级难度',0,100]])add('关系',key,label,min,max)
  add('表达','identityEnabled','注入双方性别关系')
  for(const [k,l] of [['her','她'],['user','主人']]){
    add('表达',k+'Gender',l+'的性别',gender)
    add('表达',k+'Mbti',l+'的 MBTI',mbti)
  }
  add('表达','onDemandLight','按需语气提示')
  add('表达','onDemandDeep','深入回应提示')
  add('表达','cleanReplies','清理主人私聊回复中的残留标记')
  add('表达','onDemandNeutralAt','平稳心情下限',0,100)
  add('表达','onDemandWarmAt','愉快心情下限',0,100)
  add('生活','spaceReviewChance','回看自己的空间进入自主候选（%）',0,100)
  add('日记','rereadChance','旧日记进入自主候选（%）',0,100)
  add('日记','rereadShare','回看后分享心情（%）',0,100)
  add('日记','diaryAuto','夜间就寝前自动写日记')
  for(const f of list)f.group??=f.key==='bar'?'阅读':/^(fan|cast|ownerCast|selfCast|aliases|prefer|shareFan|excludeCast|novel)/.test(f.key)?'创作':/^(idea|readChance|diaryChance)/.test(f.key)?'灵感':'生活'
  const values=()=>Object.fromEntries(list.map(({key})=>[key,cfg()[key]]))
  const conflicts={none:'无',...Object.fromEntries(Object.entries(CONFLICTS).map(([k,v])=>[k,v.label]))}
  api.route('/controls',()=>({ok:true,list,values:values(),defaults,templates:DEFAULT_TEMPLATES,labels,custom:cfg().promptTemplates,conflicts,intent:INTENT_LABEL,flirt:FLIRT_LABEL}))
  const bad=message=>({ok:false,message})
  api.route('/configure',async req=>{
    const {patch,template,text}=await api.core.http.body(req)
    if(template){
      if(!Object.hasOwn(DEFAULT_TEMPLATES,template)||typeof text!=='string'||text.length>4000||/\b(?:relationship_hint|life_recall|love_advice|diary_read|joy_list|joy_do)\b/.test(text))return bad('模板无效、过长或包含工具名')
      const custom={...cfg().promptTemplates}
      if(text===DEFAULT_TEMPLATES[template])delete custom[template]
      else custom[template]=text
      api.saveSettings({promptTemplates:custom})
    }else{
      if(!patch||typeof patch!=='object')return bad('没有设置')
      for(const [k,v] of Object.entries(patch)){
        const f=list.find(x=>x.key===k)
        if(!f)return bad('未知设置')
        const valid=f.type==='switch'?typeof v==='boolean':f.type==='number'?Number.isInteger(v)&&v>=f.min&&v<=f.max:f.type==='select'?f.options.some(o=>o.value===v):typeof v==='string'&&v.length<=1000
        if(!valid)return bad('请检查 '+f.label)
      }
      const next={...cfg(),...patch}
      if(next.castMin>next.castMax||next.onDemandWarmAt<next.onDemandNeutralAt)return bad('下限不能大于上限')
      api.saveSettings(patch)
    }
    invalidate()
    return {ok:true,message:'设置已保存'}
  })
  api.route('/inspect',()=>({ok:true,...inspect(),emotion:life.bond.emotion,stage:life.bond.stage,stageSince:life.bond.stageSince,auto:life.bond.auto,ideas:life.ideas||[],entries:life.entries,plans:[life.novel?.plan,life.novelLong?.plan]}))
  api.route('/edit',async req=>{
    const {kind,original,value}=await api.core.http.body(req)
    if(busy())return bad('请等待当前任务完成')
    const array=kind==='diary'?life.entries:kind==='idea'?life.ideas:null
    const index=array?.findIndex(x=>x.at===original?.at&&x.day===original?.day&&x.text===original?.text)
    const old=kind==='emotion'?life.bond.emotion:array?.[index]
    if(!old||JSON.stringify(old)!==JSON.stringify(original))return bad('数据已变化，请刷新后再编辑')
    if(typeof value?.text!=='string'||(kind!=='emotion'&&!value.text.trim()))return bad('正文不能为空')
    let next
    if(kind==='emotion'){
      if(!Object.hasOwn(conflicts,value.conflict)||!Object.hasOwn(INTENT_LABEL,value.upgradeIntent)||!Object.hasOwn(FLIRT_LABEL,value.flirt))return bad('无效状态')
      if(STAGES.findIndex(s=>s.id===life.bond.stage)<ROMANTIC_FROM&&value.conflict!=='none')return bad('有点暧昧及以上阶段才记录冲突')
      next=normalizeEmotion({...value,summary:value.text,updatedAt:Date.now()},life.bond.stage)
    }else if(kind==='diary'){
      if(value.next&&!life.pool.some(x=>x.id===value.next))return bad('无效活动')
      next={...old,text:value.text.trim().slice(0,3000),summary:String(value.summary||'').slice(0,70),wish:String(value.wish||'').slice(0,70),next:value.next||'',done:!!value.done}
    }else next={...old,text:value.text.trim().slice(0,70)}
    const apply=v=>{if(array)array[index]=v;else life.bond.emotion=v}
    apply(next)
    try{save()}catch(e){apply(old);throw e}
    invalidate()
    return {ok:true,message:'进度已更新'}
  })
}
