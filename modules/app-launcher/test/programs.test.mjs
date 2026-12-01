// 白名单解析的单元测试：不启动任何进程，只喂文本看结果。
// 跑法：node --test modules/app-launcher/test/programs.test.mjs

import assert from 'node:assert/strict'
import test from 'node:test'
import { describeList, findEntry, imagesOf, parseAllowList, tokenize } from '../lib/programs.mjs'
import { parseTasklist } from '../lib/runner.mjs'

const noExists = () => true

test('正常一行：带引号的路径 + 固定参数', () => {
  const { entries, errors } = parseAllowList('微信 = "C:\\Program Files\\Tencent\\WeChat\\WeChat.exe" -silent', { exists: noExists })
  assert.deepEqual(errors, [])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].alias, '微信')
  assert.equal(entries[0].exe, 'C:\\Program Files\\Tencent\\WeChat\\WeChat.exe')
  assert.equal(entries[0].image, 'wechat.exe')
  assert.deepEqual(entries[0].args, ['-silent'])
  assert.equal(entries[0].cwd, 'C:\\Program Files\\Tencent\\WeChat')
})

test('注释、空行、等号两边空格', () => {
  const text = ['# 注释', '// 也是注释', '', '  游戏   =   "D:\\Games\\a.exe"  ', '编辑器="C:\\b.exe"'].join('\n')
  const { entries, errors } = parseAllowList(text, { exists: noExists })
  assert.deepEqual(errors, [])
  assert.deepEqual(entries.map((e) => e.alias), ['游戏', '编辑器'])
  assert.deepEqual(entries[0].args, [])
})

test('别名重复只留第一条', () => {
  const text = ['微信 = "C:\\a\\WeChat.exe"', '微信 = "C:\\b\\WeChat.exe"'].join('\n')
  const { entries, errors } = parseAllowList(text, { exists: noExists })
  assert.equal(entries.length, 1)
  assert.match(errors[0], /重复/)
})

test('相对路径、缺等号、缺路径都报错且不进白名单', () => {
  const { entries, errors } = parseAllowList(['微信=WeChat.exe', '没有等号', '游戏 = '].join('\n'), { exists: noExists })
  assert.equal(entries.length, 0)
  assert.equal(errors.length, 3)
  assert.match(errors[0], /路径要写完整/)
})

test('.bat 与解释器被拒（不给命令行口子）', () => {
  const { entries, errors } = parseAllowList([
    '脚本 = "C:\\tools\\run.bat"',
    '终端 = "C:\\Windows\\System32\\cmd.exe" /c whoami',
    '写脚本 = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -c calc',
    '节点 = "C:\\Program Files\\nodejs\\node.exe" evil.js',
  ].join('\n'), { exists: noExists })
  assert.equal(entries.length, 0)
  assert.equal(errors.length, 4)
})

test('双引号没闭合', () => {
  const { errors } = parseAllowList('微信 = "C:\\a\\WeChat.exe', { exists: noExists })
  assert.match(errors[0], /双引号没闭合/)
})

test('exe 不在只提示不拦', () => {
  const { entries, errors, warnings } = parseAllowList('游戏 = "D:\\Games\\gone.exe"', { exists: () => false })
  assert.deepEqual(errors, [])
  assert.equal(entries.length, 1)
  assert.equal(entries[0].missing, true)
  assert.match(warnings[0], /exe 现在不在这个位置/)
})

test('别名太长/带空格被拒', () => {
  const longAlias = '这个别名实在是太长了根本放不下这个别名实在是太长了根本放不下这个别名太长了'
  assert.equal(longAlias.length > 32, true)
  const { errors } = parseAllowList([`我的 微信 = "C:\\a\\WeChat.exe"`, `${longAlias} = "C:\\a\\b.exe"`].join('\n'), { exists: noExists })
  assert.equal(errors.length, 2)
})

test('参数个数和长度上限', () => {
  const many = Array.from({ length: 21 }, (_, i) => `-a${i}`).join(' ')
  const { errors } = parseAllowList(`x = "C:\\a\\b.exe" ${many}`, { exists: noExists })
  assert.match(errors[0], /参数最多 20 个/)
})

test('findEntry 按别名、exe 名、模糊匹配', () => {
  const { entries } = parseAllowList(['微信 = "C:\\a\\WeChat.exe"', '游戏 = "D:\\b\\game.exe"'].join('\n'), { exists: noExists })
  assert.equal(findEntry(entries, '微信').alias, '微信')
  assert.equal(findEntry(entries, 'wechat.exe').alias, '微信')
  assert.equal(findEntry(entries, 'wechat').alias, '微信')
  assert.equal(findEntry(entries, '游').alias, '游戏')
  assert.equal(findEntry(entries, ''), null)
  assert.equal(findEntry(entries, '不存在'), null)
})

test('imagesOf 去重', () => {
  const { entries } = parseAllowList(['a = "C:\\x\\same.exe"', 'b = "D:\\y\\same.exe"', 'c = "D:\\y\\other.exe"'].join('\n'), { exists: noExists })
  assert.deepEqual(imagesOf(entries).sort(), ['other.exe', 'same.exe'])
})

test('describeList 标出运行中 / 文件不在', () => {
  const { entries } = parseAllowList(['微信 = "C:\\a\\WeChat.exe"', '游戏 = "D:\\b\\game.exe"'].join('\n'), { exists: noExists })
  entries[1].missing = true
  const text = describeList(entries, new Set(['wechat.exe']))
  assert.match(text, /运行中 微信/)
  assert.match(text, /没开\s+游戏（exe 不在这个位置）/)
  assert.match(describeList([], new Set()), /白名单还是空的/)
})

test('tokenize 保留空引号和引号内空格', () => {
  assert.deepEqual(tokenize('"a b" c'), ['a b', 'c'])
  assert.deepEqual(tokenize('""'), [''])
  assert.deepEqual(tokenize('   '), [])
})

test('parseTasklist 跳过中文提示行，取 image + pid', () => {
  const csv = ['"WeChat.exe","1234","Console","1","120,000 K"', '信息: 没有运行的任务匹配指定标准。', '"game.exe","42","Console","1","9,999 K"'].join('\r\n')
  assert.deepEqual(parseTasklist(csv), [
    { image: 'wechat.exe', pid: 1234 },
    { image: 'game.exe', pid: 42 },
  ])
  assert.deepEqual(parseTasklist(''), [])
})
