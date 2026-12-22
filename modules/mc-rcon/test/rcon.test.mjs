import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { createRcon } from '../lib/rcon.mjs'

// 最小 RCON 服务端：bad 模式用 id -1 拒绝认证，good 模式正常回包
function startRconServer (mode) {
  return new Promise((resolve) => {
    const sockets = new Set()
    const server = net.createServer((socket) => {
      sockets.add(socket)
      socket.on('close', () => sockets.delete(socket))
      let buf = Buffer.alloc(0)
      const send = (id, type, text = '') => {
        const payload = Buffer.from(text, 'utf8')
        const len = 8 + payload.length + 2
        const out = Buffer.alloc(4 + len)
        out.writeInt32LE(len, 0)
        out.writeInt32LE(id, 4)
        out.writeInt32LE(type, 8)
        payload.copy(out, 12)
        socket.write(out)
      }
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk])
        while (buf.length >= 4) {
          const len = buf.readInt32LE(0)
          if (buf.length < 4 + len) break
          const id = buf.readInt32LE(4)
          const type = buf.readInt32LE(8)
          buf = buf.subarray(4 + len)
          if (type === 3) {
            if (mode === 'bad') {
              send(-1, 2)
              socket.end()
            } else {
              send(id, 2)
            }
          } else if (type === 2) {
            send(id, 0, 'There are 0 of a max of 20 players online:')
          }
        }
      })
    })
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      close: () => new Promise((done) => {
        for (const s of sockets) s.destroy()
        server.close(() => done())
      }),
    }))
  })
}

test('RCON 密码错误时立即报错，不等到超时', async () => {
  const srv = await startRconServer('bad')
  const client = createRcon({ host: '127.0.0.1', port: srv.port, password: 'wrong', timeoutMs: 1500 })
  const started = Date.now()
  try {
    await assert.rejects(() => client.exec('list'), /RCON 密码错误/)
    assert.ok(Date.now() - started < 1000, '应该很快失败')
  } finally {
    client.close()
    await srv.close()
  }
})

test('RCON 认证成功后能正常执行命令', async () => {
  const srv = await startRconServer('good')
  const client = createRcon({ host: '127.0.0.1', port: srv.port, password: 'ok', timeoutMs: 1500 })
  try {
    assert.match(await client.exec('list'), /players online/)
  } finally {
    client.close()
    await srv.close()
  }
})
