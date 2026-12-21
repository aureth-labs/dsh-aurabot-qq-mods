import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { createVideoVisionRuntime } from '../lib/video-handler.mjs'
import { registerCommands } from '../lib/commands.mjs'
import { fakeResult, fakeVideoMeta, makeFakeApi, mp4Head, cleanup } from './helpers.mjs'

function makeFixture({ settings = {}, analyze = null, hash = null, onebot = null } = {}) {
  let onebotImpl = onebot || (async () => ({ message: [{ type: 'video', data: { url: 'https://cdn.example/refresh.mp4' } }] }))
  const fake = makeFakeApi({
    initialSettings: { cooldownSec: 0, ...settings },
    onebot: (...args) => onebotImpl(...args),
  })
  let analyzeCalls = 0
  let hashCalls = 0
  const taskDirs = []
  const deps = {
    downloadVideo: async () => {},
    readHead: async (destination) => { taskDirs.push(dirname(destination)); return mp4Head() },
    probeVideo: async ({ container }) => fakeVideoMeta({ container: container || 'mp4', demuxer: container === 'mkv' || container === 'webm' ? 'matroska' : 'mov' }),
    sha256File: async () => hash ? await hash() : (++hashCalls).toString(16).padStart(64, '0'),
    analyzeVideoFile: async (args) => {
      analyzeCalls++
      if (analyze) return analyze(args, analyzeCalls)
      const end = args.endSec ?? 12
      const start = args.startSec ?? 0
      return fakeResult({
        video: { ...fakeResult().video, sha256: args.videoHash },
        window: { startSec: start, endSec: end, durationSec: Math.round((end - start) * 1000) / 1000 },
      })
    },
    checkTool: async (command) => `${String(command).includes('probe') ? 'ffprobe' : 'ffmpeg'} test-version`,
    retainOriginal: async () => '',
    findRetained: async () => null,
    callVision: async () => ({ text: 'OK', parsed: null, usage: { inputTokens: 1, outputTokens: 1 }, attempts: 1 }),
  }
  const runtime = createVideoVisionRuntime(fake.api, deps)
  registerCommands(fake.api, runtime)
  return {
    fake, runtime, deps, taskDirs,
    get settings() { return fake.settings },
    get commands() { return fake.commands },
    get logs() { return fake.logs },
    get replies() { return fake.replies },
    stats: () => ({ analyzeCalls, hashCalls }),
    setOnebot: (fn) => { onebotImpl = fn },
    cleanup: () => fake.cleanup(),
  }
}

let messageCounter = 1
function videoMsg(overrides = {}) {
  const id = overrides.messageId || String(10_000 + messageCounter++)
  return {
    kind: 'private', chatId: 'private:1', userId: '1', text: '[视频]', messageId: id,
    raw: { message: [{ type: 'video', data: { url: 'https://cdn.example/v.mp4' } }] },
    images: [], stickers: [], records: [], mentioned: false, replyId: '',
    ...overrides,
  }
}

function command(fixture, name) {
  const found = fixture.commands.find((item) => item.name === name)
  assert.ok(found, `应注册命令 ${name}`)
  return found
}

