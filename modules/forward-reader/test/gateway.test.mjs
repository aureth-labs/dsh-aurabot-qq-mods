import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createGateway, UNSUPPORTED_RE } from '../lib/gateway.mjs'
import { optionsOf } from '../lib/options.mjs'
import { forwardNode } from './harness.mjs'

const NODES = [forwardNode('甲', 111, '第一句'), forwardNode('乙', 222, '第二句')]

function setup({ onCall = () => ({}), settings = {} } = {}) {
  const calls = []
  const core = {
    onebot: {
      call: async (action, params, extra) => {
        calls.push({ action, params, timeoutMs: extra?.timeoutMs })
        return onCall(action, params)
      },
    },
  }
  const options = () => optionsOf(settings)
  return { gateway: createGateway({ core, onebot: async () => ({}), options }), calls }
}

test('按 id 拉到了就缓存，第二次不再问协议端', async () => {
  const { gateway, calls } = setup({ onCall: (action) => (action === 'get_forward_msg' ? { messages: NODES } : {}) })
  const first = await gateway.fetchNodes({ id: 'f1' })
  assert.equal(first.ok, true)
  assert.equal(first.param, 'id')
  assert.equal(first.nodes.length, 2)

  const second = await gateway.fetchNodes({ id: 'f1' })
  assert.equal(second.cached, true)
  assert.equal(calls.length, 1)
})

test('id 不行就换 message_id，成功后记住这个参数名', async () => {
  const { gateway, calls } = setup({
    onCall: (action, params) => {
      if (action !== 'get_forward_msg') return {}
      if (params.id) throw new Error('invalid id')
      if (params.message_id) return { messages: NODES }
      throw new Error('不该走到 res_id')
    },
  })
  const got = await gateway.fetchNodes({ id: 'f2' })
  assert.equal(got.ok, true)
  assert.equal(got.param, 'message_id')
  assert.deepEqual(calls.map((c) => Object.keys(c.params)[0]), ['id', 'message_id'])
  assert.equal(gateway.stats().goodParam, 'message_id')
})

test('协议端不支持 get_forward_msg：直接判不支持，不再换参数名', async () => {
  const { gateway, calls } = setup({ onCall: () => { throw new Error('unknown action: get_forward_msg') } })
  const got = await gateway.fetchNodes({ id: 'f3' })
  assert.equal(got.ok, false)
  assert.equal(got.unsupported, true)
  assert.equal(calls.length, 1)
  assert.match(got.error, /unknown action/)
})

test('空壳转发：换下一个参数名再试', async () => {
  const { gateway } = setup({
    onCall: (action, params) => {
      if (params.id) return { messages: [] }
      return { messages: NODES }
    },
  })
  const got = await gateway.fetchNodes({ id: 'f4' })
  assert.equal(got.ok, true)
  assert.equal(got.param, 'message_id')
})

test('全都失败时把最后一次报错带出来', async () => {
  const { gateway } = setup({ onCall: () => { throw new Error('retcode 100 转发已过期') } })
  const got = await gateway.fetchNodes({ id: 'f5' })
  assert.equal(got.ok, false)
  assert.equal(got.unsupported, false)
  assert.match(got.error, /已过期/)
})

test('手动指定参数名就只试那一个', async () => {
  const { gateway, calls } = setup({ settings: { idParam: 'res_id' }, onCall: () => { throw new Error('invalid') } })
  await gateway.fetchNodes({ id: 'f6' })
  assert.deepEqual(calls.map((c) => Object.keys(c.params)[0]), ['res_id'])
})

test('文件里已经带节点：一次都不调网关', async () => {
  const { gateway, calls } = setup()
  const got = await gateway.fetchNodes({ nodes: NODES })
  assert.equal(got.ok, true)
  assert.equal(got.param, 'inline')
  assert.equal(calls.length, 0)

  const none = await gateway.fetchNodes({ id: '' })
  assert.equal(none.ok, false)
  assert.match(none.error, /没有 ID/)
})

test('同一条转发并发拉两次只发一次请求', async () => {
  let calls = 0
  const { gateway } = setup({
    onCall: async () => {
      calls++
      await new Promise((resolve) => setTimeout(resolve, 5))
      return { messages: NODES }
    },
  })
  const [a, b] = await Promise.all([gateway.fetchNodes({ id: 'f7' }), gateway.fetchNodes({ id: 'f7' })])
  assert.equal(a.ok, true)
  assert.equal(b.ok, true)
  assert.equal(calls, 1)
})

test('自检：报版本、用假 ID 探接口', async () => {
  const okGateway = setup({
    onCall: (action) => {
      if (action === 'get_version_info') return { app_name: 'NapCat.Onebot', app_version: '4.8.2' }
      throw new Error('invalid id')
    },
  }).gateway
  const ok = await okGateway.probe()
  assert.equal(ok.versionName, 'NapCat.Onebot 4.8.2')
  assert.equal(ok.api, 'ok', '因为 ID 不存在而报错 = 接口存在')

  const noGateway = setup({ onCall: (action) => { if (action === 'get_version_info') return {}; throw new Error('API_NOT_FOUND') } }).gateway
  const no = await noGateway.probe()
  assert.equal(no.api, 'unsupported')
  assert.equal(no.unsupported, true)
  assert.equal(UNSUPPORTED_RE.test('API_NOT_FOUND'), true)

  const slowGateway = setup({ onCall: (action) => { if (action === 'get_version_info') return {}; throw new Error('timeout after 8000ms') } }).gateway
  assert.equal((await slowGateway.probe()).api, 'timeout')
})

test('拿真实转发逐个参数实测', async () => {
  const { gateway } = setup({
    onCall: (action, params) => {
      if (params.id) throw new Error('invalid id')
      if (params.message_id) return { messages: NODES }
      return { messages: [] }
    },
  })
  const results = await gateway.probeParam({ id: 'real-1' })
  assert.deepEqual(results.map((r) => r.param), ['id', 'message_id', 'res_id'])
  assert.equal(results[0].ok, false)
  assert.equal(results[1].ok, true)
  assert.equal(results[1].count, 2)
  assert.equal(results[2].ok, false)
  assert.equal(gateway.stats().goodParam, 'message_id')
})
