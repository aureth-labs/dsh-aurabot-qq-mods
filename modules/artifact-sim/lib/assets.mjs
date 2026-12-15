// 套装别名与配图。模块自带一份模板；插件数据目录里可以放同名文件覆盖。

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export class Notice extends Error {}

function validName(name) {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name !== '.' &&
    name !== '..' &&
    !/[/\\\0]/.test(name)
  )
}

function norm(s) {
  return String(s).replace(/\s+/g, '').toLowerCase()
}

/** 解析一份简单的 CSV：支持引号、逗号，忽略 CR。 */
function parseCsv(text) {
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\n') {
      row.push(field)
      field = ''
      rows.push(row)
      row = []
    } else if (ch !== '\r') field += ch
  }
  if (field || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function listDirs(dir) {
  if (!dir || !existsSync(dir)) return []
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && !e.isSymbolicLink() && validName(e.name))
      .map((e) => e.name)
  } catch {
    return []
  }
}

export class Assets {
  /**
   * @param {string} bundleDir 插件模块目录（其下 assets/ 是自带模板）
   * @param {string} dataDir 模块数据目录；其下 assets/ 与 aliases.csv 可选，存在时覆盖
   */
  constructor(bundleDir, dataDir = '') {
    this.bundleAssets = join(bundleDir, 'assets')
    this.dataAssets = dataDir ? join(dataDir, 'assets') : ''
    this.bundleAliases = join(this.bundleAssets, 'aliases.csv')
    this.dataAliases = dataDir ? join(dataDir, 'aliases.csv') : ''
    this.paths = new Map()
    for (const name of [...listDirs(this.bundleAssets), ...listDirs(this.dataAssets)]) {
      this.paths.set(name, true)
    }
    this.alias = new Map()
    this.cache = new Map()
    for (const name of this.paths.keys()) this.add(name, name)
    const aliasFile = this.dataAliases && existsSync(this.dataAliases) ? this.dataAliases : this.bundleAliases
    try {
      if (existsSync(aliasFile)) {
        let text = readFileSync(aliasFile, 'utf8')
        if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
        for (const row of parseCsv(text)) {
          if (!row.length) continue
          const name = String(row[0] || '').trim()
          if (!validName(name) || name === '套装全名' || name.startsWith('#')) continue
          this.add(name, name)
          for (const token of row.slice(1).join('|').split(/[|｜、，,;；]/)) {
            if (token.trim()) this.add(token, name)
          }
        }
      }
    } catch (error) {
      throw new Notice(`套装表读取失败，请检查 aliases.csv 是否为 UTF-8。${error?.message || ''}`)
    }
  }

  add(key, name) {
    const k = norm(key)
    if (!this.alias.has(k)) this.alias.set(k, new Set())
    this.alias.get(k).add(name)
  }

  resolve(key) {
    const choices = this.alias.get(norm(key))
    if (!choices || choices.size === 0) {
      throw new Notice('未找到套装。例：/刷 魔女，或 /圣遗物 套装')
    }
    if (choices.size > 1) {
      if (choices.has(key)) return key
      throw new Notice('简称重复，请输入全名：' + [...choices].sort().join('、'))
    }
    return [...choices][0]
  }

  /** 某一套装的部位配图：slot(0~4) -> { name, path }。 */
  files(name) {
    if (this.cache.has(name)) return this.cache.get(name)
    const out = {}
    for (const base of [this.bundleAssets, this.dataAssets]) {
      if (!base) continue
      const folder = join(base, name)
      if (!existsSync(folder)) continue
      let entries = []
      try {
        entries = readdirSync(folder, { withFileTypes: true })
      } catch {
        continue
      }
      entries
        .filter((e) => e.isFile() && !e.isSymbolicLink())
        .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
        .forEach((e) => {
          const match = /^([1-5])_(.+)\.(png|webp)$/i.exec(e.name)
          if (!match) return
          const slot = Number(match[1]) - 1
          if (!out[slot]) out[slot] = { name: match[2], path: join(folder, e.name) }
        })
    }
    this.cache.set(name, out)
    return out
  }

  image(name, slot) {
    const hit = this.files(name)[slot]
    return hit ? [hit.name, hit.path] : ['', '']
  }
}
