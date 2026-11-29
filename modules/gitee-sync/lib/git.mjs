/**
 * 跑 git：只为本模块服务，不碰插件的 git 封装。
 *
 * 为什么要自己写一份认证：这台机器（以及很多装了 Git for Windows 的机器）在
 * system gitconfig 里有 `credential.helper=manager`，Git Credential Manager 会缓存
 * 一个旧的 Gitee 令牌并抢先回答，插件用 `GIT_CONFIG_COUNT` 追加的 helper 抢不过它，
 * 于是「令牌明明是对的」却报 401 / Incorrect username or password。
 * 解法是先把 helper 列表清空（`-c credential.helper=` 空值即清空），再挂自己的脚本。
 *
 * 安全约定：令牌只走环境变量，不进命令行参数、不进 .git/config、不进脚本文件；
 * 任何回给主人的输出都过 redact。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'

/** `C:\Users\x\y` → `/c/Users/x/y`：git 的 sh 只认 MSYS 路径。 */
export function toMsys(p) {
  const s = String(p || '').replace(/\\/g, '/')
  const m = /^([A-Za-z]):\/(.*)$/.exec(s)
  if (m) return `/${m[1].toLowerCase()}/` + m[2].replace(/^\/+/, '').replace(/\/{2,}/g, '/')
  return s.replace(/\/{2,}/g, '/')
}

/**
 * 凭据助手脚本内容。
 * 用户名也从环境变量取，脚本本身不含任何账号信息，被看到也没关系。
 */
export function helperScript() {
  return [
    '#!/bin/sh',
    '[ "$1" = "get" ] || exit 0',
    'echo "username=$AURABOT_GITEE_USER"',
    'echo "password=$AURABOT_GITEE_TOKEN"',
    '',
  ].join('\n')
}

/** 把令牌从任何输出里抹掉（git 有时会把 URL 原样回显）。 */
export function redact(text, token) {
  const s = String(text ?? '')
  if (!token) return s
  return s.split(String(token)).join('***')
}

/**
 * 干净的 git 环境：去掉可能把 GIT_CONFIG_COUNT 带进来的变量，
 * 免得插件先前设的那套 helper 和本模块的混在一起。
 */
function gitEnv({ user, token }) {
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^GIT_CONFIG_(COUNT|KEY_|VALUE_)/.test(key)) delete env[key]
  }
  delete env.GIT_ASKPASS
  delete env.SSH_ASKPASS
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_AUTHOR_NAME = 'Aurabot'
  env.GIT_AUTHOR_EMAIL = 'aurabot@localhost'
  env.GIT_COMMITTER_NAME = 'Aurabot'
  env.GIT_COMMITTER_EMAIL = 'aurabot@localhost'
  env.AURABOT_GITEE_USER = String(user || 'oauth2')
  env.AURABOT_GITEE_TOKEN = String(token || '')
  return env
}

/**
 * 跑一条 git 命令。
 * @returns {Promise<{code:number, out:string, err:string}>} 不抛异常，由调用方判断
 */
export function runGit(args, { cwd, user, token, helper, timeoutMs = 30 * 60 * 1000 } = {}) {
  return new Promise((resolve) => {
    // 空值先清空 helper 列表（洗掉 Git Credential Manager 的旧缓存），再挂自己的脚本
    const prefix = helper ? ['-c', 'credential.helper=', '-c', `credential.helper=!${helper}`] : []
    let child
    try {
      child = spawn('git', [...prefix, ...args], {
        cwd,
        windowsHide: true,
        env: gitEnv({ user, token }),
      })
    } catch (error) {
      resolve({ code: -1, out: '', err: `起不来 git：${redact(error?.message, token)}` })
      return
    }
    let out = ''
    let err = ''
    let settled = false
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve({ code, out: redact(out, token), err: redact(err, token) })
    }
    const timer = setTimeout(() => {
      try { child.kill() } catch { /* 已经退了 */ }
      err += '\n超时：半小时还没跑完，可能网太慢或仓库太大'
      finish(-1)
    }, timeoutMs)
    child.stdout?.on('data', (d) => { out += d })
    child.stderr?.on('data', (d) => { err += d })
    child.on('error', (error) => {
      err += String(error?.code === 'ENOENT' ? '这台电脑没装 git' : error?.message || error)
      finish(-1)
    })
    child.on('close', (code) => finish(code ?? -1))
  })
}

