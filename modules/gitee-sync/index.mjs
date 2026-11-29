/**
 * gitee-sync —— 让 Gitee 云备份变成双向
 *
 * 插件自带的面板只有「推」：备份每天推到 Gitee 私有仓库，但面板不提供「从 Gitee 拉回来」
 * （那条路只有 WebDAV 有）。这个模块补上另一头：
 *
 *   备份列表           看远端有哪些备份（只调 API，不下文件）
 *   备份拉取 <n>       把第 n 份备份下载到本机 backups/（不生效）
 *   备份恢复 <n> --yes 下载并暂存，重启 DSH 后换上
 *   备份推送           把本机最新备份推到 Gitee
 *
 * 契约：扩展接口 v1；capabilities = network（Gitee API）+ filesystem（镜像与 zip）
 *       + process（本机 git）+ plugin-config（读面板里的云备份配置）
 *       + plugin-internals（复用 core/backup.js 的恢复流程，不自己解压覆盖数据）。
 * 安全：令牌只在内存与环境变量里，不写命令行、不写 .git/config、不写脚本文件；
 *       恢复是破坏性操作，命令必须带 --yes，面板必须点确认。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'

import { DIR_RE, ZIP_RE, groupFiles, humanBytes, looksLikeZip, stampOf } from './lib/archive.mjs'
import { helperScript, syncMirror, toMsys } from './lib/git.mjs'
import { listRemoteArchives } from './lib/gitee.mjs'

const ID = 'gitee-sync'
/** 分卷合并后 Buffer 的上限。Node 的单个 Buffer 约 2GB，留出余量。 */
const MAX_MERGE = 1900 * 1024 * 1024

