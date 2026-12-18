// 配置冲突自检（config-audit）—— 让她自己查所有模块有没有打架。
//
// 起因（主人的原话）：
//   「让她检查所有模块是否有冲突，但她无法自行检查，
//    而且起床时间出现了 6 点和 7 点不一致的情况。」
//
// 这类冲突的共同点：**同一个语义有多个来源，彼此不知道对方存在。**
//   起床时间：speakUp.awakeFrom / real-life.wakeAt / purpose / autotelic / idle-state
//   主动发消息：speakUp / purpose / proactive-fill / livin / rss-reader / bili-dynamic
//   记忆写入：memory / memory-grade / history-vault / cross-chat-memory
//
// 所以自检的核心不是「读配置」，而是「按语义分组，组内比对」。
//
// 纯逻辑在 lib/audit.mjs，是纯函数，可单测。

import { checkAll, render, summary } from './lib/audit.mjs'

export default {
  id: 'config-audit',
  name: '配置冲突自检',
  version: '1.0.0',
  api: 1,
  description: '按语义分组比对所有模块的配置，找出「同一个时间有多个值」「多个模块抢着主动发消息」这类冲突',

  defaults: {
    enabled: true,
    autoOnStart: false,
    includeInfo: true,
  },

  settings: [
    { key: 'enabled', label: '启用冲突自检', type: 'switch', hint: '关掉后不检查、工具也撤掉' },
    { key: 'autoOnStart', label: '启动时自动查一次', type: 'switch', hint: '默认关。开着会在日志里留一条体检结果' },
    { key: 'includeInfo', label: '包含提示级项目', type: 'switch', hint: '默认开。像「记忆总库用 JSON 存储导致同步跳过」这类也列出来' },
  ],

  setup(api) {
    const log = api.log

    /** 跑一次完整检查。 */
    function audit() {
      const cfg = api.config() || {}
      return checkAll(cfg)
    }

    /** 只读快照：当前所有模块的开关状态（不含配置值）。 */
    function moduleSnapshot() {
      try {
        const st = api.core?.modules?.status?.() || []
        return st.map((m) => ({
          id: m.id,
          name: m.name,
          enabled: m.enabled !== false,
          running: m.running,
          builtin: Boolean(m.builtin),
          error: m.error || '',
        }))
      } catch {
        return []
      }
    }

    /** 检查有运行时错误的模块。 */
    function moduleErrors() {
      const list = moduleSnapshot().filter((m) => m.error)
      if (!list.length) return null
      return {
        level: 'error',
        code: 'module-error',
        title: `${list.length} 个模块有启动或运行错误`,
        detail: list.map((m) => `「${m.name}」（${m.id}）：${m.error}`).join('\n'),
        fields: list.map((m) => m.id),
      }
    }

    /** 完整报告：配置冲突 + 模块错误。 */
    function fullReport() {
      const result = audit()
      const err = moduleErrors()
      if (err) {
        result.errors.push(err)
        result.total += 1
        result.ok = false
      }
      if (api.settings().includeInfo === false) {
        result.total -= result.infos.length
        result.infos = []
      }
      return result
    }

    // ---------- 工具 ----------
    api.tool(({ chat }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'config_audit',
          description: '检查所有模块的配置有没有冲突：同一个时间设了不同的值、多个模块抢着主动发消息、多个模块重复写记忆。别人问「模块有没有打架」时用。',
          properties: {},
          execute: async () => {
            const r = fullReport()
            return {
              ok: r.ok,
              message: r.total
                ? `${summary(r)}\n\n${render(r)}`
                : '没发现冲突。所有时间类配置一致，主动发消息的模块没有重叠。',
            }
          },
        }),
        api.defineTool({
          name: 'config_audit_times',
          description: '只看时间类配置：起床时间和睡觉时间分别有几个不同的值。',
          properties: {},
          execute: async () => {
            const cfg = api.config() || {}
            const r = audit()
            const timeIssues = [...r.errors, ...r.warnings].filter((x) => /^(wake|sleep)/.test(x.code))
            if (!timeIssues.length) {
              return { ok: true, message: '起床和睡觉时间各来源一致，没冲突。' }
            }
            return { ok: false, message: render({ ...r, errors: r.errors.filter((x) => /^(wake|sleep)/.test(x.code)), warnings: r.warnings.filter((x) => /^(wake|sleep)/.test(x.code)), infos: [], total: timeIssues.length }) }
          },
        }),
      ]
    })

    // ---------- 规则：让她知道可以自查 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      return [
        '别人问「模块有没有冲突」「配置对不对」时，用 config_audit 真查一遍，别凭印象答。',
        '常见的冲突：同一个时间在好几个模块里各设了一份、多个模块抢着主动发消息、多个模块重复写记忆。',
        '查到冲突就照实说哪几个字段、各是什么值，别含糊带过。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '体检',
      aliases: ['audit', '冲突'],
      desc: '检查所有模块配置有没有冲突：/体检；/体检 时间 只看时间类',
      run: async (arg) => {
        if (!api.settings().enabled) return '配置冲突自检是关的'
        const raw = String(arg || '').trim()
        const r = fullReport()

        if (raw === '时间' || raw === 'time') {
          const only = (arr) => arr.filter((x) => /^(wake|sleep)/.test(x.code))
          const sub = { ...r, errors: only(r.errors), warnings: only(r.warnings), infos: [], total: 0 }
          sub.total = sub.errors.length + sub.warnings.length
          if (!sub.total) return '起床和睡觉时间各来源一致，没冲突。'
          return render(sub)
        }

        if (!r.total) return '没发现冲突。'
        return `${summary(r)}\n\n${render(r)}`
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const r = fullReport()
      return {
        ok: true,
        enabled: api.settings().enabled,
        clean: r.ok && r.total === 0,
        errors: r.errors.length,
        warnings: r.warnings.length,
        infos: r.infos.length,
        total: r.total,
      }
    })

    api.route('/report', async () => {
      const r = fullReport()
      return { ok: true, ...r, text: render(r) }
    })

    api.route('/modules', async () => {
      return { ok: true, list: moduleSnapshot() }
    })

    // ---------- 启动时可选自检 ----------
    api.later(20_000, () => {
      if (!api.settings().enabled || api.settings().autoOnStart !== true) return
      try {
        const r = fullReport()
        if (r.total) {
          log.info(`配置自检：${summary(r)}`)
          for (const x of r.errors.slice(0, 5)) log.warn(`配置自检【要修】${x.title}`)
        } else {
          log.info('配置自检：没有冲突')
        }
      } catch (error) {
        log.warn?.('配置自检出错：', error && error.message)
      }
    })

    log.info(`配置冲突自检启动：${api.settings().autoOnStart === true ? '启动时自动查' : '仅手动查'}`)

    return {
      audit: fullReport,
      times: () => {
        const r = audit()
        return [...r.errors, ...r.warnings].filter((x) => /^(wake|sleep)/.test(x.code))
      },
      modules: moduleSnapshot,
    }
  },
}
