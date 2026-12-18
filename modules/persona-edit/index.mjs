// 人格自修改（persona-edit）—— 让她能改自己的人设，而且改完不丢。
//
// 起因（主人的原话）：
//   「用户以为她能自行修改人格，但实际人格被写死，既改不动也无法持久保存。」
//
// 根因：
//   · 插件暴露给模块的 api.core.personas 只有 list / read / current —— 全只读
//   · savePersona() 存在但没暴露给模块
//   · persona 事件能改，但只影响当轮注入，下一轮回到文件内容
//
// 解决方式：**append-only 补丁文件**
//   不改原人格文件（改坏了没救），而是把人设调整写进自己的 overlays.json，
//   每轮通过 persona 事件把补丁追加到人格正文后面。
//   这样：
//     · 原人格永远可回滚（文件没动）
//     · 补丁可增删（删一条就撤销一条调整）
//     · 重启不丢（补丁在磁盘上）
//
// 纯逻辑在 lib/patch.mjs，是纯函数，可单测。

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, copyFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  applyPatches,
  backupName,
  buildPersonaFile,
  dayKey,
  findContradictions,
  parsePersonaFile,
  renderOverlay,
  splitSections,
  validatePatch,
} from './lib/patch.mjs'

export default {
  id: 'persona-edit',
  name: '人格自修改',
  version: '1.0.0',
  api: 1,
  description: '让她能改自己的人设并持久保存：用补丁文件叠加在原人格上，原文件不动、可随时撤销、重启不丢',

  defaults: {
    enabled: true,
    maxPatches: 20,
    ownerOnly: true,
    showInPrompt: true,
    backupOnWrite: true,
  },

  settings: [
    { key: 'enabled', label: '启用人格自修改', type: 'switch', hint: '关掉后不叠加补丁、工具也撤掉' },
    { key: 'maxPatches', label: '最多挂几条补丁', type: 'number', min: 1, max: 50, hint: '默认 20。超了要删旧的才能加新的' },
    { key: 'ownerOnly', label: '只允许主人改', type: 'switch', hint: '默认开。群里别人让她改，她会拒绝' },
    { key: 'showInPrompt', label: '把补丁叠加进人格', type: 'switch', hint: '默认开。关掉只是存着不生效' },
    { key: 'backupOnWrite', label: '写之前备份原人格', type: 'switch', hint: '默认开。用工具直接改原文件时先备份' },
  ],

  setup(api) {
    const log = api.log

    const overlaysFile = () => join(api.dataDir(), 'overlays.json')
    const backupsDir = () => api.dataDir('backups')

    let cache = null
    let cacheMtime = 0

    /**
     * 读补丁。
     *
     * 带 mtime 检查：文件被外部改过（手改、别的进程写）就重新读，
     * 不然模块启动时缓存了空数组，之后一直看不到新补丁。
     */
    function load() {
      const p = overlaysFile()
      let mtime = 0
      try {
        if (existsSync(p)) mtime = statSync(p).mtimeMs
      } catch {}
      if (cache && mtime === cacheMtime) return cache

      if (!existsSync(p)) {
        cache = { patches: [], updatedAt: 0 }
        cacheMtime = mtime
        return cache
      }
      try {
        const j = JSON.parse(readFileSync(p, 'utf8'))
        cache = j && Array.isArray(j.patches) ? j : { patches: [], updatedAt: 0 }
      } catch (error) {
        log.warn?.(`人格自修改：读取失败 ${error && error.message}`)
        cache = { patches: [], updatedAt: 0 }
      }
      cacheMtime = mtime
      return cache
    }

    function save(data) {
      try {
        mkdirSync(api.dataDir(), { recursive: true })
        const p = overlaysFile()
        const tmp = `${p}.tmp`
        writeFileSync(tmp, JSON.stringify({ ...data, updatedAt: Date.now() }, null, 1), 'utf8')
        renameSync(tmp, p)
        cache = { ...data, updatedAt: Date.now() }
        // 同步 mtime，避免下次 load() 因为 mtime 变了又重读一遍
        try { cacheMtime = statSync(p).mtimeMs } catch { cacheMtime = 0 }
      } catch (error) {
        log.warn?.(`人格自修改：写入失败 ${error && error.message}`)
      }
    }

    /**
     * 当前人格的 id 和正文。
     *
     * 注意：api.core.personas.current() 返回的是**去掉 frontmatter 的正文**，
     * 拿不到 name/tags。所以这里优先用 read(id) 拿完整原文，
     * 只有 read 不可用时才退回 current()（此时 meta 为空，功能不受影响）。
     */
    function currentPersona() {
      try {
        const cfg = api.config() || {}
        const id = String(cfg.persona?.current || '')
        const p = api.core?.personas
        if (!p) return null

        // 优先：read(id) 返回 { name, tags, body, raw }
        if (id && typeof p.read === 'function') {
          const full = p.read(id)
          if (full && String(full.body || '').trim()) {
            return {
              id,
              meta: {
                name: String(full.name || ''),
                tags: Array.isArray(full.tags) ? full.tags : [],
              },
              body: String(full.body).trim(),
              raw: String(full.raw || ''),
            }
          }
        }

        // 退路：current() 只有正文
        const text = typeof p.current === 'function' ? String(p.current() || '') : ''
        if (!text.trim()) return null
        return { id, ...parsePersonaFile(text) }
      } catch (error) {
        log.debug?.('人格自修改：读不到当前人格', error && error.message)
        return null
      }
    }

    /** 加一条补丁。 */
    function addPatch(patch) {
      const v = validatePatch(patch)
      if (!v.ok) return { ok: false, message: v.error }
      const data = load()
      const max = Math.max(1, Number(api.settings().maxPatches) || 20)
      if (data.patches.length >= max) {
        return { ok: false, message: `已经挂了 ${data.patches.length} 条补丁（上限 ${max}），先删几条再加` }
      }
      if (data.patches.some((x) => x.id === patch.id)) {
        return { ok: false, message: `补丁 id「${patch.id}」已经存在，换个 id 或者先删掉` }
      }
      const entry = {
        id: String(patch.id),
        kind: String(patch.kind || 'append'),
        section: String(patch.section || ''),
        text: String(patch.text).trim(),
        note: String(patch.note || ''),
        at: Date.now(),
        day: dayKey(),
      }
      data.patches.push(entry)
      save(data)
      log.info(`人格自修改：加了补丁「${entry.id}」（${entry.kind}）`)
      return { ok: true, patch: entry, message: `记下了。现在一共 ${data.patches.length} 条调整。` }
    }

    /** 删一条补丁。 */
    function removePatch(id) {
      const data = load()
      const idx = data.patches.findIndex((x) => x.id === id)
      if (idx < 0) return { ok: false, message: `没找到补丁「${id}」` }
      const [gone] = data.patches.splice(idx, 1)
      save(data)
      log.info(`人格自修改：删了补丁「${gone.id}」`)
      return { ok: true, message: `撤销了「${gone.id}」：${String(gone.text).slice(0, 40)}` }
    }

    /** 列出所有补丁。 */
    function listPatches() {
      return load().patches
    }

    /** 预览：原人格 + 补丁 = 什么样子。 */
    function preview() {
      const cur = currentPersona()
      if (!cur) return { ok: false, message: '读不到当前人格' }
      const patches = load().patches
      const r = applyPatches(cur.body, patches)
      const contra = findContradictions(r.body)
      return {
        ok: true,
        personaId: cur.id,
        name: cur.meta.name,
        sections: splitSections(cur.body).map((s) => s.title).filter(Boolean),
        patchCount: patches.length,
        skipped: r.skipped,
        contradictions: contra,
        finalBody: r.body,
        finalFile: buildPersonaFile(cur.meta, r.body),
      }
    }

    /** 写回原人格文件（可选，需主人确认）。 */
    function writeBack() {
      const cur = currentPersona()
      if (!cur || !cur.id) return { ok: false, message: '读不到当前人格，没法写回' }
      const r = applyPatches(cur.body, load().patches)
      if (!r.body.trim()) return { ok: false, message: '合并后的人格是空的，拒绝写回' }

      const dir = join(api.dataDir('..', '..'), 'personas')
      const file = join(dir, `${cur.id}.md`)

      // 备份
      if (api.settings().backupOnWrite !== false) {
        try {
          mkdirSync(backupsDir(), { recursive: true })
          copyFileSync(file, join(backupsDir(), backupName(cur.id)))
        } catch (error) {
          log.warn?.(`人格自修改：备份失败 ${error && error.message}`)
          return { ok: false, message: `备份失败，没敢写：${error && error.message ? error.message : error}` }
        }
      }

      try {
        writeFileSync(file, buildPersonaFile(cur.meta, r.body), 'utf8')
      } catch (error) {
        return { ok: false, message: `写回失败：${error && error.message ? error.message : error}` }
      }
      log.info(`人格自修改：写回 ${cur.id}.md（${r.applied.length} 条补丁）`)
      return { ok: true, message: `写回成功。原文件已备份，补丁还在（可以继续删）。` }
    }

    // ---------- 核心：把补丁叠加进人格 ----------
    api.on('persona', (text) => {
      const s = api.settings()
      if (!s.enabled || s.showInPrompt === false) return text
      const patches = load().patches
      if (!patches.length) return text
      const overlay = renderOverlay(patches)
      if (!overlay) return text
      // 追加到人格正文末尾，不动原文
      return String(text || '') + '\n\n' + overlay
    })

    // ---------- 工具 ----------
    api.tool(({ chat, sessionId }) => {
      if (!api.settings().enabled) return []
      if (chat?.kind === 'system') return []
      return [
        api.defineTool({
          name: 'persona_edit_add',
          description: '给自己加一条人设调整。会持久保存，重启不丢，随时能撤销。别人让你「记住以后这样说话」时用。',
          properties: {
            id: { type: 'string', description: '补丁标识，小写字母数字和-，比如「少用感叹号」写成 fewer-exclaim' },
            kind: {
              type: 'string',
              description: 'append=加在末尾 / section=追加到某个【段】 / replace=整段替换。默认 append',
            },
            section: { type: 'string', description: 'kind 是 section 或 replace 时必填，段名比如「说话方式」' },
            text: { type: 'string', description: '要加的内容，一句话说清' },
            note: { type: 'string', description: '为什么加这条，可选' },
          },
          required: ['id', 'text'],
          execute: async ({ id, kind, section, text, note } = {}) => {
            if (api.settings().ownerOnly !== false) {
              let isOwner = false
              try { isOwner = Boolean(api.core?.hub?.turnSendersAllOwner?.(sessionId)) } catch {}
              if (!isOwner) return { ok: false, message: '改人设只有主人能做。你可以告诉他怎么改，但不能自己动。' }
            }
            const r = addPatch({ id, kind, section, text, note })
            return { ok: r.ok, message: r.message }
          },
        }),
        api.defineTool({
          name: 'persona_edit_remove',
          description: '撤销一条人设调整。',
          properties: { id: { type: 'string', description: '要撤销的补丁 id' } },
          required: ['id'],
          execute: async ({ id } = {}) => {
            if (api.settings().ownerOnly !== false) {
              let isOwner = false
              try { isOwner = Boolean(api.core?.hub?.turnSendersAllOwner?.(sessionId)) } catch {}
              if (!isOwner) return { ok: false, message: '撤销人设只有主人能做' }
            }
            const r = removePatch(String(id || ''))
            return { ok: r.ok, message: r.message }
          },
        }),
        api.defineTool({
          name: 'persona_edit_list',
          description: '看自己现在挂着哪些人设调整。',
          properties: {},
          execute: async () => {
            const list = listPatches()
            if (!list.length) return { ok: true, message: '没有额外的人设调整，用的就是原始人格。' }
            const lines = list.map((p) => `- ${p.id}（${p.kind}${p.section ? '/' + p.section : ''}）：${String(p.text).slice(0, 60)}`)
            return { ok: true, message: `现在挂着 ${list.length} 条调整：\n${lines.join('\n')}` }
          },
        }),
        api.defineTool({
          name: 'persona_edit_preview',
          description: '预览：原人格加上所有调整之后长什么样，有没有自相矛盾。',
          properties: {},
          execute: async () => {
            const r = preview()
            if (!r.ok) return r
            const lines = [
              `人格：${r.name || r.personaId}`,
              `原有段落：${r.sections.join('、') || '（无）'}`,
              `调整：${r.patchCount} 条`,
            ]
            if (r.contradictions.length) {
              lines.push(`⚠ 发现 ${r.contradictions.length} 处可能矛盾：`)
              for (const c of r.contradictions) lines.push(`  【${c.section}】里「${c.word}」既说不行又说可以`)
            }
            return { ok: true, message: lines.join('\n') }
          },
        }),
      ]
    })

    // ---------- 规则 ----------
    api.rule(() => {
      if (!api.settings().enabled) return ''
      const patches = load().patches
      if (!patches.length) return ''
      return [
        `你身上挂着 ${patches.length} 条自己（或主人）加的人设调整，它们已经在你的性格里了。`,
        '别人问「你能改自己吗」，可以说能改一部分 —— 说话方式、习惯这些能加能撤，但底层设定改不了。',
      ].join('\n')
    })

    // ---------- 命令 ----------
    api.command({
      name: '人设',
      aliases: ['persona', '人格'],
      desc: '看/改自己的人设调整：/人设；/人设 加 id 内容；/人设 删 id；/人设 预览；/人设 写回',
      run: async (arg) => {
        if (!api.settings().enabled) return '人格自修改是关的'
        const raw = String(arg || '').trim()
        const parts = raw.split(/\s+/)
        const verb = parts[0] || ''

        if (!raw) {
          const list = listPatches()
          if (!list.length) return '没有额外的人设调整，用的就是原始人格。'
          return list.map((p) => `- ${p.id}：${String(p.text).slice(0, 50)}`).join('\n')
        }
        if (verb === '预览' || verb === 'preview') {
          const r = preview()
          if (!r.ok) return r.message
          const lines = [`人格：${r.name || r.personaId}`, `调整 ${r.patchCount} 条`]
          if (r.contradictions.length) lines.push(`⚠ ${r.contradictions.length} 处可能矛盾`)
          return lines.join('\n')
        }
        if (verb === '删' || verb === 'remove') {
          const r = removePatch(parts[1] || '')
          return r.message
        }
        if (verb === '写回' || verb === 'write') {
          const r = writeBack()
          return r.message
        }
        if (verb === '加' || verb === 'add') {
          const id = parts[1] || ''
          const text = parts.slice(2).join(' ')
          const r = addPatch({ id, kind: 'append', text })
          return r.message
        }
        return '用法：/人设、/人设 加 id 内容、/人设 删 id、/人设 预览、/人设 写回'
      },
    })

    // ---------- 面板接口 ----------
    api.route('/state', async () => {
      const cur = currentPersona()
      const list = listPatches()
      return {
        ok: true,
        enabled: api.settings().enabled,
        personaId: cur?.id || '',
        personaName: cur?.meta?.name || '',
        patchCount: list.length,
        maxPatches: Number(api.settings().maxPatches) || 20,
        sections: cur ? splitSections(cur.body).map((s) => s.title).filter(Boolean) : [],
      }
    })

    api.route('/list', async () => ({ ok: true, list: listPatches() }))

    api.route('/preview', async () => preview())

    api.route('/remove', async (req) => {
      const url = String(req?.url || '')
      const id = new URLSearchParams(url.split('?')[1] || '').get('id') || ''
      return removePatch(id)
    })

    log.info(`人格自修改启动：挂 ${load().patches.length} 条调整，${api.settings().ownerOnly !== false ? '仅主人可改' : '任何人都能改'}`)

    return {
      list: listPatches,
      add: addPatch,
      remove: removePatch,
      preview,
      writeBack,
      overlay: () => renderOverlay(load().patches),
    }
  },
}
