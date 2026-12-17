/** @type {import('../aurabot').AurabotModule} */

const DEFAULTS = {
  apiBase: 'http://127.0.0.1:8901',
  token: 'qzone-a7f3c9',
  allowGroup: false,
  defaultNum: 5,
}

const HELP = [
  '空间 发 <内容>   —— 发一条说说',
  '空间 看 <QQ号>   —— 看好友的说说',
  '空间 动态        —— 看好友动态',
  '空间 赞 <QQ号> <说说id>',
  '空间 删 <说说id>',
].join('\n')

async function call(api, method, path, body, query) {
  const cfg = { ...DEFAULTS, ...api.settings() }
  const base = String(cfg.apiBase || '').replace(/\/+$/, '')
  if (!base) throw new Error('请先在设置里填写 qzone-api 地址')
  let url = base + path
  if (query) {
    const qs = new URLSearchParams(query).toString()
    if (qs) url += (url.includes('?') ? '&' : '?') + qs
  }
  const init = {
    method,
    headers: { 'X-Token': String(cfg.token || '') },
    signal: AbortSignal.timeout(40000),
  }
  if (method !== 'GET' && body !== undefined) {
    init.headers['content-type'] = 'application/json'
    init.body = JSON.stringify(body)
  }
  const res = await fetch(url, init)
  const text = await res.text()
  let data
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`接口返回非 JSON：${text.slice(0, 120)}`)
  }
  if (!res.ok || data.ok === false) {
    throw new Error(data.error || data.message || `HTTP ${res.status}`)
  }
  return data.data !== undefined ? data.data : data
}

export default {
  id: 'qzone',
  name: 'QQ 空间',
  version: '1.0.0',
  api: 1,
  description: '发说说、删说说、看好友说说、看动态、给说说点赞',
  defaults: DEFAULTS,
  settings: [
    { key: 'apiBase', label: 'qzone-api 地址', type: 'text' },
    { key: 'token', label: '访问令牌', type: 'text' },
    { key: 'allowGroup', label: '允许在群里使用', type: 'boolean' },
    { key: 'defaultNum', label: '默认读取条数', type: 'number' },
  ],

  setup(api) {
    api.log.info('QQ 空间模块已加载')

    api.command({
      name: '空间',
      aliases: ['qzone'],
      desc: '发/看/赞说说：' + HELP.replace(/\n/g, '；'),
      async run(arg, msg) {
        const cfg = { ...DEFAULTS, ...api.settings() }
        if (msg.kind === 'group' && !cfg.allowGroup) {
          return '群聊里不允许操作空间（可在模块设置里打开）'
        }
        const text = String(arg || '').trim()
        if (!text) return HELP

        const [op, ...rest] = text.split(/\s+/)

        try {
          if (op === '发' || op === '发布') {
            const content = rest.join(' ').trim()
            if (!content) return '用法：空间 发 <内容>'
            const r = await call(api, 'POST', '/qzone/publish', { content, visible: 1 })
            return `已发布 ✅\ntid：${r.tid || '(无)'}`
          }

          if (op === '删') {
            const tid = rest[0]
            if (!tid) return '用法：空间 删 <说说id>'
            await call(api, 'POST', '/qzone/delete', { tid })
            return '已删除 ✅'
          }

          if (op === '看') {
            const qq = String(rest[0] || '').replace(/[^\d]/g, '')
            if (!qq) return '用法：空间 看 <QQ号>'
            const num = Number(rest[1] || cfg.defaultNum) || 5
            const list = await call(api, 'GET', '/qzone/moods', null, { qq, num })
            if (!list || !list.length) return `${qq} 空间没有公开的说说`
            const lines = list.slice(0, num).map((m, i) => {
              const c = String(m.content || '').replace(/\s+/g, ' ').slice(0, 40)
              return `${i + 1}. [${m.createTime || ''}] ${c}\n   tid=${m.tid}`
            })
            return `${qq} 的说说（${list.length} 条）：\n${lines.join('\n')}`
          }

          if (op === '动态') {
            const count = Number(rest[0] || cfg.defaultNum) || 5
            const list = await call(api, 'GET', '/qzone/feeds', null, { count })
            if (!list || !list.length) return '最近没有好友动态'
            const lines = list.slice(0, count).map((f, i) => {
              const who = f.nickname || f.uin || '?'
              const c = String(f.content || '').replace(/\s+/g, ' ').slice(0, 40)
              return `${i + 1}. ${who}：${c}`
            })
            return `好友动态：\n${lines.join('\n')}`
          }

          if (op === '赞') {
            const qq = String(rest[0] || '').replace(/[^\d]/g, '')
            const tid = rest[1]
            if (!qq || !tid) return '用法：空间 赞 <QQ号> <说说id>（先说「空间 看 QQ号」拿 tid）'
            await call(api, 'POST', '/qzone/like', { target_qq: qq, tid })
            return '已点赞 ✅'
          }

          return HELP
        } catch (e) {
          api.log.warn('空间命令失败: ' + (e && e.message))
          return '操作失败：' + (e && e.message ? e.message : String(e))
        }
      },
    })
  },
}