test('私聊视频自动解析：成功交给主聊天流程，注入按发送者隔离，同一消息不重复分析', async () => {
  const fx = makeFixture()
  try {
    const msg = videoMsg()
    const claimed = await fx.runtime.handleMessage(msg)
    assert.equal(claimed, false, 'autoReply=true 时不接管，让原聊天流程自然回复')
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(fx.replies.length, 0)
    const context = fx.runtime._internals.contexts.latest({ chatId: 'private:1', userId: '1', ttlMs: 60_000 })
    assert.equal(context.result.visual.summary, '一只橘猫在暖灯下慢慢闭上眼睛。')
    const prompt = fx.runtime.handlePrompt([{ type: 'text', text: '[视频]' }], { chat: { chatId: 'private:1', kind: 'private' }, senderId: '1' })
    assert.ok(Array.isArray(prompt))
    const injected = prompt.at(-1).text
    assert.match(injected, /视频感知内部参考/)
    assert.match(injected, /橘猫/)
    assert.equal(fx.runtime.handlePrompt([{ type: 'text', text: 'hi' }], { chat: { chatId: 'private:1', kind: 'private' }, senderId: '2' }), undefined)
    assert.equal(fx.runtime.handlePrompt([{ type: 'text', text: 'hi' }], { chat: { chatId: 'private:2', kind: 'private' }, senderId: '1' }), undefined)

    const duplicateClaimed = await fx.runtime.handleMessage(msg)
    assert.equal(duplicateClaimed, false)
    assert.equal(fx.stats().analyzeCalls, 1, '同一 messageId 的视频再次投递不重复计费')
    assert.deepEqual(fx.taskDirs.length, 1)
    assert.equal(existsSync(fx.taskDirs[0]), false, '分析结束后随机临时目录已清理')
  } finally { fx.cleanup() }
})

test('默认 DSH 复用 provider：实际环境无需 Base URL / API Key / 外部授权开关也能分析视频与测试模型', async () => {
  const fx = makeFixture({ settings: {
    visionProvider: 'dsh', visionBaseUrl: '', visionModel: '', visionApiKey: '', sharedApiKey: '',
    externalDataEnabled: false, externalConsent: false,
  } })
  try {
    assert.equal(await fx.runtime.handleMessage(videoMsg()), false)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(fx.replies.length, 0)
    const status = await command(fx, '视频状态').run('', { chatId: 'private:1', userId: '1' })
    assert.match(status, /复用当前 DSH 模型/)
    assert.match(status, /无需 API Key/)
    const testResult = await command(fx, '测试视觉模型').run('', { chatId: 'private:1', userId: '1' })
    assert.match(testResult, /连通正常/)
    assert.match(testResult, /复用当前 DSH 模型/)
  } finally { fx.cleanup() }
})

test('状态会警告内置 video-understand 抢占问题，提醒关闭内置旧视频理解', async () => {
  const fx = makeFixture()
  try {
    fx.fake.api.has = (id) => id === 'video-understand'
    const status = await fx.runtime.commandStatus({ chatId: 'private:1', userId: '1' })
    assert.match(status, /内置.*video-understand/)
    assert.match(status, /关闭内置视频理解/)
    fx.fake.api.has = () => false
    const clear = await fx.runtime.commandStatus({ chatId: 'private:1', userId: '1' })
    assert.equal(clear.includes('内置「video-understand'), false)
  } finally { fx.cleanup() }
})

test('autoReply=false：只有视频的消息不自动回复但保留上下文；带文字提问仍进入主聊天流程', async () => {
  const fx = makeFixture({ settings: { autoReply: false } })
  try {
    const only = videoMsg()
    assert.equal(await fx.runtime.handleMessage(only), true)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(fx.replies.length, 0)
    assert.ok(fx.runtime.handlePrompt([{ type: 'text', text: '继续' }], { chat: { chatId: 'private:1', kind: 'private' }, senderId: '1' }))
    const withText = videoMsg({ text: '看看这个[视频]' })
    assert.equal(await fx.runtime.handleMessage(withText), false)
    assert.equal(fx.stats().analyzeCalls, 2)
  } finally { fx.cleanup() }
})

test('单用户冷却和每日上限：连发不会无限请求；返回自然提示且不调用模型', async () => {
  const fx = makeFixture({ settings: { cooldownSec: 60 } })
  try {
    assert.equal(await fx.runtime.handleMessage(videoMsg()), false)
    assert.equal(await fx.runtime.handleMessage(videoMsg()), true)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.match(fx.replies.at(-1).text, /别急呀/)
  } finally { fx.cleanup() }

  const fx2 = makeFixture({ settings: { cooldownSec: 0, dailyLimit: 1 } })
  try {
    assert.equal(await fx2.runtime.handleMessage(videoMsg()), false)
    assert.equal(await fx2.runtime.handleMessage(videoMsg()), true)
    assert.equal(fx2.stats().analyzeCalls, 1)
    assert.match(fx2.replies.at(-1).text, /额度用完/)
    assert.equal(fx2.runtime._internals.usage.snapshot('1').analyses, 1)
  } finally { fx2.cleanup() }
})

