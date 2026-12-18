// 设置管家（settings-butler）—— 让她能看、能改插件里几乎所有模块的设置。
//
// 主人只锁了三个模块不给改：anti-ai（去 AI 味）、speak-natural（说话收紧）、memory（记忆）。
// 其余模块都能改，但有几条底线：
//   · 密钥类字段（apiKey / cookie / token…）永不返回、永不写入
//   · 基础设施项（security / ownerQQ / modules / gateway…）不给改，改了她会把自己锁在外面
//   · 默认只有主人能改，群里别人只能看
//
// 为什么需要这个模块：
//   api.saveSettings() 只能改「当前模块自己」的设置（modules.js 里 [id] 是硬编码的），
//   所以任何一个模块都没法改别人的设置。唯一的路子是 api.setConfig() 深合并，
//   但那个接口全开放，直接给她等于能拆掉所有护栏。这里加一层校验挡住。
//
// 判定与校验在 lib/guard.mjs，是纯函数，可单测。

import {
  INFRA_PROTECTED,
  PROTECTED,
  buildConfigPatch,
  catalog,
  currentSettings,
  currentSettingsSafe,
  denyReason,
  isSecretKey,
  isWritable,
  schemaOf,
  stripSecrets,
  validatePatch,
} from './lib/guard.mjs'

