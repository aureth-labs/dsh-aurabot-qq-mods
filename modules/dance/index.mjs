import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { motionIdOf, parseAsk } from './lib/ask.mjs'
import { loadPoses, placeholderFigure, resolveFigurePaths, SAMPLE_NAME } from './lib/figure.mjs'
import { listPresets, PRESETS, resolveMotion } from './lib/motion.mjs'
import { renderDance } from './lib/render.mjs'

const COOLDOWN_MS = 30_000
const KEEP_FILES = 12

export default {
  id: 'dance',
  name: '跳个舞',
  version: '1.0.0',
  description: '用主人给的形象素材，配四个内置舞步，在本地把一段循环舞蹈渲染成动图发到聊天里',
  api: 1,
  defaults: {
    figurePath: '',
    motion: 'sway',
    width: 260,
    height: 340,
    fps: 12,
    seconds: 4,
    transparent: false,
    background: '#f7f2e8',
  },
  settings: [
    { key: 'figurePath', label: '形象素材', type: 'text', placeholder: '留空用自带示例', hint: `一张全身 PNG 的路径，或者装着多张姿势 PNG 的文件夹。留空用模块自带的 assets/${SAMPLE_NAME}` },
    { key: 'motion', label: '默认舞步', type: 'select', options: listPresets().map((m) => ({ value: m.id, label: m.name })), hint: '聊天里也可以「跳舞 蹦迪」临时指定' },
    { key: 'width', label: '画幅宽', type: 'number', min: 120, max: 480, step: 10 },
    { key: 'height', label: '画幅高', type: 'number', min: 160, max: 640, step: 10 },
    { key: 'fps', label: '帧率', type: 'number', min: 6, max: 20, step: 1, hint: '越高越顺，文件也越大' },
    { key: 'seconds', label: '时长（秒）', type: 'number', min: 1, max: 8, step: 1 },
    { key: 'transparent', label: '透明背景', type: 'switch', hint: '关闭时用下面的底色，QQ 里更清楚' },
    { key: 'background', label: '底色', type: 'text', placeholder: '#f7f2e8' },
  ],

  setup(api) {
    const cooldown = new Map()
    let cached = { key: '', path: '' }

    const figurePaths = () => {
      const settings = api.settings()
      const paths = resolveFigurePaths(settings.figurePath, api.dir)
      if (paths.length) return paths
      // 用户把素材删了、或者填错路径：用自带示例顶上，别让「跳舞」变成报错。
      return []
    }

    const buildGif = async (motionId) => {
      const settings = api.settings()
      const motion = resolveMotion(
        { motion: motionId || settings.motion },
        { fps: settings.fps, seconds: settings.seconds },
      )
      const key = [
        motion.id, motion.fps, motion.seconds, motion.bob, motion.sway,
        settings.width, settings.height, settings.transparent, settings.background, settings.figurePath,
      ].join('|')
      if (cached.key === key && cached.path && existsSync(cached.path)) return { path: cached.path, motion }

      const paths = figurePaths()
      const poses = paths.length ? loadPoses(paths) : [placeholderFigure()]
      const gif = renderDance({
        poses,
        motion,
        width: clampNumber(settings.width, 260, 120, 480),
        height: clampNumber(settings.height, 340, 160, 640),
        transparent: Boolean(settings.transparent),
        background: parseColor(settings.background),
      })
      const dir = api.dataDir('out')
      mkdirSync(dir, { recursive: true })
      const path = join(dir, `dance-${motion.id}-${Date.now()}.gif`)
      writeFileSync(path, gif)
      cached = { key, path }
      prune(dir)
      return { path, motion }
    }

    const sendDance = async (chatId, motionId) => {
      const { path, motion } = await buildGif(motionId)
      await api.sendImage(chatId, path)
      return motion
    }

    api.on('message', async (msg) => {
      const ask = parseAsk(msg.text)
      if (!ask) return false
      const now = Date.now()
      const last = cooldown.get(msg.chatId) || 0
      if (now - last < COOLDOWN_MS) {
        await api.reply(msg, '刚跳完，喘口气嘛')
        return true
      }
      cooldown.set(msg.chatId, now)
      try {
        await sendDance(msg.chatId, ask.motion)
      } catch (error) {
        api.log.warn(`跳舞失败：${error?.message || error}`)
        await api.reply(msg, '这支舞没编出来…检查一下形象素材？')
      }
      return true
    })

    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      return api.defineTool({
        name: 'dance_now',
        description: '用主人的形象素材跳一支舞，把动图发到当前聊天。有人要看跳舞、问你会不会跳时用它。',
        properties: {
          motion: {
            type: 'string',
            description: `舞步：${listPresets().map((m) => `${m.id}（${m.name}）`).join('、')}`,
          },
        },
        execute: async ({ motion }) => {
          const picked = motionIdOf(motion)
          try {
            const played = await sendDance(chat.chatId, picked)
            return { ok: true, message: `跳了一支「${played.name}」，动图已经发到聊天里了` }
          } catch (error) {
            return { ok: false, message: `跳舞失败：${error?.message || error}` }
          }
        },
      })
    })

    api.rule(() => '你有一套自己的舞蹈：别人想看你跳舞时，用 dance_now 工具真的跳一支发过去，不要只用文字说你在跳。')

    api.command({
      name: '舞步',
      desc: '看看有哪些舞步',
      run: () => {
        const current = api.settings().motion
        const lines = listPresets().map((m) => `${current === m.id ? '·' : ' '} ${m.id}（${m.name}）：${m.description}`)
        return [`会跳这些（· 是当前默认）：`, ...lines, '', '聊天里发「跳舞」或「跳舞 蹦迪」可以直接跳。'].join('\n')
      },
    })

    api.command({
      name: '换舞步',
      desc: '换默认舞步：换舞步 蹦迪',
      run: (arg) => {
        const id = motionIdOf(arg)
        if (!id) return `没这个舞步。可选：${Object.keys(PRESETS).join('、')}`
        api.saveSettings({ motion: id })
        return `默认舞步换成「${PRESETS[id].name}」了`
      },
    })

    api.command({
      name: '换形象',
      desc: '换形象素材：换形象 D:\\pics\\me.png',
      run: (arg) => {
        const path = String(arg || '').trim()
        if (!path) return '给我一个 PNG 的路径，或者装着姿势 PNG 的文件夹'
        if (!existsSync(path)) return `找不到这个路径：${path}`
        const stat = statSync(path)
        if (stat.isFile() && !/\.png$/i.test(path)) return '形象素材要是 PNG（JPG 先另存成 PNG 再给我）'
        if (stat.isDirectory() && !readdirSync(path).some((name) => /\.png$/i.test(name))) return '这个文件夹里没有 PNG'
        api.saveSettings({ figurePath: path })
        return '换好了，发「跳舞」试试'
      },
    })

    return {
      presets: listPresets,
      render: buildGif,
    }
  },
}

function clampNumber(value, fallback, min, max) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.min(max, Math.max(min, Math.round(number)))
}

function parseColor(value) {
  const text = String(value || '').trim().replace(/^#/, '')
  if (!/^[0-9a-f]{6}$/i.test(text)) return [247, 242, 232]
  return [parseInt(text.slice(0, 2), 16), parseInt(text.slice(2, 4), 16), parseInt(text.slice(4, 6), 16)]
}

/** 只留最近几张，别把主人的数据目录堆满。 */
function prune(dir) {
  try {
    const files = readdirSync(dir)
      .filter((name) => name.endsWith('.gif'))
      .map((name) => ({ name, at: statSync(join(dir, name)).mtimeMs }))
      .sort((a, b) => b.at - a.at)
    for (const file of files.slice(KEEP_FILES)) unlinkSync(join(dir, file.name))
  } catch (error) {
    // 清理失败不影响这次发送
  }
}
