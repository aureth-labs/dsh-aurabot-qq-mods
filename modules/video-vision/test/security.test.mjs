import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  isPrivateIPv4, isPrivateIPv6, isPublicAddress, assertSafeRemoteUrl, assertOutboundAllowed,
  isLocalEndpoint, principalHash, withTaskDir, clipText, escapeForPromptJson, makeTaskDir,
} from '../lib/security.mjs'
import { adminDetailOf, newError, VideoVisionError, redactSensitive } from '../lib/errors.mjs'
import { sniffContainer, demuxerMatches, formatOfContainer } from '../lib/formats.mjs'
import {
  extractVideoSegments, extractVideoData, videoUrls, messageIdParam, isVideoOnlyText, parseCqVideoSegments,
} from '../lib/qq-video.mjs'
import { makeTemp, cleanup } from './helpers.mjs'
import { discoverMediaExecutable, resolveMediaToolPath } from '../lib/ffmpeg.mjs'

test('容器格式判断只信文件头，支持 MP4/MOV/AVI/WebM/MKV 并拒绝其他内容', () => {
  const mp4 = Buffer.alloc(32); mp4.write('ftypisom', 4, 'latin1')
  const mov = Buffer.alloc(32); mov.write('ftypqt  ', 4, 'latin1')
  const avi = Buffer.alloc(32); avi.write('RIFF', 0, 'latin1'); avi.write('AVI ', 8, 'latin1')
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('....webm....')])
  const mkv = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from('....matroska....')])
  assert.equal(sniffContainer(mp4).format, 'mp4')
  assert.equal(sniffContainer(mov).format, 'mov')
  assert.equal(sniffContainer(avi).format, 'avi')
  assert.equal(sniffContainer(webm).format, 'webm')
  assert.equal(sniffContainer(mkv).format, 'mkv')
  assert.equal(sniffContainer(Buffer.from('not a video at all')), null)
  assert.equal(sniffContainer(Buffer.from('RIFF0000WAVE')), null)
  assert.equal(sniffContainer(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])), null)
  assert.equal(demuxerMatches('mp4', 'mov,mp4,m4a,3gp,3g2,mj2'), true)
  assert.equal(demuxerMatches('mp4', 'matroska,webm'), false)
  assert.equal(demuxerMatches('avi', 'avi'), true)
  assert.equal(demuxerMatches('webm', 'matroska,webm'), true)
  assert.equal(formatOfContainer('exe'), null)
})

test('私网、回环、链路本地、保留地址和常见 IPv6 特殊范围都按非公网处理', () => {
  for (const ip of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255']) {
    assert.equal(isPrivateIPv4(ip), true, ip)
    assert.equal(isPublicAddress(ip), false, ip)
  }
  for (const ip of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '192.169.0.1']) {
    assert.equal(isPrivateIPv4(ip), false, ip)
    assert.equal(isPublicAddress(ip), true, ip)
  }
  for (const ip of ['::', '::1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', '::ffff:127.0.0.1', '2001:db8::1', '64:ff9b::7f00:1']) {
    assert.equal(isPrivateIPv6(ip), true, ip)
    assert.equal(isPublicAddress(ip), false, ip)
  }
  for (const ip of ['2606:4700:4700::1111', '2001:4860:4860::8888']) {
    assert.equal(isPrivateIPv6(ip), false, ip)
    assert.equal(isPublicAddress(ip), true, ip)
  }
  assert.equal(isPublicAddress('not-an-ip'), false)
  assert.equal(isLocalEndpoint('http://127.0.0.1:11434/v1'), true)
  assert.equal(isLocalEndpoint('http://192.168.1.9:8000/v1'), true)
  assert.equal(isLocalEndpoint('https://api.openai.com/v1'), false)
})