/** 把 git 的原始报错翻译成人话。 */
export function humanGit(result, what) {
  const text = `${result?.err || ''}${result?.out || ''}`
  if (/ENOENT|不是内部或外部命令|command not found/i.test(text)) {
    return `这台电脑没装 git（${what}需要它）。装一个再试：https://git-scm.com/downloads`
  }
  if (/could not read Username|terminal prompts disabled|Authentication failed/i.test(text)) {
    return `Gitee 认证没过（${what}）：多半是令牌失效或没勾 repo 权限，去 Gitee 设置 → 私人令牌重新生成一个，填进面板「云备份」里再试`
  }
  if (/not found|does not appear to be a git repository|repository.*not.*exist/i.test(text)) {
    return `Gitee 上找不到这个仓库（${what}）：确认用户名和仓库名没写错`
  }
  if (/Could not resolve host|unable to access|Failed to connect|timed out/i.test(text)) {
    return `连不上 Gitee（${what}）：检查网络或代理`
  }
  const detail = (result?.err || '').trim().split('\n').filter(Boolean).slice(-2).join('；')
  return `${what}失败${detail ? '：' + detail : ''}`
}

/**
 * 把远端拉成一个本地镜像目录（浅克隆，只留最新一次提交）。
 * 已有镜像时原地增量更新；仓库地址变了就重建。
 */
export async function syncMirror({ mirrorDir, owner, repo, branch, token, helper, onLog = () => {} }) {
  const url = `https://gitee.com/${owner}/${repo}.git`
  const git = (args) => runGit(args, { cwd: mirrorDir, user: owner, token, helper })
  const gitDir = join(mirrorDir, '.git')

  mkdirSync(mirrorDir, { recursive: true })

  if (existsSync(gitDir)) {
    const cur = await git(['remote', 'get-url', 'origin'])
    const same = cur.code === 0 && String(cur.out).trim() === url
    if (!same) rmSync(mirrorDir, { recursive: true, force: true })
  }
  if (!existsSync(gitDir)) mkdirSync(mirrorDir, { recursive: true })

  if (!existsSync(gitDir)) {
    onLog('初始化本地镜像目录…')
    let r = await git(['init', '-q', '-b', branch])
    if (r.code !== 0) throw new Error(humanGit(r, '初始化镜像'))
    r = await git(['remote', 'add', 'origin', url])
    if (r.code !== 0) throw new Error(humanGit(r, '设置远端'))
  } else {
    await git(['remote', 'set-url', 'origin', url])
  }

  onLog(`从 Gitee 拉取 ${owner}/${repo}（${branch}）…`)
  let r = await git(['fetch', '--depth', '1', '--no-tags', '--force', 'origin', branch])
  if (r.code !== 0) {
    // 浅仓库偶尔会因远端历史被重置而 fetch 失败，退回重建一次
    onLog('增量更新失败，重建镜像…')
    rmSync(mirrorDir, { recursive: true, force: true })
    mkdirSync(mirrorDir, { recursive: true })
    let again = await git(['init', '-q', '-b', branch])
    if (again.code !== 0) throw new Error(humanGit(again, '初始化镜像'))
    again = await git(['remote', 'add', 'origin', url])
    if (again.code !== 0) throw new Error(humanGit(again, '设置远端'))
    r = await git(['fetch', '--depth', '1', '--no-tags', '--force', 'origin', branch])
    if (r.code !== 0) throw new Error(humanGit(r, '拉取备份仓'))
  }

  r = await git(['reset', '--hard', 'FETCH_HEAD'])
  if (r.code !== 0) throw new Error(humanGit(r, '切换到最新提交'))
  await git(['clean', '-fd', '-q'])
  return { ok: true }
}
