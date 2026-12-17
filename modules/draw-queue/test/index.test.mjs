import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import mod from '../index.mjs'

test('index wires add tool, reference image, worker and proactive delivery', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'draw-queue-index-'))
  const sent = []
  const tools = []
  const image = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9, 9])
  const api = {
    dataDir: () => dir,
    settings: () => ({}),
    log: { info() {}, warn() {}, debug() {}, error() {} },
    every() {},
    onDispose() {},
    rule() {},
    context() {},
    command() {},
    tool(factory) { tools.push(...factory({ chat: { chatId: 'private:530934704', kind: 'private', userId: '530934704' }, level: 'full' })) },
    defineTool: (spec) => spec,
    isOwner: () => true,
    use: (id) => (id === 'imagegen' ? { enabled: () => true, generate: async () => image } : null),
    sendText: async (chatId, text) => { sent.push({ chatId, text }) },
    sendSegments: async (chatId, segs) => { sent.push({ chatId, segs }); return true },
    route() {},
    core: {
      hub: { referenceImage: async () => image },
      http: { body: async () => ({}) },
    },
  }
  try {
    mod.setup(api)
    const add = tools.find((t) => t.name === 'draw_queue_add')
    assert.ok(add, 'draw_queue_add should be exposed')
    const r = await add.execute({ prompts: ['第一张猫'], images: ['last'] })
    assert.equal(r.ok, true)
    await new Promise((resolve) => setTimeout(resolve, 100))
    assert.ok(sent.some((x) => x.text?.includes('画好了')))
    assert.ok(sent.some((x) => Array.isArray(x.segs) && x.segs.some((s) => s.type === 'image')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
