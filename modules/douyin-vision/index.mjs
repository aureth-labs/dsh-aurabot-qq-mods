/**
 * 抖音可见画面 · douyin-vision
 *
 * 两件事：
 *   1. 保底：Aurabot 插件升级后 hub.js 的 runSystemTurn 会丢掉模块传上来的 images，
 *      后台轮次（刷抖音、看抖音私信）就只剩文字。这个模块守在插件源码上，缺图片支持就把补丁写回去。
 *   2. 报数：把「一轮带几张图」这类参数交给抖音模块的面板调（配置在面板「抖音」页的「画面」那段）。
 *
 * 注意：模块没法在运行时包装 hub（api.core.hub 是冻结对象，赋值会抛
 * "Cannot assign to read only property"），所以补丁落在文件上；写回之后要重载一次
 * Aurabot 插件（或重启 DSH）才生效，模块会在日志里说清楚。
 */

import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { spawn } from 'node:child_process'
import { inspect, heal } from './lib/heal.mjs'
import { CLIENT_CANDIDATES, inspectClient, healClient } from './lib/client.mjs'

// 不写死用户名：按当前用户主目录推，路径分隔符统一成正斜杠
const HOME = homedir().replace(/\\/g, '/')

const CANDIDATES = [
  `${HOME}/.dsh/profiles/desktop/node_modules/dsh-aurabot-qq/src/chat/hub.js`,
  `${HOME}/.dsh/profiles/desktop/node_modules/dsh-aurabot-qq/lib/chat/hub.js`,
]

const DEFAULT_CFG = { enabled: true, autoHeal: true, checkMinutes: 10, hubFile: '' }

