function normalizeImages(value) {
  const list = Array.isArray(value) ? value : [value]
  return list.flatMap((item) => {
    if (Buffer.isBuffer(item)) return [item]
    if (ArrayBuffer.isView(item)) return [Buffer.from(item.buffer, item.byteOffset, item.byteLength)]
    if (item && Buffer.isBuffer(item.buffer)) return [item.buffer]
    return []
  }).filter((buf) => buf.length > 0)
}

/**
 * 队列执行器：一次只画一张，画完交给 sendTask。纯逻辑，不 import 插件源码，方便测试。
 */
export function createWorker({ store, getSettings, getGenerator, sendTask, log = {}, now = Date.now, onFinalFailure } = {}) {
  let running = false
  let disposed = false

  function settings() {
    try { return getSettings() || {} } catch { return {} }
  }

  async function deliver(task, conf) {
    if (!task || task.deliveredAt) return
    if (conf.deliver === false) {
      store.markDelivered(task.id)
      return
    }
    try {
      const ok = await sendTask(task, { dataDir: store.dataDir })
      if (ok === false) throw new Error('发送没有得到确认')
      store.markDelivered(task.id)
    } catch (error) {
      log.warn?.(`画图任务 ${task.id} 发回失败：${error?.message || error}`)
      store.markDeliveryFailed(task.id, error)
    }
  }

  async function generateOne(task, conf) {
    const generator = getGenerator()
    if (!generator || typeof generator.generate !== 'function' || (typeof generator.enabled === 'function' && !generator.enabled())) {
      store.defer(task.id, '生图模块还没就绪，等下一轮', now() + 60_000)
      return
    }
    store.markRunning(task.id)
    try {
      const refs = store.readRefs(task)
      const opts = refs.length > 1 ? { images: refs } : refs.length === 1 ? { image: refs[0] } : {}
      const result = await generator.generate(task.prompt, opts)
      const buffers = normalizeImages(result)
      if (!buffers.length) throw new Error('生图接口没有返回图片')
      const current = store.get(task.id)
      if (!current || current.status === 'cancelled') return
      const outputs = store.saveOutputs(task.id, buffers)
      if (!outputs.length) throw new Error('生成的图片无法保存')
      store.markDone(task.id, outputs)
      const done = store.get(task.id)
      if (done) await deliver(done, conf)
    } catch (error) {
      const failed = store.markFailed(task.id, error, { retryDelayMs: conf.retryDelaySec * 1000 })
      if (failed?.status === 'failed' && conf.notifyFailure !== false && typeof onFinalFailure === 'function') {
        try { await onFinalFailure(failed) } catch (notifyError) { log.warn?.('画图失败通知没发出去：', notifyError?.message || notifyError) }
      }
    }
  }

  async function tick() {
    if (running || disposed) return
    running = true
    try {
      const conf = settings()
      if (conf.enabled === false) return
      store.cleanup(conf.keepDays)
      if (store.snapshot().paused) return
      for (const task of store.dueDeliveries(now())) {
        if (disposed) return
        await deliver(task, conf)
      }
      const task = store.pick(now())
      if (!task) return
      await generateOne(task, conf)
    } catch (error) {
      log.warn?.('画图队列执行失败：', error?.message || error)
    } finally {
      running = false
    }
  }

  function kick() {
    if (disposed) return
    setImmediate(() => { void tick() })
  }

  function dispose() {
    disposed = true
  }

  return { tick, kick, dispose, get running() { return running } }
}

