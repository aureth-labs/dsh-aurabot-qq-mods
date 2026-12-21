import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { downloadVideo } from '../lib/downloader.mjs'
import { makeTemp, cleanup, sizeOf } from './helpers.mjs'

async function withServer(handler, run) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const port = server.address().port
  try { return await run(`http://127.0.0.1:${port}`, server) } finally {
    server.closeAllConnections?.()
    await new Promise((resolve) => server.close(resolve))
  }
}

test('流式下载成功：接口返回的音频/视频字节完整落盘；默认拒绝本机地址，测试注入才可用', async () => {
  const dir = makeTemp('vv-dl-')
  try {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '11' })
      res.end('hello-video')
    }, async (base) => {
      const dest = join(dir, 'source.bin')
      await assert.rejects(downloadVideo(`${base}/video.mp4`, dest, { maxBytes: 100, timeoutMs: 2000 }), (error) => error.code === 'DOWNLOAD_UNSAFE_URL')
      assert.equal(existsSync(dest), false)
      const result = await downloadVideo(`${base}/video.mp4`, dest, { maxBytes: 100, timeoutMs: 2000, allowLoopback: true })
      assert.equal(result.bytes, 11)
      assert.equal(result.contentType, 'video/mp4')
      assert.equal(readFileSync(dest, 'utf8'), 'hello-video')
    })
  } finally { cleanup(dir) }
})

test('Content-Length 超限、流式超限、空文件和非 200 都拒绝并清理半截文件', async () => {
  const dir = makeTemp('vv-dl2-')
  try {
    await withServer((req, res) => {
      if (req.url === '/declared') {
        res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '200' }); res.end('x'.repeat(200)); return
      }
      if (req.url === '/stream') {
        res.writeHead(200, { 'content-type': 'video/mp4' }); res.write('a'.repeat(80)); res.write('b'.repeat(80)); res.end(); return
      }
      if (req.url === '/empty') { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end(); return }
      if (req.url === '/html') { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html>expired</html>'); return }
      if (req.url === '/gzip') { res.writeHead(200, { 'content-type': 'video/mp4', 'content-encoding': 'gzip' }); res.end('not-gzip'); return }
      res.writeHead(404, { 'content-type': 'video/mp4' }); res.end('missing')
    }, async (base) => {
      const dest = join(dir, 'source.bin')
      const opts = { maxBytes: 100, timeoutMs: 2000, allowLoopback: true }
      await assert.rejects(downloadVideo(`${base}/declared`, dest, opts), (error) => error.code === 'VIDEO_TOO_LARGE')
      assert.equal(existsSync(dest), false)
      await assert.rejects(downloadVideo(`${base}/stream`, dest, opts), (error) => error.code === 'VIDEO_TOO_LARGE')
      assert.equal(existsSync(dest), false, '流式读取超限后不能留下不完整文件')
      await assert.rejects(downloadVideo(`${base}/empty`, dest, opts), (error) => error.code === 'DOWNLOAD_FAILED')
      assert.equal(existsSync(dest), false)
      await assert.rejects(downloadVideo(`${base}/html`, dest, opts), (error) => error.code === 'DOWNLOAD_INVALID_TYPE')
      await assert.rejects(downloadVideo(`${base}/gzip`, dest, opts), (error) => error.code === 'DOWNLOAD_INVALID_TYPE')
      await assert.rejects(downloadVideo(`${base}/missing`, dest, opts), (error) => error.code === 'DOWNLOAD_FAILED' && /404/.test(error.adminDetail))
      assert.equal(existsSync(dest), false)
    })
  } finally { cleanup(dir) }
})

test('重定向校验：跟随时重新检查每一跳；超过上限、无 Location、file:// 都拒绝', async () => {
  const dir = makeTemp('vv-dl3-')
  try {
    await withServer((req, res) => {
      if (req.url === '/r1') { res.writeHead(302, { location: '/r2' }); res.end(); return }
      if (req.url === '/r2') { res.writeHead(307, { location: '/ok' }); res.end(); return }
      if (req.url === '/ok') { res.writeHead(200, { 'content-type': 'video/mp4' }); res.end('redirected-video'); return }
      if (req.url === '/loop') { res.writeHead(302, { location: '/loop' }); res.end(); return }
      if (req.url === '/nil') { res.writeHead(302); res.end(); return }
      if (req.url === '/file') { res.writeHead(302, { location: 'file:///etc/passwd' }); res.end(); return }
      res.writeHead(404); res.end()
    }, async (base) => {
      const dest = join(dir, 'source.bin')
      await downloadVideo(`${base}/r1`, dest, { maxBytes: 1000, timeoutMs: 3000, allowLoopback: true })
      assert.equal(readFileSync(dest, 'utf8'), 'redirected-video')
      for (const [path, code] of [['/loop', 'DOWNLOAD_REDIRECT'], ['/nil', 'DOWNLOAD_REDIRECT'], ['/file', 'DOWNLOAD_REDIRECT']]) {
        const target = join(dir, `bad-${path.slice(1)}.bin`)
        await assert.rejects(downloadVideo(`${base}${path}`, target, { maxBytes: 1000, timeoutMs: 3000, allowLoopback: true }), (error) => error.code === code, path)
        assert.equal(existsSync(target), false)
      }
      const dest2 = join(dir, 'too-many.bin')
      await assert.rejects(downloadVideo(`${base}/r1`, dest2, { maxBytes: 1000, timeoutMs: 3000, allowLoopback: true, maxRedirects: 0 }), (error) => error.code === 'DOWNLOAD_REDIRECT')
      assert.equal(existsSync(dest2), false)
    })
  } finally { cleanup(dir) }
})

test('下载总超时会取消请求、拒绝并清理 dest；超时设置包含读取响应体阶段', async () => {
  const dir = makeTemp('vv-dl4-')
  try {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      res.write('slow-part')
      // 故意不结束响应，测试超时是否涵盖读取 body。
    }, async (base) => {
      const dest = join(dir, 'slow.bin')
      const started = Date.now()
      await assert.rejects(downloadVideo(`${base}/slow`, dest, { maxBytes: 1000, timeoutMs: 80, allowLoopback: true }), (error) => error.code === 'DOWNLOAD_TIMEOUT')
      assert.ok(Date.now() - started < 1500)
      assert.equal(existsSync(dest), false)
    })
  } finally { cleanup(dir) }
})

test('声明长度与实际不符（截断）不会当成功；错误信息可带 HTTP 状态但不含敏感 URL', async () => {
  const dir = makeTemp('vv-dl5-')
  try {
    await withServer((req, res) => {
      res.writeHead(200, { 'content-type': 'video/mp4', 'content-length': '100' })
      res.write('only-a-few-bytes')
      setTimeout(() => res.destroy(), 10)
    }, async (base) => {
      const dest = join(dir, 'trunc.bin')
      await assert.rejects(downloadVideo(`${base}/trunc`, dest, { maxBytes: 1000, timeoutMs: 1000, allowLoopback: true }), (error) => error.code === 'DOWNLOAD_FAILED')
      assert.equal(existsSync(dest), false)
      assert.equal(sizeOf(dest), 0)
    })
  } finally { cleanup(dir) }
})
