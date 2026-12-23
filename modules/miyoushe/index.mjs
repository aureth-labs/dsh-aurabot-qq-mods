// 米游社签到：每天定时给保存过的米游社账号签到（原神 / 崩铁 / 绝区零 / 未定事件簿 / 星布谷地），
// 也可以在 QQ 里发「签到」手动补签；群里有人求签到自己还没绑时，发二维码让他用米游社 App 扫码绑定。
//
// 账号 cookie 只保存在本机 modules-data/miyoushe/accounts.json，只发给米游社官方接口，不进日志、不发群。
// 接口和数据结构见 lib/signer.mjs；扫码登录见 lib/qr.mjs；二维码 PNG 见 lib/qrpng.mjs。

import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { loadAccounts, saveAccounts, signAll, signAccount, fetchRoles, parseCookie, summaryText } from './lib/signer.mjs'
import { createQr, waitLogin } from './lib/qr.mjs'
import { classifyMessage, accountLine, dailyReportText } from './lib/rules.mjs'

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

function readJson(file, fallback) {
  try { return JSON.parse(readFileSync(file, 'utf8')) || fallback } catch { return fallback }
}
function writeJson(file, value) {
  mkdirSync(path.dirname(file), { recursive: true })
  writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8')
}

export default {
  id: 'miyoushe',
  name: '米游社签到',
  version: '1.0.0',
  api: 1,
  description: '每天 8 点给米游社账号签到（原神/崩铁/绝区零/未定/星布谷地），也能发「签到」手动补签；群里可扫码绑定自己的号。',
  defaults: { enabled: true, hour: 8, reportToOwner: false, groupBinding: true, bindTimeoutSec: 120 },
  settings: [
    { key: 'enabled', label: '每天自动签到', type: 'switch', hint: '关掉就只剩手动签到' },
    { key: 'hour', label: '几点签', type: 'number', hint: '0~23，默认 8 点；这个时间 Aurabot 没在跑的话，开机后第一次检查会补签' },
    { key: 'reportToOwner', label: '结果私聊发主人（可选）', type: 'switch', hint: '默认关；开启后每天自动签完发一条汇总私聊给主人，不逐条刷屏' },
    { key: 'groupBinding', label: '群里允许扫码绑定', type: 'switch', hint: '开着：白名单群里有人求签到、自己还没绑，就发二维码让他扫（cookie 存在这台电脑上）。关掉：只签已绑过的号' },
    { key: 'bindTimeoutSec', label: '二维码有效期（秒）', type: 'number', hint: '默认 120；超时就作废，让他再发一次签到' },
  ],

  setup(api) {
    const accountsFile = path.join(api.dataDir(), 'accounts.json')
    const stateFile = path.join(api.dataDir(), 'state.json')
    const deviceFile = path.join(api.dataDir(), 'device.json')
    const qrDir = path.join(api.dataDir(), 'qr')
    let running = false
    let bindBusy = false
    let lastText = ''

    const readStore = () => loadAccounts(accountsFile)
    const saveStore = (store) => saveAccounts(accountsFile, store)
    const accountsCount = () => Object.keys(readStore()).length
    const ownerQQ = () => String(api.config().ownerQQ || '').trim()

    async function signNow(reason) {
      if (running) return { ok: false, message: '上一次签到还没跑完' }
      running = true
      try {
        const store = readStore()
        if (!Object.keys(store).length) {
          api.log.warn('米游社：没有账号数据（accounts.json 为空）')
          return { ok: false, message: '还没有任何米游社账号数据。' }
        }
        const results = await signAll(store)
        saveStore(store)
        const text = summaryText(results)
        lastText = text
        const state = readJson(stateFile, {})
        writeJson(stateFile, { ...state, lastAt: new Date().toISOString(), lastReason: reason, lastText: text, lastResults: results })
        const okCount = results.reduce((n, r) => n + r.ok, 0)
        const totalCount = results.reduce((n, r) => n + r.total, 0)
        api.log.info(`米游社签到（${reason}）：${results.length} 个账号，${okCount}/${totalCount} 个游戏签好`)
        return { ok: true, message: text, results }
      } catch (error) {
        api.log.warn('米游社签到失败：', error?.message || error)
        return { ok: false, message: String(error?.message || error) }
      } finally {
        running = false
      }
    }

    /** 给一个 QQ 发二维码、等他扫、存 cookie、当场签到。放在后台跑，不阻塞聊天。 */
    async function startBind({ chatId, qq, nickname }) {
      if (bindBusy) {
        await api.send(chatId, '有人正在扫码，等一小会儿再发「签到」').catch(() => {})
        return
      }
      bindBusy = true
      const timeoutSec = Math.max(30, Math.min(300, Number(api.settings().bindTimeoutSec) || 120))
      try {
        await api.send(chatId, '稍等，我去生成一个米游社登录二维码…')
        const { ticket, file } = await createQr({ dir: qrDir, stateFile: deviceFile, log: api.log })
        await api.sendImage(chatId, file)
        try { unlinkSync(file) } catch { /* 发完就删 */ }
        await api.send(chatId, `用米游社 App 扫上面这个码，并在手机上点「确认登录」（${timeoutSec} 秒内有效）。扫完我自动把你的号存下来并签到。`)
        const r = await waitLogin({ ticket, timeoutMs: timeoutSec * 1000, dir: qrDir, stateFile: deviceFile, log: api.log })
        if (!r.ok) {
          const why = r.status === 'Expired' ? '二维码过期了' : r.status === 'Cancelled' ? '你在手机上取消了登录' : '没等到扫码确认'
          await api.send(chatId, `${why}，再发一次「签到」我给你重新生成。`)
          return
        }
        const parsed = parseCookie(r.cookie)
        if (!parsed.stoken || !parsed.stuid) {
          await api.send(chatId, '登录信息没取全，再发一次「签到」试试。')
          return
        }
        const roles = await fetchRoles(parsed.raw).catch(() => [])
        const store = readStore()
        store[qq] = { ...parsed, roles, rolesAt: new Date().toISOString(), updatedAt: new Date().toISOString(), nickname: String(nickname || '') }
        saveStore(store)
        api.log.info(`米游社：${qq} 扫码绑定成功（${roles.length} 个角色）`)
        const items = await signAccount(store, qq)
        saveStore(store)
        await api.send(chatId, `绑好了，给你签到：\n${accountLine(qq, items, nickname)}`)
      } catch (error) {
        api.log.warn('米游社扫码绑定失败：', error?.message || error)
        await api.send(chatId, `扫码绑定没成：${error?.message || error}`).catch(() => {})
      } finally {
        bindBusy = false
      }
    }

    // ---------- 每天定时 ----------
    api.every(60_000, async () => {
      const s = api.settings()
      if (!s.enabled) return
      const hour = Math.max(0, Math.min(23, Number(s.hour) || 0))
      const now = new Date()
      const day = ymd(now)
      const state = readJson(stateFile, {})
      if (state.day === day) return
      if (now.getHours() < hour) return
      if (running) return
      const r = await signNow('每日自动')
      if (!r.ok) {
        writeJson(stateFile, { ...readJson(stateFile, {}), day, failedAt: new Date().toISOString() })
        return
      }
      writeJson(stateFile, { ...readJson(stateFile, {}), day })
      // 每日通知是可选项（默认关）；开启后只发**一条**汇总，不按账号逐条发。
      if (s.reportToOwner === true) {
        const owner = ownerQQ()
        if (owner) {
          try { await api.sendText(`private:${owner}`, dailyReportText(r.results)) } catch (error) { api.log.warn('米游社：结果没发出去：', error?.message || error) }
        }
      }
    }, '米游社每日签到')

    // ---------- 主人命令（/签到、/绑定米游社） ----------
    api.command({
      name: '签到',
      aliases: ['米游社签到', 'mys签到', '原神签到', '崩铁签到'],
      desc: '给所有米游社账号签到（默认每天 8 点自动签，这条是手动补签）',
      run: async () => {
        const r = await signNow('主人命令')
        return r.ok ? `米游社签到：\n${r.message}` : `签到没成：${r.message}`
      },
    })

    api.command({
      name: '绑定米游社',
      aliases: ['米游社绑定'],
      desc: '用米游社 App 扫码登录，把号存到本机（以后自动签到）',
      run: async (arg, msg) => {
        // 二维码别发在群里：谁都能扫。只允许主人私聊绑定。
        if (msg?.kind !== 'private') return '绑定米游社请私聊我发这条命令，二维码不要发在群里。'
        const qq = String(msg?.userId || ownerQQ() || '')
        if (!qq) return '没配置主人 QQ，绑不了'
        startBind({ chatId: msg.chatId, qq, nickname: msg.nickname || '主人' }).catch(() => {})
        return '我去拿二维码，稍等'
      },
    })

    // ---------- QQ 里发「签到」：主人/群友都能触发 ----------
    api.on('message', async (msg) => {
      try {
        if (!msg || !msg.text) return false
        const kind = classifyMessage(msg.text)
        if (!kind) return false
        const qq = String(msg.userId || '')
        if (!qq) return false
        const owner = ownerQQ()
        const fromOwner = qq === owner

        if (kind === 'bind') {
          if (!fromOwner) return false
          if (msg.kind !== 'private') {
            await api.send(msg.chatId, '绑定米游社请私聊我发这条消息，二维码别发在群里。')
            return true
          }
          startBind({ chatId: msg.chatId, qq, nickname: msg.nickname || '主人' }).catch(() => {})
          return true
        }

        // kind === 'sign'
        if (fromOwner) {
          const r = await signNow('主人在聊天里让签')
          await api.send(msg.chatId, r.ok ? `米游社签到：\n${r.message}` : `签到没成：${r.message}`)
          return true
        }
        if (msg.kind !== 'group') return false // 别人的私聊不代签、不代绑
        const s = api.settings()
        const store = readStore()
        if (!store[qq]?.stoken) {
          if (s.groupBinding === false) return false // 没开群绑定：交给她正常聊天
          startBind({ chatId: msg.chatId, qq, nickname: msg.nickname }).catch(() => {})
          return true
        }
        // 已绑过：签他自己的号
        const items = await signAccount(store, qq)
        saveStore(store)
        await api.send(msg.chatId, accountLine(qq, items, store[qq].nickname || msg.nickname))
        return true
      } catch (error) {
        api.log.warn('米游社：处理消息失败：', error?.message || error)
        return false
      }
    })

    // ---------- 工具：主人私聊里自然语言「帮我签到」 ----------
    api.tool(({ chat, level, sessionId }) => {
      // 只在主人私聊挂这个工具（level=full）；群聊和别人私聊不挂。
      if (chat.kind !== 'private' || level !== 'full') return []
      return api.defineTool({
        name: 'miyoushe_sign',
        description: '给已保存的米游社账号签到（原神/崩铁/绝区零/未定事件簿/星布谷地），返回每个游戏签没签成。主人说「签到」「补签」「再签一次」「今天签到了吗」时用。不要编造签到结果。',
        properties: {},
        required: [],
        execute: async () => {
          // 执行前再复核一次这一轮说话的全是主人（防群聊/复用会话借权）。
          if (api.core?.hub?.turnSendersAllOwner && !api.core.hub.turnSendersAllOwner(sessionId)) {
            return { ok: false, message: '只有主人能让你签到。' }
          }
          const r = await signNow('主人让签')
          return { ok: r.ok, message: r.message }
        },
      })
    })

    api.rule('private', () => '你会米游社签到：主人说「签到」「补签」时用 miyoushe_sign 工具，结果照实说；没签成也说没成，别编。')

    return {
      status: () => ({ accounts: accountsCount(), lastText, state: readJson(stateFile, {}) }),
      signNow,
    }
  },
}