export default {
  id: 'douyin-vision',
  name: '抖音可见画面',
  version: '1.1.2',
  api: 1,
  description: '让她真看见抖音画面：后台轮次能带截图（插件升级后自动补回），截图张数在抖音面板里调。',
  defaults: { ...DEFAULT_CFG },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch' },
    { key: 'autoHeal', label: '自动补回（插件升级把 images 支持冲掉后写回 hub.js）', type: 'switch' },
    { key: 'checkMinutes', label: '复查间隔（分钟）', type: 'number' },
    { key: 'hubFile', label: 'hub.js 路径（留空自动找）', type: 'text' },
  ],

  setup(api) {
    const log = api.log
    const cfg = () => ({ ...DEFAULT_CFG, ...(api.settings() || {}) })

    const state = {
      ok: null,
      file: '',
      reason: '',
      bytes: 0,
      checks: 0,
      heals: 0,
      lastCheck: 0,
      lastHealAt: 0,
      lastBackup: '',
      needsReload: false,
      lastError: '',
      panel: { ok: null, file: '', reason: '', missing: [], bytes: 0, lastHealAt: 0, backup: '' },
    }

    function findFile() {
      const custom = String(cfg().hubFile || '').trim()
      if (custom) return custom
      for (const p of CANDIDATES) if (existsSync(p)) return p
      return CANDIDATES[0]
    }

    function probe() {
      const info = inspect(findFile())
      state.ok = info.ok
      state.file = info.file
      state.reason = info.reason
      state.bytes = info.bytes || 0
      state.lastCheck = Date.now()
      return info
    }

    function runHeal(why = '手动') {
      if (!cfg().enabled) return { ok: false, reason: '模块已关闭' }
      if (!cfg().autoHeal && why === '自动') return { ok: false, reason: '自动补回是关的' }
      const before = probe()
      if (before.ok) {
        state.reason = '本来就没缺东西'
        return { ok: true, changed: false, reason: state.reason }
      }
      let res
      try {
        res = heal(before.file)
      } catch (error) {
        state.lastError = String(error?.message || error)
        log.warn('[douyin-vision] 补丁写失败：', state.lastError)
        return { ok: false, reason: state.lastError }
      }
      state.heals += 1
      state.ok = res.ok
      state.reason = res.reason
      state.lastBackup = res.backup || state.lastBackup
      if (res.changed) state.lastHealAt = Date.now()
      state.needsReload = Boolean(res.changed && res.ok)
      if (res.changed && res.ok) {
        log.warn(`[douyin-vision] 已把后台带图补回 hub.js（${res.reason}），备份 ${res.backup}；重载一次 Aurabot 插件才生效`)
      } else if (res.changed && !res.ok) {
        log.warn(`[douyin-vision] 补丁写进去了但自检没过：${res.reason}`)
      } else if (res.ok) {
        log.info('[douyin-vision] hub.js 本来就没缺东西')
      } else {
        log.warn(`[douyin-vision] 没动文件：${res.reason}`)
      }
      probe()
      return res
    }

    function findClient() {
      for (const p of CLIENT_CANDIDATES) if (existsSync(p)) return p
      return CLIENT_CANDIDATES[0]
    }

    /** 抖音页那块「画面」卡片在不在（插件升级会把 client.js 整个换掉）。 */
    function probePanel() {
      const file = findClient()
      if (!existsSync(file)) {
        state.panel = { ...state.panel, ok: false, file, reason: '没找到 client.js', missing: ['文件'] }
        return state.panel
      }
      const info = inspectClient(file)
      state.panel = {
        ...state.panel,
        ok: info.ok,
        file,
        reason: info.reason,
        missing: info.missing,
        fresh: info.fresh,
        bytes: info.bytes,
      }
      return state.panel
    }

    function runHealPanel(why = '手动') {
      if (!cfg().enabled) return { ok: false, reason: '模块已关闭' }
      if (!cfg().autoHeal && why === '自动') return { ok: false, reason: '自动补回是关的' }
      const before = probePanel()
      if (before.ok) return { ok: true, changed: false, reason: '面板块本来就在' }
      let res
      try {
        res = healClient(before.file)
      } catch (error) {
        state.lastError = String(error?.message || error)
        log.warn('[douyin-vision] 面板补丁写失败：', state.lastError)
        return { ok: false, reason: state.lastError }
      }
      state.heals += 1
      if (res.changed) state.panel.lastHealAt = Date.now()
      if (res.backup) state.panel.backup = res.backup
      if (res.changed && res.ok) {
        log.warn(`[douyin-vision] 已把抖音页的「画面」块补回 client.js（${res.reason}），备份 ${res.backup}；刷新一次面板网页才看得到`)
      } else if (!res.ok) {
        log.warn(`[douyin-vision] 面板补丁没补上：${res.reason}`)
      }
      probePanel()
      return res
    }

    const first = probe()
    if (!first.ok) runHeal('启动')
    else log.info(`[douyin-vision] 后台带图在：${first.file}`)
    const firstPanel = probePanel()
    if (!firstPanel.ok) runHealPanel('启动')
    else log.info(`[douyin-vision] 抖音页「画面」块在：${firstPanel.file}`)

    const minutes = Math.max(1, Number(cfg().checkMinutes) || 10)
    api.every(minutes * 60_000, () => {
      if (!cfg().enabled) return
      state.checks += 1
      const info = probe()
      if (!info.ok) {
        if (cfg().autoHeal) runHeal('自动')
        else log.warn(`[douyin-vision] hub.js 不支持后台带图（${info.reason}），自动补回是关的`)
      }
      const panel = probePanel()
      if (!panel.ok) {
        if (cfg().autoHeal) runHealPanel('自动')
        else log.warn(`[douyin-vision] 抖音页「画面」块不在了（${panel.reason}），自动补回是关的`)
      }
    }, '抖音画面复查')

    api.route('/douyin-vision/state', () => {
      const info = probe()
      probePanel()
      return {
        ok: true,
        enabled: Boolean(cfg().enabled),
        autoHeal: Boolean(cfg().autoHeal),
        ...state,
        missing: info.missing || [],
      }
    })
    api.route('/douyin-vision/heal', () => {
      const hub = runHeal('手动')
      const panel = runHealPanel('手动')
      return { ok: Boolean(hub.ok && panel.ok), hub, panel }
    })

    /** 在资源管理器里指到某个补丁文件上（面板「文件位置」那两个按钮）。 */
    function reveal(which = 'hub') {
      const file = which === 'panel' ? findClient() : findFile()
      if (!file || !existsSync(file)) return { ok: false, message: `先没找到这个文件：${file || '（空）'}` }
      const target = file.replace(/\//g, '\\')
      try {
        spawn('explorer.exe', ['/select,' + target], { detached: true, stdio: 'ignore' }).unref()
        return { ok: true, message: '已在资源管理器里选中', file }
      } catch (error) {
        return { ok: false, message: String(error?.message || error), file }
      }
    }

    api.route('/douyin-vision/reveal', async (req) => {
      const body = (await api.core.http.body(req).catch(() => ({}))) || {}
      return reveal(String(body.which || 'hub'))
    })

    // ── 工具：让她能自己去看一眼抖音私信 ──────────────────────────────
    // 刷抖音模块把实例（含 checkOwnerDms）挂在 setup 的返回值上，api.use('douyin') 拿到的就是它。
    // 这条能力放在我们自己的模块里，刷抖音模块升级/被替换都不会把她的工具冲掉。
    const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms))

    const dmLine = (r) => {
      if (!r || typeof r !== 'object') return '去看了抖音私信，没拿到结果'
      if (r.ok === false) return String(r.message || '这次没看成')
      const n = Number(r.replied) || 0
      return n ? `抖音私信看过了，回了 ${n} 条` : '抖音私信看过了，没有新消息'
    }

    api.tool(({ chat, level }) => {
      if (level !== 'full') return [] // 只给主人私聊，群里和别人不给
      if (!api.use('douyin')?.checkOwnerDms) return [] // 刷抖音模块没在跑
      if (!api.config()?.douyin?.enabled) return []
      return [
        api.defineTool({
          name: 'douyin_check_dm',
          description:
            '主动去抖音私信里看一眼主人发来了什么（图片、分享的视频都在里面），有新的就顺手回。' +
            '主人说「你去看看私信」「我刚发了你没回」「抖音那边有没有发消息」时用；你自己想起来也能看。' +
            '会真的开浏览器、翻消息、看图，要几十秒到一两分钟。',
          properties: {},
          execute: async () => {
            const mod = api.use('douyin')
            if (!mod?.checkOwnerDms) return { ok: false, message: '刷抖音模块没在跑' }
            if (!api.config()?.douyin?.enabled) return { ok: false, message: '抖音没打开' }
            log.info('[douyin-vision] 她主动去看抖音私信')
            const task = Promise.resolve().then(() => mod.checkOwnerDms('主人要求'))
            // 先给快答：忙锁、浏览器起不来这类几秒内就有结论；真开始翻消息和画面就走后台
            const quick = await Promise.race([task, sleep(3000).then(() => undefined)])
            if (quick !== undefined) {
              return { ok: quick?.ok !== false, message: dmLine(quick), ...(quick || {}) }
            }
            task
              .then((r) => {
                const line = dmLine(r)
                log.info('[douyin-vision] 私信用工具看完：', line)
                Promise.resolve(api.send?.(chat.chatId, line)).catch(() => {})
              })
              .catch((error) => log.warn('[douyin-vision] 私信没看完：', String(error?.message || error)))
            return { ok: true, message: '我去抖音私信里看了，正在翻消息和画面，看完告诉你' }
          },
        }),
      ]
    })

    return { state, heal: () => runHeal('手动'), healPanel: () => runHealPanel('手动'), probe }
  },
}
