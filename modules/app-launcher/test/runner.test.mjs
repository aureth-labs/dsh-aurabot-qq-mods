// runner.mjs 里跟进程无关的纯函数：解码与 CSV 解析。
// 不碰 tasklist，所以在 ubuntu 的 CI 上也能跑。

import test from 'node:test'
import assert from 'node:assert/strict'

import { decodeTasklist, parseTasklist } from '../lib/runner.mjs'

// 中文系统上 tasklist 按 GBK（代码页 936）写字，不是 UTF-8。
const GBK_BILI = Buffer.from([223, 217, 193, 168, 223, 217, 193, 168, 46, 101, 120, 101]) // 哔哩哔哩.exe

test('中文映像名：GBK 那一份解码能对上白名单里的名字', () => {
  const texts = decodeTasklist(GBK_BILI)
  assert.equal(texts.length, 2, '应该同时给出 utf-8 和 gbk 两种解码')
  assert.ok(texts.some((t) => t.includes('哔哩哔哩.exe')), '至少要有一份能还原出中文名')
})

test('纯 ASCII 输出两种解码结果一致，解析不会重复', () => {
  const raw = Buffer.from('"notepad.exe","4321","Console","1","8,192 K"\r\n', 'utf8')
  const texts = decodeTasklist(raw)
  for (const t of texts) assert.deepEqual(parseTasklist(t), [{ image: 'notepad.exe', pid: 4321 }])
})

test('CSV 解析：带空格的映像名、中文映像名、没有进程时的提示行', () => {
  const text = [
    '"March7th Assistant.exe","1116","Console","1","20,000 K"',
    '"哔哩哔哩.exe","2208","Console","1","60,000 K"',
    '信息: 没有运行的任务匹配指定标准。',
    '',
  ].join('\r\n')
  assert.deepEqual(parseTasklist(text), [
    { image: 'march7th assistant.exe', pid: 1116 },
    { image: '哔哩哔哩.exe', pid: 2208 },
  ])
})
