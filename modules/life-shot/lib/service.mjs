// 一次生活画面的完整流程：读数据 → 组提示词 → 调生图模块 → 存图 → 发图。
import { collectLifeSnapshot } from './data.mjs'
import { buildPrompt, summarize } from './prompt.mjs'
import { readSettings } from './settings.mjs'
import { saveShot } from './store.mjs'

function errorText(error) {
  return error && error.message ? String(error.message) : String(error || '未知错误')
}

export function createLifeShot(api) {
  async function takePicture({ chatId, focus = '', source = 'tool' } = {}) {
    const settings = readSettings(api)
    if (!settings.enabled) {
      return { ok: false, message: '生活画面功能现在关着（面板「生图」页里打开「启用生活画面」）。' }
    }
    if (!chatId || String(chatId).startsWith('system:')) {
      return { ok: false, message: '这个聊天发不了图。' }
    }

    const imagegen = (() => {
      try { return api.use('imagegen') || null } catch { return null }
    })()
    if (!imagegen || typeof imagegen.generate !== 'function') {
      return { ok: false, message: '生图模块没在跑，画不了；先确认内置「生图」模块还在，并且已经启用。' }
    }
    let ready = true
    try {
      if (typeof imagegen.enabled === 'function') ready = imagegen.enabled() !== false
    } catch { ready = false }
    if (!ready) return { ok: false, message: '生图还没配置好：去面板「生图」页把服务和模型配好再试。' }

    const life = await collectLifeSnapshot(api, { focus })
    if (!life.hasData) {
      return { ok: false, message: '现在没读到虚拟生活数据：先打开「小屋世界」「小游戏合集」或「生理模块」里的至少一个。' }
    }

    const prompt = buildPrompt(life, settings)
    let image
    try {
      image = await imagegen.generate(prompt)
    } catch (error) {
      return { ok: false, message: `生图失败了：${errorText(error)}` }
    }
    if (!image || !(Buffer.isBuffer(image) || image instanceof Uint8Array) || !image.length) {
      return { ok: false, message: '生图接口没有返回图片。' }
    }

    let file
    try {
      file = saveShot(api, image, settings.keepShots)
    } catch (error) {
      return { ok: false, message: `图生成了，但存不下来：${errorText(error)}` }
    }
    try {
      if (typeof api.sendImage !== 'function') throw new Error('当前宿主没有 api.sendImage')
      await api.sendImage(chatId, file)
    } catch (error) {
      return { ok: false, message: `图生成了，但没发出去：${errorText(error)}` }
    }

    const summary = summarize(life)
    try { api.log.info(`[life-shot] 画了一张生活画面（${source}）→ ${chatId}`) } catch { /* 日志失败不影响发图 */ }
    return { ok: true, message: `画好了，发出来了${summary ? `：${summary}` : '。'}`, path: file }
  }

  return {
    takePicture,
    fromTool: (chat, focus) => takePicture({ chatId: chat && chat.chatId, focus, source: 'tool' }),
    fromCommand: async (arg, msg) => {
      const result = await takePicture({ chatId: msg && msg.chatId, focus: arg, source: 'command' })
      return result.message
    },
  }
}