test('视频下载地址拒绝非 http、内嵌凭据、本机和私网字面量；配置端点禁止查询参数密钥', () => {
  assert.equal(assertSafeRemoteUrl('https://cdn.example.com/video.mp4?k=v').hostname, 'cdn.example.com')
  for (const bad of ['file:///etc/passwd', 'ftp://example.com/a.mp4', 'javascript:alert(1)', 'https://user:pass@example.com/v.mp4', 'http://localhost/a.mp4', 'http://127.0.0.1/a.mp4', 'http://169.254.169.254/latest', 'http://[::1]/a.mp4', 'http://[fe80::1]/a.mp4', 'http://192.168.1.1/a.mp4']) {
    assert.throws(() => assertSafeRemoteUrl(bad), (error) => error.code === 'DOWNLOAD_UNSAFE_URL', bad)
  }
  assert.equal(assertSafeRemoteUrl('http://127.0.0.1:8080/a.mp4', { allowLoopback: true }).hostname, '127.0.0.1')
  assert.doesNotThrow(() => assertSafeRemoteUrl('https://example.com/a.mp4'))
  assert.throws(() => assertSafeRemoteUrl(`https://example.com/${'a'.repeat(5000)}`), (error) => error.code === 'DOWNLOAD_UNSAFE_URL')
})

test('外部数据传输默认关闭；本机/局域网端点可用，公网必须同时开启允许与确认授权', () => {
  const local = { externalDataEnabled: false, externalConsent: false }
  assert.doesNotThrow(() => assertOutboundAllowed('http://127.0.0.1:11434/v1', local, '视觉模型服务'))
  assert.doesNotThrow(() => assertOutboundAllowed('http://192.168.1.20:8000/v1', local, '视觉模型服务'))
  assert.throws(() => assertOutboundAllowed('https://api.openai.com/v1', local, '视觉模型服务'), (error) => error.code === 'EXTERNAL_NOT_CONFIRMED')
  assert.throws(() => assertOutboundAllowed('https://api.openai.com/v1', { externalDataEnabled: true, externalConsent: false }, '视觉模型服务'), (error) => error.code === 'EXTERNAL_NOT_CONFIRMED')
  assert.throws(() => assertOutboundAllowed('https://api.openai.com/v1', { externalDataEnabled: false, externalConsent: true }, '视觉模型服务'), (error) => error.code === 'EXTERNAL_NOT_CONFIRMED')
  assert.doesNotThrow(() => assertOutboundAllowed('https://api.openai.com/v1', { externalDataEnabled: true, externalConsent: true }, '视觉模型服务'))
})

test('日志脱敏：API Key、Bearer、URL 查询凭据、常见密钥前缀和 URL 都洗掉', () => {
  const key = 'AIzaTEST_SUPER_SECRET_1234567890'
  const raw = `Authorization: Bearer ${key} api_key=${key} URL https://video.example/x.mp4?rkey=SECRETRKEY&token=abc sk-abcdefghijklmnop`
  const out = redactSensitive(raw, [key])
  assert.ok(!out.includes(key))
  assert.ok(!out.includes('SECRETRKEY'))
  assert.ok(!out.includes('https://'))
  assert.ok(!out.includes('sk-abcdefghijklmnop'))
  assert.match(out, /\[密钥已隐藏\]|\[凭据已隐藏\]|\[查询凭据已隐藏\]|\[链接已隐藏\]/)
  assert.equal(redactSensitive('x'.repeat(500), [], 30).length, 30)
  const error = new VideoVisionError('VISION_AUTH', { message: `failed for ${key} at https://api.example/x?api_key=${key}` })
  const detail = adminDetailOf(error, { visionApiKey: key })
  assert.ok(detail.startsWith('VISION_AUTH:'))
  assert.ok(!detail.includes(key))
  assert.ok(!detail.includes('https://'))
})

test('QQ 视频段解析：数组、get_msg 包装、CQ 字符串、转义和循环对象', () => {
  const raw = {
    message: [
      { type: 'text', data: { text: '看这个' } },
      { type: 'video', data: { url: 'https://cdn.example.com/v.mp4?a=1&amp;b=2', file: 'v.mp4' } },
      { type: 'video', data: { url: 'file:///etc/passwd', file: 'C:\\Users\\x\\secret.mp4' } },
    ],
  }
  const data = extractVideoData(raw)
  assert.equal(data.length, 2)
  assert.deepEqual(videoUrls(data[0]), ['https://cdn.example.com/v.mp4?a=1&b=2'])
  assert.deepEqual(videoUrls(data[1]), [], '路径和 file:// 绝不能当下载 URL')
  assert.equal(extractVideoData({ data: { message: raw.message } }).length, 2)
  assert.equal(extractVideoData('[CQ:video,url=https://cdn.example.com/a.mp4,file=a.mp4]').length, 1)
  assert.equal(parseCqVideoSegments('[CQ:video,file=a&#44;b.mp4]')[0].data.file, 'a,b.mp4')
  assert.equal(extractVideoSegments({ message: 'plain text no video' }).length, 0)
  const cyclic = { message: [] }; cyclic.message.push(cyclic)
  assert.doesNotThrow(() => extractVideoSegments(cyclic))
  const polluted = JSON.parse('{"type":"video","data":{"url":"https://x.example/a.mp4","__proto__":{"polluted":true}}}')
  assert.equal(videoUrls(polluted.data).length, 1)
  assert.equal({}.polluted, undefined)
})