export default {
  id: ID,
  name: 'Gitee 备份同步',
  version: '1.0.0',
  api: 1,
  description: '从 Gitee 私有仓库拉回备份并恢复，补上插件只能推不能拉的另一半',
  navGroup: 'system',
  defaults: {
    owner: '',
    repo: '',
    branch: '',
    token: '',
  },
  settings: [
    { key: 'owner', label: 'Gitee 用户名（留空沿用云备份设置）', type: 'text', placeholder: '如 winston021' },
    { key: 'repo', label: '仓库名（留空沿用云备份设置）', type: 'text', placeholder: '如 aurabot-backup' },
    { key: 'branch', label: '分支（留空用 master）', type: 'text', placeholder: 'master' },
    { key: 'token', label: '令牌（留空沿用云备份设置）', type: 'password', hint: '只有面板里的令牌读不到时才需要在这里补一份' },
  ],
  panel: 'panel.js',

  setup(api) {
    const log = api.log

    /**
     * 插件的备份会把 config.json 原样打进 zip，里面是 SnowLuma 密码、各家 apiKey、
     * 登录 cookie 和云备份令牌。打过脱敏补丁后这些字段在包里变成占位符、
     * 恢复时再用本机现值补回。插件升级会覆盖补丁，所以每次启动查一次。
     */
    const secretPatch = () => {
      try {
        return readFileSync(join(api.root, 'src', 'core', 'backup.js'), 'utf8').includes('AURABOT-SECRET-REDACT')
      } catch {
        return null
      }
    }
    if (secretPatch() === false) {
      log.warn('备份脱敏补丁没生效：现在打包会把密钥明文带进去。跑一遍 modules/gitee-sync/scripts/apply-secret-patch.mjs，再重启 DSH')
    }

    // ---------- 配置 ----------

    /** 面板「云备份」里填的那份 Gitee 配置；令牌被脱敏时用模块设置里的。 */
    function remoteOf() {
      const cfg = api.config() || {}
      const saved = (cfg.backup && cfg.backup.remote) || {}
      const mine = api.settings() || {}
      const pick = (a, b, fallback = '') => (String(a || '').trim() || String(b || '').trim() || fallback).trim()
      const owner = pick(mine.owner, saved.owner)
      const repo = pick(mine.repo, saved.repo)
      const branch = pick(mine.branch, saved.branch, 'master')
      let token = String(saved.token || '')
      // 宿主给面板回显的配置可能把令牌换成 ***，这种情况必须用模块自己存的那份
      if (!token || token.includes('*')) token = String(mine.token || '')
      return { owner, repo, branch, token, keep: Number(saved.keep) || 7 }
    }

    function requireRemote() {
      const r = remoteOf()
      if (!r.owner || !r.repo) throw new Error('还没配置 Gitee 仓库：面板「云备份」里填好用户名和仓库名，或在模块设置里补上')
      if (!r.token) throw new Error('没有可用的 Gitee 令牌：面板「云备份」里填一个（要 repo 权限），或在模块设置里补上')
      if (r.token.includes('*')) throw new Error('读到的令牌是脱敏的：在模块设置里单独填一次令牌')
      return r
    }

    /** 凭据助手脚本：内容固定，账号和令牌都从环境变量取。 */
    function helperPath() {
      const file = join(api.dataDir(), 'cred.sh')
      const body = helperScript()
      let current = ''
      try { current = readFileSync(file, 'utf8') } catch { /* 还没写过 */ }
      if (current !== body) writeFileSync(file, body, { mode: 0o700 })
      return toMsys(file)
    }

    /**
     * 镜像和下载目录都放在插件数据目录**外面**。
     * 插件的备份会把整个数据目录打进 zip（modules-data 也在内），
     * 1.7G 的镜像放在里面会让每次备份白白翻一倍。
     */
    const mirrorDir = () => join(homedir(), '.aurabot', 'gitee-mirror')
    const downloadDir = () => join(homedir(), '.aurabot', 'downloads')

    // ---------- 读远端 ----------

    /** 远端备份清单（API，不下载）。 */
    async function listRemote() {
      const r = requireRemote()
      const items = await listRemoteArchives({ owner: r.owner, repo: r.repo, token: r.token, limit: 30 })
      return items.filter((x) => DIR_RE.test(x.dir) && ZIP_RE.test(x.zip))
    }

    /** 序号（1 = 最新）或日期片段 → 备份条目。 */
    function pick(items, key) {
      const k = String(key || '').trim()
      if (!k || k === 'latest' || k === '最新') return items[0] || null
      const n = Number(k)
      if (Number.isInteger(n) && n >= 1 && n <= items.length) return items[n - 1]
      const hit = items.find((x) => x.dir.includes(k))
      return hit || null
    }

    function describe(items) {
      if (!items.length) return '远端还没有备份。先在面板「云备份」点一次「立即推送」。'
      const lines = items.slice(0, 8).map((x, i) => {
        const parts = x.parts.length > 1 ? `，${x.parts.length} 卷` : ''
        const bad = x.complete === false ? '（分卷不全，不能恢复）' : ''
        return `${i + 1}. ${stampOf(x.dir)} · ${x.zip.startsWith('aurabot-config-') ? '仅配置' : '完整备份'}${parts}${bad}`
      })
      return ['远端备份（1 最新）：', ...lines,
        items.length > 8 ? `…… 还有 ${items.length - 8} 份` : '',
        '',
        '发「备份恢复 1 --yes」把第 1 份换到这台电脑上（会覆盖现有数据）。'].filter(Boolean).join('\n')
    }

    // ---------- 拉取 ----------

    /** 把镜像里某份备份的分卷合并成一个 zip 的 Buffer。 */
    function mergeArchive(target) {
      const dir = join(mirrorDir(), 'backups', target.dir)
      if (!existsSync(dir)) throw new Error(`本地镜像里没有 ${target.dir}：重新拉一次（可能刚被远端清理）`)
      const [found] = groupFiles(target.dir, readdirSync(dir))
      if (!found) throw new Error('这个文件夹里没有可用的备份文件')
      if (found.complete === false) throw new Error('分卷不全（缺 part' + (found.missing || []).join('、part') + '），合并会得到坏包')

      let total = 0
      const buffers = []
      for (const name of found.parts) {
        const full = join(dir, name)
        total += statSync(full).size
        if (total > MAX_MERGE) throw new Error(`这份备份合并后有 ${humanBytes(total)}，超出单次恢复上限（2GB 内），请到面板「备份」页直接导入 zip`)
        buffers.push(readFileSync(full))
      }
      const buf = buffers.length === 1 ? buffers[0] : Buffer.concat(buffers, total)
      if (!looksLikeZip(buf)) throw new Error('合并出来的不是 zip（文件可能在推送时被截断），换一份试试')
      return { buf, zip: found.zip }
    }

    /** 拉一次镜像（含 git 认证修正）。 */
    async function refresh(onLog = () => {}) {
      const r = requireRemote()
      await syncMirror({
        mirrorDir: mirrorDir(), owner: r.owner, repo: r.repo, branch: r.branch,
        token: r.token, helper: helperPath(), onLog,
      })
      return r
    }

    /**
     * 拉回一份备份。
     * restore=false：只把 zip 落到模块自己的目录，方便主人手动导入，不动 pending，重启也不会换数据。
     * restore=true ：交给插件的暂存流程，重启 DSH 后正式换上。
     */
    async function pull(key, { restore = false } = {}) {
      const items = await listRemote()
      const target = pick(items, key)
      if (!target) throw new Error('没找到这份备份：先发「备份列表」看看现在有什么')
      await refresh((line) => log.info(line))
      const { buf, zip } = mergeArchive(target)

      if (!restore) {
        const outDir = downloadDir()
        mkdirSync(outDir, { recursive: true })
        const out = join(outDir, zip)
        writeFileSync(out, buf)
        log.info(`已下载 ${target.dir} 到 ${out}（${humanBytes(buf.length)}）`)
        return {
          ok: true,
          dir: target.dir,
          zip,
          bytes: buf.length,
          path: out,
          restored: false,
          message: `已下载到本机：${out}（${humanBytes(buf.length)}）。要恢复就把它拖进面板「备份」页，或发「备份恢复 ${key || 1} --yes」。`,
        }
      }

      const backup = api.lib('core/backup.js')
      if (!backup || typeof backup.stageReceivedBackup !== 'function') {
        throw new Error('这个版本的插件没开放恢复接口（api.lib core/backup.js），升级 Aurabot 到 1.3.0 以上再试')
      }
      const result = await backup.stageReceivedBackup(buf, zip)
      const files = result && result.files ? result.files : null
      log.info(`已从 Gitee 拉回 ${target.dir}（${humanBytes(buf.length)}${files ? '，' + files + ' 个文件' : ''}）`)
      return {
        ok: true,
        dir: target.dir,
        zip,
        bytes: buf.length,
        files,
        restored: true,
        message: `已拉回 ${stampOf(target.dir)} 的备份（${humanBytes(buf.length)}）${files ? '，' + files + ' 个文件' : ''}。重启 DSH 后换上。`,
      }
    }

    // ---------- 推送 ----------

    /**
     * 复用插件的推送流程（分卷、保留份数、私有性校验都在里面），
     * 只把它调 git 的那一步换掉：清空 helper 列表 + 挂我们的脚本，
     * 否则 Git Credential Manager 会用缓存的旧令牌抢答。
     */
    async function push() {
      const r = requireRemote()
      const mod = api.lib('core/backup-push.js')
      if (!mod || typeof mod.pushBackup !== 'function') throw new Error('这个版本的插件没开放推送接口，升级 Aurabot 再试')
      const helper = helperPath()
      const original = mod.pushHooks.spawn
      mod.pushHooks.spawn = (command, args, opts) => {
        const env = { ...(opts && opts.env) }
        for (const k of Object.keys(env)) {
          if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(k)) delete env[k]
        }
        env.AURABOT_GITEE_USER = r.owner
        env.AURABOT_GITEE_TOKEN = r.token
        return spawn(command, ['-c', 'credential.helper=', '-c', `credential.helper=!${helper}`, ...args], { ...opts, env })
      }
      try {
        const remote = { ...(api.config()?.backup?.remote || {}), provider: 'gitee', owner: r.owner, repo: r.repo, branch: r.branch, token: r.token }
        const res = await mod.pushBackup(remote, { version: api.version })
        return { ok: true, message: res.message || '推送完成' }
      } finally {
        mod.pushHooks.spawn = original
      }
    }

    // ---------- 命令 ----------

    api.command({
      name: '备份列表',
      aliases: ['云备份列表', 'gitee列表'],
      desc: '看 Gitee 私有仓库里有哪些备份',
      async run() {
        try {
          return describe(await listRemote())
        } catch (error) {
          return '读不到远端备份：' + error.message
        }
      },
    })

    api.command({
      name: '备份拉取',
      aliases: ['云备份拉取'],
      desc: '把 Gitee 上的备份下载到本机（不覆盖数据）：/备份拉取 1',
      async run(arg) {
        try {
          const r = await pull(arg)
          return r.message
        } catch (error) {
          return '拉取失败：' + error.message
        }
      },
    })

    api.command({
      name: '备份恢复',
      aliases: ['云备份恢复'],
      desc: '用 Gitee 上的备份覆盖本机数据（要带 --yes）：/备份恢复 1 --yes',
      async run(arg) {
        const text = String(arg || '').trim()
        if (!/--yes|确认/.test(text)) {
          return '这一步会用云端备份覆盖这台电脑上的配置、记忆和会话。\n确认无误就把命令再发一次，末尾加 --yes：/备份恢复 ' + (text || '1') + ' --yes'
        }
        const key = text.replace(/--yes|确认/g, '').trim()
        try {
          const r = await pull(key, { restore: true })
          return r.message + '\n现在重启 DSH，她才会用上这份数据。'
        } catch (error) {
          return '恢复失败：' + error.message
        }
      },
    })

    api.command({
      name: '备份推送',
      aliases: ['云备份推送'],
      desc: '把本机最新备份推到 Gitee 私有仓库',
      async run() {
        try {
          const r = await push()
          return r.message
        } catch (error) {
          return '推送失败：' + error.message
        }
      },
    })

    // ---------- 面板接口 ----------

    const guard = async (fn) => {
      try {
        return await fn()
      } catch (error) {
        const message = String(error?.message || error)
        log.warn('gitee-sync：' + message)
        return { ok: false, message }
      }
    }

    const body = async (req) => (api.core.http?.body ? api.core.http.body(req) : Promise.resolve({}))

    api.route('/state', () => guard(async () => {
      const r = remoteOf()
      const backup = api.lib('core/backup.js')
      const local = backup && typeof backup.listBackups === 'function' ? backup.listBackups() : []
      const pending = backup && typeof backup.pendingRestore === 'function' ? backup.pendingRestore() : null
      return {
        ok: true,
        remote: { owner: r.owner, repo: r.repo, branch: r.branch, hasToken: Boolean(r.token) },
        mirror: existsSync(join(mirrorDir(), '.git')),
        secretPatch: secretPatch(),
        local: local.slice(0, 10),
        pending: pending ? { files: pending.files, createdAt: pending.createdAt } : null,
      }
    }), { access: 'panel' })

    api.route('/list', () => guard(async () => ({ ok: true, items: await listRemote() })), { access: 'panel' })

    api.route('/pull', async (req) => guard(async () => {
      const b = await body(req)
      return pull(b?.name || '')
    }), { access: 'panel' })

    api.route('/restore', async (req) => guard(async () => {
      const b = await body(req)
      return pull(b?.name || '', { restore: true })
    }), { access: 'panel' })

    api.route('/push', () => guard(push), { access: 'panel' })

    log.info('Gitee 备份同步模块已就绪：命令「备份列表 / 备份拉取 / 备份恢复 / 备份推送」')

    return {
      list: listRemote,
      pull,
      push,
      dispose() { /* 无定时器、无长连接，不需要收尾 */ },
    }
  },
}
