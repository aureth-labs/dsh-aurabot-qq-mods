import test from 'node:test'
import assert from 'node:assert/strict'
import { checkUrl, fetchText } from '../lib/remote.mjs'

const fakeResponse = ({ body = '', url = 'https://example.com/book.txt', status = 200, type = 'text/plain', length = null, stream = null } = {}) => {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body)
  const headers = {
    get: (name) => {
      const key = String(name).toLowerCase()
      if (key === 'content-type') return type
      if (key === 'content-length') return length === null ? null : String(length)
      return null
    },
  }
  if (stream) return { ok: status >= 200 && status < 300, status, url, headers, body: stream }
  return { ok: status >= 200 && status < 300, status, url, headers, arrayBuffer: async () => buf }
}

test('checkUrl：只放行公网 http/https', () => {
  assert.equal(checkUrl('https://example.com/a.txt').ok, true)
  assert.equal(checkUrl('http://gutenberg.org/x.txt').ok, true)
  for (const bad of [
    'http://localhost/x.txt',
    'http://127.0.0.1/x.txt',
    'http://10.0.0.8/x.txt',
    'http://172.16.3.9/x.txt',
    'http://192.168.1.2/x.txt',
    'http://169.254.1.1/x.txt',
    'http://[::1]/x.txt',
    'http://printer.local/x.txt',
    'ftp://example.com/x.txt',
    'not-a-url',
    '',
  ]) {
    assert.equal(checkUrl(bad).ok, false, bad)
  }
})

test('fetchText：正常取回纯文本', async () => {
  const got = await fetchText('https://example.com/book.txt', {
    fetchImpl: async () => fakeResponse({ body: '西西弗推石头上山。' }),
  })
  assert.equal(got.ok, true)
  assert.equal(got.text, '西西弗推石头上山。')
  assert.equal(got.bytes > 0, true)
})

test('fetchText：非文本类型直接拒绝', async () => {
  const got = await fetchText('https://example.com/book.epub', {
    fetchImpl: async () => fakeResponse({ type: 'application/epub+zip' }),
  })
  assert.equal(got.ok, false)
  assert.match(got.error, /不是文本/)
})

test('fetchText：HTTP 错误码、超大声明长度都拒绝', async () => {
  const bad = await fetchText('https://example.com/x.txt', { fetchImpl: async () => fakeResponse({ status: 404 }) })
  assert.equal(bad.ok, false)
  assert.match(bad.error, /404/)

  const big = await fetchText('https://example.com/x.txt', { maxBytes: 1000, fetchImpl: async () => fakeResponse({ length: 999999 }) })
  assert.equal(big.ok, false)
  assert.match(big.error, /超过上限/)
})

test('fetchText：流式读到一半超限就中止', async () => {
  let cancelled = false
  const stream = {
    getReader() {
      let n = 0
      return {
        async read() {
          if (n++ === 0) return { done: false, value: Buffer.alloc(400) }
          return { done: true }
        },
        async cancel() { cancelled = true },
      }
    },
  }
  const got = await fetchText('https://example.com/x.txt', { maxBytes: 100, fetchImpl: async () => fakeResponse({ stream }) })
  assert.equal(got.ok, false)
  assert.match(got.error, /超过上限/)
  assert.equal(cancelled, true)
})

test('fetchText：跳转到内网就不取', async () => {
  const got = await fetchText('https://example.com/x.txt', {
    fetchImpl: async () => fakeResponse({ url: 'http://127.0.0.1/secret.txt', body: 'x' }),
  })
  assert.equal(got.ok, false)
  assert.match(got.error, /不允许的地址/)
})

test('fetchText：下载失败不当异常抛出去', async () => {
  const got = await fetchText('https://example.com/x.txt', {
    fetchImpl: async () => { throw new Error('ECONNRESET') },
  })
  assert.equal(got.ok, false)
  assert.match(got.error, /下载失败/)
})