export default {
  id: 'settings-butler',
  name: '设置管家',
  version: '1.0.0',
  api: 1,
  description: '让她能看能改几乎所有模块的设置；只锁 anti-ai / speak-natural / memory 三个，密钥字段一律屏蔽',

  defaults: {
    enabled: true,
    requireOwner: true,
    showSecrets: false,
  },

  settings: [
    {
      key: 'enabled',
      label: '启用设置管家',
      type: 'switch',
      hint: '关掉后她既看不到也改不了模块设置',
    },
    {
      key: 'requireOwner',
      label: '只允许主人改',
      type: 'switch',
      hint: '默认开。开着时只有主人私聊里才能改，群里别人问只会告诉她有哪些项',
    },
  ],

  setup(api) {
    const log = api.log

    const on = () => api.settings().enabled !== false
    const ownerOnly = () => api.settings().requireOwner !== false

    function isOwnerTurn(sessionId) {
      try {
        return Boolean(api.core?.hub?.turnSendersAllOwner?.(sessionId))
      } catch {
        return false
      }
    }

    function readConfig() {
      try {
        return api.config() || {}
      } catch {
        return {}
      }
    }

    function statusList() {
      try {
        return api.core?.modules?.status?.() || []
      } catch {
        return []
      }
    }

    // ---------- 工具 1：看有哪些模块 ----------
    api.tool(({ chat }) => {
      if (!on()) return []
      if (chat?.kind === 'system') return []
      return api.defineTool({
        name: 'module_list',
        description: '列出所有模块和它们能不能改。想知道有哪些模块、哪些被锁住时用。',
        properties: {
          only: {
            type: 'string',
            description: '可选：填 writable 只看能改的，填 locked 只看锁住的，不填就都列',
          },
        },
        execute: async ({ only } = {}) => {
          const cfg = readConfig()
          const { writable, locked } = catalog(statusList(), cfg)
          const mode = String(only || '').trim()

          if (mode === 'writable' || mode === 'locked') {
            const arr = mode === 'writable' ? writable : locked
            if (!arr.length) return { ok: true, message: mode === 'writable' ? '没有可改的模块' : '没有被锁住的模块' }
            const lines = arr.map((m) => {
              const tail = mode === 'locked' ? `　← ${m.reason}` : `　${m.fields} 个设置项`
              return `- ${m.name}（${m.id}）：${m.enabled ? '开着' : '关着'}${tail}`
            })
            return { ok: true, message: `${mode === 'writable' ? '能改' : '锁住'}的模块（${arr.length} 个）：\n${lines.join('\n')}` }
          }

          return {
            ok: true,
            message: [
              `一共 ${writable.length + locked.length} 个模块。`,
              `能改的 ${writable.length} 个：${writable.map((m) => m.id).join('、')}`,
              '',
              `锁住的 ${locked.length} 个：`,
              ...locked.map((m) => `- ${m.id}：${m.reason}`),
              '',
              '要看某个模块有哪些设置项，用 module_settings；要改用 module_set。',
            ].join('\n'),
          }
        },
      })
    })

    // ---------- 工具 2：看某个模块的设置 ----------
    api.tool(({ chat }) => {
      if (!on()) return []
      if (chat?.kind === 'system') return []
      return api.defineTool({
        name: 'module_settings',
        description: '看某个模块现在有哪些设置项、各自是什么值。密钥字段会被隐藏。',
        properties: {
          id: { type: 'string', description: '模块 id，比如 idle-paint / minigame / livin' },
        },
        required: ['id'],
        execute: async ({ id } = {}) => {
          const mid = String(id || '').trim()
          if (!mid) return { ok: false, message: '要给个模块 id' }
          const cfg = readConfig()
          const cur = currentSettings(mid, cfg)
          const keys = Object.keys(cur)
          if (!keys.length) {
            return {
              ok: false,
              message: `「${mid}」没有可读的设置（模块不存在，或者它的设置不在配置里）`,
            }
          }
          const schema = schemaOf(statusList(), mid)
          const decl = new Map(schema.map((f) => [f.key, f]))
          const rows = keys.map((k) => {
            if (isSecretKey(k)) return `- ${k}：[已隐藏]`
            const v = cur[k]
            const shown = v && typeof v === 'object' ? JSON.stringify(stripSecrets(v)) : JSON.stringify(v)
            const d = decl.get(k)
            const range = d?.type === 'select'
              ? `　可选 ${(d.options || []).map((o) => (o && typeof o === 'object' ? o.value : o)).join('/')}`
              : d?.min !== undefined ? `　${d.min}~${d.max}` : ''
            const label = d?.label ? `（${d.label}）` : ''
            const clipped = shown && shown.length > 120 ? shown.slice(0, 120) + '…' : shown
            return `- ${k}${label}：${clipped}${range}`
          })
          const lock = isWritable(mid) ? '' : `\n\n注意：${denyReason(mid)}`
          return {
            ok: true,
            message: `「${mid}」的设置（${keys.length} 项）：\n${rows.join('\n')}${lock}`,
          }
        },
      })
    })

    // ---------- 工具 3：改设置 ----------
    api.tool(({ chat, sessionId }) => {
      if (!on()) return []
      if (chat?.kind === 'system') return []
      return api.defineTool({
        name: 'module_set',
        description: '改某个模块的设置。改之前先用 module_settings 查清键名和现在的值；改之前先跟对方说清要改什么。',
        properties: {
          id: { type: 'string', description: '模块 id' },
          patch: {
            type: 'object',
            description: '要改的键值，比如 {"idleMinutes": 60}。键名要先用 module_settings 查清楚。',
          },
        },
        required: ['id', 'patch'],
        execute: async ({ id, patch } = {}) => {
          const mid = String(id || '').trim()

          if (ownerOnly() && !isOwnerTurn(sessionId)) {
            return {
              ok: false,
              message: '改设置只有主人能做。你能告诉对方有哪些项、现在是什么值，但不能替他改。',
            }
          }

          const cfg = readConfig()
          const cur = currentSettings(mid, cfg)
          const v = validatePatch(mid, patch, cur, schemaOf(statusList(), mid))
          if (!v.ok) return { ok: false, message: v.error }

          try {
            api.setConfig(buildConfigPatch(mid, v.clean, cfg))
          } catch (error) {
            return { ok: false, message: `写入失败：${error && error.message ? error.message : error}` }
          }

          const changed = Object.entries(v.clean)
            .map(([k, val]) => `${k} → ${JSON.stringify(val)}`)
            .join('，')
          log.info(`设置管家：改 ${mid}：${changed}`)
          return { ok: true, message: `改好了。「${mid}」：${changed}` }
        },
      })
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!on()) return ''
      return [
        '你能看和改几乎所有模块的设置，除了三个锁住的：去AI味（anti-ai）、说话收紧（speak-natural）、记忆（memory）。',
        '这三个是主人特意锁的，别去动，也别绕。',
        '要看有哪些模块用 module_list，要看某个模块的设置用 module_settings，要改用 module_set。',
        '改之前先说清要改什么，改完说清改成了什么。别一声不响就改。',
        '密钥、Cookie、Token 这类东西你看不到也改不了，别问。',
      ].join('\n')
    })

    // ---------- 主人命令：/设置 ----------
    api.command({
      name: '设置',
      aliases: ['settings', 'cfg'],
      desc: '看或改模块设置：/设置、/设置 idle-paint、/设置 idle-paint idleMinutes=60',
      run: async (arg) => {
        if (!on()) return '设置管家是关的（面板「设置管家」页可以打开）'
        const raw = String(arg || '').trim()
        const cfg = readConfig()

        if (!raw) {
          const { writable, locked } = catalog(statusList(), cfg)
          return [
            `能改 ${writable.length} 个：${writable.map((m) => m.id).join('、')}`,
            `锁住 ${locked.length} 个：${locked.map((m) => m.id).join('、')}`,
            '',
            '看某个模块：/设置 idle-paint',
          ].join('\n')
        }

        const parts = raw.split(/\s+/)
        const id = parts[0]

        if (parts.length === 1) {
          const cur = currentSettings(id, cfg)
          const keys = Object.keys(cur)
          if (!keys.length) return `「${id}」没有可读的设置`
          const lock = isWritable(id) ? '' : `\n\n注意：${denyReason(id)}`
          return keys
            .map((k) => {
              if (isSecretKey(k)) return `- ${k}：[已隐藏]`
              const v = cur[k]
              return `- ${k}: ${v && typeof v === 'object' ? JSON.stringify(stripSecrets(v)) : JSON.stringify(v)}`
            })
            .join('\n') + lock
        }

        const patch = {}
        for (const kv of parts.slice(1)) {
          const i = kv.indexOf('=')
          if (i < 0) continue
          const k = kv.slice(0, i).trim()
          let val = kv.slice(i + 1).trim()
          if (val === 'true') val = true
          else if (val === 'false') val = false
          else if (/^-?\d+(\.\d+)?$/.test(val)) val = Number(val)
          patch[k] = val
        }
        const cur = currentSettings(id, cfg)
        const v = validatePatch(id, patch, cur, schemaOf(statusList(), id))
        if (!v.ok) return v.error
        try {
          api.setConfig(buildConfigPatch(id, v.clean, cfg))
        } catch (error) {
          return `写入失败：${error && error.message ? error.message : error}`
        }
        return `改好了：\n${Object.entries(v.clean).map(([k, val]) => `- ${k}: ${JSON.stringify(val)}`).join('\n')}`
      },
    })

    // ---------- 面板接口（只读） ----------
    api.route('/state', async () => {
      const cfg = readConfig()
      const { writable, locked } = catalog(statusList(), cfg)
      return {
        ok: true,
        enabled: on(),
        requireOwner: ownerOnly(),
        protected: PROTECTED,
        infraProtected: INFRA_PROTECTED,
        writable: writable.map((m) => ({ id: m.id, name: m.name, fields: m.fields })),
        locked: locked.map((m) => ({ id: m.id, name: m.name, reason: m.reason })),
      }
    })

    api.route('/module', async (req) => {
      const url = String(req?.url || '')
      const id = new URLSearchParams(url.split('?')[1] || '').get('id') || ''
      if (!id) return { ok: false, message: '缺 ?id=' }
      return {
        ok: true,
        id,
        writable: isWritable(id),
        reason: isWritable(id) ? '' : denyReason(id),
        settings: currentSettingsSafe(id, readConfig()),
      }
    })

    log.info(`设置管家启动：锁住 ${PROTECTED.join('、')}；${ownerOnly() ? '仅主人可改' : '任何人都能改'}`)

    return {
      catalog: () => catalog(statusList(), readConfig()),
      view: (id) => currentSettingsSafe(id, readConfig()),
      set: (id, patch) => {
        const cfg = readConfig()
        const v = validatePatch(id, patch, currentSettings(id, cfg), schemaOf(statusList(), id))
        if (!v.ok) return v
        api.setConfig(buildConfigPatch(id, v.clean, cfg))
        return { ok: true, clean: v.clean }
      },
    }
  },
}
