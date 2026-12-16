// 玩家存档：一个 JSON 文件，按 QQ 号索引。写入用临时文件 + 改名，避免写一半损坏。

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

export class Store {
  constructor(file, log = null) {
    this.file = file
    this.log = log
    this.players = {}
    this.#load()
  }

  #load() {
    if (!existsSync(this.file)) return
    try {
      const data = JSON.parse(readFileSync(this.file, 'utf8'))
      if (data && typeof data === 'object' && data.players && typeof data.players === 'object') {
        this.players = data.players
      }
    } catch (error) {
      // 坏文件先备份再重开，别让整个模块加载失败。
      try {
        const broken = `${this.file}.broken-${Date.now()}`
        renameSync(this.file, broken)
        this.log?.warn?.(`圣遗物存档读取失败，已备份为 ${broken}：${error.message}`)
      } catch {
        this.log?.warn?.(`圣遗物存档读取失败：${error.message}`)
      }
      this.players = {}
    }
  }

  get(qq) {
    return this.players[qq]
  }

  set(qq, player) {
    this.players[qq] = player
    this.save()
  }

  save() {
    mkdirSync(dirname(this.file), { recursive: true })
    const tmp = `${this.file}.tmp-${process.pid}`
    writeFileSync(tmp, JSON.stringify({ players: this.players }), 'utf8')
    renameSync(tmp, this.file)
  }
}