test('群聊默认关闭；群聊仅 @ 时，未 @ 的视频只记临时引用，稍后 @ 才解析；其他群友拿不到注入', async () => {
  const off = makeFixture()
  try {
    const msg = videoMsg({ kind: 'group', chatId: 'group:9', userId: '1', text: '[视频]' })
    assert.equal(await off.runtime.handleMessage(msg), true)
    assert.equal(off.stats().analyzeCalls, 0)
    assert.equal(off.replies.length, 0)
  } finally { off.cleanup() }

  const fx = makeFixture({ settings: { groupEnabled: true, groupMentionOnly: true, cooldownSec: 0 } })
  try {
    const pendingVideo = videoMsg({ kind: 'group', chatId: 'group:9', userId: '1', text: '[视频]' })
    assert.equal(await fx.runtime.handleMessage(pendingVideo), true)
    assert.equal(fx.stats().analyzeCalls, 0, '未 @ 时不下载、不调用模型')
    const mention = {
      kind: 'group', chatId: 'group:9', userId: '1', text: '这个视频里有什么', mentioned: true,
      messageId: '9001', raw: { message: [{ type: 'text', data: { text: '这个视频里有什么' } }] }, replyId: '',
    }
    assert.equal(await fx.runtime.handleMessage(mention), false)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.ok(fx.runtime._internals.contexts.latest({ chatId: 'group:9', userId: '1', ttlMs: 60_000 }))
    assert.equal(fx.runtime._internals.contexts.latest({ chatId: 'group:9', userId: '2', ttlMs: 60_000 }), null)
    const injectedForSender = fx.runtime.handlePrompt([{ type: 'text', text: '这个视频里有什么' }], { chat: { chatId: 'group:9', kind: 'group' }, senderId: '1' })
    assert.ok(injectedForSender?.at(-1)?.text?.includes('橘猫'))
    assert.equal(fx.runtime.handlePrompt([{ type: 'text', text: '我也看看' }], { chat: { chatId: 'group:9', kind: 'group' }, senderId: '2' }), undefined)
  } finally { fx.cleanup() }
})

test('引用之前的视频提问：仅通过官方 get_msg 取物，以自己的命名空间解析和注入', async () => {
  const seen = []
  const fx = makeFixture({
    onebot: async (action, params) => {
      seen.push({ action, params })
      return { message: [{ type: 'video', data: { url: 'https://cdn.example/quoted.mp4' } }] }
    },
  })
  try {
    const msg = {
      kind: 'private', chatId: 'private:2', userId: '2', text: '这个视频里是什么？', messageId: '3000', replyId: '2500',
      raw: { message: [{ type: 'text', data: { text: '这个视频里是什么？' } }] }, mentioned: false,
    }
    assert.equal(await fx.runtime.handleMessage(msg), false)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(seen.length, 1)
    assert.equal(seen[0].action, 'get_msg')
    assert.equal(seen[0].params.message_id, 2500)
    const record = fx.runtime._internals.contexts.latest({ chatId: 'private:2', userId: '2', ttlMs: 60_000 })
    assert.equal(record.messageId, '2500')
    assert.equal(record.locator.messageId, '2500')
    assert.ok(fx.runtime.handlePrompt([{ type: 'text', text: '这个视频里是什么？' }], { chat: { chatId: 'private:2', kind: 'private' }, senderId: '2' })?.at(-1)?.text?.includes('橘猫'))
    // 引用源里有恶意/非视频内容不应阻断普通聊天。
    fx.setOnebot(async () => ({ message: [{ type: 'text', data: { text: '普通文字' } }] }))
    assert.equal(await fx.runtime.handleMessage({ ...msg, messageId: '3001', replyId: '2501' }), false)
    assert.equal(fx.stats().analyzeCalls, 1)
  } finally { fx.cleanup() }
})

