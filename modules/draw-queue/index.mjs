/** @type {import('../aurabot').AurabotModule} */
// 画图任务队列：把多张要画的图排进本地队列，后台逐张画完，画好一张主动发回主人私聊。
// 入口只做定义和接线；存取、执行、格式化分别在 lib/ 里。
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { createStore } from './lib/store.mjs'
import { createWorker } from './lib/worker.mjs'
import { shortPrompt, statusText } from './lib/format.mjs'

const DEFAULTS = {
  enabled: true,
  deliver: true,
  retryLimit: 2,
  retryDelaySec: 120,
  maxTasks: 20,
  keepDays: 7,
  notifyFailure: true,
}

const REF_RE = /^(last|quote|msg:-?[1-9]\d*:[1-9]\d*)$/i

function textArg(value, max = 1000) {
  return String(value || '').trim().slice(0, max)
}

export default {
  id: 'draw-queue',
  name: '画图任务队列',
  version: '1.0.0',
  api: 1,
  description: '把多张要画的图排成队列，逐张生成，画好一张主动发回主人私聊。',
  defaults: DEFAULTS,
  settings: [
    { key: 'enabled', label: '启用队列', type: 'switch', hint: '关掉后已有任务保留，但不会继续画' },
    { key: 'deliver', label: '画好主动发回', type: 'switch', hint: '关掉只存本地，不发 QQ' },
    { key: 'retryLimit', label: '每张最多尝试次数', type: 'number', min: 1, max: 6, step: 1 },
    { key: 'retryDelaySec', label: '失败后等多久重试（秒）', type: 'number', min: 10, max: 3600, step: 10 },
    { key: 'maxTasks', label: '队列最多未完成任务', type: 'number', min: 1, max: 50, step: 1 },
    { key: 'keepDays', label: '完成后保留几天', type: 'number', min: 1, max: 90, step: 1 },
    { key: 'notifyFailure', label: '最终失败时通知主人', type: 'switch' },
  ],
  setup(api) {
    const dataDir = api.dataDir()
    const store = createStore({ dataDir, log: api.log })
    const settings = () => ({ ...DEFAULTS, ...(api.settings() || {}) })
    const num = (value, fallback) => {
      const n = Number(value)
      return Number.isFinite(n) ? n : fallback
    }

    async function resolveRef(chat, selector) {
      const ref = textArg(selector, 80)
      if (!ref) return null
      if (!REF_RE.test(ref)) throw new Error(`参考图只接受 last、quote 或 msg:消息号:图片序号，不接受路径或网址：${ref}`)
      const buf = await api.core.hub.referenceImage(chat, ref)
      if (!Buffer.isBuffer(buf) || !buf.length) throw new Error('这张参考图不是可用的图片')
      return buf
    }

    async function sendTask(task) {
      const conf = settings()
      if (conf.deliver === false) return true
      if (!task.imagesSentAt) {
        const segs = (task.outputs || []).map((rel) => ({
          type: 'image',
          data: { file: 'base64://' + readFileSync(store.outputPath(rel)).toString('base64') },
        }))
        if (!segs.length) throw new Error('任务没有可发回的图片')
        const result = await api.sendSegments(task.chatId, segs, `[画图队列] ${task.id}`)
        if (result === null || result === false) throw new Error('图片发送没有得到确认')
        store.update(task.id, { imagesSentAt: Date.now() })
      }
      if (!task.captionSentAt) {
        await api.sendText(task.chatId, `画好了：${shortPrompt(task.prompt)}（${task.id}）`, { proactive: true, proactiveCause: 'draw-queue' })
        store.update(task.id, { captionSentAt: Date.now() })
      }
      return true
    }

    const worker = createWorker({
      store,
      log: api.log,
      getSettings: settings,
      getGenerator: () => api.use('imagegen'),
      sendTask,
      onFinalFailure: async (task) => {
        if (settings().notifyFailure === false) return
        await api.sendText(task.chatId, `这张没画出来：${shortPrompt(task.prompt)}（${task.id}）${task.error ? `\n${task.error}` : ''}`, { proactive: true, proactiveCause: 'draw-queue' })
      },
    })

    api.every(15_000, () => worker.tick(), '画图队列')
    worker.kick()
    api.onDispose?.(() => worker.dispose())

    api.rule((kind) => (kind === 'private'
      ? '主人一次要画多张、或让你画完主动发回时，用 draw_queue_add 把画面排进画图队列；参考图按 prompts 顺序放进 images，填 last、quote 或 msg:消息号:图片序号。排好后只回一句已经排上，不要一张一张手动画。'
      : ''))

    api.context(({ chat }) => {
      if (chat?.kind !== 'private') return ''
      const s = store.snapshot()
      if (!s.open && !s.undelivered) return ''
      const bits = [`待画 ${s.counts.pending || 0}`, `正在画 ${s.counts.running || 0}`]
      if (s.undelivered) bits.push(`待发回 ${s.undelivered}`)
      if (s.paused) bits.push('已暂停')
      return `【画图队列】${bits.join('，')}。用 /画队列 看清单，说“画到哪了”时照实回答。`
    })

    api.command({
      name: '画队列',
      aliases: ['drawqueue'],
      desc: '画图任务队列：查看 / 暂停 / 继续 / 清空 / 删除 / 加',
      run: async (arg, msg) => {
        if (msg && (msg.kind !== 'private' || !api.isOwner(msg.userId))) return '画图队列只在主人私聊里用。'
        const text = textArg(arg)
        if (!text || /^(状态|列表|查看|status)$/i.test(text)) return statusText(store.snapshot())
        const [sub, ...rest] = text.split(/\s+/u)
        const tail = rest.join(' ').trim()
        if (sub === '帮助' || sub === 'help') {
          return [
            '画队列：',
            '/画队列                 看状态',
            '/画队列 暂停 / 继续      暂停或恢复后台画图',
            '/画队列 清空             取消所有未完成任务',
            '/画队列 删除 t-001       取消指定任务',
            '/画队列 加 一句话画面     加一张只按文字画的图',
          ].join('\n')
        }
        if (sub === '暂停' || sub === 'pause') { store.pause(true); return '画图队列已暂停，当前这张画完就停。' }
        if (sub === '继续' || sub === 'resume') { store.pause(false); worker.kick(); return '画图队列继续。' }
        if (sub === '清空' || sub === 'clear') return `取消了 ${store.cancelAll()} 个未完成任务。`
        if (sub === '删除' || sub === '取消' || sub === 'cancel') {
          if (!tail) return '要删哪张：/画队列 删除 t-001'
          const task = store.cancel(tail)
          return task ? `取消了 ${task.id}。` : `没找到 ${tail}。`
        }
        if (sub === '加' || sub === 'add') {
          if (!tail) return '要画什么：/画队列 加 一只在窗边打哈欠的猫'
          try {
            const task = store.add({ chatId: msg?.chatId, prompt: tail, retryLimit: num(settings().retryLimit, 2), maxTasks: num(settings().maxTasks, 20), source: 'command' })
            worker.kick()
            return `排上了：${task.id}（${shortPrompt(task.prompt)}），画好主动发你。`
          } catch (error) { return `没排上：${error.message}` }
        }
        return '不认识的子命令。发 /画队列 帮助 看用法。'
      },
    })

    api.tool(({ chat, level }) => {
      if (level !== 'full' || chat?.kind !== 'private') return []
      return [
        api.defineTool({
          name: 'draw_queue_add',
          description: '把多张要画的图排进后台画图队列，逐张画完主动发回当前主人私聊。主人一次给多张参考图、要求全部画完或画完发回时用。prompts 按顺序，images 与之一一对应；参考图填 last、quote 或 msg:消息号:图片序号，不要填路径或网址。',
          properties: {
            prompts: { type: 'array', items: { type: 'string' }, description: '要画的画面，一张一个，按顺序' },
            images: { type: 'array', items: { type: 'string' }, description: '可选，与 prompts 一一对应的参考图：last、quote 或 msg:消息号:图片序号' },
          },
          required: ['prompts'],
          execute: async ({ prompts, images }) => {
            const list = (Array.isArray(prompts) ? prompts : []).map((p) => textArg(p)).filter(Boolean)
            if (!list.length) return { ok: false, message: '没有要画的画面。' }
            if (list.length > 20) return { ok: false, message: '一次最多排 20 张。' }
            const refsIn = Array.isArray(images) ? images : []
            if (refsIn.length && refsIn.length !== list.length) return { ok: false, message: 'images 要和 prompts 一一对应：不想给某张参考图就留空字符串。' }
            const conf = settings()
            const slots = num(conf.maxTasks, 20) - store.snapshot().open
            if (list.length > slots) return { ok: false, message: `队列只剩 ${Math.max(0, slots)} 个空位，先等画完或取消一些。` }
            const refs = []
            try {
              for (let i = 0; i < list.length; i++) refs.push(await resolveRef(chat, refsIn[i]))
            } catch (error) { return { ok: false, message: `参考图没取到：${error.message}` } }
            const ids = []
            try {
              for (let i = 0; i < list.length; i++) {
                const task = store.add({
                  chatId: chat.chatId,
                  prompt: list[i],
                  refs: refs[i] ? [refs[i]] : [],
                  retryLimit: num(conf.retryLimit, 2),
                  maxTasks: num(conf.maxTasks, 20),
                  source: 'tool',
                })
                ids.push(task.id)
              }
            } catch (error) {
              for (const id of ids) store.cancel(id)
              return { ok: false, message: `没排上：${error.message}` }
            }
            worker.kick()
            return { ok: true, message: `排进画图队列了：${ids.join('、')}。会按顺序一张一张画，画好一张主动发你一张。` }
          },
        }),
        api.defineTool({
          name: 'draw_queue_status',
          description: '查看画图队列：待画、正在画、画好了、失败和最近任务。主人问“画到哪了”“还有几张”时用。',
          properties: {},
          execute: async () => ({ ok: true, message: statusText(store.snapshot()) }),
        }),
        api.defineTool({
          name: 'draw_queue_cancel',
          description: '取消画图队列里的任务。传 id 取消一张；不传 id 取消所有未完成任务。只在主人私聊里用。',
          properties: { id: { type: 'string', description: '任务 id，例如 t-003；不填取消全部未完成' } },
          execute: async ({ id }) => {
            if (id) {
              const task = store.cancel(String(id))
              return task ? { ok: true, message: `取消了 ${task.id}。` } : { ok: false, message: `没找到 ${id}。` }
            }
            return { ok: true, message: `取消了 ${store.cancelAll()} 个未完成任务。` }
          },
        }),
      ]
    })

    api.route('/queue', async () => ({ ok: true, ...store.snapshot() }), { access: 'panel' })
    api.route('/cancel', async (req) => {
      if (String(req?.method || 'GET').toUpperCase() !== 'POST') return { ok: false, message: '取消任务需要 POST JSON 请求' }
      let body = {}
      try { body = await api.core.http.body(req) } catch {}
      if (body?.id) {
        const task = store.cancel(String(body.id))
        return task ? { ok: true, message: `取消了 ${task.id}`, ...store.snapshot() } : { ok: false, message: '没找到这个任务' }
      }
      return { ok: true, message: `取消了 ${store.cancelAll()} 个未完成任务`, ...store.snapshot() }
    }, { access: 'panel' })
    api.route('/pause', async (req) => {
      if (String(req?.method || 'GET').toUpperCase() !== 'POST') return { ok: false, message: '暂停/继续需要 POST JSON 请求' }
      let body = {}
      try { body = await api.core.http.body(req) } catch {}
      const paused = body?.paused !== false
      store.pause(paused)
      if (!paused) worker.kick()
      return { ok: true, paused, ...store.snapshot() }
    }, { access: 'panel' })

    return {
      queue: () => store.snapshot(),
      add: (input) => store.add(input),
      cancel: (id) => store.cancel(id),
      pause: (value) => store.pause(value),
    }
  },
}


