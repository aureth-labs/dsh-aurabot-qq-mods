const {app,BrowserWindow,session}=require('electron')
const fs=require('node:fs')
const {join}=require('node:path')
const {LP_DIR:dir,LP_SITE:site,LP_ACTION:action,LP_BAR:bar}=process.env
const urls={tieba:'https://tieba.baidu.com/f?kw='+encodeURIComponent(bar),zhihu:'https://www.zhihu.com/',xhs:'https://www.xiaohongshu.com/explore'}
const domains={tieba:'baidu.com',zhihu:'zhihu.com',xhs:'xiaohongshu.com'}
app.setPath('userData',dir)
let win,ses,done=false
async function finish(status,rows=[]){
  if(done)return
  done=true
  try{
    await ses?.cookies.flushStore()
    ses?.flushStorageData()
    fs.writeFileSync(join(dir,'result.json'),JSON.stringify({status,rows}))
  }finally{app.exit(0)}
}
function allowed(s){
  try{
    const u=new URL(s),d=domains[site]
    return u.protocol==='https:' && !u.port && (u.hostname===d||u.hostname.endsWith('.'+d))
  }catch{return false}
}
function openNote(url){
  const links=[...document.querySelectorAll('.note-item a[href]')]
  const a=links.find(a=>a.href===url&&a.getClientRects().length)
  if(!a)return false
  a.click()
  return true
}
async function inspect(site){
  const visible=e=>e && e.getClientRects().length>0
  const has=q=>[...document.querySelectorAll(q)].some(visible)
  if(/安全验证|访问验证|验证码|异常访问|安全中心/.test(document.title)||has('#captcha,.captcha-container,.verify-dialog'))return {status:'verify'}
  let confirmed=false
  if(site==='tieba'){
    try{
      const r=await fetch('/mo/q/newmoindex?need_user=1',{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(3000)})
      const j=await r.json()
      confirmed=Number(j.no)===0&&j.data?.is_login===true
    }catch{}
  }
  const auth={tieba:'.u_username,.u_userinfo .u_username_title,.user_name_link',zhihu:'.AppHeader-profileEntry .Avatar,.AppHeader-userInfo .Avatar,.AppHeader-profileAvatar',xhs:'.user.side-bar-component a[href*="/user/profile/"],.side-bar a[href*="/user/profile/"],.side-bar .user-avatar,.side-bar .user .avatar'}[site]
  const guest=/\/signin|\/login/.test(location.pathname)||[...document.querySelectorAll('button,a,.login-btn,.login-container')].some(e=>visible(e)&&/^(登录|立即登录|登录\/注册|登录或注册|扫码登录)$/.test(e.innerText?.trim()))
  const rows=[]
  const q={tieba:'a[href*="/p/"]',zhihu:'a[href*="/question/"],a[href*="zhuanlan.zhihu.com/p/"]',xhs:'section.note-item,.feeds-container .note-item'}[site]
  for(const el of document.querySelectorAll(q)){
    const a=site==='xhs'?[...el.querySelectorAll('a[href]')].filter(a=>/^\/(explore|discovery\/item)\/[a-f0-9]+\/?$/i.test(a.pathname)).sort((a,b)=>Number(b.search.includes('xsec_token='))-Number(a.search.includes('xsec_token=')))[0]:el
    const title=(site==='xhs'?el.querySelector('.title')?.innerText:a?.innerText||a?.title)?.replace(/\s+/g,' ').trim()
    if(a&&title&&visible(el)){
      if(site==='tieba'){
        const thread=el.closest?.('.j_thread_list,li[data-field],.thread-item,.threadlist_item,li.j_thread_list,.thread-card-wrapper')
        const headline=thread?.querySelector('a.j_th_tit,.threadlist_title a[href*="/p/"]')
        if(headline&&headline!==el)continue
        const flag=thread?.getAttribute('data-field')||''
        if(/"(?:is_top|isTop|is_good_top|is_stick)"\s*:\s*"?(?:1|true)/i.test(flag)||
          thread?.querySelector('.threadlist_rep_num_top,.icon-top,.threadlist_icon_top,.icon_top,[title*="置顶"],[class*="pinned"]')||
          /(?:^|\s)(?:吧务)?置顶(?:\s|$)/.test(thread?.innerText||'')||/^[【\[]?置顶/.test(title))continue
      }
      const card=site==='xhs'?el:el.closest?.(site==='tieba'?'.j_thread_list,.threadlist_lz,.threadlist_li_right':'.TopstoryItem,.List-item,.ContentItem')
      const original=site==='tieba'?a.title||a.innerText:site==='xhs'?el.querySelector('.title')?.innerText:a.innerText||a.title
      rows.push({title,...(site==='xhs'?{navigate:a.href}:{}),original:original?.trim()||title,card:card?.innerText?.trim()||'',url:a.href.split(/[?#]/)[0]})
    }
    if(rows.length>=50)break
  }
  return {status:confirmed?'online':guest?'login':has(auth)?'online':'unknown',rows}
}
async function detail(site,id){
  const visible=el=>el&&el.getClientRects().length
  if(/验证|异常访问/.test(document.title)||visible(document.querySelector('#captcha,.captcha-container,.verify-dialog')))return {status:'verify'}
  if(/\/(login|signin)/.test(location.pathname))return {status:'login'}
  let el
  if(site==='tieba'){
    el=document.querySelector('#j_p_postlist .l_post .d_post_content,.l_post .d_post_content,.d_post_content')
  }else if(site==='zhihu'){
    const answerId=location.pathname.match(/\/answer\/(\d+)/)?.[1]
    const root=(answerId&&document.querySelector('.AnswerItem[data-zop*="'+answerId+'"]'))||document.querySelector('.AnswerItem,.Post-RichTextContainer,.Post-Main')||document.querySelector('.QuestionRichText')
    const expand=root?.querySelector('.ContentItem-expandButton,.RichContent-inner .RichContent-expandButton')
    if(visible(expand)&&/展开|阅读全文/.test(expand.innerText)){expand.click();return null}
    el=root?.querySelector('.RichContent-inner .RichText,.RichText,.Post-RichText')||root?.querySelector('.RichContent-inner')||(root?.matches('.QuestionRichText')?root:null)
  }else{
    const has=q=>[...document.querySelectorAll(q)].some(visible)
    if(has('.login-container,.login-modal,.login-mask'))return {status:'login'}
    if(/笔记不存在|笔记暂无法浏览|当前笔记无法浏览|笔记已删除|笔记暂时无法浏览/.test(document.body.innerText.slice(0,300)))return {status:'unavailable'}
    if(!location.pathname.split('/').includes(id))return null
    el=[...document.querySelectorAll('#detail-desc,.note-content .desc,.note-detail .desc,.note-container .desc,.note-text .desc,[data-testid="note-desc"]')].find(e=>visible(e)&&e.innerText.trim()&&!e.closest('.note-item,.comments-container'))
    if(!el){
      const note=window.__INITIAL_STATE__?.note?.noteDetailMap?.[id]?.note
      if(note?.noteId===id&&typeof note.desc==='string'&&note.desc.trim())return {status:'online',body:note.desc.trim()}
      if(has('#detail-title,.note-content .title'))return {status:'noText'}
    }
  }
  const body=visible(el)&&el.innerText.trim()
  return body?{status:'online',body}:null
}
async function openPost(wc,rows){
  // Navigation parameters (including Xiaohongshu's temporary token) stay in this process.
  const index=await new Promise(resolve=>{
    process.once('message',resolve)
    process.send(rows.map(r=>({url:r.url,title:r.title.slice(0,100)})))
  })
  if(!Number.isInteger(index)||!rows[index])return finish('noPost')
  const {navigate,...post}=rows[index]
  const url=navigate||post.url
  if(!allowed(url)||url.split(/[?#]/)[0]!==post.url)return finish('noPost')
  const id=post.url.split('/').filter(Boolean).at(-1)
  const clicked=site==='xhs'&&await wc.executeJavaScript('('+openNote.toString()+')('+JSON.stringify(url)+')',true).catch(()=>false)
  const navigateToPost=async()=>{try{await wc.loadURL(url)}catch(e){if(e.code!=='ERR_ABORTED')throw e}}
  if(!clicked)try{await navigateToPost()}catch{return finish('noBody')}
  let missing='noBody'
  for(let i=0;i<(site==='xhs'?16:10)&&!done;i++){
    await new Promise(r=>setTimeout(r,900))
    if(done||wc.isLoadingMainFrame())continue
    if(clicked&&i===4&&new URL(wc.getURL()).pathname==='/explore'){
      try{await navigateToPost()}catch{return finish('noBody')}
      continue
    }
    const data=await wc.executeJavaScript('('+detail.toString()+')('+JSON.stringify(site)+','+JSON.stringify(id)+')').catch(()=>null)
    if(data?.status==='noText'){missing='noText';continue}
    if(!data)continue
    if(data.status!=='online')return finish(data.status)
    const current=new URL(wc.getURL())
    if(!allowed(current.href)||!current.pathname.split('/').includes(id))return finish('noBody')
    return finish('online',[{...post,body:data.body}])
  }
  return finish(missing)
}
async function run(){
  ses=session.defaultSession
  if(action==='clear'){await ses.clearStorageData();await ses.clearCache();return finish('cleared')}
  ses.setPermissionRequestHandler((w,p,cb)=>cb(false))
  ses.setPermissionCheckHandler(()=>false)
  ses.on('will-download',e=>e.preventDefault())
  const login=action==='login'
  win=new BrowserWindow({show:login,width:1220,height:850,webPreferences:{sandbox:true,nodeIntegration:false,contextIsolation:true,backgroundThrottling:false}})
  if(login){
    win.setTitle('此间 · 请在网站内登录')
    win.center()
    win.show()
    win.moveTop()
    win.focus()
  }
  const wc=win.webContents
  wc.setWindowOpenHandler(({url})=>{
    if(login&&allowed(url))wc.loadURL(url).catch(()=>{})
    return {action:'deny'}
  })
  for(const event of ['will-navigate','will-redirect'])wc.on(event,(e,url)=>{if(!allowed(url))e.preventDefault()})
  win.on('closed',()=>finish('closed'))
  try{await wc.loadURL(urls[site])}
  catch(e){
    if(done)return
    if(e.code!=='ERR_ABORTED'){
      if(login)await require('electron').dialog.showMessageBox(win,{type:'warning',message:'网站打开失败，请检查网络后重试',detail:e.code||'加载异常'})
      return finish('error')
    }
  }
  let last='unknown'
  for(let i=0;i<(login?280:8)&&!done;i++){
    await new Promise(r=>setTimeout(r,login?2000:1200))
    if(done||wc.isLoadingMainFrame())continue
    if(new URL(wc.getURL()).origin!==new URL(urls[site]).origin){last='login';continue}
    const data=await wc.executeJavaScript('('+inspect.toString()+')('+JSON.stringify(site)+')').catch(()=>null)
    if(!data)continue
    last=data.status
    if(last==='online'&&login&&i>=2)return finish('online')
    if(last==='online'&&!login&&data.rows.length&&(i>=2||data.rows.length>=8))return openPost(wc,data.rows)
    if(!login&&i>=3&&['login','verify'].includes(last))break
  }
  return finish(last==='online'?'empty':last)
}
app.on('window-all-closed',()=>{})
app.whenReady().then(run).catch(()=>finish('error'))
