import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { inspectGameDir, gameDirNotes } from '../lib/launcher.mjs'

function fixture(port = 18099, enabled = true) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-stardew-command-'))
  writeFileSync(join(dir, 'StardewModdingAPI.exe'), '')
  const modDir = join(dir, 'Mods', 'BlindWhaleFarmer')
  mkdirSync(modDir, { recursive: true })
  writeFileSync(join(modDir, 'manifest.json'), '{"Name":"Blind Whale Farmer"}')
  writeFileSync(join(modDir, 'config.json'), JSON.stringify({ McpPort: port, EnableMcp: enabled }))
  return dir
}

test('inspectGameDir：认出 SMAPI、模组和模组配置的端口', () => {
  const dir = fixture(18099, true)
  try {
    const info = inspectGameDir(dir)
    assert.equal(info.exeExists, true)
    assert.equal(info.modInstalled, true)
    assert.equal(info.modPort, 18099)
    assert.equal(info.mcpEnabled, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('inspectGameDir：空目录/不存在的目录不抛错', () => {
  assert.deepEqual(
    { e: inspectGameDir('').exeExists, m: inspectGameDir('').modInstalled, p: inspectGameDir('').modPort },
    { e: false, m: false, p: null },
  )
  assert.equal(inspectGameDir('C:\\no-such-dir-xyz').exeExists, false)
})

test('gameDirNotes：端口不一致、EnableMcp=false 会提示', () => {
  const dir = fixture(18099, false)
  try {
    const notes = gameDirNotes(dir, 18080).join(' ')
    assert.ok(notes.includes('18099'))
    assert.ok(notes.includes('18080'))
    assert.ok(notes.includes('EnableMcp'))
    assert.deepEqual(gameDirNotes(dir, 18099), ['模组 config.json 里的 EnableMcp 是 false，MCP 服务器不会启动。'])
    assert.deepEqual(gameDirNotes('', 18080), [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