test('恶意文件名不参与路径；消息 ID 保持类型安全；仅视频占位时识别为无文字', () => {
  assert.equal(messageIdParam('123456'), 123456)
  assert.equal(messageIdParam('9223372036854775807999'), '9223372036854775807999')
  assert.equal(messageIdParam(' 42 '), 42)
  assert.equal(isVideoOnlyText('[视频]'), true)
  assert.equal(isVideoOnlyText(' [视频] \n [视频]'), true)
  assert.equal(isVideoOnlyText('看看这个[视频]'), false)
  assert.equal(isVideoOnlyText(''), true, '空文字与仅有占位符同属没有用户文字')
  const principal = principalHash('group:../../etc', '../123')
  assert.match(principal, /^[a-f0-9]{40}$/)
  assert.ok(!principal.includes('etc') && !principal.includes('123'))
  assert.equal(principalHash('private:1', '2'), principalHash('private:1', '2'))
  assert.notEqual(principalHash('private:1', '2'), principalHash('private:1', '3'))
  assert.equal(clipText('hello\u0000\u0007world', 50), 'hello world')
  assert.equal(escapeForPromptJson('</video_data><script>').includes('<'), false)
})

test('每个任务独立随机目录；成功和抛错都会清理临时文件', async () => {
  const base = makeTemp('vv-tasks-')
  try {
    let dir1 = ''
    const value = await withTaskDir((dir) => {
      dir1 = dir
      writeFileSync(join(dir, 'a.txt'), 'secret video temp')
      mkdirSync(join(dir, 'frames'))
      writeFileSync(join(dir, 'frames', 'f.jpg'), Buffer.from([1, 2, 3]))
      return 7
    }, { base })
    assert.equal(value, 7)
    assert.equal(existsSync(dir1), false)
    let dir2 = ''
    await assert.rejects(withTaskDir((dir) => {
      dir2 = dir
      writeFileSync(join(dir, 'partial.part'), 'partial')
      throw new Error('boom')
    }, { base }), /boom/)
    assert.equal(existsSync(dir2), false)
    assert.notEqual(dir1, dir2)
    assert.deepEqual(readdirSync(base), [])
    const third = makeTaskDir(base)
    assert.notEqual(third, dir1)
    cleanup(third)
  } finally { cleanup(base) }
})

test('FFmpeg / FFprobe 自动探测：环境变量、PATH 和当前平台可执行名；默认 ffmpeg 占位会被解析为绝对路径', () => {
  const dir = makeTemp('vv-tools-')
  try {
    const name = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg'
    const probeName = process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe'
    const exe = join(dir, name)
    const probe = join(dir, probeName)
    writeFileSync(exe, 'not-executed-in-this-test')
    writeFileSync(probe, 'not-executed-in-this-test')
    if (process.platform !== 'win32') { chmodSync(exe, 0o755); chmodSync(probe, 0o755) }
    const env = { PATH: dir, Path: dir }
    assert.equal(discoverMediaExecutable('ffmpeg', { env, platform: process.platform }), exe)
    assert.equal(discoverMediaExecutable('ffprobe', { env, platform: process.platform }), probe)
    assert.equal(discoverMediaExecutable('ffmpeg', { env: { ...env, FFMPEG_PATH: exe }, platform: process.platform }), exe)
    assert.equal(resolveMediaToolPath('ffmpeg', 'ffmpeg', { env, platform: process.platform }), exe)
    assert.equal(resolveMediaToolPath('ffprobe', 'ffprobe', { env, platform: process.platform }), probe)
    assert.equal(resolveMediaToolPath('ffmpeg', '/custom/ffmpeg', { env, platform: process.platform }), '/custom/ffmpeg')
  } finally { cleanup(dir) }
})
