import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { classifyLog, collectImageEvents, logDays, parseLine, readRecentLogs } from '../lib/logscan.mjs'

const line = (text, level = 'info', area = 'imagegen') => parseLine(`2027-01-02 18:00:00 [${level}] [${area}] ${text}`)

test('parseLine 拆出日期、级别、区和正文', () => {
  const log = parseLine('2027-01-02 18:00:01 [warn] [chat] 发到 private:1 失败')
  assert.ok(log)
  assert.equal(log.day, '2027-01-02')
  assert.equal(log.time, '18:00:01')
  assert.equal(log.level, 'warn')
  assert.equal(log.area, 'chat')
  assert.equal(log.text, '发到 private:1 失败')
  assert.equal(new Date(log.t).getDate(), 2)
  assert.equal(parseLine('不是日志行'), null)
})

test('classifyLog：生成、存盘、发送失败、排队、不确定、策略、网关', () => {
  assert.equal(classifyLog(line('本地参考图重画好了（1024x1536，denoise 0.62，45 秒，seed 1）', 'info', 'local')).category, 'generated')
  assert.equal(classifyLog(line('本地画好了一张图（2244KB，56s）：x')).category, 'generated')
  const saved = classifyLog(line('生图已存盘：C:\\a\\b.png', 'debug'))
  assert.equal(saved.category, 'saved')
  assert.equal(saved.path, 'C:\\a\\b.png')

  const fail = classifyLog(line('发到 private:1 失败，且无法入队（媒体消息不放进补发队列）： send_private_msg 失败：文件消息缺少参数', 'warn', 'chat'))
  assert.equal(fail.category, 'send-failed')
  assert.equal(fail.reason, 'unqueueable')

  assert.equal(classifyLog(line('发到 private:1 失败： send_private_msg 失败：文件消息缺少参数', 'warn', 'chat')).category, 'send-failed')
  assert.equal(classifyLog(line('发送结果不确定，不放进补发队列', 'warn', 'chat')).category, 'send-uncertain')
  assert.equal(classifyLog(line('发到 private:1 时网关还没就绪，已排队补发：x', 'warn', 'chat')).category, 'send-queued')
  assert.equal(classifyLog(line('模块「foo」的出站被策略拦下：x', 'warn', 'xxx')).category, 'policy-blocked')
  assert.equal(classifyLog(line('生图失败：接口超时', 'warn', 'imagegen')).category, 'gen-failed')
  assert.equal(classifyLog(line('本地生图超时', 'warn', 'local')).category, 'gen-failed')

  assert.equal(classifyLog(line('QQ 网关：stopped', 'info', 'onebot')).category, 'gateway')
  assert.equal(classifyLog(line('QQ 网关：stopped', 'info', 'onebot')).gateway, 'stopped')
  assert.equal(classifyLog(line('已连上 QQ 网关（WS）', 'info', 'onebot')).gateway, 'connected')

  assert.equal(classifyLog(line('一条普通聊天', 'info', 'chat')), null)
  assert.equal(classifyLog(line('普通聊天发送失败了，但不关生图的事', 'info', 'chat')), null)
})

test('readRecentLogs 读最近几天并按时间升序', () => {
  const dir = mkdtempSync(join(tmpdir(), 'isd-log-'))
  try {
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'aurabot-2027-01-01.log'), '2027-01-01 23:59:59 [info] [onebot] QQ 网关：stopped\n', 'utf8')
    writeFileSync(join(dir, 'aurabot-2027-01-02.log'), '2027-01-02 00:00:01 [info] [onebot] 已连上 QQ 网关（WS）\n2027-01-02 00:00:02 [info] [local] 本地画好了（1 秒）\n', 'utf8')
    assert.deepEqual(logDays(dir), ['2027-01-01', '2027-01-02'])
    const read = readRecentLogs(dir, 2)
    assert.equal(read.logs.length, 3)
    assert.ok(read.logs[0].t < read.logs[1].t && read.logs[1].t < read.logs[2].t)
    const events = collectImageEvents(read.logs)
    assert.deepEqual(events.map((e) => e.category), ['gateway', 'gateway', 'generated'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