test('结构化结果缓存：同用户同内容同配置的第二个消息走缓存，不再调用视觉模型', async () => {
  const fx = makeFixture({ hash: async () => 'a'.repeat(64), settings: { cooldownSec: 0 } })
  try {
    assert.equal(await fx.runtime.handleMessage(videoMsg()), false)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(await fx.runtime.handleMessage(videoMsg()), false)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(fx.runtime._internals.usage.snapshot('1').analyses, 1)
    assert.equal(fx.runtime._internals.usage.snapshot('1').cacheHits, 1)
    assert.equal(fx.runtime._internals.contexts.stats().records, 2)
  } finally { fx.cleanup() }
})

test('模型错误对普通用户只显示自然短句，日志脱敏 API Key、URL 和查询凭据', async () => {
  const secret = 'sk-SUPER-SECRET-VISION-KEY-123456'
  const fx = makeFixture({
    settings: { visionApiKey: secret, cooldownSec: 0 },
    analyze: async () => { throw new Error(`upstream failed key=${secret} at https://api.example.com/v1?token=TOPSECRET`) },
  })
  try {
    const claimed = await fx.runtime.handleMessage(videoMsg())
    assert.equal(claimed, true)
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.equal(fx.replies.length, 1)
    assert.ok(!fx.replies[0].text.includes(secret))
    assert.ok(!fx.replies[0].text.includes('TOPSECRET'))
    assert.ok(!fx.replies[0].text.includes('http'))
    const logs = fx.logs.join('\n')
    assert.ok(logs.includes('video_analysis_failed_message'))
    assert.ok(!logs.includes(secret), '日志里绝不能出现 API Key')
    assert.ok(!logs.includes('TOPSECRET'))
    assert.ok(!logs.includes('https://api.example.com'))
  } finally { fx.cleanup() }
})

test('未配置 / 外部授权未确认时拦住视频消息，给自然提示，不把未解析内容交给主模型', async () => {
  const fx = makeFixture({ settings: { visionBaseUrl: '' } })
  try {
    const claimed = await fx.runtime.handleMessage(videoMsg())
    assert.equal(claimed, true)
    assert.equal(fx.stats().analyzeCalls, 0)
    assert.equal(fx.replies.length, 1)
    assert.ok(!fx.replies[0].text.includes('undefined'))
  } finally { fx.cleanup() }

  const fx2 = makeFixture({ settings: { visionProvider: 'openai', visionBaseUrl: 'https://api.example.com/v1', visionModel: 'gpt-4o-mini', visionApiKey: 'sk-abc' } })
  try {
    const claimed = await fx2.runtime.handleMessage(videoMsg())
    assert.equal(claimed, true)
    assert.equal(fx2.stats().analyzeCalls, 0)
    assert.match(fx2.replies.at(-1).text, /授权/)
  } finally { fx2.cleanup() }
})

