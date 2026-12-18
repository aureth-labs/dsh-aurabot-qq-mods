// 场景创意推荐：别人问「有啥风景好的地方」，给她一份能直接照着画的清单——
// 每条落到一个地方、一个时间、一个机位、一束光，附一句能抄进提示词的光色片段。
// 清单可以自己给（设置里填一个 JSON 文件），不给就用内置的 25 条。
// 还能接上她自己的记忆：记忆里提过的地点，会让对应场景往前排，并在输出里带一句「记得……」。

import { readFileSync } from 'node:fs'
import { loadScenes } from './lib/catalog.mjs'
import { parseMemories, matchMemories } from './lib/memory.mjs'
import { searchScenes, formatList } from './lib/search.mjs'

/** 读文件，给 loadScenes / 记忆用。抽出来是为了测试时替换掉。 */
const readText = (file) => readFileSync(file, 'utf8')

export default {
  id: 'scene-idea',
  name: '场景创意推荐',
  version: '1.1.0',
  api: 1,
  description: '别人问「有啥好看的场景」，给她一份能直接拍的清单：地点、时间、机位、光、配色，再加一句能抄的提示词；能接上她自己的记忆',
  defaults: {
    enabled: true,
    sceneFile: '',
    count: 3,
    tone: 'any',
    hint: true,
    memoryFile: '',
    memoryWeight: 3,
  },
  settings: [
    { key: 'enabled', label: '启用场景推荐', type: 'switch', hint: '关掉后 /场景 和她的场景工具都不响应' },
    {
      key: 'sceneFile',
      label: '自定义场景清单',
      type: 'text',
      hint: '留空用内置的 25 条。填一个 JSON 文件的绝对路径，格式见 README；同 id 会覆盖内置那条',
      placeholder: 'F:\\aurabot-data\\my-scenes.json',
    },
    { key: 'count', label: '一次推荐几个', type: 'number', min: 1, max: 8, hint: '默认 3' },
    {
      key: 'tone',
      label: '场景取向',
      type: 'select',
      options: [
        { value: 'any', label: '都行' },
        { value: 'real', label: '只给现实能拍的' },
        { value: 'fantasy', label: '只给幻想场景' },
      ],
      hint: '内置那批都是现实可拍的；幻想场景要自己往清单里加',
    },
    { key: 'hint', label: '附上可抄的提示词片段', type: 'switch', hint: '她就是自己写提示词的话，可以关掉' },
    {
      key: 'memoryFile',
      label: '记忆文件（可选）',
      type: 'text',
      hint: '填记忆导出的 JSON（{ items: [{ text, importance }] }）或一行一条的纯文本；只读。留空就不接记忆',
      placeholder: 'C:\\Users\\你\\.dsh\\plugins-data\\aurabot\\memories.json',
    },
    {
      key: 'memoryWeight',
      label: '记忆权重',
      type: 'number',
      min: 0,
      max: 10,
      hint: '记忆里提过的场景加多少分；0 = 只看关键词。默认 3',
    },
  ],

  setup(api) {
    // 每次现读设置和清单：主人改了设置不用重载模块
    const settings = () => api.settings() || {}

    const loadAll = () => {
      const s = settings()
      const { scenes, warnings } = loadScenes({ dir: api.dir, extraFile: s.sceneFile || '', readFile: readText })
      let memories = []
      if (s.memoryFile && String(s.memoryFile).trim()) {
        try {
          memories = parseMemories(readText(String(s.memoryFile).trim()))
        } catch (error) {
          warnings.push(`记忆文件读不到：${error.message}`)
        }
      }
      const weight = Number.isFinite(Number(s.memoryWeight)) ? Number(s.memoryWeight) : 3
      const memoryHits = matchMemories(scenes, memories)
      return { scenes, warnings, memories, memoryHits, memoryWeight: weight }
    }

    const recommend = ({ query = '', count, tone } = {}) => {
      const s = settings()
      const { scenes, warnings, memoryHits, memoryWeight, memories } = loadAll()
      if (!scenes.length) return { ok: false, message: `场景库是空的。${warnings.join('；')}` }
      const picked = searchScenes(scenes, {
        query,
        tone: tone || s.tone || 'any',
        count: count ?? s.count,
        memoryHits,
        memoryWeight,
      })
      const title = query ? `跟「${query}」对得上的` : memories.length ? '随手挑几个（记忆排前面）' : '随手挑几个'
      const text = formatList(picked, { title, hint: s.hint !== false })
      return { ok: true, message: text, scenes: picked, warnings, memories: memories.length }
    }

    // ── 命令：主人（或授权的人）在私聊 / 白名单群发「/场景 夜」 ──
    api.command({
      name: '场景',
      aliases: ['场景推荐', 'scene'],
      desc: '推荐可以拍 / 可以画的场景，带机位和光。例：/场景 夜 雨',
      run: (arg) => {
        const s = settings()
        if (!s.enabled) return '场景推荐关着。'
        const r = recommend({ query: arg })
        return r.message
      },
    })

    // ── 工具：她自己决定什么时候用 ──
    api.tool(({ chat }) => {
      if (chat.kind === 'system') return []
      if (!settings().enabled) return []
      return api.defineTool({
        name: 'scene_idea',
        description:
          '推荐可拍 / 可画的场景。别人问「有啥好看的场景」「去哪拍」「什么背景好看」时用。' +
          '返回若干条：地点、时间、机位（高度 / 景别 / 构图）、光、配色、适合的衣服，以及一句能抄进提示词的光色片段。' +
          '配置了记忆之后，她记忆里提过的地方会排在前面，并带一行「记得：……」。',
        properties: {
          query: { type: 'string', description: '关键词，比如 海边 / 夜 / 雨 / 室内 / 秋天；不知道就说「随便」或不填' },
          count: { type: 'number', description: '要几条，1~8，默认按设置' },
          tone: { type: 'string', description: 'real 只要现实能拍的；fantasy 只要幻想场景；不填按设置' },
        },
        required: [],
        execute: async ({ query, count, tone }) => {
          const r = recommend({ query: query || '', count, tone })
          if (!r.ok) return { ok: false, message: r.message }
          const warn = r.warnings?.length ? `\n\n（注意：${r.warnings.join('；')}）` : ''
          return { ok: true, message: r.message + warn }
        },
      })
    })

    // ── 规则：让她知道自己有这个本事 ──
    api.rule((kind) => {
      if (kind === 'private' && !settings().enabled) return ''
      const s = settings()
      const where = s.sceneFile ? '内置清单 + 主人给的清单' : '内置场景库'
      const mem = s.memoryFile ? '；清单里对得上她记忆的那几条会排在前面，带上「记得：……」' : ''
      return `别人问「有啥好看的场景 / 去哪拍 / 什么背景好」时，用 scene_idea 工具，从${where}里挑几条给他，每条带上机位、光、配色${mem}；不要凭空编地点。`
    })
  },
}
