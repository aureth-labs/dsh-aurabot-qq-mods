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

import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'

import { DIR_RE, ZIP_RE, groupFiles, humanBytes, looksLikeZip, stampOf } from './lib/archive.mjs'
import { helperScript, syncMirror, toMsys } from './lib/git.mjs'
import { ensurePrivateRepo, listRemoteArchives, readRemoteFile } from './lib/gitee.mjs'
import { commitAndPush, createSnapshotFromZip, filterBackupZip, listSnapshots, restoreSnapshot, MODE_LABEL, MODE_PICK_HINT } from './lib/incremental.mjs'
import { createSlimBackup, findPluginRoot } from './lib/backup-child.mjs'

const ID = 'gitee-sync'
/** 分卷合并后 Buffer 的上限。Node 的单个 Buffer 约 2GB，留出余量。 */
const MAX_MERGE = 1900 * 1024 * 1024

export default {
  id: ID,
  name: 'Gitee 备份同步',
  version: '2.0.0',
  api: 2,
  description: 'Gitee 双向备份：拉回、四种恢复模式、按内容分块的增量快照',
  platforms: ['*'],
  navGroup: 'system',
  defaults: {
    owner: '',
    repo: '',
    branch: 'master',
    token: '',
    scopeModules: '',
    autoSnapshot: '17:00',
  },
  settings: [
    { key: 'owner', label: 'Gitee 用户名', type: 'text', placeholder: '如 winston021' },
    { key: 'repo', label: '增量快照仓库名', type: 'text', placeholder: '如 aurabot-backup2-snap' },
    { key: 'branch', label: '分支', type: 'text', placeholder: 'master' },
    { key: 'token', label: '私人令牌（要 repo 权限）', type: 'password', hint: '只存模块设置里，不再依赖面板的「云备份」配置' },
    {
      key: 'scopeModules',
      label: '打包哪些模块状态（留空 = 上次推送的那批）',
      type: 'text',
      placeholder: '用逗号分隔，如 memory,memory-grade,anti-ai',
      hint: '只影响 modules-data 的取舍；模块代码和记忆库永远打包。留空时第一次会扫一遍 modules-data。',
    },
    { key: 'autoSnapshot', label: '每天自动增量推送时间（HH:MM，留空关闭）', type: 'text', placeholder: '17:00', hint: '到点只做增量快照，不打包全量备份。留空则不自动跑。' },
  ],
  panel: 'panel.js',

  setup(api) {
    const log = api.log
    const cleanOf = (v) => String(v ?? '').trim()

    // ---------- 配置 ----------

    /** 只读模块自己的设置：这个模块只做快照，不再依赖面板「云备份」里那份全量备份配置。 */
    function remoteOf() {
      const mine = api.settings() || {}
      const clean = (v) => String(v || '').trim()
      return {
        owner: clean(mine.owner),
        repo: clean(mine.repo),
        branch: clean(mine.branch) || 'master',
        token: clean(mine.token),
        keep: 1,
      }
    }

    function requireRemote() {
      const r = remoteOf()
      if (!r.owner || !r.repo) throw new Error('还没配置快照仓库：到面板「Gitee 备份同步」模块设置里填 Gitee 用户名和快照仓库名')
      if (!r.token) throw new Error('没有可用的 Gitee 令牌：到模块设置里填一个私人令牌（要 repo 权限）')
      if (r.token.includes('*')) throw new Error('模块设置里的令牌是脱敏的：重新填一次明文令牌')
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
    /** 插件数据根目录（api.dataDir() 是 modules-data/gitee-sync）。 */
    const dataRoot = () => join(api.dataDir(), '..', '..')
    const backupScript = fileURLToPath(new URL('./scripts/create-backup.mjs', import.meta.url))
    /** 打包范围主体：第一次推完之后快照里出现的模块状态。
     *  - 主人在设置里填了就以设置里的为准
     *  - 否则沿用上次推成功时记下的那批（写进模块数据目录 scope.json）
     *  - 都没有就扫一遍 data/modules-data，第一次不漏模块 */
    function scopeModules() {
      const mine = String((api.settings() || {}).scopeModules || '').trim()
      if (mine) return { list: mine.split(/[,，\s]+/).filter(Boolean), from: '设置' }
      try {
        const saved = JSON.parse(readFileSync(join(api.dataDir(), 'scope.json'), 'utf8'))
        if (Array.isArray(saved.modules) && saved.modules.length) return { list: saved.modules, from: '上次推送' }
      } catch { /* 还没推过 */ }
      try {
        const list = readdirSync(join(dataRoot(), 'modules-data'), { withFileTypes: true })
          .filter((d) => d.isDirectory() && d.name !== '.aurabot-cache' && !d.name.startsWith('.'))
          .map((d) => d.name)
        return { list, from: '扫描' }
      } catch {
        return { list: [], from: '扫描' }
      }
    }

    function rememberScope(modules) {
      try {
        writeFileSync(join(api.dataDir(), 'scope.json'), JSON.stringify({ modules, at: new Date().toISOString() }, null, 2))
      } catch { /* 记不住不影响这次打包 */ }
    }
    /** 这个模块只操作快照仓库，设置里的 repo 就是快照仓，没有二级概念。 */
    const snapshotRemoteOf = () => remoteOf()
    const snapMirrorDir = (r) => join(homedir(), '.aurabot', 'gitee-snapshots', r.owner, r.repo)
    const readLocalConfig = () => {
      try { return readFileSync(join(dataRoot(), 'config.json'), 'utf8') } catch { return '' }
    }

    // ---------- 读远端 ----------

    /** 远端备份清单（API，不下载）。 */
    async function listRemote() {
      const r = requireRemote()
      const items = await listRemoteArchives({ owner: r.owner, repo: r.repo, token: r.token, limit: 30 })
      return items.filter((x) => DIR_RE.test(x.dir) && ZIP_RE.test(x.zip))
    }

    /** 全量备份已停用，没有备份仓可查。 */
    function hintWhenEmpty() {
      return '全量备份已停用：快照走「快照列表 / 快照恢复」。'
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
      if (!items.length) {
        const r = remoteOf()
        const where = r.owner && r.repo ? `（看的是 ${r.owner}/${r.repo}）` : ''
        return `远端还没有备份${where}。先在面板「云备份」点一次「立即推送」。${hintWhenEmpty()}`
      }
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
    async function pull(key, { restore = false, mode = 'slim' } = {}) {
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
      if (!MODE_LABEL[mode]) throw new Error(`恢复模式不对：${mode}（可选 ${Object.keys(MODE_LABEL).join(' / ')}）`)
      // full 现在也过一遍过滤器：老备份包里塞着 1GB 浏览器资料，全量恢复不该再把它们写回去
      const filtered = filterBackupZip({
        buf, mode,
        currentConfigText: readLocalConfig(),
        currentWorkspaceDir: api.config()?.workspaceDir || '',
        name: zip,
      })
      const result = await backup.stageReceivedBackup(filtered.buf, filtered.name)
      const files = result && result.files ? result.files : null
      log.info(`已从 Gitee 拉回 ${target.dir}（${MODE_LABEL[mode]}，${humanBytes(filtered.buf.length)}${files ? '，' + files + ' 个文件' : ''}）`)
      return {
        ok: true,
        dir: target.dir,
        zip: filtered.name,
        bytes: filtered.buf.length,
        files,
        mode,
        restored: true,
        message: `已拉回 ${stampOf(target.dir)} 的备份（${MODE_LABEL[mode]}，${humanBytes(filtered.buf.length)}）${files ? '，' + files + ' 个文件' : ''}。重启 DSH 后换上。`,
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

    // ---------- 增量快照 ----------

    /** 生成 slim 备份 → 拆块 → 只推新块 + manifest。 */
    async function snapshotCreate() {
      const r = snapshotRemoteOf()
      await ensurePrivateRepo({ owner: r.owner, repo: r.repo, token: r.token })
      const pluginRoot = findPluginRoot()
      if (!pluginRoot) throw new Error('找不到插件安装目录（dsh-aurabot-qq）')
      const scope = scopeModules()
      // 只看「本来有东西」的项：目录不存在、或者目录空的模块，不进包是正常的，报警只会误导
      const hasContent = (rel) => {
        try {
          const full = join(dataRoot(), rel)
          if (!existsSync(full)) return false
          const st = statSync(full)
          return st.isFile() ? st.size > 0 : readdirSync(full).length > 0
        } catch { return false }
      }
      const expect = ['config.json', 'personas', 'persona-look', 'modules', 'memory.sqlite', 'chatlog']
        .filter(hasContent)
        .concat(scope.list.map((id) => `modules-data/${id}`).filter(hasContent))
      log.info(`增量快照：生成瘦身备份（模块 ${scope.list.length} 个，范围来自${scope.from}；跳过媒体、浏览器资料、缓存）…`)
      const made = await createSlimBackup({
        pluginRoot,
        dataRoot: dataRoot(),
        scriptPath: backupScript,
        version: api.version,
        workspaceDir: api.config()?.workspaceDir || '',
        expect,
      })
      if (!made.expectOk) log.warn(`增量快照：这些项在备份里没找到，已跳过：${(made.expectMissing || []).join('、')}`)
      log.info(`增量快照：备份包 ${made.name}（${humanBytes(made.bytes)}，${made.files} 个文件）`)
      if (new Set(scope.list).size) rememberScope(scope.list)
      const mirror = snapMirrorDir(r)
      await syncMirror({
        mirrorDir: mirror, owner: r.owner, repo: r.repo, branch: r.branch,
        token: r.token, helper: helperPath(), onLog: (line) => log.info(line),
      })
      const man = createSnapshotFromZip({
        zipPath: made.file, mirrorDir: mirror, keep: r.keep,
        onLog: (line) => log.info(line),
      })
      await commitAndPush({
        mirrorDir: mirror, remote: r, helper: helperPath(),
        message: `snapshot ${man.id} (${man.totals.files} files, +${man.totals.newChunks} chunks)`,
        onLog: (line) => log.info(line),
      })
      try { rmSync(made.file, { force: true }) } catch { /* 留一份也不影响 */ }
      return {
        ok: true,
        snapshot: man.id,
        files: man.totals.files,
        bytes: man.totals.bytes,
        chunks: man.totals.chunks,
        newChunks: man.totals.newChunks,
        newBytes: man.totals.newBytes,
        scope: scope.list,
        expectMissing: made.expectMissing || [],
        message: `增量快照 ${man.id} 已推送：${man.totals.files} 个文件（${humanBytes(man.totals.bytes)}），新增 ${man.totals.newChunks} 块 / ${humanBytes(man.totals.newBytes)}`
          + (made.expectMissing && made.expectMissing.length ? `\n这些项没进包：${made.expectMissing.join('、')}` : ''),
      }
    }

    async function snapshotList() {
      const r = snapshotRemoteOf()
      const items = await listSnapshots({ readRemoteFile, owner: r.owner, repo: r.repo, token: r.token })
      return { ok: true, items, repo: r.repo, branch: r.branch, scope: scopeModules() }
    }

    async function snapshotRestore(id, mode = 'slim') {
      const r = snapshotRemoteOf()
      const backup = api.lib('core/backup.js')
      if (!backup || typeof backup.stageReceivedBackup !== 'function') throw new Error('这个版本的插件没开放恢复接口')
      const res = await restoreSnapshot({
        mirrorDir: snapMirrorDir(r), remote: r, helper: helperPath(), id, mode,
        currentConfigText: readLocalConfig(),
        currentWorkspaceDir: api.config()?.workspaceDir || '',
        stage: (buf, name) => backup.stageReceivedBackup(buf, name),
        onLog: (line) => log.info(line),
      })
      return {
        ...res,
        message: `已暂存快照 ${id}（${MODE_LABEL[mode]}，${humanBytes(res.bytes)}，${res.files} 个文件）。重启 DSH 后换上。`,
      }
    }

    // ---------- 每日自动增量 ----------

    /** 每天到点只跑增量快照。全量备份已停用，不再打包 1GB 级 zip。 */
    const autoStateFile = () => join(api.dataDir(), 'auto-snapshot.json')
    const autoLastDay = () => {
      try { return String(JSON.parse(readFileSync(autoStateFile(), 'utf8')).day || '') } catch { return '' }
    }
    let autoRunning = false
    /** 每分钟检查一次：到点且当天没跑过就跑。用 every 而不是 later，
     *  模块被文件改动反复重载时不会堆积多个定时器，也不会错过窗口。 */
    api.every(60 * 1000, () => {
      if (autoRunning) return
      const raw = String((api.settings() || {}).autoSnapshot ?? '17:00').trim()
      if (!raw || raw.toLowerCase() === 'off') return
      const m = /^(\d{1,2}):(\d{2})$/.exec(raw)
      if (!m) return
      const target = Number(m[1]) * 60 + Number(m[2])
      const now = new Date()
      const cur = now.getHours() * 60 + now.getMinutes()
      if (cur < target) return
      void runAuto()
    }, 'gitee-sync 每日增量')
    async function runAuto() {
      const today = new Date().toISOString().slice(0, 10)
      if (autoRunning || autoLastDay() === today) return
      autoRunning = true
      try {
        const r = await snapshotCreate()
        writeFileSync(autoStateFile(), JSON.stringify({ day: today, at: new Date().toISOString(), snapshot: r.snapshot }))
        log.info(`每日自动增量完成：${r.snapshot}（新增 ${r.newChunks} 块 / ${humanBytes(r.newBytes)}）`)
      } catch (error) {
        log.warn('每日自动增量失败：' + String(error?.message || error))
      } finally {
        autoRunning = false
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
      desc: '（已停用）全量备份推送',
      async run() {
        return '全量备份已停用：现在只做增量快照。发「快照推送」或到面板「Gitee 备份同步 → 生成并推送」。'
      },
    })

    api.command({
      name: '快照推送',
      aliases: ['增量备份', '快照备份'],
      desc: '生成瘦身备份（模块+记忆，不含媒体）并按内容分块，只推 Gitee 上还没有的块',
      async run() {
        try {
          return (await snapshotCreate()).message
        } catch (error) {
          return '增量快照失败：' + error.message
        }
      },
    })

    api.command({
      name: '快照列表',
      aliases: ['增量列表'],
      desc: '看 Gitee 上的增量快照',
      async run() {
        try {
          const { items, scope } = await snapshotList()
          if (!items.length) return '远端还没有增量快照。发「快照推送」生成第一份。'
          return ['远端增量快照（1 最新）：', ...items.slice(0, 8).map((s, i) =>
            `${i + 1}. ${s.id} · ${humanBytes(s.bytes)} · ${s.files} 个文件 · 新增 ${s.newChunks || 0} 块`),
            '',
            `打包范围：模块代码 + 模块状态（${scope.list.length} 个，来自${scope.from}）+ 人格 + 记忆库 + 聊天流水，不含媒体与浏览器资料。`,
            '恢复：/快照恢复 1 --mode slim --yes（slim / full / config / memory）'].join('\n')
        } catch (error) {
          return '读不到快照：' + error.message
        }
      },
    })

    api.command({
      name: '快照恢复',
      aliases: ['增量恢复'],
      desc: '从增量快照恢复：/快照恢复 1 --mode slim --yes（slim 是默认，只换模块和记忆）',
      async run(arg) {
        const text = String(arg || '').trim()
        if (!/--yes|确认/.test(text)) return '这一步会暂存一份云端快照，重启 DSH 后生效。确认无误请在命令末尾加 --yes。'
        const modeMatch = /--mode\s+(slim|full|config|memory)/i.exec(text)
        const mode = modeMatch ? modeMatch[1].toLowerCase() : 'slim'
        const key = text.replace(/--mode\s+\w+/i, '').replace(/--yes|确认/g, '').trim()
        try {
          const { items } = await snapshotList()
          const item = !key ? items[0] : (/^\d+$/.test(key) ? items[Number(key) - 1] : items.find((x) => x.id.includes(key)))
          if (!item) return '没找到这个快照：先发「快照列表」看看。'
          const r = await snapshotRestore(item.id, mode)
          return r.message + '\n现在重启 DSH，她才会用上这份数据。'
        } catch (error) {
          return '快照恢复失败：' + error.message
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
        snapshot: { repo: r.repo, branch: r.branch },
        mirror: existsSync(join(snapMirrorDir(r), '.git')),
        scope: scopeModules(),
        modes: MODE_LABEL,
        modeHints: MODE_PICK_HINT,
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
      return pull(b?.name || '', { restore: true, mode: b?.mode || 'slim' })
    }), { access: 'panel' })

    api.route('/push', () => guard(async () => ({ ok: false, message: '全量备份已停用，请用「生成并推送增量快照」' })), { access: 'panel' })

    api.route('/snapshot/list', () => guard(snapshotList), { access: 'panel' })
    api.route('/snapshot/create', () => guard(snapshotCreate), { access: 'panel' })
    api.route('/snapshot/restore', async (req) => guard(async () => {
      const b = await body(req)
      return snapshotRestore(b?.id || b?.name || '', b?.mode || 'slim')
    }), { access: 'panel' })

    // 一次性迁移：旧设置把仓库拆成「备份仓 + snapshotRepo」两份，令牌还放在面板云备份里。
    // 现在只认模块设置里的快照仓，把这些值搬过来。用宿主 API 写，避免磁盘改动被内存写回。
    try {
      const mine = api.settings() || {}
      const saved = (api.config()?.backup?.remote) || {}
      const patch = {}
      // 这个模块只做快照：repo 必须是快照仓，不能是旧的全量备份仓。
      const wantRepo = cleanOf(mine.snapshotRepo) || (cleanOf(saved.repo) ? cleanOf(saved.repo) + '-snap' : '')
      if (wantRepo && cleanOf(mine.repo) !== wantRepo) patch.repo = wantRepo
      if (!cleanOf(mine.branch)) patch.branch = cleanOf(saved.branch) || 'master'
      if (!cleanOf(mine.token) && cleanOf(saved.token) && !cleanOf(saved.token).includes('*')) patch.token = cleanOf(saved.token)
      if (Object.keys(patch).length) {
        api.saveSettings(patch)
        log.info(`已迁移快照仓设置到模块：${Object.keys(patch).join('、')}（不再依赖面板「云备份」配置）`)
      }
    } catch (error) {
      log.warn('迁移快照仓设置失败：' + String(error?.message || error))
    }

    // 全量备份停用：不再提供自动/手动全量推送入口，只保留增量。
    // 关键：必须在宿主内用 api.setConfig 关掉 backup.remote.enabled——
    // 只改磁盘上的 config.json 会被运行中的内存配置在下次保存时写回 true。
    // setConfig 走宿主的 publishConfig，会同时更新内存、落盘并重排全量定时器。
    try {
      if (api.config()?.backup?.remote?.enabled) {
        api.setConfig((cfg) => ({ ...cfg, backup: { ...(cfg.backup || {}), remote: { ...(cfg.backup?.remote || {}), enabled: false } } }))
        log.info('已关闭全量云备份（backup.remote.enabled=false），只保留每日增量快照')
      }
    } catch (error) {
      log.warn('关闭全量云备份失败：' + String(error?.message || error))
    }
    log.info('Gitee 备份同步模块已就绪：快照仓 ' + (snapshotRemoteOf().owner || '?') + '/' + (snapshotRemoteOf().repo || '?') + '；命令「快照推送 / 快照列表 / 快照恢复」；全量备份已停用，每天自动只做增量')

    return {
      list: listRemote,
      pull,
      push: async () => ({ ok: false, message: '全量备份已停用：现在只做增量快照（命令「快照推送」，或面板「生成并推送」）' }),
      dispose() { /* api.later 由宿主托管，不需要手动清理 */ },
    }
  },
}