test('命令权限元数据：11 个普通命令 delegatable，5 个管理命令仅主人；管理动作在运行时再次校验', async () => {
  const fx = makeFixture()
  try {
    const names = fx.commands.map((x) => x.name)
    for (const name of ['视频帮助', '视频状态', '分析视频', '详细分析', '视频摘要', '视频字幕', '视频评价', '重新分析', '分析片段', '清除视频缓存', '视频用量']) {
      assert.ok(names.includes(name), name)
      assert.equal(command(fx, name).delegatable, true, `${name} 应可由主人显式委托`)
    }
    for (const name of ['开启视频识别', '关闭视频识别', '测试视觉模型', '测试FFmpeg', '视频配置状态']) {
      assert.ok(names.includes(name), name)
      assert.equal(command(fx, name).delegatable, false, `${name} 管理命令不得委托`)
    }
    assert.equal(command(fx, '测试视觉模型').sensitive, true)
    assert.equal(command(fx, '视频配置状态').sensitive, true)
    assert.equal(fx.commands.length, 16)

    const nonOwner = { chatId: 'private:2', userId: '2', kind: 'private' }
    const denied = await command(fx, '关闭视频识别').run('', nonOwner)
    assert.match(denied, /只有主人/)
    assert.equal(fx.settings.enabled, true)
    const deniedClear = await command(fx, '清除视频缓存').run('全部', nonOwner)
    assert.match(deniedClear, /只有主人/)
    const deniedUsage = await command(fx, '视频用量').run('全部', nonOwner)
    assert.match(deniedUsage, /只有主人/)
    const closed = await command(fx, '关闭视频识别').run('', { chatId: 'private:1', userId: '1' })
    assert.match(closed, /关闭/)
    assert.equal(fx.settings.enabled, false)
    const opened = await command(fx, '开启视频识别').run('', { chatId: 'private:1', userId: '1' })
    assert.match(opened, /开启/)
    assert.equal(fx.settings.enabled, true)
    const tools = await command(fx, '测试FFmpeg').run('', { chatId: 'private:1', userId: '1' })
    assert.match(tools, /FFmpeg 测试通过/)
    const testVision = await command(fx, '测试视觉模型').run('', { chatId: 'private:1', userId: '1' })
    assert.match(testVision, /连通正常/)
    const configText = await command(fx, '视频配置状态').run('', { chatId: 'private:1', userId: '1' })
    assert.match(configText, /视频感知配置状态/)
    assert.ok(!configText.includes('sk-SUPER'), '配置状态不显示 API Key')
  } finally { fx.cleanup() }
})

test('帮助/状态/用量与命令错误回执都能运行；管理命令错误只给主人错误码，不泄露细节', async () => {
  const fx = makeFixture()
  try {
    const owner = { chatId: 'private:1', userId: '1', kind: 'private' }
    const help = await command(fx, '视频帮助').run('', owner)
    assert.match(help, /直接发视频/)
    assert.match(help, /\/分析片段 00:05-00:10/)
    const status = await command(fx, '视频状态').run('', owner)
    assert.match(status, /视频感知状态/)
    assert.match(status, /今日自己/)
    const usage = await command(fx, '视频用量').run('', owner)
    assert.match(usage, /真正分析/)
    assert.match(usage, /命中缓存/)
    const missing = await command(fx, '详细分析').run('', owner)
    assert.match(missing, /没有记着|先发一段/)
    const badRange = await command(fx, '分析片段').run('abc', owner)
    assert.match(badRange, /时间范围/)
  } finally { fx.cleanup() }
})

