// 加载、卸载、看显存，三件事都在这儿编排。
// 状态只记一行：现在装着哪个档位、什么时候装的。文件没了就当没装。
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fillTemplate, runCommand } from './exec.mjs'
import { describeProfiles, parseProfiles, pickProfile } from './profile.mjs'
import { bestGpu, canFit, describeSmi, parseSmi } from './vram.mjs'

const STATE_FILE = 'state.json'

export function readState(api) {
  try {
    const file = join(api.dataDir(), STATE_FILE)
    if (!existsSync(file)) return { loaded: null }
    const data = JSON.parse(readFileSync(file, 'utf8'))
    return { loaded: data?.loaded ?? null }
  } catch {
    return { loaded: null }
  }
}

export function writeState(api, state) {
  try {
    const dir = api.dataDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, STATE_FILE), JSON.stringify({ loaded: state.loaded ?? null }, null, 2))
  } catch (error) {
    api.log?.warn?.(`[voice-model-runtime] 状态没写进去：${error.message}`)
  }
}

/** 读一眼显存，读不到就返回空表，不当成错误 */
export async function queryVram(settings = {}) {
  const command = String(settings.smiCommand || '').trim()
  if (!command || settings.smiEnabled === false) return []
  try {
    const { stdout } = await runCommand(command, { timeoutMs: 15000 })
    return parseSmi(stdout)
  } catch (error) {
    return []
  }
}

export async function status(api) {
  const settings = api.settings() || {}
  const rows = await queryVram(settings)
  const state = readState(api)
  const headroom = Number(settings.headroomMiB) || 512
  const lines = [describeSmi(rows, headroom)]
  lines.push(state.loaded ? `现在装着：${state.loaded.name}（${state.loaded.since}）` : '现在没装任何档位')
  return { rows, loaded: state.loaded, message: lines.join('\n') }
}

export async function listProfiles(api) {
  const settings = api.settings() || {}
  const profiles = parseProfiles(settings.profiles)
  return { profiles, message: describeProfiles(profiles) }
}

/**
 * 装载一个档位。
 * 先看显存够不够，不够就直说，不硬装——硬装的结果就是一路爆。
 */
export async function load(api, name, options = {}) {
  const settings = api.settings() || {}
  const profiles = parseProfiles(settings.profiles)
  if (profiles.length === 0) return { ok: false, message: describeProfiles(profiles) }

  const target = name ? pickProfile(profiles, name) : null
  if (name && !target) {
    return { ok: false, message: `没这个档位：${name}\n有这些：\n${describeProfiles(profiles)}` }
  }

  const rows = await queryVram(settings)
  const gpu = bestGpu(rows)
  const headroom = Number(settings.headroomMiB) || 512

  let chosen = target
  if (!chosen) {
    // 没点名就自己挑装得下的最大的那个
    const sorted = profiles.slice().sort((a, b) => b.vramMiB - a.vramMiB)
    chosen = gpu ? sorted.find((p) => canFit(p.vramMiB, gpu.freeMiB, headroom)) || null : sorted[0]
    if (!chosen) {
      return {
        ok: false,
        message: `哪个都装不下：${describeSmi(rows, headroom)}\n最小的档要 ${Math.min(...profiles.map((p) => p.vramMiB))} MB`,
      }
    }
  }

  if (gpu && !canFit(chosen.vramMiB, gpu.freeMiB, headroom) && options.force !== true) {
    return {
      ok: false,
      message: `装不下 ${chosen.name}：要 ${chosen.vramMiB} MB，${describeSmi(rows, headroom)}\n要不要先卸载，或者换小一档？`,
    }
  }

  const template = String(chosen.loadCommand || settings.loadCommand || '').trim()
  if (!template) {
    return { ok: false, message: '这个档位没配加载命令：面板「加载命令」里写一条，用 {model} {path} {port}' }
  }

  const previous = readState(api).loaded
  if (previous && previous.name !== chosen.name && settings.unloadBeforeLoad !== false) {
    const dropped = await unload(api)
    if (!dropped.ok) return { ok: false, message: '先卸旧的没卸成：' + dropped.message }
  }

  const command = fillTemplate(template, {
    model: chosen.name,
    path: chosen.path,
    port: settings.port ?? '',
  })

  try {
    await runCommand(command, { timeoutMs: Number(settings.loadTimeoutMs) || 120000 })
  } catch (error) {
    return { ok: false, message: `加载失败：${error.message}` }
  }

  const since = new Date().toLocaleString('zh-CN', { hour12: false })
  writeState(api, { loaded: { name: chosen.name, path: chosen.path, since } })
  return {
    ok: true,
    profile: chosen,
    message: `装上了：${chosen.name}（约 ${chosen.vramMiB} MB）${previous ? '，先把 ' + previous.name + ' 卸了' : ''}`,
  }
}

/** 卸载。没装也当成功，免得反复报错。 */
export async function unload(api) {
  const settings = api.settings() || {}
  const state = readState(api)
  if (!state.loaded) return { ok: true, message: '本来就没装着东西' }

  const profiles = parseProfiles(settings.profiles)
  const profile = pickProfile(profiles, state.loaded.name)
  const template = String(profile?.unloadCommand || settings.unloadCommand || '').trim()
  if (!template) {
    writeState(api, { loaded: null })
    return { ok: true, message: `忘了 ${state.loaded.name} 的卸载命令，只把记录清了；显存要真释放得自己来一下` }
  }

  const command = fillTemplate(template, {
    model: state.loaded.name,
    path: state.loaded.path || '',
    port: settings.port ?? '',
  })
  try {
    await runCommand(command, { timeoutMs: Number(settings.unloadTimeoutMs) || 60000 })
  } catch (error) {
    return { ok: false, message: `卸载失败：${error.message}` }
  }
  writeState(api, { loaded: null })
  return { ok: true, message: `卸了：${state.loaded.name}` }
}
