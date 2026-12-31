import test from 'node:test'
import assert from 'node:assert/strict'
import { parseCommandLine, runParsedCommand } from '../lib/command.mjs'

test('parseCommandLine：普通命令按空白拆分', () => {
  assert.deepEqual(parseCommandLine('taskkill /IM foo.exe /F'), {
    ok: true,
    file: 'taskkill',
    args: ['/IM', 'foo.exe', '/F'],
  })
})

test('parseCommandLine：带空格的 Windows 路径用双引号包住', () => {
  const parsed = parseCommandLine(String.raw`"C:\Tools\pause game\pause.exe" --script "C:\My Scripts\stop input.ps1"`)
  assert.deepEqual(parsed, {
    ok: true,
    file: String.raw`C:\Tools\pause game\pause.exe`,
    args: ['--script', String.raw`C:\My Scripts\stop input.ps1`],
  })
})

test('parseCommandLine：保留 Windows 反斜杠，支持单引号和空参数', () => {
  assert.deepEqual(parseCommandLine(String.raw`C:\Tools\pause.exe 'a b' ""`), {
    ok: true,
    file: String.raw`C:\Tools\pause.exe`,
    args: ['a b', ''],
  })
})

test('parseCommandLine：引号可以拼接在同一个参数里', () => {
  assert.deepEqual(parseCommandLine('foo"bar baz"'), {
    ok: true,
    file: 'foobar baz',
    args: [],
  })
})

test('parseCommandLine：拒绝空命令、多行、NUL 和未闭合引号', () => {
  assert.equal(parseCommandLine('').ok, false)
  assert.equal(parseCommandLine('   ').ok, false)
  assert.equal(parseCommandLine('foo\nbar').ok, false)
  assert.equal(parseCommandLine('foo\u0000bar').ok, false)
  assert.equal(parseCommandLine('"C:\\Tools\\pause.exe').ok, false)
  assert.equal(parseCommandLine('"C:\\Tools\\pause.exe').error, '命令里的引号没有闭合')
})

test('parseCommandLine：缺少可执行程序时失败', () => {
  assert.equal(parseCommandLine('"" foo').ok, false)
  assert.equal(parseCommandLine('"" foo').error, '命令缺少可执行程序')
})

test('runParsedCommand：成功的子进程返回退出码 0 和 stdout', async () => {
  const result = await runParsedCommand(
    { file: process.execPath, args: ['-e', 'process.stdout.write("ok")'] },
    { timeoutMs: 5000 },
  )
  assert.equal(result.ok, true)
  assert.equal(result.code, 0)
  assert.equal(result.stdout, 'ok')
  assert.equal(result.timedOut, false)
})

test('runParsedCommand：非零退出码和 stderr 作为失败返回', async () => {
  const result = await runParsedCommand(
    { file: process.execPath, args: ['-e', 'process.stdout.write("out");process.stderr.write("bad");process.exit(3)'] },
    { timeoutMs: 5000 },
  )
  assert.equal(result.ok, false)
  assert.equal(result.code, 3)
  assert.equal(result.stdout, 'out')
  assert.equal(result.stderr, 'bad')
  assert.equal(result.timedOut, false)
})

test('runParsedCommand：找不到程序返回 ENOENT', async () => {
  const result = await runParsedCommand(
    { file: 'dsh-game-pause-command-that-does-not-exist', args: [] },
    { timeoutMs: 5000 },
  )
  assert.equal(result.ok, false)
  assert.equal(result.code, 'ENOENT')
})

test('runParsedCommand：超时会结束进程并返回 timedOut', async () => {
  const result = await runParsedCommand(
    { file: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'] },
    { timeoutMs: 150 },
  )
  assert.equal(result.ok, false)
  assert.equal(result.timedOut, true)
})