test('命令：详细分析/摘要/字幕/评价读缓存；片段重析挂焦点；重新分析强制刷新；清除只清当前用户', async () => {
  const fx = makeFixture()
  try {
    const owner = { chatId: 'private:1', userId: '1', kind: 'private' }
    await fx.runtime.handleMessage(videoMsg())
    assert.equal(fx.stats().analyzeCalls, 1)
    assert.match(await command(fx, '详细分析').run('', owner), /详细分析/)
    assert.match(await command(fx, '视频摘要').run('', owner), /视频摘要/)
    assert.match(await command(fx, '视频字幕').run('', owner), /画面里的文字\/字幕/)
    assert.match(await command(fx, '视频评价').run('', owner), /暖色调与慢推镜头/)
    assert.equal(fx.stats().analyzeCalls, 1, '详细/摘要/字幕/评价只读已有结构化结果，不再请求模型')

    const seg = await command(fx, '分析片段').run('00:02-00:05', owner)
    assert.match(seg, /片段 00:02–00:05/)
    assert.equal(fx.stats().analyzeCalls, 2)
    let latest = fx.runtime._internals.contexts.latest({ chatId: 'private:1', userId: '1', ttlMs: 60_000 })
    assert.deepEqual(latest.focus.range, { startSec: 2, endSec: 5 })
    assert.match(latest.focus.result.visual.summary, /橘猫/)
    const prompt = fx.runtime.handlePrompt([{ type: 'text', text: '这一段里呢' }], { chat: { chatId: 'private:1', kind: 'private' }, senderId: '1' })
    assert.ok(prompt.at(-1).text.includes('clip'))

    const re = await command(fx, '重新分析').run('', owner)
    assert.match(re, /重新看过了/)
    assert.equal(fx.stats().analyzeCalls, 3)
    latest = fx.runtime._internals.contexts.latest({ chatId: 'private:1', userId: '1', ttlMs: 60_000 })
    assert.equal(latest.focus, undefined, '完整重新分析后旧片段焦点被清掉')

    // 另一个用户/聊天有独立上下文；当前用户的“清除”不影响别人。
    const other = { chatId: 'private:1', userId: '2', kind: 'private' }
    await fx.runtime.handleMessage(videoMsg({ chatId: 'private:1', userId: '2' }))
    assert.equal(fx.stats().analyzeCalls, 4)
    const cleared = await command(fx, '清除视频缓存').run('', owner)
    assert.match(cleared, /清掉了/)
    assert.equal(fx.runtime._internals.contexts.latest({ chatId: 'private:1', userId: '1', ttlMs: 60_000 }), null)
    assert.ok(fx.runtime._internals.contexts.latest({ chatId: 'private:1', userId: '2', ttlMs: 60_000 }))
    const all = await command(fx, '清除视频缓存').run('全部', owner)
    assert.match(all, /所有用户/)
    assert.equal(fx.runtime._internals.contexts.stats().records, 0)
  } finally { fx.cleanup() }
})

test('群聊所有视频模式 / 私聊关闭等开关不会越过；开启私聊关闭时也不把视频交给主模型', async () => {
  const fx = makeFixture({ settings: { privateEnabled: false } })
  try {
    assert.equal(await fx.runtime.handleMessage(videoMsg()), true)
    assert.equal(fx.stats().analyzeCalls, 0)
    assert.equal(fx.replies.length, 0)
  } finally { fx.cleanup() }
  const all = makeFixture({ settings: { groupEnabled: true, groupMentionOnly: false, cooldownSec: 0 } })
  try {
    const res = await all.runtime.handleMessage(videoMsg({ kind: 'group', chatId: 'group:3', userId: '1' }))
    assert.equal(res, false)
    assert.equal(all.stats().analyzeCalls, 1)
  } finally { all.cleanup() }
})

test('自然语言片段重析：有最近视频时，“看看 00:02-00:05 的视频片段”会自动重新分析指定段', async () => {
  const fx = makeFixture()
  try {
    await fx.runtime.handleMessage(videoMsg())
    const before = fx.stats().analyzeCalls
    const msg = {
      kind: 'private', chatId: 'private:1', userId: '1', text: '看看 00:02-00:05 的视频片段里发生了什么', messageId: '8100',
      raw: { message: [{ type: 'text', data: { text: '看看 00:02-00:05 的视频片段里发生了什么' } }] }, replyId: '',
    }
    assert.equal(await fx.runtime.handleMessage(msg), false)
    assert.equal(fx.stats().analyzeCalls, before + 1)
    const latest = fx.runtime._internals.contexts.latest({ chatId: 'private:1', userId: '1', ttlMs: 60_000 })
    assert.deepEqual(latest.focus.range, { startSec: 2, endSec: 5 })
    const prompt = fx.runtime.handlePrompt([{ type: 'text', text: msg.text }], { chat: { chatId: 'private:1', kind: 'private' }, senderId: '1' })
    assert.ok(prompt.at(-1).text.includes('clip'))
  } finally { fx.cleanup() }
})
