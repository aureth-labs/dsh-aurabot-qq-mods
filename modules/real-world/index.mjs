// ───────────────────────────── 目录 ─────────────────────────────
// 文件挺长，按功能找的话直接搜右边的关键字（行号会随改动漂移，别信固定行）。
//
//   配置默认值与常量            const DEFAULTS
//   内置地图 / 地区 / 地点      const BUILTIN_PLACES
//   归一化与自动布点            function pickAutoPosition
//   模块元数据（面板/简介）     description:
//   setup / 人格隔离 / 状态     setup(api) {
//   空状态与加载                function emptyState
//   地图 / 地区 / 地点操作      function saveRegion
//   行程汇报 / 道别             async function maybeReport
//   睡觉探测（回音 + 网关）     const gatewayOk
//   移动与行程                  function progressTravel
//   路上提示 / 到点提醒         function movePrompt
//   探索                        function startExplore
//   随机事件                    function tryEvent
//   注入：context / rule        api.context(
//   回访总结                    function runReflection
//   工具定义                    api.tool(
//   命令                        api.command(
//   面板接口（route）           api.route(
//
// ────────────────────────────────────────────────────────────────

// 她的世界（real-world）：给她一个具体的地理位置和时间表。
//
// 做这几件事：
//   1) 地图配置：可以保存多套地图，随时切换；新地图默认只有一张「家」的固定卡片（删不掉）
//   2) 时间表：外出活动时间段（默认 10:00–22:00）+ 移动间隔（默认 2 小时）
//   3) 到点提醒：该动身时主动提醒她自己选地点和理由，用工具 real_world_move 记下来
//   4) 每轮注入：现在在哪、这个地方是什么样、她当初为什么来
//   5) 汇报行程（可选）：到点换了地方，就主动跟主人说一声
//
// 两个松绑开关：
//   - 允许晚回：22:00 之后可以自己选择再玩一小时（最晚 23:00）
//   - 允许夜不归宿：今晚可以自己选择不回家

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { Dreamer } from './lib/dream.mjs'

const DEFAULTS = {
  enabled: true,
  startTime: '10:00',
  endTime: '22:00',
  intervalHours: 2,
  allowLateReturn: false,
  allowOvernight: false,
  reportOnMove: true,    // 到点换了地方 / 选了晚回或夜不归宿，主动跟主人汇报（默认开）
  chatProtectMinutes: 10, // 主人刚发过消息（默认 10 分钟内）就不催换地方
  allowSelfOuting: true,  // 允许她自己出门：关掉就完全不到点提醒她定行程
  reportChance: 100,      // 换地方后主动汇报的触发概率（0~100）
  reportMinGapMinutes: 120, // 两次汇报之间至少隔多久（分钟，默认跟移动间隔一样是 2 小时）
  rideMode: '电车',        // 跨地区长途手段（自由填写，提示词里用它）
  rideMinutes: 15,        // 跨地区那一段坐多久（分钟）
  reflectEnabled: true,   // 每晚到点让她总结今天的经历、修地图
  reflectTime: '23:30',   // 总结时间
  eventEnabled: true,     // 随机事件池：她待的地点绑了池子时，按概率触发小事件
  eventCooldownHours: 2,  // 同一地点两次事件之间至少隔多久（小时）
  withOwnerMinutes: 10,   // 主人邀请出门后，他多久没说话就当「分开了」（分钟）
  farewellByModel: false, // 道别用模型现写（默认关：直接发固定文案，不多花一次模型）
  silentFillMinutes: 5,   // 提醒发出去后多久没任何动静，就当她没说（多半在睡）：移动提醒→原地待着，回家提醒→「待回家」
  sleepByPromptBlock: false, // 我的睡眠模块是「注入拦截」型：只把注入失败当睡着，不靠回声探测
  exploreEnabled: false,   // 允许她自己去没去过的地方转转，回来写进地图
  exploreMinutes: 30,      // 区域内探索要花多久（分钟）
  exploreMaxPlaces: 2,     // 每个地区最多允许多少个「她探出来的地点」（-1 = 不限，但每天一次）
  exploreMaxRegions: 1,    // 最多允许多少个「她探出来的地区」（-1 = 不限，但每天一次）

  // ---- 精力 ----
  energyEnabled: true,        // 精力系统总开关
  energyDrainPerHour: 4,      // 平时每小时掉多少（0~100 的那套刻度）
  energyDrainWalkPerHour: 12, // 走路移动时每小时掉多少（代替平时的）
  energyDrainRidePerHour: 2,  // 坐车长途时每小时掉多少
  energyDrainWorkPerHour: 20, // 打工时每小时掉多少
  energySleepyBelow: 20,      // 低于这个就开始犯困
  energyUrgentBelow: 10,      // 低于这个、又不在安全地点 → 催她找地方睡

  // ---- 睡眠 ----
  sleepEnabled: true,             // 自动睡觉总开关
  sleepyFromTime: '23:00',        // 过了这个点就开始犯困（跟精力无关，只是状态）
  autoSleepFromTime: '00:00',     // 过了这个点、又在犯困、又没人说话 → 才真的睡下去
  nightSilenceMinutes: 10,        // 夜里犯困后：这么多分钟没私聊 → 直接睡
  napStartTime: '13:00',          // 午睡窗口开始
  napEndTime: '15:00',            // 午睡窗口结束
  napSilenceMinutes: 30,          // 午间犯困后：这么多分钟没私聊 → 直接睡
  napHours: 2,                    // 午睡睡多久
  forceSleepHours: 1,             // 精力归零时强制睡多久（不是午睡时段时）
  wakeTime: '08:00',              // 夜里睡下后几点醒
  wakeJitterMinutes: 20,          // 起床时间的随机波动（±分钟，0 = 精确到点）
  sleepEnergyRestore: 18,         // 每睡一小时回多少精力
  wakingMinutes: 10,              // 醒来后「刚睡醒」状态持续多久（0 = 不提）

  // 睡着时被私聊叫醒：前 wakeByChatAfter 条不理，之后每条多 wakeByChatChance% 的概率醒
  wakeByChatEnabled: true,
  wakeByChatAfter: 3,             // 前几条不唤醒
  wakeByChatChance: 25,           // 从第 after+1 条起，每条叠加的概率（%）

  // 睡前准备期：满足条件后不是立刻睡，先等一个 5~10 分钟的随机时间
  sleepPrepMinMinutes: 5,
  sleepPrepMaxMinutes: 10,
  prepOnGoodnight: true,          // 犯困时说「晚安 / 睡吧」这类话 → 进入准备期

  // ---- 做梦 ----
  dreamEnabled: true,             // 做梦总开关
  dreamStartAfterMinutes: 60,     // 睡着多久后开始尝试做梦
  dreamCooldownMinutes: 120,      // 两段梦之间至少隔多久
  dreamMaxPerSleep: 2,            // 单次睡眠最多几段梦
  dreamKeywordCount: 5,           // 每次做梦随机抽几个关键词
  dreamTags: '旧房子,走不完的路,熟人,水,飞,找东西,错过,小时候,雨,光', // 手动意象
  dreamUsePurge: true,            // 生成时带上破甲规则
  dreamMaxTokens: 900,
  dreamReadSensation: true,       // 读动作模块留下的身体感受
  dreamTrailChance: 20,           // 最近 3 段日程参与做梦关键词的概率（%）

  // ---- 不安全地点的危险意外 ----
  dangerEnabled: true,
  dangerChance: 50,               // 在不安全地点睡着时触发的概率（%）
}

const DEFAULT_HOME_INFO = '一室一厅的小公寓，窗帘常年只拉一半，桌上堆着没收拾的东西'
const DEFAULT_REGION_NAME = '家附近'
const DEFAULT_REGION_INFO = '老住宅区，几条窄街连着小店和便利店，走到地铁站要十几分钟'
const STATION_NAME = '车站'
// 跨区长途睡着的落点：电车不会因为她睡着就停，终点站是一个特殊地区
const TERMINAL_REGION_ID = '__terminal__'
const TERMINAL_REGION_NAME = '终点站'
const TERMINAL_STATION_INFO = '长长的一排站台，尽头还亮着灯；广播一直在报下一班几点'
const STATION_INFO = '离家最近的车站，站台不长，晚上只剩几盏灯'

/** 平面地图背景预设（简约平面地图风格，面板里按 id 画）。 */
const BG_PRESETS = [
  { id: 'urban', name: '都市' },
  { id: 'rural', name: '乡村' },
  { id: 'suburb', name: '郊外' },
  { id: 'wild', name: '山野' },
  { id: 'fantasy', name: '异世界' },
]
const BG_IDS = BG_PRESETS.map((b) => b.id)
const TRAVEL_WALK_NAME = '移动中'
const TRAVEL_RIDE_NAME = '长途移动中'
const TRAVEL_PLACE_NAMES = [TRAVEL_WALK_NAME, TRAVEL_RIDE_NAME]
const BG_IMAGE_MAX = 2_000_000   // 自定义背景图（data URL）最长 2MB，超了拒收

/** 地区背景：预设 id 或自定义图片 data URL。 */
function normalizeBg(bg) {
  if (!bg || typeof bg !== 'object') return null
  if (bg.type === 'preset' && BG_IDS.includes(String(bg.id))) return { type: 'preset', id: String(bg.id) }
  if (bg.type === 'image' && typeof bg.data === 'string' && /^data:image\//.test(bg.data) && bg.data.length <= BG_IMAGE_MAX) {
    return { type: 'image', data: bg.data }
  }
  return null
}

/** 地点标签。「安全」决定她能不能在这儿踏实睡一觉。 */
const TAGS = [
  { key: '打工', emoji: '💰', label: '打工' },
  { key: '情色', emoji: '❤️', label: '情色' },
  { key: 'explore', emoji: '🧭', label: '探索' },
  { key: 'safe', emoji: '🏠', label: '安全' },
]

/** 她探索出来的东西都带这个标签，用来数上限、也方便在面板里一眼认出来。 */
const EXPLORE_TAG = 'explore'
const TAG_KEYS = TAGS.map((t) => t.key)
const tagEmoji = (key) => (TAGS.find((t) => t.key === key) || {}).emoji || ''

/** 内置地图：名字 + 一句“这地方是什么样”。 */
// ---------- 随机事件池 ----------
// 每 10 分钟摇一次、5% 概率（固定，不给面板调）；同一地点一次停留最多触发一次，
// 两次之间至少隔 eventCooldownHours（默认 2 小时，可调）。
const EVENT_TRY_MS = 10 * 60_000
const EVENT_CHANCE = 5
const DEFAULT_EVENT_POOL_ID = 'daily'

/** 默认池：日常小事（15 字以内、能一句话讲完的事）。 */
const DEFAULT_EVENT_POOL = {
  id: DEFAULT_EVENT_POOL_ID,
  name: '日常小事',
  events: [
    '捡到钱了',
    '看到一个奇怪的人',
    '遇到了商品打折',
    '天上的云形状好奇怪',
    '摔了一跤',
    '走路不小心撞到人了',
    '走路被人撞了一下',
    '遇到了过于热情的推销员',
  ],
}

/** 在不安全的地方睡着时可能碰上的事：name 事件名 / hint 醒来时注入的话 / weight 权重。 */
const DEFAULT_DANGER_POOL = {
  id: 'danger',
  name: '不安全的地方睡着',
  events: [
    {
      name: '鞋子不见了',
      hint: '你醒来后发现自己的鞋子丢了一只，不知道去哪了',
      weight: 1,
    },
  ],
}

const DANGER_TAG = 'safe'

const BUILTIN_PLACES = [
  { name: '家', info: DEFAULT_HOME_INFO, fixed: true, tags: [DANGER_TAG] },
  { name: '楼下便利店', info: '24 小时，关东煮和罐装咖啡，店员认识她，从不问为什么半夜来', poolId: DEFAULT_EVENT_POOL_ID },
  { name: '街角咖啡馆', info: '二楼靠窗能看见整条街，人少，适合摊开本子写东西' },
  { name: '市立图书馆', info: '很安静，二层有可预约的琴房，管理员严格但会给常客留位置' },
  { name: '河边步道', info: '傍晚风大，路灯一盏一盏亮起来，栏杆边能听见水声', poolId: DEFAULT_EVENT_POOL_ID },
  { name: '公园长椅', info: '有几棵老树和一座钢琴雕塑，周末会有街头艺人', poolId: DEFAULT_EVENT_POOL_ID },
  { name: '商业街', info: '人多、霓虹和橱窗，走久了脚会累，但也最不容易被认出来', poolId: DEFAULT_EVENT_POOL_ID },
  { name: '公寓天台', info: '能看到半个城区，风比地面大，晚上有点冷' },
  { name: '学校琴房', info: '白天没人的时候能进去练一会儿，琴有点旧，中音区有个键发闷' },
  { name: '猫咖', info: '十几只猫，角落最里面那只黑猫愿意靠过来' },
  { name: '超市', info: '生鲜在负一层，晚上八点后打折，阿姨会用大嗓门喊', poolId: DEFAULT_EVENT_POOL_ID },
  { name: '旧书店', info: '能站着看一下午，老板不管，结账时才抬头' },
  { name: '地铁站', info: '换乘通道很长，风从隧道里吹上来，混着人声', poolId: DEFAULT_EVENT_POOL_ID },
  { name: '河堤', info: '走二十分钟能到，风比街上大，晚上有人在遛狗', poolId: DEFAULT_EVENT_POOL_ID },
]

const MOD = 'real-world'

function parseHm(text, fallback) {
  const m = String(text || '').match(/^(\d{1,2})[:：](\d{2})$/)
  if (!m) return fallback
  const h = Number(m[1]); const min = Number(m[2])
  if (h < 0 || h > 23 || min < 0 || min > 59) return fallback
  return h * 60 + min
}

const fmtHm = (minutes) => {
  const m = ((Math.round(minutes) % 1440) + 1440) % 1440
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

const ymdOf = (ms) => {
  const d = new Date(ms)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

const minutesOf = (ms) => {
  const d = new Date(ms)
  return d.getHours() * 60 + d.getMinutes()
}

const clockOf = (ms) => fmtHm(minutesOf(ms))
const uid = () => Math.random().toString(36).slice(2, 8)

/** 一个地区的地点列表：「家」只可能出现在其中一个地区；车站每个地区必有。 */
function normalizePlaces(places) {
  const list = (Array.isArray(places) ? places : [])
    .map((p) => {
      const info = String(p?.info || '').trim().slice(0, 120)
      const infoBase = String(p?.infoBase || '').trim().slice(0, 120)
      const updatedAt = Number(p?.updatedAt) || 0
      const travel = Number(p?.travelMinutes)
      const prefRaw = Number(p?.pref)
      const x = Number(p?.x)
      const y = Number(p?.y)
      return {
        name: String(p?.name || '').trim().slice(0, 20),
        info,
        // 平面地图坐标：0~1，左上角是 (0,0)；一个地区约 2km×2km
        ...(Number.isFinite(x) && x >= 0 && x <= 1 ? { x: Math.round(x * 1000) / 1000 } : {}),
        ...(Number.isFinite(y) && y >= 0 && y <= 1 ? { y: Math.round(y * 1000) / 1000 } : {}),
        ...(infoBase ? { infoBase } : {}),
        ...(updatedAt ? { updatedAt } : {}),
        // 预留：从别处过来要走多少分钟（移动用时功能还没做，先留位）
        ...(Number.isFinite(travel) && travel > 0 ? { travelMinutes: Math.round(travel) } : {}),
        // 喜好权重：0~200，默认 100；越高她越倾向于去这里（面板可改，每晚总结也会调）
        pref: Number.isFinite(prefRaw) ? Math.max(0, Math.min(200, Math.round(prefRaw))) : 100,
        // 自定义图标（emoji，留空就用默认判定）
        ...(String(p?.icon || '').trim() ? { icon: String(p.icon).trim().slice(0, 4) } : {}),
        // 绑定的随机事件池（留空 = 这个地点不会有随机事件）
        ...(String(p?.poolId || '').trim() ? { poolId: String(p.poolId).trim().slice(0, 24) } : {}),
        tags: (Array.isArray(p?.tags) ? p.tags : []).map((t) => String(t).trim()).filter((t) => TAG_KEYS.includes(t)),
        // 记下输入里的标记（后面还要按 flag 判断车站/家，不能在这里丢掉）
        ...(p?.station === true ? { station: true } : {}),
        ...(p?.fixed === true ? { fixed: true } : {}),
      }
    })
    .filter((p) => p.name)

  // 「家」不再强制：一个地图里只有某一个地区有家（在外面由 normalizeMap 保证）
  // 注意：站名可以自定义（例如「XX 站」），所以 station 标记要沿用输入
  const out = list.map((p) => {
    // 家永远是安全地点：不管谁存的、什么时候存的，都补上安全标签
    const tags = Array.isArray(p.tags) ? [...p.tags] : []
    if (p.name === '家' && !tags.includes(DANGER_TAG)) tags.push(DANGER_TAG)
    return {
      ...p,
      tags,
      fixed: p.name === '家' ? true : undefined,
      station: p.station === true ? true : undefined,
    }
  })
  // 每个地区必须有且只有一个车站（固定卡，删不掉；简介可改）
  const stationIdx = out.findIndex((p) => p.station === true || p.name === STATION_NAME)
  if (stationIdx >= 0) {
    out[stationIdx] = { ...out[stationIdx], station: true, info: out[stationIdx].info || STATION_INFO }
  } else {
    out.push({ name: STATION_NAME, info: STATION_INFO, station: true })
  }
  return out.map((p) => {
    const clean = { ...p }
    if (!clean.fixed) delete clean.fixed
    if (!clean.station) delete clean.station
    return clean
  })
}

/** 两个地点之间至少隔开这么多（归一化坐标；地图 2km，0.05 ≈ 100m，比图标大一圈）。 */
const MIN_GAP = 0.09

// 移动耗时：每 100 米 2 分钟；跨地区中间那段的时长与手段都走设置
const WALK_METERS_PER_2MIN = 100
const DEFAULT_RIDE_MINUTES = 15

/** 找出离得太近的地点对。 */
function spacingConflicts(places) {
  const out = []
  const pts = (places || []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  for (let i = 0; i < pts.length; i += 1) {
    for (let j = i + 1; j < pts.length; j += 1) {
      const dx = pts[i].x - pts[j].x
      const dy = pts[i].y - pts[j].y
      const d = Math.sqrt(dx * dx + dy * dy)
      if (d < MIN_GAP) out.push({ a: pts[i].name, b: pts[j].name, d: Math.round(d * 2000) })
    }
  }
  return out
}

/** 把重叠的点沿径向推开（只动后出现的那个）。 */
function separatePlaces(places) {
  const list = (places || []).map((p) => ({ ...p }))
  for (let i = 0; i < list.length; i += 1) {
    const a = list[i]
    if (!Number.isFinite(a.x) || !Number.isFinite(a.y)) continue
    for (let j = 0; j < i; j += 1) {
      const b = list[j]
      if (!Number.isFinite(b.x) || !Number.isFinite(b.y)) continue
      let dx = a.x - b.x
      let dy = a.y - b.y
      let d = Math.sqrt(dx * dx + dy * dy)
      if (d >= MIN_GAP) continue
      if (d < 1e-6) { dx = 0; dy = -1; d = 1 }
      const push = (MIN_GAP - d) + 0.005
      a.x = Math.min(0.97, Math.max(0.03, Math.round((a.x + (dx / d) * push) * 1000) / 1000))
      a.y = Math.min(0.97, Math.max(0.03, Math.round((a.y + (dy / d) * push) * 1000) / 1000))
    }
  }
  return list
}

/**
 * 自动给新地点选一个位置：
 *   1) 把地图切成四块，数一下每块里已有地点数
 *   2) 选地点最少的那块（并列就随机一块）
 *   3) 在块里随机挑一个已有地点当锚点（块里没地点就用块中心）
 *   4) 以锚点为圆心随机角度、随机距离（略大于禁区）试位置，避开所有已有地点的禁区
 */
function pickAutoPosition(places, minGap = MIN_GAP) {
  const pts = (places || []).filter((p) => Number.isFinite(p.x) && Number.isFinite(p.y))
  const quadOf = (p) => (p.x < 0.5 ? 0 : 1) + (p.y < 0.5 ? 0 : 2)   // 0 左上 1 右上 2 左下 3 右下
  const counts = [0, 0, 0, 0]
  for (const p of pts) counts[quadOf(p)] += 1
  const fewest = Math.min(...counts)
  const pickFrom = [0, 1, 2, 3].filter((q) => counts[q] === fewest)
  const q = pickFrom[Math.floor(Math.random() * pickFrom.length)]

  const bounds = (qq) => ({
    x0: qq % 2 === 0 ? 0.05 : 0.53,
    x1: qq % 2 === 0 ? 0.47 : 0.95,
    y0: qq < 2 ? 0.05 : 0.53,
    y1: qq < 2 ? 0.47 : 0.95,
  })
  const b = bounds(q)
  const center = { x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2 }
  const inQuad = pts.filter((p) => quadOf(p) === q)
  const anchor = inQuad.length ? inQuad[Math.floor(Math.random() * inQuad.length)] : center

  const farEnough = (x, y) => pts.every((p) => Math.hypot(p.x - x, p.y - y) >= minGap)

  for (let i = 0; i < 400; i += 1) {
    const angle = Math.random() * Math.PI * 2
    const dist = minGap * (1.05 + Math.random() * 1.4)
    const x = Math.min(b.x1, Math.max(b.x0, anchor.x + Math.cos(angle) * dist))
    const y = Math.min(b.y1, Math.max(b.y0, anchor.y + Math.sin(angle) * dist))
    if (farEnough(x, y)) return { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }
  }

  // 兜底：在这块里按网格找第一个空位
  for (let gx = b.x0; gx <= b.x1; gx += 0.03) {
    for (let gy = b.y0; gy <= b.y1; gy += 0.03) {
      if (farEnough(gx, gy)) return { x: Math.round(gx * 1000) / 1000, y: Math.round(gy * 1000) / 1000 }
    }
  }
  return { x: Math.round(center.x * 1000) / 1000, y: Math.round(center.y * 1000) / 1000 }
}

/** 两点之间的走路分钟数（按直线距离，每 100m 约 2 分钟）。 */
function walkMinutesBetween(a, b) {
  if (!a || !b || !Number.isFinite(a.x) || !Number.isFinite(b.x) || !Number.isFinite(a.y) || !Number.isFinite(b.y)) return 5
  const meters = Math.hypot(a.x - b.x, a.y - b.y) * 2000
  return Math.max(1, Math.round(meters / (WALK_METERS_PER_2MIN / 2)))
}

/** 给没有坐标的地点自动排位置：车站在中心，家在中心偏一点，其余用 pickAutoPosition。 */
function layoutPlaces(places) {
  const list = places.map((p) => ({ ...p }))
  const station = list.find((p) => p.station) || list.find((p) => p.name === STATION_NAME)
  const home = list.find((p) => p.name === '家')
  if (station && station.x === undefined) { station.x = 0.5; station.y = 0.5 }
  if (home && home.x === undefined) { home.x = 0.42; home.y = 0.62 }

  const rest = list.filter((p) => p !== station && p !== home && p.x === undefined)
  for (const p of rest) {
    const placed = list.filter((x) => x !== p && Number.isFinite(x.x) && Number.isFinite(x.y))
    const pos = pickAutoPosition(placed)
    p.x = pos.x
    p.y = pos.y
  }
  return separatePlaces(list)
}

/** 一个地区：名字 + 地点（车站必有；家只可能在其中一个地区）。 */
function normalizeRegion(region, fallbackName = DEFAULT_REGION_NAME) {
  const r = region && typeof region === 'object' ? region : {}
  return {
    ...r,
    id: r.id || uid(),
    name: String(r.name || '').trim().slice(0, 20) || fallbackName,
    // 地区简介：一句话说清这一带是什么样——她探索出来的新地点要贴着这个风格写
    info: String(r.info || '').trim().slice(0, 160),
    scaleMeters: Number(r.scaleMeters) > 0 ? Number(r.scaleMeters) : 2000,
    bg: normalizeBg(r.bg),
    places: layoutPlaces(normalizePlaces(r.places)),
  }
}

/**
 * 一个地图预设：包含多个地区；整张地图里「家」只能有一个。
 * 顺序规则：把有「家」的地区放最前，方便看。
 */
function normalizeMap(map) {
  const m = map && typeof map === 'object' ? map : {}
  let regions = (Array.isArray(m.regions) ? m.regions : []).map((r, i) => normalizeRegion(r, i === 0 ? DEFAULT_REGION_NAME : `地区 ${i + 1}`))
  if (!regions.length) regions = [normalizeRegion(null)]

  // 全地图只留一个「家」：第一个带家的地区保留，其余删掉家（家不该出现在两个地区）
  let homeRegionId = ''
  for (const r of regions) {
    const homeIdx = r.places.findIndex((p) => p.name === '家')
    if (homeIdx < 0) continue
    if (!homeRegionId) {
      homeRegionId = r.id
      r.places[homeIdx] = { ...r.places[homeIdx], fixed: true, info: r.places[homeIdx].info || DEFAULT_HOME_INFO }
    } else {
      r.places = r.places.filter((_, i) => i !== homeIdx)
    }
  }
  // 一个家都没有：默认放在第一个地区
  if (!homeRegionId) {
    const first = regions[0]
    first.places.unshift({ name: '家', info: DEFAULT_HOME_INFO, fixed: true })
    homeRegionId = first.id
  }
  // 有家的地区排最前
  regions = [...regions].sort((a, b) => (a.id === homeRegionId ? -1 : 0) - (b.id === homeRegionId ? -1 : 0))
  return {
    ...m,
    id: m.id || uid(),
    name: String(m.name || '').trim().slice(0, 20) || '默认地图',
    homeRegionId,
    regions,
  }
}

export default {
  id: MOD,
  name: '她的世界',
  version: '0.4.0',
  api: 1,
  description:
    '一个你搭给她的世界：地图由你定，路线由她走。去哪儿、为什么去、待多久，都由她自己决定；你只管她的作息——几点出门、几点回家，也能直接邀她一起出门。路上按真实耗时走，走到哪儿你都能看见；每到一个地方会碰上点小事，她自己跑来跟你讲。每晚的经历会写回地点，她越喜欢的地方越常去。哪怕网断了，她的日子照常在过，只是她知道手机没信号。',
  panel: 'panel.js',
  settings: [
    { key: 'enabled', label: '启用', type: 'switch' },
  ],

  setup(api) {
    const log = api.log
    const cfg = () => ({ ...DEFAULTS, ...(api.settings() || {}) })
    // 随机事件要落一条记忆：记忆模块可能没装/没开，全部走可选链
    const memoryOf = () => { try { return api.lazy?.('memory') || null } catch { return null } }

    // ---------- 按人格隔离 ----------
    // 每个人格一份状态：modules-data/real-world/personas/<人格 id>.json
    // 地图配置、当前位置、今天的路线、晚回/夜不归宿 全部互不干扰。
    const pidOf = () => {
      const raw = api.config()?.persona?.current || 'default'
      return String(raw).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40) || 'default'
    }
    const fileFor = (pid) => api.dataDir('personas', `${pid}.json`)

    // ---------- 状态 ----------
    let state = null
    let statePid = ''
    function emptyState() {
      return {
        version: 2,
        ymd: '',
        regions: null,       // [{ id, name, places: [{name,info,fixed,station,tags}] }]
        activeRegionId: '',
        place: null,         // { name, info }
        since: 0,
        reason: '',
        decisions: [],
        nextAskAt: 0,
        lastOwnerAt: 0,      // 主人最后一次说话的时间（聊天保护用）
        awaitingMove: false, // 提醒过了、她还没定行程
    pendingHome: false,  // 到点该回家了但她没回应（多半睡过头），位置挂成「待回家」
    netDownFrom: 0,      // 第一次发现网关断开的时间（用来算断网时长）
    netOutage: null,     // 恢复后记下的断网区间 { from, to, minutes }，注入一次后清掉
    explore: null,       // 正在探索：{ kind:'place'|'region', regionId, startedAt, endsAt }
    pendingExplore: null, // 探索完了、等她写进地图：{ kind, regionId, at }
    exploreYmd: '',      // 最近一次探索是哪天（-1 不限模式下的每日一次）
        awaitingSince: 0,
        naggedAt: 0,
        lateReturn: false,
        overnight: false,
        endAsked: false,        // 外出时段结束时（晚归/夜不归宿一起问）已经问过没
        overnightAsked: false,  // 晚归时段结束后那次「今晚回不回家」问过没
        overnightDecided: false, // 她有没有真的决定过今晚回不回家
        styleSamples: [],    // 她最近写过的理由（跨天保留，用来维持写作风格）
        lastAskAt: 0,       // 上一次真正发出「该定行程了」提醒的时间（最小间隔用）
        travel: null,        // 正在进行的移动：{ steps: [{kind,fromName,toName,regionId,endsAt,minutes}], index, reason, target:{regionId,placeName} }
        lastTurnAt: 0,       // 最近一次对话轮次的时间（用来避免汇报紧跟一条回复又开新轮）
        lastReportAt: 0,     // 最近一次换地点汇报的时间（冷却用）
        reflectYmd: '',      // 已经总结过哪天（防止同一天重复）
        reflectNote: '',     // 最近一次总结的说明（给面板/调试看）
        eventPools: null,    // 随机事件池：[{ id, name, events: [字符串] }]（null = 还没初始化）
        eventSlot: 0,        // 上一次摇事件的 10 分钟时间片（同一格里只摇一次）
        eventPlaceKey: '',   // 上次见她时所在的「地区|地点」（变了就算移动过）
        eventStay: '',       // 已经触发过事件的那个「地区|地点」（没实际移动就不再触发）
        eventLastAt: 0,      // 最近一次全局触发时间（冷却用）
        eventLastText: '',   // 最近一次触发的事件（面板/调试看）
        withOwner: null,     // 主人邀请她出来：{ place, regionId, at }（他连续 withOwnerMinutes 没说话就清掉）

        // ---- 精力 ----
        energy: 100,         // 0~100
        energyAt: 0,         // 上次结算精力的时间（结算到这一刻为止的消耗）
        working: null,       // 打工标记：{ place, regionId, at }；任意移动后清掉
        workAskedYmd: '',    // 哪天的定时提醒已经问过「要不要打工」（避免每 2 小时都问）

        // ---- 睡眠 ----
        sleep: null,         // 正在睡：{ from, until, kind:'night'|'nap'|'forced', place, regionId, dangerDone }
        sleepySince: 0,      // 从什么时候开始犯困的（0 = 不困）
        sleepYmd: '',        // 最近一次夜里睡下是哪天（每天只自动睡一次）
        lastPrivateAt: 0,    // 最近一次私聊动静（她发出去 / 主人说话）——判「多久没人说话」
        sleepAway: null,     // 睡醒后要注入一次的 { kind, hours, text }
        sleepChatCount: 0,   // 睡着期间收到的私聊条数（被叫醒的判定用）
        sleepPending: null,  // 睡前准备期：{ at, fireAt, why }（期间被私聊就作废）
        dreamIds: [],        // 这次睡眠里做过的梦（id 列表）
        collapsedOnRoad: null, // 在「A 去 B 的路上」倒下的记录：{ fromName, toName, regionId, x, y, at }
        wokeAt: 0,           // 最近一次醒来的时刻（醒来后有一段「刚睡醒」的迷糊期）
        energyNagAt: 0,      // 上次催她「找安全地方睡」的时间（半小时一次）

        // ---- 不安全地点的危险意外 ----
        dangerPool: null,    // [{ id, name, events:[{name,hint,weight}] }]（null = 还没初始化）
        dangerLastText: '',  // 最近一次触发的事（面板/调试看）
      }
    }
    function loadFor(pid) {
      try {
        const j = JSON.parse(readFileSync(fileFor(pid), 'utf8'))
        return { ...emptyState(), ...j }
      } catch (error) {
        // 这个人格还没有存档：给一份空状态，ensureMaps() 会补上默认地图 + 地区
        return emptyState()
      }
    }

    /**
     * 单条事件的规范化。三种写法都吃：
     *   '捡到钱了'                                    → 只有名字
     *   { name, structure, tendency }                 → 名字 + 经过 + 倾向
     *   字符串里用 ' >> ' 分隔：名字 >> 经过 >> 倾向     （面板的文本编辑就是这个格式）
     * 结构 / 倾向留空 = 当成普通日常小事，不要求流程。
     */
    function normalizeEvent(e) {
      let name = ''
      let structure = ''
      let tendency = ''
      if (e && typeof e === 'object') {
        name = String(e.name || '')
        structure = String(e.structure || '')
        tendency = String(e.tendency || '')
      } else {
        const parts = String(e || '').split('>>').map((x) => x.trim())
        name = parts[0] || ''
        structure = parts[1] || ''
        tendency = parts[2] || ''
      }
      const out = { name: name.replace(/\s+/g, ' ').trim().slice(0, 60) }
      const st = structure.replace(/\s+/g, ' ').trim().slice(0, 300)
      const td = tendency.replace(/\s+/g, ' ').trim().slice(0, 200)
      if (st) out.structure = st
      if (td) out.tendency = td
      return out.name ? out : null
    }

    /** 随机事件池规范化：id/名字/事件都截断，剥空行，单池最多 40 条。 */
    function normalizeEventPools(pools) {
      const list = Array.isArray(pools) ? pools : []
      return list.slice(0, 20).map((p, i) => ({
        id: String(p?.id || `pool-${i + 1}`).trim().slice(0, 24),
        name: String(p?.name || `事件池 ${i + 1}`).trim().slice(0, 20),
        events: (Array.isArray(p?.events) ? p.events : [])
          .map((e) => normalizeEvent(e))
          .filter(Boolean)
          .slice(0, 40),
      })).filter((p) => p.id && p.name)
    }

    /** 第一次用（或存档里没有）就给一份默认池；顺手把旧格式（纯字符串事件）规范成 { name } 结构。 */
    function ensureEventPools() {
      if (!Array.isArray(state.eventPools) || !state.eventPools.length) {
        state.eventPools = normalizeEventPools([JSON.parse(JSON.stringify(DEFAULT_EVENT_POOL))])
        save()
      } else {
        const norm = normalizeEventPools(state.eventPools)
        if (JSON.stringify(norm) !== JSON.stringify(state.eventPools)) {
          state.eventPools = norm
          save()
        }
      }
      // eventLastAt 是「最近一次触发的时间戳」（数字）。早先版本是对象，这里统一成数字。
      const lastAt = Number(state.eventLastAt)
      state.eventLastAt = Number.isFinite(lastAt) && lastAt > 0 ? lastAt : 0
    }

    /** 她脚下那个地点在地图里对应的卡片（带 poolId）。 */
    function currentPlaceEntity() {
      const pl = state.place
      if (!pl || !pl.name) return null
      const regionId = pl.regionId || state.activeRegionId
      const all = (state.maps?.list || []).flatMap((m) => m.regions || [])
      const region = all.find((r) => r.id === regionId) || activeRegion()
      return (region?.places || []).find((p) => p.name === pl.name) || null
    }


    // ───────────────────── 精力 · 犯困 · 睡眠 · 危险意外 ─────────────────────

    /** 危险事件池：名字 / 醒来时注入的话 / 权重。三种写法都吃，跟随机事件池一个路子。 */
    function normalizeDangerPools(pools) {
      const list = Array.isArray(pools) ? pools : []
      return list.slice(0, 10).map((p, i) => ({
        id: String(p?.id || `danger-${i + 1}`).trim().slice(0, 24),
        name: String(p?.name || `危险池 ${i + 1}`).trim().slice(0, 20),
        events: (Array.isArray(p?.events) ? p.events : [])
          .map((e) => {
            let name = ''
            let hint = ''
            let weight = 1
            if (e && typeof e === 'object') {
              name = String(e.name || '')
              hint = String(e.hint || e.text || '')
              weight = Number(e.weight)
            } else {
              // 字符串写法：名字 > 提示 > 权重
              const parts = String(e || '').split('>').map((x) => x.trim())
              name = parts[0] || ''
              hint = parts[1] || ''
              weight = Number(parts[2])
            }
            const out = { name: name.slice(0, 40), hint: hint.slice(0, 200) }
            out.weight = Number.isFinite(weight) && weight > 0 ? Math.min(1000, weight) : 1
            return out.name ? out : null
          })
          .filter(Boolean)
          .slice(0, 40),
      })).filter((p) => p.id && p.name)
    }

    function ensureDangerPool() {
      if (!Array.isArray(state.dangerPool) || !state.dangerPool.length) {
        state.dangerPool = normalizeDangerPools([JSON.parse(JSON.stringify(DEFAULT_DANGER_POOL))])
        save()
      } else {
        const norm = normalizeDangerPools(state.dangerPool)
        if (JSON.stringify(norm) !== JSON.stringify(state.dangerPool)) {
          state.dangerPool = norm
          save()
        }
      }
      return state.dangerPool
    }

    // ---------- 做梦 ----------
    // 每次做梦从四类来源随机抽 5 个关键词：手动意象 / 记忆 / 身体感受 / 最近 3 段日程。
    // 梦境按人格分开存（dreams/<人格id>.json）。
    let dreamer = null
    function ensureDreamer() {
      if (dreamer) {
        dreamer.personaId = pidOf()
        return dreamer
      }
      dreamer = new Dreamer({
        api,
        cfgOf: () => cfg(),
        log,
        dataDir: api.dataDir(''),
        personaId: pidOf(),
        personaBrief: () => {
          try {
            const pc = api.config()?.persona?.current || ''
            const t = api.lazy?.('dsh-persona')?.brief?.() || api.lazy?.('persona')?.brief?.() || ''
            return String(t || '').slice(0, 800) || (pc ? `我是这个角色：${pc}` : '')
          } catch { return '' }
        },
      })
      // 最近 3 段日程：做梦关键词的第四类来源
      try {
        api.__recentTrail = () => (state.decisions || []).slice(-6)
      } catch { /* ignore */ }
      return dreamer
    }

    /** 睡着的时候试着做一段梦：睡着满 N 分钟起、冷却过、还没到上限。 */
    async function maybeDream(now = Date.now()) {
      const c = cfg()
      if (c.dreamEnabled === false) return null
      const sl = state.sleep
      if (!sl) return null
      const elapsedMin = (now - Number(sl.from || now)) / 60_000
      const startAfter = Math.max(1, Number(c.dreamStartAfterMinutes) || 60)
      if (elapsedMin < startAfter) return null
      const maxPer = Math.max(1, Number(c.dreamMaxPerSleep) || 2)
      if ((Number(sl.dreamCount) || 0) >= maxPer) return null
      const lastAt = Number(sl.lastDreamAt) || 0
      const cool = Math.max(0, Number(c.dreamCooldownMinutes) || 120) * 60_000
      if (lastAt && now - lastAt < cool) return null

      // 先记一次尝试，失败也不会卡在同一个点上反复重试
      sl.dreamCount = (Number(sl.dreamCount) || 0) + 1
      sl.lastDreamAt = now
      save()

      const entry = await ensureDreamer().make({ kind: sl.kind || 'night' })
      if (!entry) return null
      if (state.sleep) {
        state.sleep.dreamIds = [...(state.sleep.dreamIds || []), entry.id].slice(-10)
        save()
      }
      return entry
    }

    /**
     * 要不要读我们自己的睡眠状态。
     * 开关关闭（默认）= 用我们自己的：0 层生效，睡着就整轮不动。
     * 开关打开 = 用别的睡眠模块：0 层永远为假，改成看"有没有回话 / 有没有动"。
     */
    function useOwnSleep() {
      return cfg().sleepByPromptBlock !== true
    }

    /** 这个地点安不安全：带 safe 标签才算。查地图里那张卡片（虚拟地点按不安全处理）。 */
    function placeIsSafe(entity) {
      const ent = entity === undefined ? currentPlaceEntity() : entity
      return Boolean(ent && (ent.tags || []).includes(DANGER_TAG))
    }

    /** 她脚下/目标地点是否带某个标签。 */
    function placeHasTag(entity, tag) {
      const ent = entity === undefined ? currentPlaceEntity() : entity
      return Boolean(ent && (ent.tags || []).includes(tag))
    }

    /** 打工标记还有效吗：人必须在挂标记的那个地点。 */
    function workingNow() {
      const w = state.working
      if (!w) return false
      const here = String(state.place?.name || '')
      if (!here || here !== String(w.place || '')) return false
      return placeHasTag(currentPlaceEntity(), '打工')
    }

    /** 当前精力（把还没结算的那一点也算进去，读的时候不会跳）。 */
    function energyNow(now = Date.now()) {
      const c = cfg()
      if (c.energyEnabled === false) return 100
      const base = Number.isFinite(Number(state.energy)) ? Number(state.energy) : 100
      const at = Number(state.energyAt) || 0
      const min = at > 0 ? Math.max(0, (now - at) / 60_000) : 0
      if (!min) return base
      if (state.sleep) {
        const gain = (Number(c.sleepEnergyRestore) || 18) * min / 60
        return Math.min(100, base + gain)
      }
      return Math.max(0, base - energyRatePerHour() * min / 60)
    }

    /** 这一刻每小时掉多少精力：打工 > 走路 > 坐车 > 平时。 */
    function energyRatePerHour() {
      const c = cfg()
      if (workingNow()) return Number(c.energyDrainWorkPerHour) || 20
      if (travelActive()) {
        const step = travelStep()
        if (step && step.kind === 'ride') return Number(c.energyDrainRidePerHour) || 2
        return Number(c.energyDrainWalkPerHour) || 12
      }
      return Number(c.energyDrainPerHour) || 4
    }

    /** 把「上次结算点 → now」这段的精力结掉，落到 state.energy 上。 */
    function drainEnergy(now = Date.now()) {
      const c = cfg()
      if (c.energyEnabled === false) { state.energyAt = now; return }
      if (!Number.isFinite(Number(state.energy))) state.energy = 100
      if (!Number(state.energyAt)) { state.energyAt = now; return }
      const min = (now - Number(state.energyAt)) / 60_000
      if (min <= 0) return
      if (state.sleep) {
        const gain = (Number(c.sleepEnergyRestore) || 18) * min / 60
        state.energy = Math.min(100, Number(state.energy) + gain)
      } else {
        state.energy = Math.max(0, Number(state.energy) - energyRatePerHour() * min / 60)
      }
      state.energyAt = now
      save()          // 结完就落盘：后面任何 return 都不会丢掉这分钟的账
    }

    /** 犯不犯困：精力太低，或者已经过了犯困的点。 */
    function sleepyNow(now = Date.now()) {
      const c = cfg()
      if (c.sleepEnabled === false) return false
      if (state.sleep) return false
      const low = Number(c.energySleepyBelow)
      if (Number.isFinite(low) && energyNow(now) < low) return true
      return minutesOf(now) >= parseHm(c.sleepyFromTime, 23 * 60)
    }

    /**
     * 允许自动入睡的窗口：从 autoSleepFromTime 到「起床时间 - 波动余量」。
     * 这段时间里她只要犯困、又安静够了就能睡——醒了也能再睡回去。
     * 到点前 wakeJitterMinutes 分钟封盘（考虑到起床本来就有 ±波动），免得刚睡下就到点。
     */
    function inAutoSleepWindow(now = Date.now()) {
      const c = cfg()
      const m = minutesOf(now)
      const a = parseHm(c.autoSleepFromTime, 0)
      const wake = parseHm(c.wakeTime, 8 * 60)
      const jitter = Math.max(0, Number(c.wakeJitterMinutes) || 0)
      const w = Math.max(0, wake - jitter)
      if (a < w) return m >= a && m < w
      return m >= a || m < w
    }

    /**
     * 现在是不是「允许自动睡下去」的夜间窗口。
     * 默认 00:00 起、到 wakeTime 为止；23:00–00:00 只是犯困，不算窗口。
     */
    function inNightSleepWindow(now = Date.now()) {
      const c = cfg()
      const m = minutesOf(now)
      const a = parseHm(c.autoSleepFromTime, 0)
      const w = parseHm(c.wakeTime, 8 * 60)
      if (a < w) return m >= a && m < w
      return m >= a || m < w
    }

    /** 现在是不是在午睡窗口（13:00–15:00）。 */
    function inNapWindow(now = Date.now()) {
      const c = cfg()
      const m = minutesOf(now)
      const a = parseHm(c.napStartTime, 13 * 60)
      const b = parseHm(c.napEndTime, 15 * 60)
      return m >= a && m < b
    }

    /** 睡下去之后几点醒：午睡→napHours；夜里→wakeTime；其余→forceSleepHours。 */
    function sleepUntilFor(kind, now) {
      const c = cfg()
      if (kind === 'nap') return now + Math.max(0.5, Number(c.napHours) || 2) * 3600_000
      if (kind === 'night') {
        const wake = parseHm(c.wakeTime, 8 * 60)
        const jitter = Math.max(0, Number(c.wakeJitterMinutes) || 0)
        // 起床时间带随机波动：真人不总是同一分钟醒
        const offset = jitter > 0 ? (Math.random() * 2 - 1) * jitter * 60_000 : 0
        const d = new Date(now)
        const base = new Date(d)
        base.setHours(Math.floor(wake / 60), wake % 60, 0, 0)
        if (base.getTime() <= now) base.setDate(base.getDate() + 1)
        const jittered = base.getTime() + offset
        // 波动之后不能早于现在（不然一睡就醒）
        return jittered > now + 60_000 ? jittered : base.getTime()
      }
      return now + Math.max(0.5, Number(c.forceSleepHours) || 1) * 3600_000
    }

    /** 摇一次「不安全地方睡着」的意外（按权重）。没池子/没命中返回 null。 */
    function rollDanger(now = Date.now()) {
      const c = cfg()
      if (c.dangerEnabled === false) return null
      if (placeIsSafe()) return null
      const chance = Number.isFinite(Number(c.dangerChance)) ? Number(c.dangerChance) : 100
      if (Math.random() * 100 >= chance) return null
      const pools = ensureDangerPool()
      const all = []
      for (const p of pools || []) for (const e of p.events || []) all.push(e)
      if (!all.length) return null
      const total = all.reduce((n, e) => n + (Number(e.weight) || 1), 0)
      let r = Math.random() * total
      for (const e of all) {
        r -= Number(e.weight) || 1
        if (r <= 0) return { name: e.name, hint: e.hint, at: now }
      }
      return { name: all[all.length - 1].name, hint: all[all.length - 1].hint, at: now }
    }

    /** 「终点站」地区：跨区长途睡着时的落点。没有就建一个（自带一个车站）。 */
    function ensureTerminalRegion() {
      const map = activeMap()
      if (!map) return null
      let region = (map.regions || []).find((r) => r.id === TERMINAL_REGION_ID)
      if (!region) {
        region = normalizeRegion({
          id: TERMINAL_REGION_ID,
          name: TERMINAL_REGION_NAME,
          info: '几座城市之间的换乘终点，站台长，灯到深夜还亮着',
          places: [{ name: STATION_NAME, info: TERMINAL_STATION_INFO, station: true }],
        })
        map.regions = [...(map.regions || []), region]
        save()
        log.info('她的世界：建出了「终点站」地区（跨区长途睡着的落点）')
      }
      return region
    }

    /** 她现在是不是在「终点站」。 */
    function atTerminal() {
      return String(state.activeRegionId || '') === TERMINAL_REGION_ID
        || String(state.place?.regionId || '') === TERMINAL_REGION_ID
    }

    /**
     * 这一步现在走到哪儿了（绝对坐标）。
     * 返回 { x, y, fromName, toName, ratio, regionId }；
     * 坐车那一段坐标不可比，返回 null。
     */
    function travelPositionNow(now = Date.now()) {
      if (!travelActive()) return null
      const step = travelStep()
      if (!step || step.kind === 'ride') return null
      const region = regionList().find((r) => r.id === step.regionId)
      if (!region) return null
      const from = (region.places || []).find((p) => p.name === step.fromName)
      const to = (region.places || []).find((p) => p.name === step.toName)
      if (!from || !to) return null
      if (!Number.isFinite(from.x) || !Number.isFinite(from.y) || !Number.isFinite(to.x) || !Number.isFinite(to.y)) return null
      const endsAt = Number(step.endsAt) || now
      const startsAt = endsAt - (Number(step.minutes) || 0) * 60_000
      const span = endsAt - startsAt
      const ratio = span > 0 ? Math.max(0, Math.min(1, (now - startsAt) / span)) : 1
      return {
        x: from.x + (to.x - from.x) * ratio,
        y: from.y + (to.y - from.y) * ratio,
        fromName: String(step.fromName || ''),
        toName: String(step.toName || ''),
        ratio,
        regionId: region.id,
      }
    }

    /** 某个点在 meters 米内最近的地点（只算有坐标的）。 */
    function nearestPlaceWithin(regionId, x, y, meters = 100) {
      const region = regionList().find((r) => r.id === regionId)
      if (!region || !Number.isFinite(x) || !Number.isFinite(y)) return null
      let best = null
      let bestD = Infinity
      for (const p of region.places || []) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue
        const d = Math.hypot(p.x - x, p.y - y) * 2000
        if (d <= meters && d < bestD) { bestD = d; best = p }
      }
      return best ? { place: best, meters: bestD } : null
    }

    /**
     * 精力归零那一刻：人在路上就地倒下。
     * 返回给她用的"为什么睡着"文案。
     *
     *   · 100 米内有地点 → 就落在那个地点睡（安不安全看那个地点的标签）
     *   · 没有 → 位置记成「A 去 B 的路上」，带绝对坐标，默认不安全
     *   · 不管哪种，行程都直接作废（醒来她自己再决定去哪）
     */
    function collapseInto(now = Date.now()) {
      if (!travelActive()) return null
      const step = travelStep()
      const fromName = String(step?.fromName || '这里')
      const toName = String(step?.toName || step?.toRegionName || '目的地')

      const pos = travelPositionNow(now)
      if (pos) {
        const near = nearestPlaceWithin(pos.regionId, pos.x, pos.y, 100)
        if (near) {
          state.place = {
            name: near.place.name,
            info: near.place.info,
            regionId: pos.regionId,
          }
          state.activeRegionId = pos.regionId
          state.since = now
          state.travel = null
          state.collapsedOnRoad = null
          const safe = (near.place.tags || []).includes(DANGER_TAG)
          return `累过头了，在${near.place.name}随意找了个角落睡着了`
            + (safe ? '' : '。虽然这里不安全，但我实在太累了，希望不要出意外')
        }
        // 附近什么都没有：倒在路上，记绝对坐标
        state.place = {
          name: `${pos.fromName}去${pos.toName}的路上`,
          info: '',
          regionId: pos.regionId,
          virtual: true,
          x: pos.x,
          y: pos.y,
        }
        state.activeRegionId = pos.regionId
        state.since = now
        state.travel = null
        state.collapsedOnRoad = {
          fromName: pos.fromName, toName: pos.toName,
          regionId: pos.regionId, x: pos.x, y: pos.y, at: now,
        }
        return `累过头了，走在${pos.fromName}去${pos.toName}的路上就撑不住，倒在路边睡着了`
      }

      // 坐车那一段：电车不会因为她睡着就停，一路开到终点站
      const terminal = ensureTerminalRegion()
      if (terminal) {
        const st = (terminal.places || []).find((pp) => pp.station) || terminal.places?.[0]
        state.place = {
          name: st ? st.name : STATION_NAME,
          info: st ? st.info : TERMINAL_STATION_INFO,
          regionId: TERMINAL_REGION_ID,
        }
        state.activeRegionId = TERMINAL_REGION_ID
        state.since = now
        state.travel = null
        state.collapsedOnRoad = {
          fromName, toName, regionId: TERMINAL_REGION_ID,
          x: Number(st?.x), y: Number(st?.y), at: now, terminal: true,
        }
        return `累过头了，在去${toName}的车上就睡过去了——车一直开，最后停在终点站`
      }
      // 建不出来（地图坏了）就退回「路上」
      state.place = {
        name: `去${toName}的路上`,
        info: '',
        regionId: String(step?.regionId || state.activeRegionId || ''),
        virtual: true,
      }
      state.since = now
      state.travel = null
      state.collapsedOnRoad = {
        fromName, toName,
        regionId: String(step?.regionId || state.activeRegionId || ''),
        x: null, y: null, at: now,
      }
      return `累过头了，在去${toName}的路上就睡过去了`
    }

    /** 睡着之前把还在路上的行程一次跑完（人不能一边睡一边走）。 */
    function flushTravel(now = Date.now()) {
      if (!travelActive()) return
      const st = state.travel
      const steps = (st && st.steps) || []
      const last = steps[steps.length - 1]
      const endAt = Math.max(Number(now) || 0, Number(last && last.endsAt) || 0)
      try { progressTravel(endAt + 1) } catch (error) { log.debug?.('她的世界：落定行程失败：' + (error?.message || error)) }
      if (state.travel) state.travel = null
    }

    /** 私聊里像不像「去睡吧」这种结束语。 */
    const GOODNIGHT_WORDS = [
      '晚安', '睡吧', '去睡', '该睡', '早点睡', '早些睡', '睡觉吧', '快睡', '睡个好觉',
      '困了就睡', '困了去睡', '不用回了，去睡', 'good night', 'goodnight', 'gn',
    ]
    function looksLikeGoodnight(text) {
      const t = String(text || '').toLowerCase().replace(/\s+/g, '')
      if (!t || t.length > 40) return false
      return GOODNIGHT_WORDS.some((w) => t.includes(w))
    }

    /**
     * 进入睡前准备期：不是立刻睡，先等 5~10 分钟（随机）。
     * 这期间被私聊打断就作废，要重新满足条件才会再来一次。
     */
    function enterSleepPending(why, now = Date.now()) {
      const c = cfg()
      const a = Math.max(1, Number(c.sleepPrepMinMinutes) || 5)
      const b = Math.max(a, Number(c.sleepPrepMaxMinutes) || 10)
      const waitMin = a + Math.random() * (b - a)
      state.sleepPending = { at: now, fireAt: now + waitMin * 60_000, why: String(why || '') }
      save()
      log.info(`她的世界：进入睡前准备（${why}），约 ${waitMin.toFixed(1)} 分钟后睡`)
      return state.sleepPending
    }

    /** 睡下去。kind: night（夜里到点）/ nap（午睡）/ forced（精力归零）。 */
    function startSleep(kind, now = Date.now(), why = '') {
      flushTravel(now)
      const place = state.place || {}
      const until = sleepUntilFor(kind, now)
      // 睡着这一刻就把「会不会被偷东西」定下来，醒来时再告诉她
      const danger = rollDanger(now)
      state.sleep = {
        from: now,
        until,
        kind,
        dreamCount: 0,
        lastDreamAt: 0,
        dreamIds: [],

        place: String(place.name || ''),
        regionId: String(place.regionId || ''),
        reason: String(why || '').slice(0, 60),
        danger: danger || null,
      }
      state.sleepySince = 0
      state.sleepChatCount = 0
      state.sleepPending = null
      state.pendingHome = false
      state.working = null          // 睡着就别挂打工标记了
      // 日程用「当时的地点」当 name：睡觉不是地点，回访时不该给它编一段描述
      state.decisions = [...(state.decisions || []).slice(-23), {
        at: now,
        name: String(place.name || '这里'),
        region: regionNameOf(place),
        info: String(place.info || ''),
        reason: `睡下了${why ? `：${why}` : ''}`,
      }]
      save()
      log.info(`她的世界：开始睡觉（${kind}）在「${place.name || '?'}」，预计 ${fmtHm(new Date(until).getHours() * 60 + new Date(until).getMinutes())} 醒`
        + (danger ? `；不安全的地方，摇到了「${danger.name}」` : ''))
      return state.sleep
    }

    /** 醒来：记日程、把睡着时摇到的意外塞进「睡醒后注入一次」的槽。 */
    function wakeUp(now = Date.now()) {
      const sl = state.sleep
      if (!sl) return null
      const hours = Math.max(0.2, (now - Number(sl.from || now)) / 3600_000)
      // 窗口制之后这里不需要清任何标记：只要还在窗口里，她安静下来就还能睡回去
      const where = String(sl.place || '')
      state.sleep = null
      state.energyAt = now
      state.sleepChatCount = 0
      state.wokeAt = now
      const danger = sl.danger || null
      // 昏倒在路上的：醒来要面对"我这是在哪"这件事实
      const onRoad = state.collapsedOnRoad || null
      state.collapsedOnRoad = null
      state.decisions = [...(state.decisions || []).slice(-23), {
        at: now,
        name: String(state.place?.name || where || '这里'),
        region: regionNameOf(state.place || {}),
        info: String(state.place?.info || ''),
        reason: `睡醒：睡了约 ${hours.toFixed(1)} 小时`
          + (danger ? `，太糟了，${danger.name}，真是倒霉` : ''),
      }]
      if (danger) {
        state.dangerLastText = String(danger.name || '')
        state.sleepAway = {
          kind: sl.kind || 'forced',
          hours,
          where,
          at: now,
          source: 'danger',
          text: String(danger.hint || `你在不安全的地方睡着了，醒来后出了点事：${danger.name}`),
        }
      } else if (onRoad?.terminal) {
        state.sleepAway = {
          kind: sl.kind || 'forced',
          hours,
          where,
          at: now,
          source: 'terminal',
          text: `你在去${onRoad.toName}的车上睡着了，车一直开，把你拉到了终点站。`
            + '这地方你不熟，赶紧坐车回熟悉的地区——用 real_world_move 填你要去的那个地区的地点，'
            + '从这儿发车班次少，路上要久一点。',
        }
      } else if (onRoad) {
        state.sleepAway = {
          kind: sl.kind || 'forced',
          hours,
          where,
          at: now,
          source: 'road',
          text: `你在${onRoad.fromName}去${onRoad.toName}的路上睡着了，就这么倒在路边睡了一觉。`
            + '现在得决定接下来去哪——用 real_world_move 选个地方，或者直接回家。',
        }
      }
      save()
      log.info(`她的世界：醒了（睡了 ${hours.toFixed(1)} 小时，在「${where || '?'}」）`
        + (danger ? `；意外：${danger.name}` : ''))
      return { hours, danger }
    }

    /** 当前地区名（日程里用）。 */
    function regionNameOf(place) {
      const rid = String(place?.regionId || state.activeRegionId || '')
      const r = regionList().find((x) => x.id === rid)
      return r ? r.name : ''
    }

    /** 切人格/首次调用时把状态换成这个人格的那份。 */
    function ensureState() {
      const pid = pidOf()
      if (state && statePid === pid) { ensureEventPools(); ensureDangerPool(); return settleHome() }
      statePid = pid
      state = loadFor(pid)
      ensureEventPools()
      ensureDangerPool()
      return settleHome()
    }

    /**
     * 模块刚启动（含热重载）时调用：如果待办时间已经过期，就往后再推一个间隔。
     * 这样重启 / 改文件不会立刻催她一次。
     */
    function clampAskAfterBoot(now = Date.now()) {
      const interval = intervalMs()
      if (!state.nextAskAt || state.nextAskAt <= now) {
        const old = state.nextAskAt
        state.nextAskAt = now + interval
        // 她被动「等定行程」的状态也一起清掉，避免启动就触发 10 分钟催问
        state.awaitingMove = false
        state.awaitingSince = 0
        state.naggedAt = 0
        save()
        return { shifted: true, from: old, to: state.nextAskAt }
      }
      return { shifted: false, to: state.nextAskAt }
    }

    /** 还没选地点就默认待在家里（地图里的「家」那张固定卡）。 */
    function settleHome() {
      // 老存档没有 styleSamples：从今天的路线里补几条长的，跨天也不会丢
      if (!Array.isArray(state.styleSamples) || !state.styleSamples.length) {
        const seeds = (state.decisions || [])
          .map((d) => String(d.reason || '').trim())
          .filter((r) => r.length >= 12)
        if (seeds.length) {
          state.styleSamples = [...new Set(seeds)].slice(-3).reverse()
          save()
        }
      }
      if (state.place) return state
      const home = (state.maps?.list || [])
        .flatMap((m) => m.regions || [])
        .flatMap((r) => r.places || [])
        .find((p) => p.name === '家')
      const info = home?.info || DEFAULT_HOME_INFO
      state.place = { name: '家', info }
      state.since = Date.now()
      state.reason = ''
      save()
      return state
    }
    function save() {
      try {
        const path = fileFor(statePid || pidOf())
        mkdirSync(dirname(path), { recursive: true })
        writeFileSync(path, JSON.stringify(state, null, 1), 'utf8')
      } catch (error) { log.warn('她的世界：状态没存上：' + (error?.message || error)) }
    }

    // ---------- 地图配置 ----------
    // ---------- 地图 → 地区 → 地点 ----------
    function defaultRegion() {
      return normalizeRegion({ id: 'home-area', name: DEFAULT_REGION_NAME, info: DEFAULT_REGION_INFO, places: BUILTIN_PLACES })
    }
    function defaultMap() {
      return normalizeMap({ id: 'default', name: '默认地图', regions: [defaultRegion()] })
    }

    /** 兼容三种历史存档：老「多套地图（扁平地点）」/ 上一版「多套地区」/ 新「地图含地区」 */
    function ensureMaps() {
      let changed = false
      let list = []
      if (state.maps && Array.isArray(state.maps.list) && state.maps.list.length) {
        list = state.maps.list
      } else if (state.regions && Array.isArray(state.regions) && state.regions.length) {
        // 上一版：state.regions 是扁平地区列表 → 包成一张地图
        list = [{ id: 'default', name: '默认地图', regions: state.regions }]
        delete state.regions
        log.info('她的世界：把扁平地区包成「默认地图」')
        changed = true
      } else {
        list = [defaultMap()]
        changed = true
      }

      const nextList = list.map((m) => {
        // 老结构：地图里直接放 places（没有 regions）
        if (!Array.isArray(m.regions) || !m.regions.length) {
          const asRegion = normalizeRegion({ name: m.name === '默认地图' ? DEFAULT_REGION_NAME : m.name, places: m.places })
          return normalizeMap({ id: m.id, name: m.name, regions: [asRegion] })
        }
        return normalizeMap(m)
      })
      if (JSON.stringify(nextList) !== JSON.stringify(state.maps && state.maps.list)) changed = true
      state.maps = { activeId: (state.maps && state.maps.activeId) || nextList[0].id, list: nextList }
      if (!state.maps.list.some((m) => m.id === state.maps.activeId)) {
        state.maps.activeId = state.maps.list[0].id
        changed = true
      }

      const map = state.maps.list.find((m) => m.id === state.maps.activeId)
      if (!map.regions.some((r) => r.id === state.activeRegionId)) {
        state.activeRegionId = map.homeRegionId || map.regions[0].id
        changed = true
      }
      const region = map.regions.find((r) => r.id === state.activeRegionId) || map.regions[0]

      // 她所在地点所属的地区必须还存在；否则回「家」所在地区
      // （「移动中 / 长途移动中」是虚拟地点，允许它不在 places 列表里）
      if (state.place && state.place.regionId && !map.regions.some((r) => r.id === state.place.regionId)) {
        const homeRegion = map.regions.find((r) => r.id === map.homeRegionId) || map.regions[0]
        const fallback = (homeRegion.places || []).find((p) => p.name === '家') || (homeRegion.places || [])[0]
        if (fallback) {
          state.place = { name: fallback.name, info: fallback.info, regionId: homeRegion.id }
          state.reason = ''
          state.since = Date.now()
          changed = true
        }
      }
      if (changed) save()
      return state.maps
    }

    const maps = () => ensureMaps()
    const activeMap = () => {
      const all = maps()
      return all.list.find((m) => m.id === all.activeId) || all.list[0]
    }
    const regionList = () => activeMap().regions || []
    const activeRegion = () => regionList().find((r) => r.id === state.activeRegionId) || regionList()[0]
    /** 她真正所在的地区（按 place.regionId 找；找不到就用当前查看的地区兜底）。 */
    const placeRegion = () => {
      const rid = state.place && state.place.regionId
      if (rid) {
        const found = regionList().find((r) => r.id === rid)
        if (found) return found
      }
      const byName = regionList().find((r) => (r.places || []).some((p) => p.name === (state.place && state.place.name)))
      return byName || activeRegion()
    }
    const placeList = () => activeRegion().places || []
    const findRegion = (key) => {
      const q = String(key || '').trim()
      if (!q) return null
      return regionList().find((r) => r.id === q || r.name === q)
        || regionList().find((r) => r.name.includes(q) || q.includes(r.name))
        || null
    }
    const findPlace = (name, region = activeRegion()) => {
      const q = String(name || '').trim()
      if (!q) return null
      const list = region?.places || []
      return list.find((p) => p.name === q)
        || list.find((p) => p.name.includes(q) || q.includes(p.name))
        || null
    }

    // ---- 地图预设 ----
    function newMapPreset(name) {
      const m = normalizeMap({
        id: uid(),
        name: String(name || '').trim().slice(0, 20) || `地图 ${maps().list.length + 1}`,
        regions: [defaultRegion()],
      })
      state.maps.list.push(m)
      state.maps.activeId = m.id
      state.activeRegionId = m.homeRegionId
      save()
      return m
    }
    function selectMapPreset(id) {
      if (!state.maps.list.some((m) => m.id === id)) return { ok: false, message: '没有这张地图' }
      state.maps.activeId = id
      const map = activeMap()
      state.activeRegionId = map.homeRegionId || map.regions[0].id
      const region = activeRegion()
      const station = (region.places || []).find((p) => p.station) || (region.places || [])[0]
      if (station) {
        state.place = { name: station.name, info: station.info, regionId: region.id }
        state.reason = ''
        state.since = Date.now()
      }
      state.nextAskAt = 0
      save()
      return { ok: true, message: `切换到地图「${map.name}」（${map.regions.length} 个地区）`, map }
    }
    function deleteMapPreset(id) {
      if (state.maps.list.length <= 1) return { ok: false, message: '至少要留一张地图' }
      const idx = state.maps.list.findIndex((m) => m.id === id)
      if (idx < 0) return { ok: false, message: '没有这张地图' }
      const [gone] = state.maps.list.splice(idx, 1)
      if (state.maps.activeId === id) state.maps.activeId = state.maps.list[0].id
      state.activeRegionId = activeMap().homeRegionId
      save()
      return { ok: true, message: `删掉了地图「${gone.name}」` }
    }

    // ---- 地区 ----
    function newRegion(name) {
      const map = activeMap()
      const r = normalizeRegion({ id: uid(), name: String(name || '').trim().slice(0, 20) || `地区 ${map.regions.length + 1}`, places: [] })
      map.regions.push(r)
      state.activeRegionId = r.id
      const station = r.places.find((p) => p.station)
      state.place = { name: station.name, info: station.info, regionId: r.id }
      state.reason = ''
      state.since = Date.now()
      state.nextAskAt = 0
      save()
      return r
    }
    function saveRegion({ id, name, info, places, bg } = {}) {
      const map = activeMap()
      let r = map.regions.find((x) => x.id === id)
      if (!r) r = newRegion(name)
      if (name !== undefined) r.name = String(name).trim().slice(0, 20) || r.name
      if (info !== undefined) r.info = String(info || '').trim().slice(0, 160)
      if (places !== undefined) r.places = normalizePlaces(places)
      if (bg !== undefined) r.bg = normalizeBg(bg)
      // 保存后重新跑一次地图级规整（保证「家」只有一处、车站必有）
      // 注意：保存某个地区不应该改变「她现在在哪个地区」，只修正失效的 activeRegionId
      const merged = normalizeMap(map)
      state.maps.list = state.maps.list.map((m) => (m.id === map.id ? merged : m))
      const targetMap = state.maps.list.find((m) => m.id === map.id)
      if (!targetMap.regions.some((x) => x.id === state.activeRegionId)) {
        state.activeRegionId = targetMap.homeRegionId || targetMap.regions[0].id
      }
      save()
      return targetMap.regions.find((x) => x.id === r.id) || targetMap.regions[0]
    }
    function selectRegion(key) {
      const target = findRegion(key)
      if (!target) return { ok: false, message: '没有这个地区' }
      // 比较的是「她真正所在的地区」，不是正在查看的地区
      const here = placeRegion()
      state.activeRegionId = target.id
      // 地区不同 = 一次移动：默认到这个地区的车站（移动用时以后会加在这里）
      const station = (target.places || []).find((p) => p.station) || (target.places || [])[0]
      if (station && (!here || here.id !== target.id)) {
        state.place = { name: station.name, info: station.info, regionId: target.id }
        state.reason = ''
        state.since = Date.now()
        state.pendingTravel = null   // 预留：以后在这里记「路上要多久、几点到」
      }
      state.nextAskAt = 0
      save()
      return { ok: true, message: `到地区「${target.name}」了（先落在${station ? station.name : '第一个地点'}）`, region: target }
    }
    /** 地图页用：只切换「正在查看/编辑的地区」，不改变她现在的位置。 */
    function selectRegionForEdit(id) {
      const target = regionList().find((r) => r.id === id) || findRegion(id)
      if (!target) return { ok: false, message: '没有这个地区' }
      state.activeRegionId = target.id
      save()
      return { ok: true, message: `正在查看地区「${target.name}」`, region: target }
    }

    function deleteRegion(id) {
      const map = activeMap()
      if (map.regions.length <= 1) return { ok: false, message: '至少要留一个地区' }
      const idx = map.regions.findIndex((r) => r.id === id)
      if (idx < 0) return { ok: false, message: '没有这个地区' }
      const [gone] = map.regions.splice(idx, 1)
      if (state.activeRegionId === id) state.activeRegionId = map.homeRegionId || map.regions[0].id
      save()
      return { ok: true, message: `删掉了地区「${gone.name}」` }
    }

    // ---------- 时间表 ----------
    const startMin = () => parseHm(cfg().startTime, 10 * 60)
    const endMin = () => parseHm(cfg().endTime, 22 * 60)
    const intervalMs = () => Math.max(30 * 60_000, (Number(cfg().intervalHours) || 2) * 3_600_000)
    const lateEndMin = () => endMin() + 60

    function phaseOf(now = Date.now()) {
      const m = minutesOf(now)
      const start = startMin(); const end = endMin()
      if (m < start) return 'before'
      if (m < end) return 'window'
      if (m < lateEndMin() && state.lateReturn) return 'late'
      if (m < lateEndMin()) return 'lateAsk'
      return 'closed'
    }

    function rollDay(now = Date.now()) {
      const ymd = ymdOf(now)
      if (state.ymd === ymd) return false
      state.ymd = ymd
      state.decisions = []
      state.lateReturn = false
      state.overnight = false
      state.endAsked = false
      state.overnightAsked = false
      state.overnightDecided = false
      state.nextAskAt = 0
      // 等她就位的状态也别跨天（否则第二天一上班就催她）
      state.awaitingMove = false
      state.awaitingSince = 0
      state.naggedAt = 0
      state.deliveredLate = false
      state.deliveredOvernight = false
      state.homeNaggedAt = 0
      // 新的一天：打工标记和「催她找安全地方」都清零；精力不归零（没睡就该累着）
      state.working = null
      state.energyNagAt = 0
      save()
      log.info(`她的世界：跨天重置（${ymd}），晚回 / 夜不归宿 已归零`)
      return true
    }

    // ---------- 主动消息 ----------
    /** 不走模型，直接把一句写死的话发到主人私聊（道别默认就用这个）。 */
    async function sendFixed(text) {
      const conf = api.config() || {}
      const qq = String(conf.ownerQQ || '')
      const msg = String(text || '').trim()
      if (!qq || !msg || !conf.enabled || conf.dryRun) return false
      const chatId = `private:${qq}`
      if (api.core?.mutes?.muted?.(chatId)) return false
      try {
        if (api.core?.hub?.sendText) { await api.core.hub.sendText(chatId, msg); return true }
        if (typeof api.send === 'function') { await api.send(chatId, msg); return true }
      } catch (error) {
        log.debug?.('她的世界：固定文案没发出去：' + (error?.message || error))
      }
      return false
    }

    /**
     * 固定道别。按「怎么分开的」分两套口径：
     *  - bySilent=true：他十分钟没说话 → 当成他要去忙、先走一步
     *  - bySilent=false：她自己离开那个地方（或主人说让她走）
     */
    const FAREWELL = {
      homeSilent: '你去忙吧，那我也回去啦，到家跟你说一声。',
      homeLeave: '那我先回去了，到家跟你说一声。',
      outSilent: '那你先忙，我四处转转。',
      outLeave: '那我先走了，回头再跟你说。',
      outTo: (place) => `那我先走了，到${place || '那边'}再跟你说。`,
    }

    async function pushPrompt(prompt) {
      const conf = api.config()
      const qq = String(conf.ownerQQ || '')
      if (!qq || !conf?.enabled || conf?.dryRun) return false
      const chatId = `private:${qq}`
      if (api.core?.mutes?.muted?.(chatId)) return false
      try {
        if (api.core?.hub?.pushToSession) {
          // 光看"有没有抛错"判断不了这一轮到底跑没跑：别的模块在 prompt 阶段
          // 把这一轮拦下时（返回 null），hub 是安静 return 的，不抛错。
          // 所以用 onTurnEnd 回调当"这一轮真的跑了"的证据——被拦时它不会来。
          let turnRan = false
          await api.core.hub.pushToSession(
            { chatId, kind: 'private', userId: qq, nickname: conf.ownerName || '主人' },
            [{ type: 'text', text: prompt }],
            '',
            { onTurnEnd: () => { turnRan = true } },
          )
          return turnRan
        }
        const reply = await api.think(prompt, { title: 'real-world', timeoutMs: 90_000 })
        if (reply && !/^\s*\[沉默\]\s*$/.test(reply)) { await api.send(chatId, reply); return true }
      } catch (error) {
        log.debug?.('她的世界：提醒没发出去：' + (error?.message || error))
      }
      return false
    }

    /**
     * 发一条提醒，并记下「在等她有没有真的回消息」。
     * 不依赖任何睡觉模块：只要提醒发出去之后一直没有外发消息，就按沉默处理。
     */
    /** 把一段区间说成她能听懂的话：跨天就说"昨天…到今天…"，不跨天就"HH:MM 到 HH:MM"。 */
    const rangeText = (from, to) => {
      const a = new Date(Number(from) || 0)
      const b = new Date(Number(to) || 0)
      if (!Number(from) || !Number(to)) return ''
      const dayKey = (d) => `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`
      const hm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
      const diffDays = Math.round((new Date(dayKey(b)).getTime() - new Date(dayKey(a)).getTime()) / 86_400_000)
      // 终点永远是"现在"（恢复的那一刻），所以末端一律是今天；只有起点要往前数
      if (diffDays === 0) return `${hm(a)} 到 ${hm(b)}`
      if (diffDays === 1) return `昨天 ${hm(a)} 到今天 ${hm(b)}`
      if (diffDays === 2) return `前天 ${hm(a)} 到今天 ${hm(b)}`
      return `${a.getMonth() + 1}月${a.getDate()}日 ${hm(a)} 到今天 ${hm(b)}`
    }

    /** QQ 网关现在是通的吗（拿不到状态就当作通，保持向后兼容）。 */
    const gatewayOk = () => {
      try {
        const st = api.core?.onebot?.state
        if (st == null || st === '') return true
        return String(st) === 'connected'
      } catch (error) { return true }
    }

    /** 记一份"探针快照"：推送前她的状态，睡着时要靠它回滚。 */
    function probeSnapshot(kind) {
      return {
        at: Date.now(),
        kind: String(kind || ''),
        place: (state.place && state.place.name) || '',
        placeBefore: state.place ? JSON.parse(JSON.stringify(state.place)) : null,
        sinceBefore: Number(state.since) || 0,
        reasonBefore: String(state.reason || ''),
        decisionsBefore: (state.decisions || []).length,
        travelBefore: state.travel ? JSON.parse(JSON.stringify(state.travel)) : null,
        awaitingBefore: {
          awaitingMove: Boolean(state.awaitingMove),
          awaitingSince: Number(state.awaitingSince) || 0,
          naggedAt: Number(state.naggedAt) || 0,
        },
      }
    }

    async function promptAndWait(prompt, kind, extra = null) {
      const snap = probeSnapshot(kind)
      const ok = await pushPrompt(prompt)
      // 推送失败（比如被更严的睡眠模块在注入阶段就拦掉）也记下来：那是一定没回声的信号
      state.awaitReply = { ...snap, ...(extra || {}), pushed: Boolean(ok) }
      save()
      return ok
    }

    /**
     * 判定她睡着（这条提醒没换来任何外发）：把她这段时间"梦里"做的事撤回。
     * 撤回范围 = 推送那一刻之后新增的行程 + 位置/理由/出发时间 + 路上行程 + 待催标记。
     */
    function rollbackSleep(ar, now) {
      const before = Math.max(0, Number(ar.decisionsBefore) || 0)
      if (Array.isArray(state.decisions)) state.decisions = state.decisions.slice(0, before)
      else state.decisions = []
      if (ar.placeBefore) state.place = ar.placeBefore
      state.since = Number(ar.sinceBefore) || now
      state.reason = String(ar.reasonBefore || '')
      state.travel = null                       // 梦里出发的那段作废
      const af = ar.awaitingBefore || {}
      state.awaitingMove = Boolean(af.awaitingMove)
      state.awaitingSince = Number(af.awaitingSince) || 0
      state.naggedAt = Number(af.naggedAt) || 0
      state.withOwner = null                    // 梦里可能被设成"和主人一起"
      state.separate = null
    }

    /**
     * 执行「她睡着了」的判定：回滚梦里做的事，再按提醒类型补一条真实记录。
     * 调用前 awaitReply 已被清空（调用方负责）。
     */
    async function applySleepVerdict(ar, now, noPush, waitMin) {
      rollbackSleep(ar, now)
      const fromName = String((state.place && state.place.name) || '')
      const whyText = noPush ? '推送就被拦了' : `${waitMin} 分钟无回应`
      if (ar.kind === 'home') {
        state.pendingHomeFrom = fromName
        state.place = {
          name: '待回家',
          info: `睡过头了，人还在「${fromName || '外面'}」没回去`,
          regionId: (state.place && state.place.regionId) || state.activeRegionId,
          virtual: true,
        }
        state.reason = `睡过头了，错过了回家的时间，人还在「${fromName || '外面'}」，得赶紧回去`
        state.since = now
        state.pendingHome = true
        state.homeAsked = false
        pushSleepTrail('待回家', `睡过头了，人还在「${fromName || '外面'}」没回去`, state.reason)
        log.info(`她的世界：回家提醒没回声（${whyText}），位置挂成「待回家」（还在${fromName || '外面'}）`)
      } else if (ar.kind === 'event') {
        const prev = ar.eventPrev || {}
        state.eventStay = prev.stay || ''
        state.eventLastAt = Number(prev.lastAt) || 0
        state.eventLastText = prev.lastText || ''
        log.info(`她的世界：随机事件没发出去（${whyText}），回滚触发计数和冷却`)
      } else if (ar.kind === 'explore') {
        // 探索没回音：当作她转了一圈什么都没碰上，记一条平淡的日程，位置回原地
        const prev = ar.explorePrev || {}
        const ph = String(prev.placeholderRegionId || '')
        if (ph) {
          // 跨区域探索到站时临时建的占位地区：她没写就作废
          const maps = state.maps
          const map = (maps.list || []).find((m) => m.id === maps.activeId) || (maps.list || [])[0]
          if (map) map.regions = (map.regions || []).filter((r) => r.id !== ph)
          log.info('她的世界：探索没回音，回滚了临时占位地区')
        }
        // 回到出发时的人和地区（跨地区探索时她现在人还在那个作废的地区里）
        const backRegionId = String(prev.originRegionId || '') || String(state.activeRegionId || '')
        state.activeRegionId = backRegionId
        const backRegion = regionList().find((r) => r.id === backRegionId)
        const backPlace = backRegion && ((backRegion.places || []).find((pp) => pp.name === String(prev.originName || ''))
          || (backRegion.places || []).find((pp) => !pp.station && pp.name !== '家')
          || (backRegion.places || [])[0])
        if (backPlace) {
          state.place = { name: backPlace.name, info: backPlace.info, regionId: backRegionId }
        }
        state.pendingExplore = null
        state.reason = '没发现什么有趣的地方，就回来了'
        state.since = now
        pushSleepTrail('探索', '', '没发现什么有趣的地方')
        markDeclared(now)
        log.info(`她的世界：探索没有回音（${whyText}），记成「探索 · 没发现什么有趣的地方」`)
      } else if (ar.kind === 'move' && fromName) {
        state.reason = '睡着了，一直没醒'
        state.since = now
        pushSleepTrail(fromName, (state.place && state.place.info) || '', '睡过去了，一直没醒')
        markDeclared(now)
        log.info(`她的世界：到点提醒没回声（${whyText}），记成「${fromName} · 正在睡觉中」`)
      } else {
        log.info(`她的世界：提醒没回声（${whyText}），按沉默处理`)
      }
      save()
    }

    /** 追加一条「睡着了」的真实行程（回滚之后再写，保证它是这一段的唯一记录）。 */
    function pushSleepTrail(name, info, reason, kind = 'stay') {
      const here = (state.place && state.place.regionId) || state.activeRegionId
      state.decisions = state.decisions || []
      state.decisions.push({
        at: Date.now(),
        name: String(name || ''),
        region: (regionList().find((r) => r.id === here) || {}).name || '',
        info: String(info || ''),
        reason: String(reason || ''),
        kind,
      })
    }

    // ---------- 记录行程 ----------
    // ---------- 移动耗时 ----------
    const travelActive = () => Boolean(state.travel && state.travel.steps && state.travel.index < state.travel.steps.length)
    const travelStep = () => (travelActive() ? state.travel.steps[state.travel.index] : null)

    /** 走完到期的步骤；返回是否有变化。 */
    function progressTravel(now = Date.now()) {
      if (!state.travel || !Array.isArray(state.travel.steps)) return false
      let changed = false
      while (state.travel && state.travel.index < state.travel.steps.length) {
        const step = state.travel.steps[state.travel.index]
        if (now < step.endsAt) break
        // 这一步到点了：把位置挪到这一步的目标
        if (step.kind === 'ride') {
          // 跨地区探索：这一步到站时先把占位地区建出来，落在这个地区唯一的车站
          if (step.exploreToRegion) {
            const newId = ensureExploreRegion(step.endsAt)
            if (newId && state.travel) {
              state.travel.target = { regionId: newId, placeName: STATION_NAME }
              step.regionId = newId
            }
          }
          const region = regionList().find((r) => r.id === step.regionId)
          const station = region && (region.places || []).find((pp) => pp.station)
          if (region && station) {
            state.place = { name: station.name, info: station.info, regionId: region.id }
            state.activeRegionId = region.id
            state.since = step.endsAt
          }
        } else if (step.kind === 'explore') {
          // 区域内探索走完：人就停在那个刚发现的地方（还没名字，等她写进地图）
          const region = regionList().find((r) => r.id === step.regionId)
          if (region) {
            state.place = {
              name: '没名字的地方',
              info: '刚走到这儿，还没来得及细看',
              regionId: region.id,
              virtual: true,
            }
            state.activeRegionId = region.id
            state.since = step.endsAt
          }
        } else {
          const region = regionList().find((r) => r.id === step.regionId)
          const target = region && (region.places || []).find((pp) => pp.name === step.toName)
          if (region && target) {
            state.place = { name: target.name, info: target.info, regionId: region.id }
            state.activeRegionId = region.id
            state.since = step.endsAt
          }
        }
        state.travel.index += 1
        // 进入下一段（如果还没到终点），位置显示成「移动中 / 长途移动中」
        if (state.travel.index < state.travel.steps.length) {
          const next = state.travel.steps[state.travel.index]
          const regionId = next.regionId || state.travel.target.regionId
          const originRegionName = (state.travel.origin && state.travel.origin.regionName) || ''
          state.place = {
            name: next.kind === 'ride' ? TRAVEL_RIDE_NAME : TRAVEL_WALK_NAME,
            info: next.kind === 'ride'
              ? `正坐${next.rideMode || '电车'}从${originRegionName || '出发地区'}前往${next.toRegionName || '目的地'}`
              : `正从「${next.fromName}」走往「${next.toName}」`,
            regionId,
            virtual: true,
          }
        }
        changed = true
        if (state.travel.index >= state.travel.steps.length) {
          // 全部走完：落定最终地点，记入今天的路线
          const finalRegion = regionList().find((r) => r.id === state.travel.target.regionId)
          const finalPlace = finalRegion && (finalRegion.places || []).find((pp) => pp.name === state.travel.target.placeName)
          if (finalRegion && finalPlace) {
            state.place = { name: finalPlace.name, info: finalPlace.info, regionId: finalRegion.id }
            state.activeRegionId = finalRegion.id
            state.since = step.endsAt
            state.reason = state.travel.reason || ''
            state.decisions = [...(state.decisions || []).slice(-23), {
              at: step.endsAt,
              name: finalPlace.name,
              region: finalRegion.name,
              info: finalPlace.info,
              reason: state.reason,
            }]
            if (state.reason.length >= 8) {
              state.styleSamples = [state.reason, ...(state.styleSamples || []).filter((r) => r !== state.reason)].slice(0, 3)
            }
          }
          const wasExplore = Boolean(state.travel && state.travel.explore)
          const arrived = finalPlace ? { name: finalPlace.name, region: finalRegion && finalRegion.name } : null
          if (wasExplore) finishExplore(step.endsAt)
          state.travel = null
          state.nextAskAt = now + intervalMs()
          if (arrived && !wasExplore) {
            maybeReport({ ok: true, changed: true, place: arrived.name, reason: state.reason }).catch(() => {})
          }
        }
      }
      if (changed) save()
      return changed
    }

    /** 路上时的位置提示：统一成「你要前往A，现在从B……」。 */
    function travelHintText(now = Date.now()) {
      const step = travelStep()
      if (!step) return ''
      // 向上取整：显示「1 分钟」就一定是 1 分钟以内，她说「快到了/到站了」才说得准
      const left = Math.max(1, Math.ceil((step.endsAt - now) / 60_000))
      const c = cfg()
      const rideLabel = String(c.rideMode || '').trim().slice(0, 20) || '电车'
      const travel = state.travel || {}
      const target = travel.target || {}
      const origin = travel.origin || {}
      const dest = target.placeName || '目的地'
      const originName = origin.name || step.fromName || '这里'

      if (step.kind === 'ride') {
        const regionName = step.toRegionName
          || (regionList().find((r) => r.id === step.regionId) || {}).name
          || '目的地'
        const originRegionName = origin.regionName
          || (regionList().find((r) => r.id === origin.regionId) || {}).name
          || step.fromName
          || '出发地'
        const ride = step.rideMode || rideLabel
        return `你要前往${dest}，现在正坐${ride}从${originRegionName}前往${regionName}，还要约 ${left} 分钟。`
      }
      if (step.crossToRegion) {
        const ride = step.rideMode || rideLabel
        return `你要前往${dest}，现在从${originName}走路前往${step.toName}坐${ride}前往${step.toRegionName || '目的地'}，还要约 ${left} 分钟。`
      }
      return `你要前往${dest}，现在从${step.fromName}走路前往${step.toName}，还要约 ${left} 分钟。`
    }

    /**
     * 移动：先看地区，再看地点。
     * - 指定了别的地区 → 默认落在这个地区的「车站」（移动用时以后加在这里）
     * - 地区没变 → 在该地区里找地点
     */
    /** 行程记下了：清掉「等她定行程」的状态，并把下次提醒推后一个间隔。 */
    function markDeclared(now = Date.now()) {
      state.awaitingMove = false
      state.awaitingSince = 0
      state.naggedAt = 0
      state.nextAskAt = now + intervalMs()
    }

    // ---------- 探索：她去没去过的地方转转，回来自己写进地图 ----------
    /**
     * 她探出来的东西。
     * · 地区：靠 id 前缀 `explore-` 认（地区本身没有标签系统）
     * · 地点：看 `explore` 标签，**每个地区各自算**
     */
    function exploredCount(kind, regionId) {
      if (kind === 'region') return regionList().filter((r) => String(r.id || '').startsWith('explore-')).length
      const region = regionList().find((r) => r.id === (regionId || placeRegion().id))
      return (region?.places || []).filter((p) => (p.tags || []).includes(EXPLORE_TAG)).length
    }

    /** 上限：-1 表示不限（但每天只能探一次）。 */
    function exploreLimit(kind) {
      const c = cfg()
      const raw = Number(kind === 'region' ? c.exploreMaxRegions : c.exploreMaxPlaces)
      return Number.isFinite(raw) ? Math.round(raw) : 0
    }

    /**
     * 探索功能现在还该不该出现在她的工具列表里：
     * 开关关着、或者两种上限都满了（且不是 -1），就整个收起来。
     */
    function exploreAvailable() {
      const c = cfg()
      if (c.exploreEnabled !== true) return false
      const limP = exploreLimit('place')
      const limR = exploreLimit('region')
      const fullP = limP >= 0 && exploredCount('place') >= limP
      const fullR = limR >= 0 && exploredCount('region') >= limR
      return !(fullP && fullR)
    }

    /**
     * 现在能不能去探索；不能就返回一句话（她读到的是"我为什么去不了 + 那我该干嘛"，不是给主人看的报错）。
     */
    function exploreBlocked(kind) {
      const c = cfg()
      const unit = kind === 'region' ? '地区' : '地点'
      if (c.exploreEnabled !== true) {
        return '你现在不能一个人往外跑，就在认识的地方待着吧。'
      }
      if (travelActive()) {
        return '你还在路上，先到了再说。'
      }
      if (atTerminal()) {
        return '你在终点站——这儿不是你熟的地方，别乱转。坐车回去吧：用 real_world_move 填你要回的地区的某个地点。'
      }
      if (state.pendingExplore) {
        return '你刚探到的那个地方还没写进地图——先给它起个名字、写一句它什么样（real_world_write_explored），再想别的。'
      }
      const limit = exploreLimit(kind)
      const used = exploredCount(kind)
      if (limit >= 0 && used >= limit) {
        const scope = kind === 'region' ? `已经探过 ${used} 个地区了` : `这个地区里已经探过 ${used} 个地点了`
        return `你现在没法再往没去过的地方跑了——${scope}，够多了。`
          + '想去哪儿就在你认识的地方里挑一个，用 real_world_move 过去。'
          + (kind === 'region' ? '' : '想探新的地方，就换个地区再探。')
      }
      if (limit === -1) {
        const today = ymdOf(Date.now())
        if (state.exploreYmd === today) {
          return '今天已经出去转过一次了，跑不动了——想动的话，用 real_world_move 在认识的地方里挑一个。'
        }
      }
      return ''
    }

    /** 发起一次探索：区域内 = 在外面转 30 分钟；跨区域 = 走→坐车到一个还没名字的新地区。 */
    function startExplore(kind, reason = '', now = Date.now()) {
      const bad = exploreBlocked(kind)
      if (bad) return { ok: false, message: bad }
      const c = cfg()
      const curRegion = placeRegion()
      // 虚拟地点（比如"倒在 A 去 B 的路上"）只要带坐标，也拿来当出发点算时间
      const curPlace = state.place
        && (Number.isFinite(state.place.x) && Number.isFinite(state.place.y) || !state.place.virtual)
        ? state.place
        : null
      const steps = []
      let cursorEnd = now
      let targetRegionId = curRegion.id
      let targetPlaceName = ''

      if (kind === 'region') {
        // 先走到车站，再坐车去一个「还不知道叫什么」的地方
        const fromStation = (curRegion.places || []).find((pp) => pp.station)
        const firstWalk = walkMinutesBetween(curPlace, fromStation)
        cursorEnd += firstWalk * 60_000
        const rideMode = String(c.rideMode || '').trim() || '电车'
        steps.push({
          kind: 'walk',
          fromName: curPlace ? curPlace.name : '这里',
          toName: fromStation ? fromStation.name : STATION_NAME,
          regionId: curRegion.id,
          minutes: firstWalk,
          endsAt: cursorEnd,
          crossToRegion: true,
          toRegionName: '没去过的地方',
          rideMode,
        })
        const rideMinutes = Math.max(1, Math.round(Number(c.rideMinutes) || 15))
        cursorEnd += rideMinutes * 60_000
        steps.push({
          kind: 'ride',
          fromName: fromStation ? fromStation.name : STATION_NAME,
          toName: '',
          regionId: '',
          minutes: rideMinutes,
          endsAt: cursorEnd,
          rideMode,
          toRegionName: '没去过的地方',
          exploreToRegion: true,
        })
      } else {
        const minutes = Math.max(5, Math.round(Number(c.exploreMinutes) || 30))
        cursorEnd += minutes * 60_000
        steps.push({
          kind: 'explore',
          fromName: curPlace ? curPlace.name : '这里',
          toName: '',
          regionId: curRegion.id,
          minutes,
          endsAt: cursorEnd,
          explorePlace: true,
        })
      }

      state.travel = {
        steps,
        index: 0,
        reason: String(reason || '').slice(0, 200),
        startedAt: now,
        etaAt: cursorEnd,
        explore: { kind, regionId: curRegion.id },
        origin: {
          name: curPlace ? curPlace.name : (state.place && state.place.name) || '',
          regionId: curRegion.id,
          regionName: curRegion.name,
        },
        target: { regionId: targetRegionId, placeName: targetPlaceName },
      }
      state.place = {
        name: kind === 'region' ? TRAVEL_RIDE_NAME : '在外面转',
        info: kind === 'region'
          ? `正坐${String(c.rideMode || '').trim() || '电车'}去一个没去过的地方`
          : '在附近没走过的巷子里转，还说不准会碰上什么',
        regionId: curRegion.id,
        virtual: true,
      }
      state.reason = String(reason || '').slice(0, 200) || '想出去走走，看看没去过的地方'
      state.exploreYmd = ymdOf(now)
      markDeclared(now)
      save()
      const eta = Math.max(1, Math.round((cursorEnd - now) / 60_000))
      return {
        ok: true,
        message: kind === 'region'
          ? `出门了：先走去${STATION_NAME || '车站'}，再坐${String(c.rideMode || '').trim() || '电车'}去一个没去过的地方，约 ${eta} 分钟后到。到了那边你才知道是哪儿，到时候给它起个名字写进地图。`
          : `出门转悠了：在附近没走过的地方晃悠，约 ${eta} 分钟后回来。回来的时候你会碰到一个新地方，记得给它起名字、写进地图。`,
      }
    }

    /** 跨地区探索到站：先建一个占位地区（她之后才命名）。 */
    function ensureExploreRegion(now) {
      const maps = state.maps
      const map = (maps.list || []).find((m) => m.id === maps.activeId) || (maps.list || [])[0]
      if (!map) return ''
      const id = `explore-${uid()}`
      map.regions = Array.isArray(map.regions) ? map.regions : []
      map.regions.push(normalizeRegion({
        id,
        name: '没名字的地方',
        exploreAt: now,
        places: [{ name: STATION_NAME, info: '这站很小，站牌上的字有点掉漆，你以前没来过这儿', station: true }],
      }))
      return id
    }

    /** 探索结束：把"该写地图了"记下来（跨地区的占位地区在坐车那一步就建好了，这里复用）。 */
    function finishExplore(now) {
      const info = (state.travel && state.travel.explore) || null
      if (!info) return
      if (info.kind === 'region') {
        let regionId = String((state.travel.target && state.travel.target.regionId) || '')
        if (!regionId.startsWith('explore-')) regionId = ensureExploreRegion(now)
        if (!regionId) return
        state.pendingExplore = { kind: 'region', regionId, at: now }
      } else {
        state.pendingExplore = { kind: 'place', regionId: info.regionId, at: now }
      }
      save()
      // 这一轮就该把地图写掉：主动推一条给她，顺带让她跟主人说一句。
      // 挂探针：她要是没回音（睡着了 / 根本不想写），要能回滚占位地区、记一条平淡的日程。
      const pe = state.pendingExplore
      if (pe) {
        // finishExplore 是同步的（在 progressTravel 里调），这里不 await，出问题也不影响落位
        promptAndWait(explorePromptText(pe), 'explore', {
          explorePrev: {
            kind: pe.kind,
            regionId: pe.regionId,
            placeholderRegionId: String(pe.regionId || '').startsWith('explore-') ? pe.regionId : '',
            fromRegionId: (state.travel && state.travel.explore && state.travel.explore.regionId) || '',
            // 出发时人在哪儿：跨地区探索没回音时要原样放回去
            originName: (state.travel && state.travel.origin && state.travel.origin.name) || '',
            originRegionId: (state.travel && state.travel.origin && state.travel.origin.regionId) || '',
          },
        }).catch(() => {})
      }
    }

    /** 探索完那一轮要跟她说的话（主动推一条，不等她下次开口）。 */
    function explorePromptText(pe) {
      const owner = api.config().ownerName || '主人'
      const region = regionList().find((r) => r.id === pe.regionId) || {}
      const flavor = String((pe.kind === 'region' ? region.info : (region.info || '')) || '').trim()
      if (pe.kind === 'region') {
        // 新地区还没写简介，风格由她自己定；先给车站那点第一印象
        return `【系统提醒，不是${owner}说的话】你刚下车站，这地方你以前没来过——站名你也没听说过，四处看了看也说不上是哪儿。`
          + `\n先给这片地方起个名字、写一句它给你的第一印象，用 real_world_write_explored 记进地图（名字和描述都你自己定）；`
          + `写完之后顺口跟${owner}说一句你到哪儿了、这地方什么样——你自己也说不准他会不会好奇。`
          + `\n不想说话就只回 [沉默]，但地图记得写。`
      }
      return `【系统提醒，不是${owner}说的话】你走着走着，走到了一个没来过的地方——这一带你以前从没注意过，现在人就在这儿。`
        + (flavor ? `\n这一带是这样的：${flavor}。` : '')
        + `\n给它起个名字、写一句它是什么样子，用 real_world_write_explored 记进地图。`
        + (flavor ? `新地方得贴着这一带的样子长出来，别写成别处的风景。` : '')
        + `\n写完之后顺口跟${owner}说说你发现了什么，就当顺便提一句。不想说话就只回 [沉默]，但地图记得写。`
    }

    /** 探索完了之后的注入（她下次开口时兜底提醒，和主动推送同一套意思）。 */
    function exploreNotice(now = Date.now()) {
      const pe = state.pendingExplore
      if (!pe) return ''
      if (pe.kind === 'region') {
        return '（你刚下车站，这地方你以前没来过——站名你也没听说过。四周看了半天，也说不上这是哪儿：'
          + '先给它起个名字，用 real_world_write_explored 记下来（这地方是什么样也写一句），'
          + '然后跟主人说说你发现了什么。这件事不用拖，现在就可以写。）'
      }
      return '（你转回刚才那儿了，路上碰见一个新地方——你以前从没注意过它。'
        + '给它起个名字、写一句它是什么样子，用 real_world_write_explored 记进地图，'
        + '然后跟主人说说你发现了什么。这件事不用拖，现在就可以写。）'
    }

    function moveTo(name, reason = '', now = Date.now(), opts = {}) {
      // 还在路上的话，先把它走完（避免叠加两段行程）
      if (travelActive()) progressTravel(now)
      // 探索刚结束、还没写进地图：这一轮就是写地图，不许先跑去别处。
      // 主人手动让她去（命令 / 邀约）不算，那种照办。
      if (state.pendingExplore && !opts.byOwner) {
        return {
          ok: false,
          message: '你刚探到一个新地方，还没给它起名字写进地图——先写（real_world_write_explored），写完再想去哪。',
        }
      }
      // 正在探索：不许中途改道。不然新行程会把探索整个盖掉——
      // 今天那一次探索白花，连"探到了什么"都不会出现。
      if (state.travel && state.travel.explore) {
        return {
          ok: false,
          message: '你正在外面转着，还没转完——等回到刚才那儿再说。想换地方就等这一趟结束。',
        }
      }

      const regionKey = String(opts.region || '').trim()
      const here = placeRegion()
      let targetRegion = here
      if (regionKey) {
        const r = findRegion(regionKey)
        if (r) targetRegion = r
      }
      let targetPlace = findPlace(name, targetRegion)
      if (!targetPlace && !regionKey) {
        // 没写地区：在全部地区里找（先精确、再包含），唯一命中就直接跨地区
        const fuzzy = (region) => {
          const list = region.places || []
          const exact = list.find((pp) => pp.name === name)
          if (exact) return exact
          const inc = list.filter((pp) => pp.name.includes(name))
          return inc.length === 1 ? inc[0] : null
        }
        const hits = regionList()
          .map((r) => ({ region: r, place: fuzzy(r) }))
          .filter((x) => x.place)
        if (hits.length === 1) {
          targetRegion = hits[0].region
          targetPlace = hits[0].place
        } else if (hits.length > 1) {
          return {
            ok: false,
            message: `「${name}」在几个地区都有：${hits.map((x) => `${x.region.name}·${x.place.name}`).join('、')}，填的时候带上地区名`,
          }
        }
      }
      if (!targetPlace) {
        const names = (targetRegion.places || []).map((pp) => pp.name).join('、')
        return { ok: false, message: `地区「${targetRegion.name}」里没有「${name}」。这里能去：${names}` }
      }

      const curRegion = placeRegion()
      const curInMap = (curRegion.places || []).find((pp) => pp.name === (state.place && state.place.name)) || null
      // 出发点：地图里真有的地点优先；
      // 虚拟但有坐标的（比如"倒在 A 去 B 的路上"）也拿来算走路时间，不然会退化成默认 5 分钟
      const curPlace = curInMap
        || (state.place && Number.isFinite(state.place.x) && Number.isFinite(state.place.y)
          ? { name: String(state.place.name || '这里'), x: state.place.x, y: state.place.y, regionId: state.place.regionId }
          : null)
      const crossRegion = targetRegion.id !== curRegion.id
      // 「原地不动」只认地图里真有的地点：躺在路上点同一个目的地，不算原地
      const samePlace = !crossRegion && Boolean(curInMap)
        && String(curInMap.name).trim() === String(targetPlace.name).trim()

      // 原地不动：直接记下来，不排行程
      if (samePlace) {
        if (opts.byOwner && !opts.noInvite) {
          state.withOwner = { place: targetPlace.name, regionId: targetRegion.id, at: now }
        }
        const prev = state.place
        state.place = { name: targetPlace.name, info: targetPlace.info, regionId: targetRegion.id }
        state.since = now
        state.reason = String(reason || '').slice(0, 200)
        state.decisions = [...(state.decisions || []).slice(-23), {
          at: now, name: targetPlace.name, region: targetRegion.name, info: targetPlace.info, reason: state.reason,
        }]
        // 待在原地也算定完了：结束待催，下次提醒推后一个间隔
        markDeclared(now)
        save()
        return { ok: true, changed: Boolean(prev), place: targetPlace.name, region: targetRegion.name, message: `记下了：就在「${targetPlace.name}」${state.reason ? `，因为${state.reason}` : ''}。` }
      }

      // 真的要换地方了：打工标记作废（她自己挂了「在打工」也只是在这一段）
      if (state.working) {
        state.working = null
        log.info('她的世界：换地方了，打工标记清掉')
      }

      // 主人亲口邀她出来（命令 / 工具 / 接口带 byOwner）：打个标记。
      // 标记在的时候不催她回家，注入里也会告诉她「你现在和主人在一起」。
      if (opts.byOwner && !opts.noInvite) {
        state.withOwner = { place: targetPlace.name, regionId: targetRegion.id, at: now }
      }

      const c = cfg()
      const steps = []
      let cursorEnd = now
      if (crossRegion) {
        const rideBase = Math.max(1, Math.round(Number(c.rideMinutes) || DEFAULT_RIDE_MINUTES))
        const fromTerminal = atTerminal()
        let fromStation = (curRegion.places || []).find((pp) => pp.station)
        if (fromTerminal) {
          // 人已经在终点站站台里了：不用再走过去；但班次少，坐车时间翻倍
          cursorEnd += rideBase * 2 * 60_000
          steps.push({
            kind: 'ride',
            fromName: TERMINAL_REGION_NAME,
            toName: '',
            regionId: targetRegion.id,
            minutes: rideBase * 2,
            endsAt: cursorEnd,
            rideMode: String(c.rideMode || '').trim().slice(0, 20) || '电车',
            toRegionName: targetRegion.name,
          })
          const toStation2 = (targetRegion.places || []).find((pp) => pp.station)
          const lastWalk2 = walkMinutesBetween(toStation2, targetPlace)
          cursorEnd += lastWalk2 * 60_000
          steps.push({
            kind: 'walk',
            fromName: toStation2 ? toStation2.name : '车站',
            toName: targetPlace.name,
            regionId: targetRegion.id,
            minutes: lastWalk2,
            endsAt: cursorEnd,
          })
          state.travel = {
            steps, index: 0, reason: String(reason || '').slice(0, 200),
            target: { regionId: targetRegion.id, placeName: targetPlace.name },
            origin: { name: state.place?.name || TERMINAL_REGION_NAME, regionId: TERMINAL_REGION_ID, regionName: TERMINAL_REGION_NAME },
          }
          state.place = {
            name: TRAVEL_RIDE_NAME,
            info: `正从终点站坐${String(c.rideMode || '').trim() || '电车'}去${targetRegion.name}`,
            regionId: targetRegion.id,
            virtual: true,
          }
          state.since = now
          save()
          return {
            ok: true,
            changed: true,
            place: targetPlace.name,
            region: targetRegion.name,
            message: `从终点站坐车去「${targetRegion.name} · ${targetPlace.name}」，路上要 ${Math.round((cursorEnd - now) / 60_000)} 分钟（终点站班次少，是平时的两倍）。`,
          }
        }
        // ① 先走到本地区的车站
        const firstWalk = walkMinutesBetween(curPlace, fromStation)
        cursorEnd += firstWalk * 60_000
        steps.push({
          kind: 'walk',
          fromName: curPlace ? curPlace.name : '这里',
          toName: fromStation ? fromStation.name : '车站',
          regionId: curRegion.id,
          minutes: firstWalk,
          endsAt: cursorEnd,
          crossToRegion: true,
          toRegionName: targetRegion.name,
          rideMode: String(c.rideMode || '').trim() || '电车',
        })
        // ② 长途：从 A 地区车站到 B 地区车站（时长走设置）
        cursorEnd += rideBase * 60_000
        steps.push({
          kind: 'ride',
          fromName: fromStation ? fromStation.name : '车站',
          toName: '',
          regionId: targetRegion.id,
          minutes: rideBase,
          endsAt: cursorEnd,
          rideMode: String(c.rideMode || '').trim().slice(0, 20) || '电车',
          toRegionName: targetRegion.name,
        })
        // ③ 从 B 地区车站走到目标地点
        const toStation = (targetRegion.places || []).find((pp) => pp.station)
        const lastWalk = walkMinutesBetween(toStation, targetPlace)
        cursorEnd += lastWalk * 60_000
        steps.push({
          kind: 'walk',
          fromName: toStation ? toStation.name : '车站',
          toName: targetPlace.name,
          regionId: targetRegion.id,
          minutes: lastWalk,
          endsAt: cursorEnd,
        })
      } else {
        const minutes = walkMinutesBetween(curPlace, targetPlace)
        cursorEnd += minutes * 60_000
        steps.push({
          kind: 'walk',
          fromName: curPlace ? curPlace.name : '这里',
          toName: targetPlace.name,
          regionId: targetRegion.id,
          minutes,
          endsAt: cursorEnd,
        })
      }

      state.travel = {
        steps,
        index: 0,
        reason: String(reason || '').slice(0, 200),
        startedAt: now,
        etaAt: cursorEnd,
        // 出发点：提示词里会带上，方便她理解自己的大致位置
        origin: {
          name: curPlace ? curPlace.name : (state.place && state.place.name) || '',
          regionId: curRegion.id,
          regionName: curRegion.name,
        },
        target: { regionId: targetRegion.id, placeName: targetPlace.name },
      }
      // 位置进入「移动中」状态（虚拟地点，地图上不会有这张卡）
      state.place = {
        name: steps[0].kind === 'ride' ? TRAVEL_RIDE_NAME : TRAVEL_WALK_NAME,
        info: steps[0].kind === 'ride'
          ? `正坐${String(c.rideMode || '').trim() || '电车'}从${curRegion.name}前往${targetRegion.name}`
          : `正从「${steps[0].fromName}」走往「${steps[0].toName}」`,
        regionId: curRegion.id,
        virtual: true,
      }
      state.reason = String(reason || '').slice(0, 200)
      // 出发也算定完了（行程还在跑，但不需要再催她）
      markDeclared(now)
      save()

      const totalMin = Math.round((cursorEnd - now) / 60_000)
      const first = steps[0]
      const head = crossRegion
        ? `记下了：要去地区「${targetRegion.name}」的「${targetPlace.name}」——先走 ${steps[0].minutes} 分钟到${steps[0].toName}，再坐 ${steps[1].minutes} 分钟${String(c.rideMode || '').trim() || '电车'}，最后走 ${steps[2].minutes} 分钟，约 ${totalMin} 分钟后到。`
        : `记下了：从「${first.fromName}」走路去「${targetPlace.name}」，约 ${first.minutes} 分钟（${totalMin} 分钟后到）。`
      return {
        ok: true,
        changed: true,
        traveling: true,
        place: state.place && state.place.name,
        region: targetRegion.name,
        etaMinutes: totalMin,
        reason: state.reason,
        message: `${head}${state.reason ? `理由：${state.reason}。` : ''}路上会按阶段提示位置。`,
      }
    }

    /**
     * 把「一条事件 + 当前地点」拼成给她的提示词。正式触发和测试命令都走这里。
     * 事件可以带 structure（经过/流程）和 tendency（她此刻的倾向）；两个都留空时，
     * 明确告诉她「这就是一件日常小事，没有流程结构要求」。
     */
    function eventPromptText(pl, where, ev, together = false) {
      const owner = api.config().ownerName || '主人'
      const name = String(ev?.name || ev || '')
      const structure = String(ev?.structure || '').trim()
      const tendency = String(ev?.tendency || '').trim()
      const head = `【系统提醒，不是${owner}说的话】现在是 ${clockOf(Date.now())}，你在「${pl.name}」${where ? `（${where}）` : ''}。`
        + `刚刚碰上一件小事：${name}。\n`
        + (structure ? `经过大概是：${structure}\n` : '（这就是一件日常小事，没有流程或结构要求，按平常的样子发生完就行。）\n')
        + (tendency ? `你当时的倾向：${tendency}\n` : '')
      const tail = `- 口语、短句，两三句就够；别列清单、别写总结、别像在汇报行程或写日记；\n`
        + `- 不要提"系统提醒""随机事件""事件池"这些字眼，也别把事件原句照抄出来。\n`
        + `不想说就只回 [沉默]。`

      // 在一起：他就在旁边，当面说，不是发消息
      if (together) {
        return head
          + `\n${owner}现在就和你一起在「${pl.name}」，人就在你旁边——这件事就发生在他眼前，不用"发消息告诉他"，直接跟他说：\n`
          + `- 可以先带一句动作或指向（转头、拉他袖子、把东西举给他看、往那边瞟一眼），再说你看见了什么、当时什么反应；\n`
          + `- 说得像两个人正站在一起：句子短、可以被打断，不用交代"我现在在哪儿"这种他本来就知道的事；\n`
          + `- 想让他接话就当面问一句、让他看、或者抱怨给他听，别写成留言；\n`
          + `- 如果刚才你们正说着什么，能顺着接一句就接（比如这事刚好和他说的话有关）；接不上就别硬扯。\n`
          + tail
      }

      // 不在一起：随手发一条消息
      return head
        + `\n就像平常随手给${owner}发消息那样，把这件事讲给他听——不是汇报，是"碰上点事，第一个想跟他说"。\n`
        + `- 先说你现在在哪儿、刚才在干什么，再说碰上了什么，然后是你当时的反应、后来怎么处理的；\n`
        + `- 可以按这个地点的样子补一两处细节（周围的声音、天气、别人的反应、你自己的小动作或心里那一下），把这一小段讲得像真的发生过；\n`
        + `- 这条发出去是想让他回你一句，所以话别说满、留个话头：问他一句、让他猜、抱怨给他听、或者直接说"你要是也在就好了"——挑一个顺你此刻心情的，别每条都问；\n`
        + `- 想让他回应的那点心思可以露一点（等他吐槽、等他哄、等他笑你），但别直说"你回我""理理我"这类讨要的话；\n`
        + `- 如果刚才你们正聊着什么事，能接就接一句（比如这件事刚好和他刚说的话有关）；接不上就别硬扯，当成一件新的事说。\n`
        + tail
    }

    /** 现在是不是和主人一起在场（他邀的、人也在同一个地点）。 */
    function togetherNow(pl) {
      const wo = state.withOwner
      if (!wo) return false
      const p = pl || state.place
      if (!p || !p.name) return false
      return String(wo.place || '') === String(p.name)
    }

    /**
     * 随机事件触发尝试。规则（固定，不从面板调）：
     * - 只在「她脚下的地点绑了事件池」时尝试；
     * - 每 10 分钟最多摇一次（用时间片判断）；
     * - 触发概率 5%；
     * - 同一次停留最多触发一次（换地方后重新计）；
     * - 同一个地点两次触发之间至少隔 eventCooldownHours（默认 2 小时，可调）。
     * 触发后走一次模型：以事件 + 地点描述为底，让她自己讲给主人听。
     */
    async function tryEvent(now) {
      const c = cfg()
      if (!c.eventEnabled) return false
      if (travelActive()) return false
      const pl = state.place
      if (!pl || !pl.name) return false
      const entity = currentPlaceEntity()
      const poolId = String(entity?.poolId || '')
      if (!poolId) return false
      const pool = (state.eventPools || []).find((p) => p.id === poolId)
      const events = (pool?.events || []).map((e) => normalizeEvent(e)).filter(Boolean)
      if (!events.length) return false

      const slot = Math.floor(now / EVENT_TRY_MS)
      if (Number(state.eventSlot) === slot) return false
      state.eventSlot = slot

      // 地点指纹：只要没实际移动（地点没变），这个地点最多只会触发一次。
      // 换地点时把「已触发」标记清掉，新地点可以再触发；回到老地点也算移动过。
      const placeKey = `${pl.regionId || state.activeRegionId || ''}|${pl.name}`
      if (state.eventPlaceKey !== placeKey) {
        state.eventPlaceKey = placeKey
        state.eventStay = ''
      }
      if (state.eventStay === placeKey) { save(); return false }

      // 全局冷却：触发过一次之后（哪怕马上又挪了地方），这段时间内不再触发，
      // 避免连着几条私聊。默认 2 小时，可调。
      const lastAny = Number(state.eventLastAt) || 0
      const coolMs = Math.max(0, Number(c.eventCooldownHours ?? 2)) * 3600_000
      if (lastAny && now - lastAny < coolMs) { save(); return false }

      if (Math.random() * 100 >= EVENT_CHANCE) { save(); return false }

      const ev = events[Math.floor(Math.random() * events.length)]
      const text = ev.name
      // 先按"触发了"占位，但把旧值留一份：她要是没真的说出来（多半在睡），
      // 5 分钟后要回滚，让这次机会和冷却都不算数。
      const prevEvent = {
        stay: state.eventStay || '',
        lastAt: Number(state.eventLastAt) || 0,
        lastText: state.eventLastText || '',
      }
      state.eventStay = placeKey
      state.eventLastAt = now
      state.eventLastText = `${pl.name}：${text}`
      save()
      log.info(`她的世界：随机事件触发（${pl.name}）：${text}${ev.structure ? `（带结构 ${ev.structure.length} 字）` : ''}`)

      const where = String(pl.info || entity?.info || '').slice(0, 80)

      // 记忆不在这里写：等她真的把这件事说出口了再写（否则睡着时被拦下也会留一条"没发生过的对话"）
      const memWhat = ev.structure ? `${text}——${ev.structure}` : text
      const eventMem = {
        text: `我在${pl.name}的时候${memWhat}${where ? `（那地方${where}）` : ''}。`,
        tags: ['她的世界', '随机事件', pl.name].slice(0, 5),
      }

      await promptAndWait(eventPromptText(pl, where, ev, togetherNow(pl)), 'event', { eventPrev: prevEvent, eventMem })
      return true
    }

    /** 换了地方 + 开着「汇报行程」→ 让她主动跟主人说一声。 */
    async function maybeReport(res) {
      if (!cfg().reportOnMove) return false
      if (!res?.ok || !res.changed) return false
      // 出发那一刻不汇报：位置还没变，等走完最后一段再报（progressTravel 里会调）
      if (res.traveling) return false
      // 非外出时段不发消息（本时段只在「决定晚归 / 夜不归宿」那一次会开口）
      // 例外：分开之后她真的走回家，这一次照样按「汇报概率」走（主人要知道她到家了）
      const phase = phaseOf()
      const homeRun = String(res?.place || '') === '家'
      if (phase !== 'window' && phase !== 'late' && !(phase === 'closed' && homeRun)) return false

      const now = Date.now()
      // ① 刚有一轮对话（哪怕 1 分钟前）：不要再单独插一条汇报，她下句话自然会说
      if (now - (Number(state.lastTurnAt) || 0) < 60_000) return false
      // ② 主人刚说过话：按聊天保护，先不打断
      const protectMs = Math.max(1, Number(cfg().chatProtectMinutes) || 10) * 60_000
      if (state.lastOwnerAt && now - state.lastOwnerAt < protectMs) return false
      // ③ 汇报冷却（可调）：短时间内多次移动只汇报一次
      const c = cfg()
      const coolMs = Math.max(0, Number(c.reportMinGapMinutes ?? 10)) * 60_000
      if (coolMs && state.lastReportAt && now - state.lastReportAt < coolMs) return false
      // ④ 概率：不是每次换地方都汇报
      const chance = Math.max(0, Math.min(100, Number(c.reportChance ?? 100)))
      if (Math.random() * 100 > chance) {
        log.debug?.(`她的世界：这次按概率不汇报（${chance}%）`)
        return false
      }
      state.lastReportAt = now
      save()
      const conf = api.config()
      const owner = conf.ownerName || '主人'
      const sep = state.separate
      if (sep) state.separate = null
      if (sep && cfg().farewellByModel !== true) {
        // 分开那一下：固定道别，顺带说去处；不再额外走一次模型
        return sendFixed(sep.bySilent ? FAREWELL.outSilent : FAREWELL.outTo(res.place))
      }
      const prompt =
        `【系统提醒，不是${owner}说的话】你刚换了地方，现在到了「${res.place}」${res.reason ? `（因为${res.reason}）` : ''}。`
        + (sep ? `（你和${owner}分开了：${sep.why}。先带一句道别，再说你到哪儿了。）` : '')
        + `跟${owner}主动说一声你在哪儿、在做什么，一两句就好，用你自己的语气；不想说就只回 [沉默]。`
      return pushPrompt(prompt)
    }

    /** 毫秒 → 「1 小时 20 分钟」。 */
    const fmtSpan = (ms) => {
      const total = Math.max(0, Math.round(Number(ms) / 60_000))
      const h = Math.floor(total / 60)
      const m = total % 60
      if (h && m) return `${h} 小时 ${m} 分钟`
      if (h) return `${h} 小时`
      return `${m} 分钟`
    }

    /** 今日行程：按时间列出今天去过的地方和当时写的理由。 */
    function todayText() {
      const today = ymdOf(Date.now())
      const rows = (state.decisions || []).filter((d) => ymdOf(d.at) === today)
      const lines = []
      const now = state.place
        ? `${state.place.name}${state.reason ? `（${state.reason}）` : ''}`
        : '（还没定）'
      lines.push(`【今日行程】地图「${activeMap().name}」· 地区「${placeRegion().name}」｜共 ${rows.length} 条记录`)
      lines.push(`现在：${now}${state.place ? `（${clockOf(state.since)} 到的）` : ''}`)
      if (!rows.length) {
        lines.push('今天还没出门记录。')
        return lines.join('\n')
      }
      lines.push('')
      lines.push('—— 今天去过 ——')
      for (const d of rows) {
        const reason = String(d.reason || '').trim()
        lines.push(`${clockOf(d.at)} ${d.name}${reason ? `｜${reason}` : ''}`)
      }
      const places = [...new Set(rows.map((d) => d.name))]
      lines.push('')
      lines.push(`去过 ${places.length} 个地方：${places.join('、')}`)
      lines.push('')
      lines.push('（上面的时间是大概的：只表示"那一段前后"，不是精确到分的流水账。'
        + '说给主人听、或者写日记的时候，写成「上午」「下午三点多」这种就够了，'
        + '别报成「八点零二分我在干什么」那样。）')
      return lines.join('\n')
    }

    function statusText() {
      const now = Date.now()
      const c = cfg()
      const here = state.place
        ? `${state.place.name}${state.reason ? `（${state.reason}）` : ''}`
        : '（还没定）'
      if (travelActive()) {
        const step = travelStep()
        const left = Math.max(1, Math.ceil((step.endsAt - Date.now()) / 60_000))
        const targetRegion = regionList().find((r) => r.id === state.travel.target.regionId)
        return [
          `【她的世界】正在路上｜${step.kind === 'ride' ? `前往${targetRegion ? targetRegion.name : '目的地'}的${String(cfg().rideMode || '').trim() || '电车'}上` : `走路（${step.fromName} → ${step.toName}）`}`,
          `还要约 ${left} 分钟；目的地：${targetRegion ? `${targetRegion.name} · ` : ''}${state.travel.target.placeName}`,
          (() => {
            const dest = (targetRegion ? targetRegion.places : placeRegion().places) || []
            const names = dest.map((p) => `${p.name}${(p.tags || []).length ? `［${p.tags.map(tagLabel).join('/')}］` : ''}`).join('、')
            return names ? `那边能去：${names}` : ''
          })(),
        ].filter(Boolean).join('\n')
      }
      const hereRegion = placeRegion()
      const lines = [`【她的世界】地图「${activeMap().name}」· 地区「${hereRegion.name}」｜现在：${here}`]
      // 工具说明里承诺了「当前地区有哪些地点」，这里真的列出来——不然她只能猜地名
      const placeNames = byPref(hereRegion.places || []).map(prefLabel).join('、')
      if (placeNames) lines.push(`这里能去：${placeNames}`)
      const others = regionList().filter((r) => r.id !== hereRegion.id)
      if (others.length) {
        lines.push('别的地方（填地点全名就行，会自动走→坐车→走，不用先切地区）：')
        for (const r of others) {
          const names = byPref(r.places || []).map(prefLabel).join('、')
          lines.push(`  ${r.name}：${names}`)
        }
      }
      const phase = phaseOf(now)
      if (phase === 'before') {
        lines.push(`还没到外出时段（${c.startTime}–${c.endTime}），到点之后再安排移动`)
      } else if (phase === 'closed' || phase === 'lateAsk') {
        lines.push(`今天的外出时段已结束（${c.startTime}–${c.endTime}）`)
      } else if (state.nextAskAt > now) {
        lines.push(`这一段安排到 ${clockOf(state.nextAskAt)}（约 ${fmtSpan(state.nextAskAt - now)} 后）`)
      } else {
        lines.push('这一段还没定：想去哪儿就记一下')
      }
      if (state.overnight) lines.push('今晚不回家')
      else if (state.lateReturn) lines.push(`今天晚回，最晚 ${fmtHm(lateEndMin())}`)
      return lines.join('\n')
    }

    /** 家 / 车站是固定地点：不参与「喜好权重」（那只是出门玩的参考）。 */
    const isFixedPlace = (p) => p?.name === '家' || p?.station === true
    /** 地点的喜好权重（缺省 100）。 */
    const prefOf = (p) => (Number.isFinite(Number(p?.pref)) ? Math.round(Number(p.pref)) : 100)
    /** 家的、车站的排在最前面（不计权重），其余按喜好从高到低；同权重保持原顺序。 */
    const byPref = (places) => (places || [])
      .map((p, i) => ({ p, i }))
      .sort((a, b) => {
        const af = isFixedPlace(a.p)
        const bf = isFixedPlace(b.p)
        if (af !== bf) return af ? -1 : 1
        if (af && bf) return a.i - b.i
        return (prefOf(b.p) - prefOf(a.p)) || (a.i - b.i)
      })
      .map((x) => x.p)
    /** 家/车站只写名字，别的地点后面带权重。 */
    // 地点标签在状态里显示成中文（她读的是中文，别让 explore 这种内部 key 露出来）
    const tagLabel = (key) => {
      const t = TAGS.find((x) => x.key === key)
      return t ? t.label : String(key || '')
    }
    const prefLabel = (p) => {
      const tags = (p.tags || []).length ? `［${p.tags.map(tagLabel).join('/')}］` : ''
      return isFixedPlace(p) ? `${p.name}${tags}` : `${p.name}${tags}(${prefOf(p)})`
    }

    /**
     * QQ 命令 /她的世界 用的状态：只给位置、目的、下次移动时间。
     * 带地点清单的是 statusText()，那是给她调用 real_world_status 时做决策用的，别混在一起。
     */
    function commandStatusText() {
      const now = Date.now()
      const c = cfg()
      const phase = phaseOf(now)
      const here = state.place ? state.place.name : '（还没定）'
      const brief = (v, n = 60) => {
        const t = String(v || '').replace(/\s+/g, ' ').trim()
        return t.length > n ? `${t.slice(0, n)}…` : t
      }
      const lines = [`【她的世界】地图「${activeMap().name}」· 地区「${placeRegion().name}」`]
      if (travelActive()) {
        const step = travelStep()
        const left = Math.max(1, Math.ceil((step.endsAt - now) / 60_000))
        const targetRegion = regionList().find((r) => r.id === state.travel.target.regionId)
        const where = step.kind === 'ride'
          ? `正坐${String(cfg().rideMode || '').trim() || '电车'}去${targetRegion ? targetRegion.name : '目的地'}`
          : `走到${step.toName || '下一段'}`
        lines.push(`现在：${where}（还要约 ${left} 分钟）`)
        lines.push(`目的地：${targetRegion ? `${targetRegion.name} · ` : ''}${state.travel.target.placeName}`)
        if (state.travel.reason) lines.push(`目的：${brief(state.travel.reason)}`)
        return lines.join('\n')
      }
      lines.push(`现在：${here}`)
      if (state.reason) lines.push(`目的：${brief(state.reason)}`)

      // ---- 精力 / 睡眠 / 打工（只给主人看；她自己的 statusText 里没有这些数字）----
      if (cfg().energyEnabled !== false) {
        const en = Math.round(energyNow(now))
        const barLen = 10
        const filled = Math.max(0, Math.min(barLen, Math.round(en / 100 * barLen)))
        const bar = '█'.repeat(filled) + '░'.repeat(barLen - filled)
        const bits = [`${bar} ${en}/100`]
        if (state.sleep) {
          const sl = state.sleep
          const left = Math.max(0, Math.round((Number(sl.until) - now) / 60_000))
          const kindCn = sl.kind === 'nap' ? '午睡' : sl.kind === 'night' ? '夜里' : '累垮了'
          bits.push(`睡着（${kindCn}${left > 0 ? `，还有 ${left} 分钟醒` : '，快醒了'}）`)
          const dreams = (sl.dreamIds || []).length
          if (dreams) bits.push(`做过 ${dreams} 段梦`)
        } else if (state.sleepPending) {
          const wait = Math.max(0, Math.round((Number(state.sleepPending.fireAt) - now) / 60_000))
          bits.push(`准备睡（约 ${wait} 分钟后）`)
        } else if (sleepyNow(now)) {
          bits.push('犯困')
        }
        if (state.working) bits.push(`在「${state.working.place}」打工`)
        lines.push(`精力：${bits.join(' · ')}`)
        if (!placeIsSafe()) lines.push('（这儿没标安全，睡着会出事）')
      }

      if (state.overnight) lines.push('今晚不回家')
      else if (state.lateReturn) lines.push(`今天晚回，最晚 ${fmtHm(lateEndMin())}`)
      if (phase === 'before') lines.push(`还没到外出时段（${c.startTime}–${c.endTime}）`)
      else if (phase === 'closed' || phase === 'lateAsk') {
        const atHome = String((state.place && state.place.name) || '') === '家'
        lines.push(`今天的外出时段已结束（${c.startTime}–${c.endTime}）${atHome ? '' : '，人还在外面'}`)
      } else if (state.nextAskAt > now) {
        lines.push(`这一段安排到 ${clockOf(state.nextAskAt)}（约 ${fmtSpan(state.nextAskAt - now)} 后）`)
      } else {
        lines.push('这一段还没定：想去哪儿就记一下')
      }
      return lines.join('\n')
    }

    function movePrompt() {
      const c = cfg()
      const list = byPref(placeRegion().places || [])
      // 用她最近写过的理由当样例，风格会随着她自己越写越稳
      const recentReasons = (state.styleSamples && state.styleSamples.length
        ? state.styleSamples
        : (state.decisions || []).slice(-3).map((d) => String(d.reason || '').trim()))
        .filter((r) => r && r.length >= 8)
      const styleHint = recentReasons.length
        ? `你之前是这样写的，照这个感觉来：${recentReasons.map((r) => `「${r}」`).join('；')}`
        : ''
      const otherRegions = regionList().filter((r) => r.id !== placeRegion().id).map((r) => r.name)
      const work = list.filter((p) => (p.tags || []).includes('打工'))
      const names = list.map(prefLabel).join('、')
      const workLine = work.length
        ? `可以打工挣钱的地方：${work.map((p) => `${p.name}${(p.tags || []).includes('情色') ? '（偏暧昧/特殊服务）' : ''}`).join('、')}。`
        : ''
      return [
        `【系统提醒，不是主人说的话】现在 ${clockOf(Date.now())}。接下来这一段（${c.intervalHours} 小时，外出时段 ${c.startTime}–${c.endTime} 内）你打算在哪儿、做什么？`,
        `你现在在地区「${placeRegion().name}」，这里的可去地点（括号里是喜好权重，越高越想去；家和车站是固定的，没有权重）：${names}。`,
        ...(regionList().filter((r) => r.id !== placeRegion().id).map((r) => {
          const list = byPref(r.places || []).map(prefLabel).join('、')
          return `别的地区「${r.name}」的可去地点（括号=喜好权重）：${list}`
        })),
        '别的地区也可以去：real_world_move 的 place 直接填那边的地点全名（region 可以不填，会自动走→坐车→走）。',
        ...(workLine ? [workLine] : []),
        ...(work.length
          ? ['这一段要不要去打工，你自己决定：想干就用 real_world_work({ on: true })，'
            + '得人在带「打工」标签的地方；不想干就不用管，或者 real_world_work({ on: false }) 撤掉。'
            + '说清楚干到什么时候、心里怎么想。']
          : []),
        '接下来的两小时在哪儿过，你自己定：想去别处就用 real_world_move 填地点和理由；想继续待着也一样记一下现在的地方。',
        '定下来之后顺口跟主人说一句就行（去哪儿、在做什么），不用长篇；真的没什么想说的时候，一句话也够了。',
        '不用每段都换地方——待在原地也是很正常的一天。',
        ...(exploreAvailable()
          ? ['想看看没去过的地方，也可以用 real_world_explore：在附近转一圈（约 '
            + `${Math.max(5, Math.round(Number(c.exploreMinutes) || 30))} 分钟），`
            + '或者坐车去一个没去过的地区。回来要自己给它起名字、写进地图。']
          : []),
        '挑地方的时候照喜好权重来：权重高的你更愿意去，权重低的除非有别的缘由（约了人、打工、非去不可）就别硬凑。',
        '理由写具体一点：去哪儿、想干什么、路上碰到什么、当时什么感觉，两三句就够。'
          + '说事就行——不用分析自己为什么这么想，也不用猜别人怎么看。',
        ...(styleHint ? [styleHint] : []),
      ].join('\n')
    }

    /** 外出时段结束时的一次性提问：晚归 / 夜不归宿 / 回家，三选一（只列被放开的）。 */
    function endOfDayPrompt() {
      const c = cfg()
      const lines = [`【系统提醒，不是主人说的话】已经到 ${fmtHm(endMin())} 了，外出时段结束，今晚怎么安排你自己决定：`]
      if (c.allowLateReturn) lines.push(`- 想再在外面多待一小时（到 ${fmtHm(lateEndMin())}）→ real_world_plan({ lateReturn: true })`)
      if (c.allowOvernight) lines.push('- 今晚不回家 → real_world_plan({ overnight: true })')
      lines.push('- 现在回家 → real_world_plan({ lateReturn: false, overnight: false })')
      return lines.join('\n')
    }

    /** 晚归那一小时结束后，再问一次今晚回不回家。 */
    const overnightPrompt = () => `【系统提醒，不是主人说的话】晚回的一小时到 ${fmtHm(lateEndMin())} 了。今晚回不回家？想回去就调 real_world_plan 把 overnight 记成 false；今晚想在外面就说 true。`

    // ---------- 每分钟检查 ----------
    api.every(60_000, async () => {
      ensureState()
      const c = cfg()
      if (!c.enabled) return
      const now = Date.now()
      rollDay(now)
      progressTravel(now)
      drainEnergy(now)

      // ---------- 0 层：我们自己的睡眠 ----------
      // 只在这个开关关着（= 用自己的睡眠）时才生效；
      // 打开后 0 层永远为假，交给下面的判据。
      if (useOwnSleep() && state.sleep) {
        if (now >= Number(state.sleep.until || 0)) { wakeUp(now); return }
        // 睡着的时候隔一阵试一次做梦（醒来那一下也会把梦带走）
        if (cfg().dreamEnabled !== false) {
          maybeDream(now).catch((error) => log.debug?.('她的世界：做梦出错：' + (error?.message || error)))
        }
        return
      }

      // ---------- 每晚回访：睡着的时候不跑（她没这一天可回忆） ----------
      if (c.reflectEnabled) {
        const ymdNow = ymdOf(now)
        const at = parseHm(c.reflectTime, 23 * 60 + 30)
        if (state.reflectYmd !== ymdNow && minutesOf(now) >= at) {
          await runReflection().catch((error) => log.warn('她的世界：总结出错：' + (error?.message || error)))
          return
        }
      }

      // ---------- 精力归零：当场睡着（午睡时段 2h，夜里按起床时间，其余 1h） ----------
      if (useOwnSleep() && cfg().energyEnabled !== false && energyNow(now) <= 0) {
        const kind = inNapWindow(now) ? 'nap' : (inNightSleepWindow(now) ? 'night' : 'forced')
        // 累到归零是「就地倒下」，不是自己想睡。
        // 在路上倒下的话交给 collapseInto：先算走到哪儿、附近有没有地方可以躺
        const collapsed = collapseInto(now)
        const whereNow = String(state.place?.name || '这里')
        const whyForced = collapsed
          || (`累过头了，在${whereNow}随意找了个角落睡着了`
            + (placeIsSafe() ? '' : '。虽然这里不安全，但我实在太累了，希望不要出意外'))
        startSleep(kind, now, whyForced)
        return
      }

      // 睡着就不推任何提醒了（上面已经早退，这里是双保险）
      // 注意也要带上开关：开关打开时不读自己的睡眠，这段不能拦。
      if (useOwnSleep() && state.sleep) return

      // ---------- 睡前准备期：到点就睡，没到点就等着（被打断会自己清掉） ----------
      if (!useOwnSleep() && state.sleepPending) {
        // 切到「用别的睡眠模块」了：这个准备期不再归我们管
        state.sleepPending = null
        save()
      }
      if (useOwnSleep() && state.sleepPending) {
        if (now >= Number(state.sleepPending.fireAt || 0)) {
          const why = String(state.sleepPending.why || '')
          state.sleepPending = null
          const kind = inNapWindow(now) ? 'nap' : (inNightSleepWindow(now) ? 'night' : 'forced')
          startSleep(kind, now, why || '困了，该睡了')
          return
        }
        return        // 准备中：什么都不做，等这一段过完
      }

      // ---------- 犯困 + 条件满足 → 先进准备期（5~10 分钟），不是立刻睡 ----------
      // 开关打开（用别的睡眠模块）时，这套自带入睡逻辑整个不生效
      if (useOwnSleep() && cfg().sleepEnabled !== false) {
        const lastTalk = Number(state.lastPrivateAt) || 0
        const silentMin = lastTalk > 0 ? (now - lastTalk) / 60_000 : Infinity
        const nap = inNapWindow(now)
        // 犯困从 sleepyFromTime 起；真的睡下去要等夜间窗口（默认 00:00–08:00）
        const night = inAutoSleepWindow(now)
        const needNap = Math.max(1, Number(cfg().napSilenceMinutes) || 30)
        const needNight = Math.max(1, Number(cfg().nightSilenceMinutes) || 10)
        const tired = energyNow(now) < (Number(cfg().energySleepyBelow) || 20)
        if (nap && (tired || night) && silentMin >= needNap) {
          enterSleepPending('困得不行，趴一会儿', now)
          return
        }
        // 夜里：窗口期内都可以睡——被叫醒了、睡回去了都行，到点自然封盘
        if (night && silentMin >= needNight) {
          enterSleepPending('困了，该睡了', now)
          return
        }
      }

      // ---------- 精力太低、又不在安全地点：催她找地方睡 ----------
      if (useOwnSleep() && cfg().enabled && cfg().energyEnabled !== false
        && energyNow(now) < (Number(cfg().energyUrgentBelow) || 10)
        && !placeIsSafe()) {
        const lastNag = Number(state.energyNagAt) || 0
        if (now - lastNag >= 30 * 60_000) {
          state.energyNagAt = now
          save()
          const owner = api.config().ownerName || '主人'
          await pushPrompt(
            `【系统提醒，不是${owner}说的话】你困得快撑不住了。现在待的「${state.place?.name || '这里'}」`
            + '没标着「安全」——在这种地方睡着，有小概率会出点事（东西丢了、被人翻包之类）。\n'
            + '要挪到安全的地方（比如家）睡，就用 real_world_move；懒得动、就想在这儿睡，也可以。'
            + '自己挑。',
          ).catch(() => {})
          return
        }
      }

      const phase = phaseOf(now)

      // 主人邀请的标记：人不在那个地点了 / 回家了 / 他连续 withOwnerMinutes 没说话 → 解除
      if (state.withOwner) {
        const wo = state.withOwner
        const placeNow2 = String(state.place?.name || '')
        const stillThere = placeNow2 === String(wo.place || '')
        const silentMin = Math.max(1, Number(cfg().withOwnerMinutes) || 10)
        const lastHeard = Math.max(Number(wo.at) || 0, Number(state.lastOwnerAt) || 0)
        const silent = lastHeard > 0 && now - lastHeard >= silentMin * 60_000
        // 在路上：先不判——一起回家的路上不该说"那我先走了"，等落定再判
        if (travelActive()) {
          // 什么都不做，等 progressTravel 落定后的下一次 tick
        } else if (placeNow2 === '家') {
          // 到家 = 这一天一起出门的终点：静默结束同行，不再补道别（回家本身会说一句）
          state.withOwner = null
          state.ownerLeftNow = false
          save()
          log.info('她的世界：到家了，自动结束「和主人一起」')
        } else if (!stillThere || silent) {
          const leftBecauseSilent = stillThere && silent
          const why = leftBecauseSilent
            ? `他连着 ${silentMin} 分钟没说话，大概是要忙去了、先走一步`
            : '是你先离开了那个地方'
          state.withOwner = null
          if (leftBecauseSilent) state.ownerLeftNow = true
          // 道别先记下来：马上要强制回家的话，就合并进回家那一条；否则这里立刻发
          state.separate = { at: now, place: String(wo.place || ''), why, bySilent: leftBecauseSilent }
          save()
          log.info(`她的世界：解除「和主人一起」（${why}）`)
        }
      }

      // ---------- 回声判定：这条提醒她到底有没有"真的说出来" ----------
      // 只认 activity: out —— 位置变了不算醒（睡觉时她照样能调工具挪位置）。
      //   有回声        → 醒着，尊重她刚才做的一切
      //   推送失败/超时 → 睡着：把梦里做的全部撤回，再记一条真实的"睡着"
      if (state.awaitReply) {
        const ar = state.awaitReply
        const waitMin = Math.max(1, Number(cfg().silentFillMinutes) || 5)
        const heardAt = Number(state.lastBotOutAt) || 0
        const heard = heardAt >= (Number(ar.at) || 0)
        const overdue = (now - (Number(ar.at) || 0)) >= waitMin * 60_000
        const noPush = ar.pushed === false

        // 「有动作」只算她真的做过的事：更新日程、开始走路。
        // 「待回家」「待写的新地点」都是脚本挂的标记，不是她的动作，不能当证据。
        const moved = (state.decisions || []).length > (Number(ar.decisionsBefore) || 0)
          || Boolean(state.travel && !ar.travelBefore)

        // 两套判据，由「用不用我们自己的睡眠」这个开关决定：
        //
        //   用自己的睡眠（默认）：完全按模块内的 state.sleep 来定，**不靠回话反推**
        //                        ——她没回一句话不代表她睡着了，可能只是不想说
        //   用别的睡眠模块：     网关连着 → 只认"回话"
        //                        网关断开 → 只认"调工具"
        let alive
        if (useOwnSleep()) {
          alive = true                 // 永远当醒着：睡没睡由 state.sleep 说了算
        } else {
          const gatewayUp = gatewayOk()
          alive = gatewayUp ? heard : moved
        }
        if (alive) {
          // 醒着：她说话了，或者她真的把行程改了
          state.awaitReply = null
          // 随机事件的记忆改成"说出去了才算发生过"：这时候才落库
          if (ar.kind === 'event' && ar.eventMem?.text) {
            try {
              const mem = memoryOf()
              if (mem?.add) {
                await mem.add({
                  text: ar.eventMem.text,
                  importance: 0.4,
                  tags: Array.isArray(ar.eventMem.tags) ? ar.eventMem.tags : ['她的世界', '随机事件'],
                  source: 'event',
                })
              }
            } catch (error) {
              log.debug?.('她的世界：随机事件写记忆失败：' + (error?.message || error))
            }
          }
          // 「该回家了」这条：说了话但人还在原地、也没改行程 → 兜底强制移动（走正常耗时）
          if (ar.kind === 'home' && !moved) {
            const placeNow = String((state.place && state.place.name) || '')
            const stillThere = placeNow !== '家' && !state.pendingHome && !travelActive()
            if (stillThere) {
              const r = moveTo('家', '主人没允许夜不归宿，必须赶紧回家', now, { byOwner: true, noInvite: true })
              state.homeAsked = false
              if (r.ok) log.info(`她说了要回却没动，兜底强制回家：${r.message}`)
              else log.warn?.(`兜底强制回家没走成：${r.message}`)
            }
          }
          save()
        } else if (overdue) {
          // 既没说话、也没把日程改掉 → 当作睡着（回滚这段时间"梦里"做的事）
          state.awaitReply = null
          await applySleepVerdict(ar, now, ar.pushed === false, waitMin)
        }
      }

      // 分开就道别（除非马上要走「强制回家」那条，那种合并成一条）
      if (state.separate && !travelActive()) {
        const placeNow = String((state.place && state.place.name) || '')
        const graceMin = state.lateReturn ? 0 : 15
        const forceMin = (state.lateReturn ? lateEndMin() : endMin()) + graceMin
        const willForceHome = placeNow && placeNow !== '家'
          && !state.overnight
          && minutesOf(now) >= forceMin
        if (!willForceHome) {
          const owner = api.config().ownerName || '主人'
          const why = state.separate.why || '你们分开了'
          const bySilent = state.separate.bySilent === true
          state.separate = null
          save()
          if (cfg().farewellByModel === true) {
            await pushPrompt(
              `【系统提醒，不是${owner}说的话】你和${owner}分开了（${why}）。`
              + '跟他道个别——一句就够，像分开那一下会说的话；不用解释也不用总结，不想说就只回 [沉默]。',
            )
          } else {
            await sendFixed(bySilent ? FAREWELL.outSilent : FAREWELL.outLeave)
          }
          return
        }
      }

      // 聊天保护：主人刚说过话就先不催（默认 10 分钟）
      const protectMs = Math.max(1, Number(c.chatProtectMinutes) || 10) * 60_000
      const chatting = state.lastOwnerAt > 0 && now - state.lastOwnerAt < protectMs

      // ---------- 到点强制回家 ----------      // ---------- 到点强制回家 ----------
      // 结束时间一到（选了晚归就是晚归结束那一刻），人还在外面就往家走——不是「催」，是真的移动。
      // 没选晚归时给 15 分钟宽限（够她回一句「再待会儿」并真的选晚归），过了就走。
      {
        const placeNow = String((state.place && state.place.name) || '')
        const graceMin = state.lateReturn ? 0 : 15
        const forceMin = (state.lateReturn ? lateEndMin() : endMin()) + graceMin
        const shouldForce = placeNow && placeNow !== '家'
          && !travelActive()
          && !state.overnight
          && !state.withOwner
          && !state.pendingHome          // 已经挂着「待回家」，别再每 10 分钟催一次
          && minutesOf(now) >= forceMin
        // ① 第一次到点：先问「今晚怎么安排」（晚归 / 不回家 / 回家），不是直接赶人
        if (shouldForce && !state.endAsked && (c.allowLateReturn || c.allowOvernight)) {
          if (chatting) return
          state.endAsked = true
          state.endAskedAt = now
          save()
          log.info('她的世界：到点先问今晚安排（晚归 / 回家）')
          await promptAndWait(endOfDayPrompt(), 'plan')
          return
        }
        // ② 问过了、给她的 5 分钟还没到：别急着赶
        if (shouldForce && state.endAskedAt && now - (Number(state.endAskedAt) || 0) < (Math.max(1, Number(c.silentFillMinutes) || 5) * 60_000)) {
          return
        }
        // ③ 选了晚归、晚归时段也走完，又开着夜不归宿：这时候再问一次回不回家
        if (shouldForce && state.lateReturn && c.allowOvernight && !state.overnightAsked) {
          if (chatting) return
          state.overnightAsked = true
          state.overnightDecided = true
          save()
          await promptAndWait(overnightPrompt(), 'plan')
          return
        }

        if (shouldForce) {
          const owner = api.config().ownerName || '主人'
          const limitText = fmtHm(state.lateReturn ? lateEndMin() : endMin())
          const sep = state.separate
          if (sep) state.separate = null
          // 不直接把她挪回去：先提醒，等她真的动。她要是没动静（多半在睡），5 分钟后挂「待回家」。
          // 只提醒一次：5 分钟判定之后要么挂「待回家」、要么兜底移动，不需要再来一遍
          if (state.homeAsked) return
          state.homeAsked = true
          state.homeAskedAt = now
          save()
          log.info(`她的世界：到点该回家了（${limitText}），先提醒她${sep ? '（合并道别）' : ''}`)
          // 注入拦截模式下必须用模型版：那条路才会去"注入"，才探得到睡眠模块拦没拦
          if (!sep && cfg().farewellByModel !== true && cfg().sleepByPromptBlock !== true) {
            // 没有道别要合并、又是固定文案模式：一句提醒就够，不用占模型
            const fixedText = state.lateReturn
              ? `晚归的一小时也到点（${limitText}）了，我得回家了。`
              : (c.allowOvernight
                ? '我没说不回家，那就该回去了。'
                : `${owner}没允许你夜不归宿，时间到了，我现在必须马上回家。`)
            await sendFixed(fixedText)
            state.awaitReply = { ...probeSnapshot('home'), pushed: true }
            save()
          } else {
            await promptAndWait(
              `【系统提醒，不是${owner}说的话】${owner}没有允许你今晚夜不归宿。` 
              + `${owner}规定的回家时间已经到了（${limitText}），你现在必须要赶紧回家了，不能继续待在外面。\n`
              + (sep ? `你和${owner}也分开了（${sep.why}）：这一条里先说一句道别，再说你马上回家。\n` : '')
              + `立刻用 real_world_move 填「家」往回走，理由写你为什么回去；路上跟他说一句大概多久到。\n`
              + `这一条不是商量——除非${owner}当场改口，否则你现在就得动身。不想多解释就只回 [沉默]，但地方必须改。`,
              'home',
            )
          }
          return
        }
      }

      if (phase === 'window' || phase === 'late') {
        // 随机事件：跟换地方提醒互不影响，先摇一次（在路上的时候不摇）
        if (!travelActive()) await tryEvent(now).catch((error) => log.debug('她的世界：事件触发出错：' + (error?.message || error)))
        if (travelActive()) return                        // 正在路上，不用再催换地方
        if (!c.allowSelfOuting) return                    // 关了「允许她自己出门」：不催她定行程
        if (!state.place && !state.nextAskAt) { state.nextAskAt = now; save() }
        // 正在聊就别打断；但如果已经拖过半小时还没定，提醒一次（否则整晚都不动）
        const overdue = now >= (Number(state.nextAskAt) || 0) + 30 * 60_000
        if (chatting && !overdue) return
        if (now >= (state.nextAskAt || 0)) {
          // 到点就提醒（固定 100%）；节奏只由「移动间隔」决定
          state.lastAskAt = now
          state.nextAskAt = now + intervalMs()
          state.awaitingMove = true
          state.awaitingSince = now
          state.naggedAt = 0
          save()
          await promptAndWait(movePrompt(), 'move')
        }
        // 不重复提醒：5 分钟没回声时已经按"睡着"处理（回滚 + 在原地点记一条），
        // 下一个周期（移动间隔）到点再说。
        return
      }
      // 时段结束那一刻：晚归 / 夜不归宿 一起给（只问一次）
      if (phase === 'lateAsk') {
        const offer = c.allowLateReturn || c.allowOvernight
        if (!state.endAsked && offer && !chatting) {
          state.endAsked = true
          save()
          await pushPrompt(endOfDayPrompt())
        }
        return
      }

      // 时段彻底结束：只要人还在外面，就该问一次「今晚回不回家」，然后持续催回家
      if (phase === 'closed') {
        if (travelActive()) return                      // 还在路上，等落定再问
        const atHome = String((state.place && state.place.name) || '') === '家'
        if (atHome) return
        if (state.overnight) return                    // 已经说了今晚不回去
        // 主人邀请中：他还在说话、人也在他邀的那个地点 → 不催回家
        if (state.withOwner) { save(); return }
        // 刚因为主人 10 分钟没说话而分开：这一次立刻提醒回家（不等 30 分钟节奏）
        if (state.ownerLeftNow) {
          state.ownerLeftNow = false
          state.homeNaggedAt = now
          save()
          await pushPrompt(cfg().allowOvernight
            ? overnightPrompt()
            : `【系统提醒，不是主人说的话】已经到 ${fmtHm(lateEndMin())} 了，你还在外面。回家的话用 real_world_move 填「家」，理由写你为什么回去。`)
          return
        }

      }
    })

    /**
     * 睡着时拦下「模块拉起的轮次」：直接返回 null，模型根本不启动。
     * 这样她睡觉期间不会有别的模块往她脑子里塞东西，也不会在对话存档里留下"睡梦中的思考"。
     *
     * 只拦系统注入（【系统提醒 / 系统任务 / 后台任务】开头，且不是主人直接说话的那一轮）；
     * 主人自己发的消息照常放行——不然她睡着了就永远叫不醒。
     *
     * 注意：这条只对 pushToSession 生效。走 api.think / runSystemTurn 的后台任务
     * （比如私人日记）不经过这个 hook，拦不到，得模块自己判断。
     */
    const isInjectedTurn = (content, info) => {
      if (String(info?.queryText || '').trim()) return false
      const first = Array.isArray(content) ? content.find((c) => c && c.type === 'text') : null
      const text = String(first?.text || '').trim()
      return /^【\s*(系统提醒|系统任务|后台任务)/.test(text)
    }

    api.on('prompt', (content, info) => {
      try {
        ensureState()
        if (!cfg().enabled) return content
        const chat = info?.chat
        if (!chat || chat.kind === 'system') return content
        if (!useOwnSleep()) return content          // 开关打开 = 不读自己的睡眠
        if (!state.sleep) return content
        if (!isInjectedTurn(content, info)) return content
        log.info(`她的世界：睡眠中拦下注入轮次（${chat.chatId || chat.kind}）`)
        return null
      } catch (error) {
        return content
      }
    })

    // 她真的发了消息（或被出站拦截前发生过一次外发尝试）→ 记时间，用来判断提醒有没有被回应
    api.on('activity', (a) => {
      try {
        if (a?.kind !== 'out') return false
        const owner = String(api.config()?.ownerQQ || '')
        if (!owner || String(a.chatId || '') !== `private:${owner}`) return false
        ensureState()
        state.lastBotOutAt = Date.now()
        state.lastPrivateAt = Date.now()
        // 这里只记时间，不在这里清 awaitReply：判定要按 kind 分别处理
        // （回家只认位置；随机事件要靠"有回声"决定写不写记忆），统一交给 tick 的判定块。
        if (state.homeAsked && String((state.place && state.place.name) || '') === '家') state.homeAsked = false
        save()
      } catch (error) { /* 记不上不影响主流程 */ }
      return false
    })

    // 主人一说话就记时间：她在聊天时不要催她换地方
    api.on('message', (msg) => {
      try {
        ensureState()
        if (!cfg().enabled) return false
        rollDay(Date.now())
        if (msg?.kind !== 'private') return false

        // ---- 睡前准备期：私聊要么是「催她睡」（继续准备），要么是「把她叫住」（打断） ----
        if (useOwnSleep() && !state.sleep && sleepyNow()) {
          const say = looksLikeGoodnight(msg?.text || msg?.rawMessage || msg?.content || '')
          if (say && cfg().prepOnGoodnight !== false) {
            // 结束语 → 进（或重置）准备期。日程里就是她自己困了，不写"别人让我睡"
            enterSleepPending('困了，该睡了', Date.now())
          } else if (state.sleepPending) {
            // 别的私聊 → 打断，重新满足条件才会再来
            state.sleepPending = null
            save()
            log.info('她的世界：睡前准备被打断（有私聊）')
          }
        }

        // 睡着时被私聊吵：前 N 条不理，之后每条叠加概率把它叫醒
        if (useOwnSleep() && state.sleep && cfg().wakeByChatEnabled !== false) {
          const n = (Number(state.sleepChatCount) || 0) + 1
          state.sleepChatCount = n
          const after = Math.max(0, Number(cfg().wakeByChatAfter) || 0)
          const step = Math.max(1, Number(cfg().wakeByChatChance) || 25)
          const nth = n - after
          if (nth > 0) {
            const chance = Math.min(100, nth * step)
            if (Math.random() * 100 < chance) {
              wakeUp(Date.now())
              log.info(`她的世界：睡着时被私聊吵醒（第 ${n} 条，命中 ${chance}%）`)
            }
          }
          save()
        }

        if (!api.isOwner(msg.userId)) return false
        state.lastOwnerAt = Date.now()
        state.lastPrivateAt = Date.now()
        save()
      } catch (error) { /* 记不上不影响主流程 */ }
      return false
    })

    // 规则：位置挂着「待回家」时就该先回家（睡过头的情况）
    api.rule(() => {
      try {
        ensureState()
        if (!cfg().enabled) return ''
        if (String((state.place && state.place.name) || '') !== '待回家') return ''
        return '你现在标着「待回家」：你睡过头了，错过了主人规定的回家时间。这一轮先用 real_world_move 填「家」赶紧回去；如果主人问起，就照实说你睡过头了，该道歉就道歉。'
      } catch (error) { return '' }
    })

    // 规则：允许在聊天里因为主人一句话就实时挪位置
    api.rule(() => {
      if (!cfg().enabled) return ''
      return [
        '你有一个真实的活动范围（她的世界）。想换地方随时可以换——',
        '想吃东西、想吹风、待不下去、临时想去某个地方看看，直接用 real_world_move 改位置，理由写你自己的真实想法。',
        '日子是你自己排的：先想好接下来这一段在哪儿、做什么，再用 real_world_move 记下来；想改就改，别拖。',
        '主人叫你回家、让你出门、约你去哪儿时，同样立刻改位置。',
      ]
    })

    // ---------- 每晚总结：把今天的经历写回地图 ----------
    /** 从模型返回里抠出 [{name, info}]，容忍代码块和前后废话。 */
    function parseReflection(text) {
      const raw = String(text || '')
      const start = raw.indexOf('[')
      const end = raw.lastIndexOf(']')
      if (start < 0 || end <= start) return []
      try {
        const arr = JSON.parse(raw.slice(start, end + 1))
        if (!Array.isArray(arr)) return []
        return arr
          .map((x) => {
            const prefRaw = Number(x?.pref)
            return {
              // 模型有时会把行首的「[地区名]」一起抄进 name，这里剥掉
              name: String(x?.name || '').trim().replace(/^\[[^\]]*\]\s*/, ''),
              info: String(x?.info || '').trim(),
              ...(Number.isFinite(prefRaw) ? { pref: Math.max(0, Math.min(200, Math.round(prefRaw))) } : {}),
            }
          })
          .filter((x) => x.name && x.info)
      } catch (error) {
        return []
      }
    }

    async function runReflection(manual = false) {
      const c = cfg()
      if (!c.enabled) return { ok: false, message: '模块关着' }
      const today = ymdOf(Date.now())
      // 「待回家」是状态标记，不是地图上的地点：今日行程里留着，但不参与回访，
      // 免得模型给它编一段描述、白白占 token
      // 「待回家」「探索」都不是地图上的地点：前者是状态标记，后者是一次行动——
      // 留着会让模型给它们编一段地点描述。探索的成果单独当一行说给她听。
      const todayAll = (state.decisions || []).filter((d) => ymdOf(d.at) === today)
      const found = todayAll
        .filter((d) => d.name === '探索' && /发现了新/.test(String(d.reason || '')))
        .map((d) => String(d.reason || '').replace(/^发现了?/, ''))
      // 「睡觉 / 醒了」是旧存档里的写法（现在改成用地名了），一并挡掉
      const visited = todayAll.filter((d) => d.name !== '待回家' && d.name !== '探索'
        && d.name !== '睡觉' && d.name !== '醒了')
      if (!visited.length && !found.length) return { ok: false, message: '今天还没去过哪儿，没得总结' }

      // 同一地点只留最后一次
      const byName = new Map()
      for (const d of visited) byName.set(d.name, d)
      const list = placeList()
      const lines = []
      for (const [name, d] of byName) {
        const p = list.find((x) => x.name === name)
        const prefLine = p && isFixedPlace(p) ? '固定地点，不参与喜好权重' : `现在的喜好权重：${prefOf(p)}`
        lines.push(`- ${d.region ? `[${d.region}] ` : ''}${name}｜现在的地点描述：${p?.info || '（无）'}｜今天来这里的理由：${d.reason || '（没写）'}｜${clockOf(d.at)} 到的｜${prefLine}`)
      }

      const prompt = [
        '【系统任务，不是主人说的话】现在做今天的地点回访总结。下面是今天你去过的地方、当时的理由，以及地图里这些地方现在的描述。',
        '（时间只当大概的先后顺序看，不用写成精确到分钟的流水账。）',
        ...lines,
        ...(found.length ? [`（另外：今天她自己出去转的时候发现了${found.join('、')}——这些是她自己起的名，不算在下面要写描述的地点里。）`] : []),
        '',
        '请根据今天的实际经历，给每个地点重写一句“这个地方对你而言现在是什么样”的描述（40~70 字，第一人称视角的客观描写也行，写气氛、细节、你在这儿发生了什么感受），可以修正原来不准的地方，也可以补上今天新发现的东西。',
        '同时给每个地点一个新的「喜好权重」：范围 0~200，满分 200 是“再好也要去”。参照今天在那儿发生了什么——被哄着、舒服、有快感、被夸，就往上加（单次最多 +20）；无聊、难受、羞耻过头、被冷落，就往下减（单次最多 -20）；没什么特别的就保持现在这个数。',
        '注意：家、车站这种固定地点没有喜好权重（那不是出门玩的选择），不要给它们写 pref，只更新描述。',
        '每个地点都必须带 pref 字段（整数）——哪怕今天没什么变化，也要把它现在的数写回来，别省略。',
        '描述也请真的按今天的情况重写一遍，不要原样抄回上一条。',
        '只输出 JSON 数组，不要别的话，格式：[{"name":"地点名","info":"新描述","pref":105}]。',
        'name 只写地点名本身（例如「街角咖啡馆」「旧书店」；需要时带地区名也行），不要带 [地区] 前缀，也不要加别的说明。',
      ].join('\n')

      let reply = ''
      try {
        reply = await api.think(prompt, { title: 'real-world 地点回访', timeoutMs: 120_000 })
      } catch (error) {
        log.warn('她的世界：总结没跑成功：' + (error?.message || error))
        return { ok: false, message: '模型调用失败：' + (error?.message || error) }
      }

      log.info('她的世界：总结模型返回（前 240 字）：' + String(reply || '').replace(/\s+/g, ' ').slice(0, 240))
      const items = parseReflection(reply)
      if (!items.length) {
        state.reflectYmd = today
        state.reflectNote = '模型没给出可解析的 JSON，今天跳过'
        save()
        return { ok: false, message: '模型没给出可解析的结果，先跳过今天' }
      }

      const changed = []
      for (const it of items) {
        const d = byName.get(it.name)
        const region = (d && d.region ? findRegion(d.region) : null) || activeRegion()
        const target = (region.places || []).find((p) => p.name === it.name)
        if (!target) continue
        const info = it.info.slice(0, 120)
        const fixed = isFixedPlace(target)
        const before = prefOf(target)
        // 模型没给 pref 时别就这么算了：今天去过这里本身就是一点好感，
        // 理由里带着舒服/被宠的再加一点，带着难受/讨厌的往下扣。
        const fallbackPref = () => {
          const reason = String(d?.reason || '')
          let delta = 2
          if (/(舒服|开心|喜欢|好棒|被夸|温柔|宠|暖|满足|兴奋|上瘾|放松)/.test(reason)) delta += 4
          if (/(难受|讨厌|恶心|羞耻|害怕|冷|痛|烦|无聊|不想|后悔)/.test(reason)) delta -= 6
          return Math.max(0, Math.min(200, before + delta))
        }
        const after = fixed ? before : (Number.isFinite(it.pref) ? it.pref : fallbackPref())
        if (!fixed && !Number.isFinite(it.pref)) log.info(`她的世界：${target.name} 模型没给喜好权重，按今天的情况算成 ${after}`)
        const prefChanged = !fixed && after !== before
        if (prefChanged) target.pref = after
        const infoChanged = info && info !== target.info
        if (!infoChanged && !prefChanged) continue
        if (infoChanged) {
          if (!target.infoBase) target.infoBase = target.info
          target.info = info
        }
        target.updatedAt = Date.now()
        changed.push(prefChanged ? `${target.name}（喜好 ${before}→${after}）` : `${target.name}（描述更新）`)
      }
      state.reflectYmd = today
      state.reflectNote = changed.length ? `更新了 ${changed.length} 个地点：${changed.join('、')}` : '模型给的内容和现在一样，没改动'
      save()
      log.info(`她的世界：${state.reflectNote}`)
      return {
        ok: true,
        message: changed.length ? `总结完了，地图里更新了：${changed.join('、')}` : '总结完了，但没有需要改的地方',
      }
    }

    // ---------- 每轮注入 ----------
    api.context(({ chat } = {}) => {
      ensureState()
      state.lastTurnAt = Date.now()
      progressTravel(Date.now())
      const c = cfg()
      if (!c.enabled) return ''
      rollDay(Date.now())
      if (chat?.kind !== 'private') return ''
      if (!state.place) return ''
      const mapName = activeMap().name
      const regionName = placeRegion().name
      if (travelActive()) {
        const hint = travelHintText()
        const raw = state.travel || {}
        const target = raw.target || {}
        const origin = raw.origin || {}
        const targetRegion = regionList().find((r) => r.id === target.regionId)
        const originRegion = regionList().find((r) => r.id === origin.regionId)
        const stepNow = travelStep()
        const regionLabel = stepNow && stepNow.kind === 'ride'
          ? '途中'
          : ((stepNow && (regionList().find((r) => r.id === stepNow.regionId) || {}).name) || (originRegion && originRegion.name) || placeRegion().name)
        const where = `【你现在在哪】${activeMap().name} · ${regionLabel} · ${state.place.name}——${state.place.info}。`
        const extra = `（出发地：${origin.name || '—'}${originRegion ? ` · ${originRegion.name}` : ''}；目的地：${targetRegion ? `${targetRegion.name} · ` : ''}${target.placeName}${raw.reason ? `；去那里的理由：${raw.reason}` : ''}）`
        return `${where}\n${hint}${extra}`
      }
      const parts = [`【你现在在哪】${mapName} · ${regionName} · ${state.place.name}——${state.place.info}。`]
      // 主人刚邀你出来：这一段对话里你们是在一起的
      if (state.withOwner && String(state.withOwner.place) === String(state.place.name)) {
        parts.push(`（${api.config().ownerName || '主人'}刚邀你一起出来，现在你们就一起在「${state.place.name}」，说话像就站在他旁边那样。）`)
      }
      if (state.reason) parts.push(`（来这里的理由：${state.reason}；${clockOf(state.since)} 到的。）`)
      else parts.push(`（${clockOf(state.since)} 到的。）`)
      // 探索完了：提醒她起名字、写进地图、跟主人说说
      const expNote = exploreNotice()
      if (expNote) parts.push(expNote)

      // 网关状态只在这一处看：不订阅事件、也不额外轮询，
      // 「断了多久」就用"第一次发现断"到"通了之后第一次开口"这一段的距离。
      if (!gatewayOk()) {
        if (!state.netDownFrom) {
          state.netDownFrom = Date.now()
          save()
          log.info('她的世界：发现网关断开，开始记断网起点')
        }
        parts.push('（你现在手机没信号，发出去的话到不了主人那里。日子照常过——想去哪儿就去哪儿，'
          + '不用管汇报、也不用解释；等有信号了再自然地说就行。）')
      } else if (state.netDownFrom) {
        // 通了，而且之前记着断网起点 → 这就是"恢复后的第一次开口"
        const from = Number(state.netDownFrom) || 0
        const to = Date.now()
        state.netDownFrom = 0
        if (from && to - from >= 5 * 60_000) {
          const span = rangeText(from, to) || `${Math.round((to - from) / 60_000)} 分钟`
          // 只说她这段时间没信号。不要提"发出去的话没送到"：
          // 那段时间她说的话本来就不落档，她也不知道自己"说过"，编出来反而是假记忆。
          parts.push(`（提醒：你手机从 ${span} 一直没信号，现在刚连上。）`)
          log.info(`她的世界：网关恢复（断了约 ${Math.round((to - from) / 60_000)} 分钟），已告诉她`)
        }
        save()
      }
      const cur = placeList().find((p) => p.name === state.place.name)
      const tags = cur?.tags || []
      const tagBits = []
      if (tags.includes('打工')) tagBits.push('可以打工挣钱')
      if (tags.includes('情色')) tagBits.push('可以暧昧、有特殊服务的地方')
      if (tagBits.length) parts.push(`（这里${tagBits.join('，也是')}。）`)
      // 她自己去过的地方：给她一点"这是我发现的"的感觉，聊天里才可能自然提起
      if (tags.includes('explore')) parts.push('（这地方是你之前闲逛时发现的新地方。）')
      if (state.overnight) parts.push('（今晚不回家。）')
      else if (state.lateReturn) parts.push(`（今天选了晚回，最晚 ${fmtHm(lateEndMin())}。）`)

      // 刚睡醒：醒来后一段时间里脑子还不清楚
      const wakingMin = Math.max(0, Number(cfg().wakingMinutes) || 0)
      if (wakingMin > 0 && state.wokeAt) {
        const gap = Date.now() - Number(state.wokeAt)
        if (gap >= 0 && gap < wakingMin * 60_000) {
          const slept = String(state.decisions?.slice().reverse().find((d) => d.name === '醒了')?.reason || '')
          parts.push('（你刚睡醒，还没完全清醒：眼睛发涩、嗓子干，脑子转得比平时慢半拍。'
            + (slept ? `（刚才那觉：${slept}）` : '')
            + '说话可以含糊一点、反应慢一点，不用装作精神很好；'
            + '要是被问起睡着时的事，真不记得就说记不清。）')
        }
      }

      // 终点站：不是她认识的地方，一直在催她回去
      if (atTerminal()) {
        parts.push('（你在「终点站」——这是你睡着后被车拉到的换乘终点，不是熟悉的地方。'
          + '这儿没得逛，赶紧坐车回你熟悉的地区：用 real_world_move 填那个地区的地点，'
          + '从终点站发车班次少，路上会比平时久。）')
      }

      // ---- 精力 / 犯困 / 睡觉 ----
      if (c.energyEnabled !== false) {
        const en = Math.round(energyNow())
        if (state.sleep) {
          const sl = state.sleep
          const left = Math.max(0, Math.round((Number(sl.until) - Date.now()) / 60_000))
          parts.push(`（你正在「${sl.place || state.place.name}」睡着`
            + `${sl.kind === 'nap' ? '（午睡）' : sl.kind === 'night' ? '' : '（累垮了）'}`
            + `${left > 0 ? `，大概还有 ${left} 分钟醒` : '，差不多该醒了'}。`
            + '睡着的时候不该回消息——除非主人叫你、或者有急事，那才迷迷糊糊醒一下。）')
        } else {
          const sleepy = sleepyNow()
          const lines = [`精力 ${en}/100`]
          if (state.working) lines.push(`在「${state.working.place}」打工（掉得快）`)
          if (sleepy) lines.push('现在很困')
          parts.push(`（${lines.join('，')}。`
            + (sleepy
              ? '困的时候就照实表现出来：反应慢、想找地方歇，别硬撑成精神很好。'
              : en < 40 ? '有点累了，能感觉到。' : '')
            + '）')
          if (en < (Number(c.energyUrgentBelow) || 10) && !placeIsSafe()) {
            parts.push('（你困到快睁不开眼了，可这地方不安全——在这儿睡会出事。找个安全的地方（比如家）去睡。）')
          }
        }
      }

      // ---- 睡醒后那一次：不安全地方睡着碰上的事，只说一次 ----
      if (state.sleepAway && state.sleepAway.text) {
        const away = state.sleepAway
        // 带上时间锚：不然隔了几小时再开口，她会把这事当成"刚刚"发生的
        const at = Number(away.at) || 0
        const nowMs = Date.now()
        let when = ''
        if (at > 0) {
          const gap = nowMs - at
          const span = fmtSpan(gap)
          when = gap >= 10 * 60_000
            ? `——这是 ${clockOf(at)} 那会儿醒来的事，离现在已经 ${span}。`
            : '——就是刚才醒来的时候。'
        }
        // 东西丢了这种事她可以选择憋着，但得让她意识到「这事还没说出去」
        const urge = away.source === 'danger'
          ? '——这事还没跟他说过。想说的话就顺口提一句（丢东西了 / 有点倒霉），'
            + '不想说就那么放着，反正他也不会知道。'
          : ''
        parts.push(`（${away.text}${when}${urge}）`)
        state.sleepAway = null
        save()
      }
      return parts.join('')
    })

    // ---------- 工具 ----------
    api.tool(() => {
      ensureState()
      if (!cfg().enabled) return []
      return [
        api.defineTool({
          name: 'real_world_move',
          description: '移动自己的位置：填地点和理由。别的地区的地点也可以直接填（会自动走→坐车→走，不用先切地区）。外出时段里想换个地方就用它，不用等提醒。',
          properties: {
            region: { type: 'string', description: '可选：地区名（不填也能去，会按地点名自动认地区）' },
            place: { type: 'string', description: '地点名，写全名最稳（例如「街角咖啡馆」「旧书店」，带地区名也行）；只写关键词也行，认得出来就自动跳到那个地区' },
            reason: { type: 'string', description: '为什么来这里 / 为什么继续待在这：1~3 句第一人称，写出动机和心里的权衡，别只写标签' },
          },
          required: ['place'],
          execute: async ({ region, place, reason } = {}) => {
            rollDay(Date.now())
            // 她自己想换地方：受外出时段约束（和「到点提醒」是同一套时间表）。
            // 例外：回家随时可以；主人邀请着（withOwner）也算有主人在场，不受时段管。
            const phase = phaseOf()
            const inOuting = phase === 'window' || phase === 'late'
            const wantsHome = String(place || '').trim() === '家'
            const invited = Boolean(state.withOwner)
            if (!inOuting && !wantsHome && !invited) {
              return {
                ok: false,
                message: phase === 'before'
                  ? `还没到外出时段（${cfg().startTime} 起），现在只能待在家或去楼下这种；想出去等时段开始。`
                  : `已经过了外出时段（${cfg().endTime} 结束），这会儿不自己往外跑了；要出去得主人邀请你。`,
              }
            }
            const r = moveTo(place, reason, Date.now(), { region })   // 她自己主动走的：不算主人邀请
            if (r.ok) {
              if (state.pendingHome && String(place || '').trim() === '家') {
                // 只收尾标记：回去的理由用她自己申报的那句，脚本不再改写
                state.pendingHome = false
                state.pendingHomeFrom = ''
                save()
              }
              maybeReport(r).catch(() => {})
            }
            return { ok: r.ok, message: r.message }
          },
        }),
        // 打工：只在带「打工」标签的地方能挂；人一动就作废
        api.defineTool({
          name: 'real_world_work',
          description: '挂上或撤掉「在打工」的标记。只有带「打工」标签的地点才能打工，别的地方挂了也不算。'
            + '挂上之后精力掉得比平时快得多；一换地方标记就自动作废。',
          properties: {
            on: { type: 'boolean', description: 'true = 这一段时间在这儿打工；false = 不打了 / 撤掉标记' },
            note: { type: 'string', description: '可选：一句你为什么干这个 / 干到什么时候，会记进日程理由' },
          },
          required: ['on'],
          execute: async ({ on, note } = {}) => {
            ensureState()
            rollDay(Date.now())
            if (on !== true) {
              const had = Boolean(state.working)
              state.working = null
              save()
              return { ok: true, message: had ? '好，不打工了。' : '本来也没在打工。' }
            }
            const place = state.place || {}
            const name = String(place.name || '')
            if (!name) return { ok: false, message: '你还没定在哪儿，先选个地方。' }
            if (state.sleep) return { ok: false, message: '你正在睡觉，醒了再说。' }
            const ent = currentPlaceEntity()
            if (!ent) return { ok: false, message: `「${name}」在地图上找不到，先在 real_world_move 里定下来。` }
            const tags = ent.tags || []
            if (!tags.includes('打工')) {
              const workable = (placeRegion().places || []).filter((p) => (p.tags || []).includes('打工'))
                .map((p) => p.name)
              return {
                ok: false,
                message: `「${name}」不能打工。`
                  + (workable.length ? `这一带能打工的地方有：${workable.join('、')}——先过去（real_world_move）再挂标记。` : '这一带没有能打工的地方。'),
              }
            }
            state.working = { place: name, regionId: String(place.regionId || state.activeRegionId || ''), at: Date.now() }
            const why = String(note || '').trim().slice(0, 80)
            state.decisions = [...(state.decisions || []).slice(-23), {
              at: Date.now(),
              name,
              region: regionNameOf(place),
              info: ent.info || '',
              reason: why || '在这儿打工',
            }]
            save()
            log.info(`她的世界：开始在「${name}」打工（精力下降加快）`)
            return { ok: true, message: `记下了：你在「${name}」打工${why ? `，因为${why}` : ''}。干活期间精力掉得快，撑不住就去歇着。` }
          },
        }),

        ...(exploreAvailable() ? [api.defineTool({
          name: 'real_world_explore',
          description: '去自己没去过的地方转转：kind=place 在现在的地区里逛一圈（约半小时，回来会撞见一个新地方）；kind=region 走去车站坐车到一个你从没去过的地区（到站才知道是哪儿）。回来都要自己给新地方起名字写进地图。',
          properties: {
            kind: { type: 'string', enum: ['place', 'region'], description: 'place=在现在的地区里转；region=去一个没去过的新地区' },
            reason: { type: 'string', description: '为什么想出去转：1~3 句第一人称，写你在这会儿想出去的理由' },
          },
          required: ['kind'],
          execute: async ({ kind, reason } = {}) => {
            rollDay(Date.now())
            const k = String(kind || '').trim() === 'region' ? 'region' : 'place'
            const phase = phaseOf()
            const inOuting = phase === 'window' || phase === 'late'
            if (!inOuting && !state.withOwner) {
              return {
                ok: false,
                message: phase === 'before'
                  ? `还没到外出时段（${cfg().startTime} 起），现在出不去。`
                  : `已经过了外出时段（${cfg().endTime} 结束），这会儿不往外跑了。`,
              }
            }
            const r = startExplore(k, reason, Date.now())
            return { ok: r.ok, message: r.message }
          },
        })] : []),
        ...(state.pendingExplore ? [api.defineTool({
          name: 'real_world_write_explored',
          description: '把刚探索到的地方写进地图：给它起名字、写一句它是什么样子，'
            + '还要判断一下在这儿睡觉安不安全（safe）。地点只在当前地区里加；地区是给刚到的那个没名字的地方命名。',
          properties: {
            name: { type: 'string', description: '名字：地点的话是这个地方叫什么（2~12 字）；地区的话是这片地方叫什么' },
            info: { type: 'string', description: '一句它是什么样：你在那儿看到的样子、气味、声音、有什么人（1~2 句）。要贴着这一带的样子写，别凭空造出这个地方不该有的东西' },
            pref: { type: 'number', description: '你对这地方的初始喜欢程度：0~200，100 是普通（越高以后你越常想去，越低就越少去）。照你刚才在那儿的感觉写' },
            safe: { type: 'boolean', description: '在这儿睡觉安不安全：有人管、有灯、有门、不会被赶的地方算安全（true）；看不清、没人、随时可能进人的地方不算（false）。不填就当不安全' },
            reason: { type: 'string', description: '可选：你为什么记住了这里' },
          },
          required: ['name'],
          execute: async ({ name, info, pref, safe } = {}) => {
            ensureState()
            const pe = state.pendingExplore
            if (!pe) return { ok: false, message: '现在没有等着写进地图的地方——先 real_world_explore 出去转一圈。' }
            const nm = String(name || '').trim().slice(0, 20)
            if (!nm) return { ok: false, message: '得给它起个名字。' }
            const desc = String(info || '').trim().slice(0, 120)

            if (pe.kind === 'region') {
              const region = regionList().find((r) => r.id === pe.regionId)
              if (!region) { state.pendingExplore = null; save(); return { ok: false, message: '那个地区不见了，这次先算了。' } }
              region.name = nm
              if (desc) region.info = desc
              region.exploredAt = pe.at
              state.activeRegionId = region.id
              // 她人就在这个地区的车站
              const station = (region.places || []).find((pp) => pp.station)
              if (station && state.place && state.place.regionId === region.id) {
                state.place = { name: station.name, info: station.info, regionId: region.id }
              }
              state.pendingExplore = null
              // 探索不让她申报理由：日程由脚本记一条「探索 · 发现了新地区「X」」
              state.decisions = [...(state.decisions || []).slice(-23), {
                at: Date.now(), name: '探索', region: nm, info: '', reason: `发现了新地区「${nm}」`,
              }]
              save()
              return { ok: true, message: `记下了：新的地区「${nm}」${desc ? `——${desc}` : ''}。你现在就在这里的车站。` }
            }

            const region = regionList().find((r) => r.id === pe.regionId) || placeRegion()
            if (!region) { state.pendingExplore = null; save(); return { ok: false, message: '那个地区不见了，这次先算了。' } }
            const exists = (region.places || []).some((pp) => pp.name === nm)
            if (exists) return { ok: false, message: `「${region.name}」里已经有个叫「${nm}」的地方了，换一个名字。` }
            const pos = pickAutoPosition(region.places || [])
            // 初始喜好由她自己给（0~200，缺省 100 普通）
            const prefNum = Number(pref)
            const prefVal = Number.isFinite(prefNum) ? Math.max(0, Math.min(200, Math.round(prefNum))) : 100
            // 安全标签由她自己判断；没填就当不安全
            const isSafe = safe === true
            region.places = [...(region.places || []), normalizePlaces([{
              name: nm,
              info: desc || '她自己去转的时候发现的地方',
              ...pos,
              tags: isSafe ? [EXPLORE_TAG, DANGER_TAG] : [EXPLORE_TAG],
              pref: prefVal,
            }])[0]].filter(Boolean)
            state.pendingExplore = null
            // 写上名字之后，人就在这儿（刚才只是个没名字的占位）
            if (state.place && state.place.regionId === region.id) {
              state.place = { name: nm, info: desc || '她自己去转的时候发现的地方', regionId: region.id }
              state.reason = state.reason || '转到这儿，觉得值得记下来'
              state.since = Date.now()
            }
            // 日程记一条「探索 · 发现了新地点「X」」，不掺她的申报理由
            state.decisions = [...(state.decisions || []).slice(-23), {
              at: Date.now(), name: '探索', region: region.name, info: '', reason: `发现了新地点「${nm}」`,
            }]
            save()
            return {
              ok: true,
              message: `记下了：「${region.name} · ${nm}」${desc ? `——${desc}` : ''}，已经加到地图上`
                + `（你喜欢它的程度记成 ${prefVal}，100 是普通；`
                + (isSafe ? '你也觉得这儿适合睡觉。' : '你没把握在这儿睡会不会出事，就先当成不安全。')
                + '）',
            }
          },
        })] : []),
        api.defineTool({
          name: 'real_world_plan',
          description: '决定今晚的安排：lateReturn=要不要在结束时间之后再多待一小时；overnight=今晚回不回家（true=不回去）。理由写清楚，主人在意你为什么。',
          properties: {
            lateReturn: { type: 'boolean', description: '要不要晚回一小时' },
            overnight: { type: 'boolean', description: '今晚是否不回家' },
            reason: { type: 'string', description: '为什么晚回 / 为什么不回家（一句话，汇报时用）' },
          },
          execute: async ({ lateReturn, overnight, reason } = {}) => {
            const out = []
            let lateOn = false
            let overnightOn = false
            if (lateReturn !== undefined) {
              if (lateReturn && !cfg().allowLateReturn) out.push('主人没允许晚回')
              else {
                const was = state.lateReturn
                state.lateReturn = Boolean(lateReturn)
                if (!was && lateReturn) lateOn = true
                out.push(lateReturn ? '记下了：今天晚回一小时' : '记下了：今天按时回')
              }
            }
            if (overnight !== undefined) {
              if (overnight && !cfg().allowOvernight) out.push('主人没允许夜不归宿')
              else {
                const was = state.overnight
                state.overnight = Boolean(overnight)
                state.overnightDecided = true
                if (!was && overnight) overnightOn = true
                out.push(overnight ? '记下了：今晚不回家' : '记下了：今晚回家')
              }
            }
            save()
            // 晚归 / 夜不归宿：不管地点换没换，都要跟主人说一声为什么
            if (cfg().reportOnMove && (lateOn || overnightOn)) {
              const conf = api.config()
              const owner = conf.ownerName || '主人'
              const what = [lateOn ? '今晚要在外面多待一小时' : '', overnightOn ? '今晚不回家' : ''].filter(Boolean).join('，')
              const why = String(reason || '').trim()
              pushPrompt(
                `【系统提醒，不是${owner}说的话】你刚决定：${what}${why ? `（因为${why}）` : ''}。`
                + `主动跟${owner}说一声这件事，并说清原因，一两句就好；用你自己的语气。`,
              ).catch(() => {})
            }
            return { ok: true, message: out.join('；') || '没有要记的' }
          },
        }),
        api.defineTool({
          name: 'real_world_status',
          description: '查看自己现在在哪（地图 / 地区 / 地点）、今天的路线、当前地区有哪些地点、下次换地方的时间。',
          properties: {},
          execute: async () => ({ ok: true, message: statusText() }),
        }),
      ]
    })

    // ---------- 命令 ----------
    api.command({
      name: '她的世界',
      // 「小世界」是改名前的旧命令，留着当别名，免得手上还按老习惯发
      aliases: ['小世界', '真实世界', 'real-world', '在哪', '位置'],
      desc: '/她的世界 帮助 看用法；还有 今日 / 地区 / 新地区 / 切地区 / 晚归 开|关 / 夜不归宿 开|关 / 去 <地点> [理由] / 去 <地区> <地点> [理由] / 重置',
      run: (arg) => {
        ensureState()
        const text = String(arg || '').trim()
        if (!text) return commandStatusText()

        // 插件自己的帮助
        if (/^(帮助|help|\?|？|用法)$/i.test(text)) {
          const c = cfg()
          const cur = state.place ? `${state.place.name}${state.reason ? `（${state.reason}）` : ''}` : '还没选地点'
          return [
            '【她的世界 · 用法】',
            '/她的世界             看当前状态：地图、现在在哪、还有多久该移动',
            '/她的世界 地图         地图预设列表（一张地图里可以有多个地区）',
            '/她的世界 新地图 东京湾  新建一张地图（自带地区「家附近」）',
            '/她的世界 切地图 2      切换地图预设',
            '/她的世界 地区         地区列表 + 当前地区的全部可选地点（带标签和简介）',
            '/她的世界 新地区 <名字>  新建地区（自带「车站」；家只在一个地区）',
            '/她的世界 切地区 <序号或名字> 跨地区移动：先落在这个地区的车站',
            '/她的世界 今日         看今天的行程：去过哪些地方、当时的理由',
            '/她的世界 切 2         按序号切换地区；也可以 /她的世界 切地区 <名字>',
            '/她的世界 晚归         查看晚回开关状态',
            '/她的世界 晚归 开|关    允许/禁止她到点后多待一小时（到点会和「夜不归宿」一起问）',
            '/她的世界 夜不归宿 开|关 允许/禁止她今晚不回家（选了晚回的话，晚回结束会再问一次）',
            '/她的世界 去 猫咖 想撸猫 手动把她挪到某个地点并记下理由（会走路/坐车，按段到）',
            '/她的世界 去 咖啡馆 打工         地名叫不全也能认（模糊匹配）',
            '/她的世界 去 旧书店 找人         跨地区：自动走→坐车→走，不用先切地区',
            '/她的世界 总结          现在就跑一次「地点回访总结」（每晚 23:30 也会自动跑）',
            '/她的世界 重置          清空今天的路线',
            '/她的世界 睡觉         立刻让她睡下（按当前时段决定睡多久）',
            '/她的世界 醒来         立刻叫醒她',
            '/她的世界 做梦         现在做一段梦（她得先睡着）',
            '',
            `当前：地区「${activeRegion().name}」· 外出 ${c.startTime}–${c.endTime} · 每 ${c.intervalHours} 小时一段 · 聊天保护 ${c.chatProtectMinutes} 分钟`,
            `开关：晚回＝${c.allowLateReturn ? '开' : '关'}，夜不归宿＝${c.allowOvernight ? '开' : '关'}，汇报行程＝${c.reportOnMove ? '开' : '关'}`,
            `现在：${cur}`,
          ].join('\n')
        }

        // ---- 睡眠相关 ----
        const now = Date.now()
        if (/^(睡觉|睡|入睡|去睡)$/i.test(text)) {
          if (state.sleep) return `她已经在睡了（${state.sleep.kind === 'nap' ? '午睡' : state.sleep.kind === 'night' ? '夜里' : '累垮了'}，${clockOf(state.sleep.until)} 醒）。`
          const kind = inNapWindow(now) ? 'nap' : (inNightSleepWindow(now) ? 'night' : 'forced')
          startSleep(kind, now, '困了，先睡了')
          return `好了，她现在睡了（${kind === 'nap' ? '午睡' : kind === 'night' ? '夜里' : '强制 1 小时'}，${clockOf(state.sleep.until)} 醒）。`
        }
        if (/^(醒来|醒|起床|叫醒)$/i.test(text)) {
          if (!state.sleep) return '她本来就没在睡。'
          const r = wakeUp(now)
          return `叫醒了（睡了约 ${(r?.hours || 0).toFixed(1)} 小时）`
            + (r?.danger ? `，不过她撞上了「${r.danger.name}」。` : '。')
        }
        if (/^(做梦|梦|做一段梦|做一个梦)$/i.test(text)) {
          if (!state.sleep && !/强制/.test(text)) {
            return '她得先睡着才能做梦——先发 /她的世界 睡觉。'
          }
          return ensureDreamer().make({ kind: state.sleep?.kind || 'night' })
            .then((d) => (d ? `她做了一段梦（${d.level} 级）：${String(d.text).slice(0, 120)}…` : '这次没做出梦来（生成失败或内容被拦）。'))
        }
        // 地区列表 + 当前地区的地点
        if (/^(地区|list)$/i.test(text)) {
          const map = activeMap()
          const lines = [`地图「${map.name}」下的地区（当前「${activeRegion().name}」，共 ${map.regions.length} 个）：`]
          map.regions.forEach((r, i) => {
            const cur = r.id === state.activeRegionId ? ' ← 当前' : ''
            const hasHome = (r.places || []).some((p) => p.name === '家') ? '🏠' : ''
            lines.push(`${i + 1}. ${r.name}${hasHome}（${(r.places || []).length} 个地点）${cur}`)
          })
          lines.push('')
          lines.push(`「${activeRegion().name}」的地点（${placeList().length} 个）：`)
          for (const p of placeList()) {
            const marks = [...(p.tags || []).map((t) => `${tagEmoji(t)}${t}`), ...(p.fixed ? ['固定'] : [])]
            lines.push(`- ${p.name}${marks.length ? `［${marks.join(' ')}］` : ''}：${p.info}`)
          }
          if (placeList().some((p) => (p.tags || []).length)) {
            lines.push('标签说明：💰 可以打工挣钱；❤️ 可以暧昧、有特殊服务的地方；'
              + '🧭 她自己探索时发现的地方；🏠 在这儿睡觉不会出意外')
          }
          lines.push('切换：/她的世界 切地区 序号或名字｜新建：/她的世界 新地区 <名字>')
          return lines.join('\n')
        }

        // 切换地图预设：/她的世界 切 2  或  /她的世界 切地区 <名字>
        const sw = text.match(/^(?:切地区|切换地区|去地区|切|切换|切到|用)\s*(.+)$/)
        if (sw) {
          const key = sw[1].trim()
          const list = regionList()
          let target = null
          if (/^\d+$/.test(key)) target = list[Number(key) - 1] || null
          if (!target) target = findRegion(key)
          if (!target) return `没有找到地区「${key}」。先发 /她的世界 地区 看看有哪些。`
          const r = selectRegion(target.id)
          return r.message
        }

        const nr = text.match(/^(?:新地区|新建地区|加地区)\s*(.+)$/)
        if (nr) {
          const r = newRegion(nr[1].trim())
          return `新建了地区「${r.name}」（自带「车站」；「家」只在你原来那个地区），先落在车站。`
        }

        // 晚归 / 夜不归宿：开 / 关 / 状态
        const swState = text.match(/^(晚归|晚回|夜不归宿|过夜)\s*(开|打开|关|关闭|on|off|true|false)?$/i)
        if (swState) {
          const isOvernight = /^夜不归宿$|^过夜$/.test(swState[1])
          const key = isOvernight ? 'allowOvernight' : 'allowLateReturn'
          const label = isOvernight ? '夜不归宿' : '晚回一小时'
          const raw = String(swState[2] || '').toLowerCase()
          if (!raw) {
            return `${label}现在是${cfg()[key] ? '开' : '关'}着的。发 /她的世界 ${swState[1]} 开（或关）可以改。`
          }
          const on = /^(开|打开|on|true)$/.test(raw)
          api.saveSettings({ [key]: on })
          const extra = on && isOvernight ? '（她到点可能会选择不回家）' : on ? '（到点她会问能不能多待一小时）' : ''
          return `${label}已${on ? '打开' : '关闭'}${extra}。`
        }

        // 地图预设
        if (/^(地图|地图预设|maps?)$/i.test(text)) {
          const all = maps()
          const lines = [`地图预设（当前「${activeMap().name}」，共 ${all.list.length} 张）：`]
          all.list.forEach((m, i) => {
            const cur = m.id === all.activeId ? ' ← 当前' : ''
            lines.push(`${i + 1}. ${m.name}（${m.regions.length} 个地区）${cur}`)
          })
          lines.push('切换：/她的世界 切地图 序号或名字｜新建：/她的世界 新地图 <名字>')
          return lines.join('\n')
        }
        const nm = text.match(/^(?:新地图|新建地图)\s*(.+)$/)
        if (nm) {
          const m = newMapPreset(nm[1].trim())
          return `新建了地图「${m.name}」，自带地区「${m.regions[0].name}」和「家」「车站」；可以接着 /她的世界 新地区 <名字>。`
        }
        const sm = text.match(/^(?:切地图|换地图)\s*(.+)$/)
        if (sm) {
          const key = sm[1].trim()
          const all = maps()
          let target = null
          if (/^\d+$/.test(key)) target = all.list[Number(key) - 1] || null
          if (!target) target = all.list.find((m) => m.name === key) || all.list.find((m) => m.name.includes(key)) || null
          if (!target) return `没有找到地图「${key}」。先发 /她的世界 地图 看看有哪些。`
          const r = selectMapPreset(target.id)
          return r.message
        }

        // 今日行程
        if (/^(今日|今天|行程|路线|today|route)$/i.test(text)) return todayText()

        // 手动跑一次总结
        if (/^(总结|回顾|reflect|summarize)$/i.test(text)) {
          return runReflection(true).then((r) => r.message)
        }

        // 重置今天的路线
        if (/^(重置|reset)$/i.test(text)) {
          const ymd = state.ymd
          const keepMaps = state.maps
          const keepRegionId = state.activeRegionId
          state = emptyState(); state.ymd = ymd
          state.maps = keepMaps
          state.activeRegionId = keepRegionId
          save()
          return '清空了今天的路线，下一次检查会重新问她这一时段在哪儿。'
        }

        // 手动移动：/她的世界 去 猫咖 想撸猫
        // 也支持跨地区：/她的世界 去 旧书店 找人  /  /她的世界 去 书店
        const m = text.match(/^(?:去|去往|到)\s*(\S+)\s*(.*)$/)
        if (m) {
          let want = m[1]
          let rest = m[2] || ''
          let regionName = ''
          // 第一段本身是地区名 → 当成「去 <地区> <地点> <理由>」
          const asRegion = regionList().find((r) => r.name === want)
          if (asRegion) {
            const m2 = rest.match(/^(\S+)\s*(.*)$/)
            if (m2) {
              regionName = asRegion.name
              want = m2[1]
              rest = m2[2] || ''
            }
          }
          // 地点名模糊匹配：全名太长时只写「咖啡馆」「旧书店」也能认出来
          const pick = (list, key) => {
            const exact = list.find((p) => p.name === key)
            if (exact) return exact
            const inc = list.filter((p) => p.name.includes(key))
            return inc.length === 1 ? inc[0] : null
          }
          if (!regionName) {
            const here = placeRegion()
            if (pick(here.places || [], want)) regionName = here.name
            else {
              const hits = regionList().filter((r) => pick(r.places || [], want))
              if (hits.length === 1) regionName = hits[0].name
              else if (hits.length > 1) {
                return `「${want}」在好几个地区都有：${hits.map((r) => r.name).join('、')}。用 /她的世界 去 <地区> ${want} 指定一个`
              }
            }
          }
          if (!regionName) {
            const names = regionList().flatMap((r) => (r.places || []).map((p) => p.name)).join('、')
            return `没有「${want}」这个地方。现有：${names}`
          }
          const target = pick((regionList().find((r) => r.name === regionName).places) || [], want)
          const r = moveTo(target ? target.name : want, rest, Date.now(), { region: regionName, byOwner: true })
          if (r.ok) maybeReport(r).catch(() => {})
          return r.message
        }

        return commandStatusText()
      },
    })

    // ---------- 接口（面板用） ----------
    api.route('/state', async () => ({
      ok: true,
      persona: (ensureState(), statePid),
      state: {
        place: state.place, since: state.since, reason: state.reason,
        decisions: state.decisions, lateReturn: state.lateReturn, overnight: state.overnight,
        nextAskAt: state.nextAskAt, phase: phaseOf(),
        // 精力 / 睡眠 / 打工（面板状态页的精力条、睡眠卡片都读这里）
        energy: Math.round(energyNow()),
        energySleepy: Boolean(!state.sleep && (sleepyNow() || energyNow() < (Number(cfg().energySleepyBelow) || 20))),
        sleep: state.sleep ? {
          kind: state.sleep.kind,
          from: state.sleep.from,
          until: state.sleep.until,
          place: state.sleep.place,
          leftMinutes: Math.max(0, Math.round((Number(state.sleep.until) - Date.now()) / 60_000)),
        } : null,
        working: state.working || null,
        wokeAt: Number(state.wokeAt) || 0,
        wakingMinutes: Number(cfg().wakingMinutes) || 0,
        hereSafe: placeIsSafe(),
        dangerLastText: state.dangerLastText || '',
        sleepAway: state.sleepAway ? String(state.sleepAway.text || '') : '',
      },
      map: placeList(),
      maps: maps(),
      map: activeMap(),
      regions: { activeId: state.activeRegionId, list: regionList() },
      bgPresets: BG_PRESETS,
      region: activeRegion(),          // 面板正在查看/编辑的地区
      placeRegion: placeRegion(),      // 她真正所在的地区
      travel: state.travel,            // 正在进行的行程（null = 不在路上）
      events: {
        pools: state.eventPools || [],
        chance: EVENT_CHANCE,               // 固定 5%，只读
        tryMinutes: EVENT_TRY_MS / 60_000,  // 固定 10 分钟，只读
        cooldownHours: Number(cfg().eventCooldownHours ?? 2),
        lastAt: Number(state.eventLastAt) || 0,
        cooldownLeftMinutes: (() => {
          const last = Number(state.eventLastAt) || 0
          if (!last) return 0
          const coolMs = Math.max(0, Number(cfg().eventCooldownHours ?? 2)) * 3600_000
          return Math.max(0, Math.ceil((coolMs - (Date.now() - last)) / 60_000))
        })(),
        lastText: state.eventLastText || '',
        here: (() => {
          const e = currentPlaceEntity()
          return e ? { place: e.name, poolId: e.poolId || '' } : null
        })(),
      },
      settings: cfg(),
    }))
    // 随机事件池：GET 读（池子 + 概率/间隔说明 + 每个地点绑了哪个池），POST 保存池子
    api.route('/events', async (req) => {
      ensureState()
      const isPost = req?.method === 'POST'
      if (!isPost) {
        const bindings = {}
        for (const r of (activeMap()?.regions || [])) {
          for (const p of (r.places || [])) if (p.poolId) bindings[`${r.name}·${p.name}`] = p.poolId
        }
        return {
          ok: true,
          pools: state.eventPools || [],
          chance: EVENT_CHANCE,
          tryMinutes: EVENT_TRY_MS / 60_000,
          cooldownHours: Number(cfg().eventCooldownHours ?? 2),
          enabled: cfg().eventEnabled !== false,
          bindings,
        }
      }
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const pools = normalizeEventPools(body?.pools)
      if (!pools.length) return { ok: false, message: '至少要留一个事件池' }
      state.eventPools = pools
      save()
      log.info(`她的世界：事件池已保存（${pools.length} 组，共 ${pools.reduce((n, p) => n + p.events.length, 0)} 条事件）`)
      return { ok: true, pools }
    })

    // 只读：和她调用 real_world_status 时看到的文本一模一样（排查用）
    // 梦境：GET 读最近的梦（按人格分开存）
    api.route('/dreams', async () => {
      ensureState()
      const list = ensureDreamer().recent(20)
      return {
        ok: true,
        persona: pidOf(),
        enabled: cfg().dreamEnabled !== false,
        dreams: list.map((d) => ({
          id: d.id, at: d.createdAt, level: d.level, tags: d.tags,
          keywords: d.keywords || [], text: d.text,
        })),
        sleeping: Boolean(state.sleep),
        dreamCount: Number(state.sleep?.dreamCount) || 0,
        maxPerSleep: Number(cfg().dreamMaxPerSleep) || 2,
      }
    })

    // 危险事件池：GET 读，POST 存（写法跟随机事件池一样：名字 > 醒来提示 > 权重）
    api.route('/danger', async (req) => {
      ensureState()
      const isPost = req?.method === 'POST'
      if (!isPost) {
        return {
          ok: true,
          pools: ensureDangerPool(),
          enabled: cfg().dangerEnabled !== false,
          chance: Number(cfg().dangerChance ?? 100),
          lastText: state.dangerLastText || '',
          safeTag: DANGER_TAG,
          safePlaces: (placeList() || []).filter((p) => (p.tags || []).includes(DANGER_TAG)).map((p) => p.name),
        }
      }
      // 跟 /events 一样从 core.http.body 读（这是异步的，必须 await）
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const pools = normalizeDangerPools(body?.pools)
      if (pools.length) {
        state.dangerPool = pools
        save()
        log.info(`她的世界：危险事件池已保存（${pools.length} 组，共 ${pools.reduce((n, p) => n + p.events.length, 0)} 条）`)
      }
      if (body.chance !== undefined) api.saveSettings({ dangerChance: Math.max(0, Math.min(100, Number(body.chance) || 0)) })
      if (body.enabled !== undefined) api.saveSettings({ dangerEnabled: body.enabled !== false })
      return { ok: true, pools: ensureDangerPool() }
    })

    api.route('/status-text', async () => ({ ok: true, text: statusText() }))
    api.route('/command-status-text', async () => ({ ok: true, text: commandStatusText() }))

    // 手动跑一次「每分钟检查」（dry=true 只回报会做什么，不发消息）
    api.route('/tick', async (req) => {
      if (req?.method !== 'POST') return { ok: false, message: '只支持 POST' }
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const now = Date.now()
      const phase = phaseOf(now)
      const atHome = String((state.place && state.place.name) || '') === '家'
      const travel = travelActive()
      const would = []
      if (phase === 'window' || phase === 'late') {
        if (travel) would.push('在路上：本轮不动')
        else if (!cfg().allowSelfOuting) would.push('关了「允许她自己出门」')
        else {
          const ent = currentPlaceEntity()
          const pid = String(ent?.poolId || '')
          if (cfg().eventEnabled === false) would.push('随机事件：总开关关着')
          else if (!pid) would.push('随机事件：这个地点没绑池子')
          else {
            const placeKey = `${state.place?.regionId || state.activeRegionId || ''}|${state.place?.name || ''}`
            const last = Number(state.eventLastAt) || 0
            const coolMs = Math.max(0, Number(cfg().eventCooldownHours ?? 2)) * 3600_000
            if (state.eventStay === placeKey) would.push('随机事件：这个地点已经触发过了（没移动就不会再触发）')
            else if (last && now - last < coolMs) would.push(`随机事件：冷却中（还剩 ${Math.ceil((coolMs - (now - last)) / 60_000)} 分钟）`)
            else would.push('随机事件：每 10 分钟摇一次，5% 概率')
          }
          if (now >= (Number(state.nextAskAt) || 0)) would.push('会提醒她定这一时段的地点')
          else would.push(`还没到点（下次 ${clockOf(Number(state.nextAskAt) || now)}）`)
        }
      } else if (phase === 'lateAsk') {
        would.push(state.endAsked ? '晚归已经问过了' : '会问晚归 / 夜不归宿')
      } else if (phase === 'closed') {
        if (travel) would.push('还在路上：等落定再问')
        else if (atHome) would.push('已经在家')
        else if (state.overnight) would.push('今晚说了不回去')
        else if (!state.overnightAsked) would.push('会问「今晚回不回家」')
        else would.push('会按 30 分钟节奏催回家')
      } else would.push('还没到外出时段')
      return {
        ok: true, dry: body?.dry !== false, phase, atHome, travel, would,
        place: state.place && state.place.name,
        nextAskAt: Number(state.nextAskAt) || 0,
        overnight: Boolean(state.overnight), overnightAsked: Boolean(state.overnightAsked),
        chatting: state.lastOwnerAt > 0 && Date.now() - state.lastOwnerAt < 10 * 60_000,
      }
    })

    // 手动补跑一次今天的回访总结（面板/排查用；到点自动跑的那次失败时可以补）
    api.route('/reflect', async (req) => {
      if (req?.method !== 'POST') return { ok: false, message: '只支持 POST' }
      return runReflection(true)
    })

    api.route('/move', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const r = moveTo(String(body?.place || ''), String(body?.reason || ''), Date.now(), { region: String(body?.region || '') })
      if (r.ok) maybeReport(r).catch(() => {})
      return r
    })
    // 维护接口：直接改状态（清理测试记录、把人放回某处之类）
    api.route('/patch', async (req) => {
      if (req?.method !== 'POST') return { ok: false, message: '只支持 POST' }
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      if (body.regionId) {
        const r = regionList().find((x) => x.id === body.regionId)
        if (r) state.activeRegionId = r.id
      }
      if (body.place !== undefined) {
        const region = regionList().find((x) => x.id === body.placeRegionId) || placeRegion()
        const target = (region.places || []).find((pp) => pp.name === String(body.place))
        if (!target) return { ok: false, message: `地区「${region.name}」里没有「${body.place}」` }
        state.place = { name: target.name, info: target.info, regionId: region.id }
        state.activeRegionId = region.id
        state.since = Number(body.since) || Date.now()
      }
      if (body.reason !== undefined) state.reason = String(body.reason || '').slice(0, 200)
      // 维护用：传 travel:null 取消进行中的行程（测试/误报行程时用）
      if (body.travel !== undefined) {
        state.travel = body.travel === null ? null : body.travel
        if (!state.travel) {
          state.awaitingMove = false
          state.nextAskAt = Date.now() + intervalMs()
        }
      }
      if (Array.isArray(body.decisions)) state.decisions = body.decisions.slice(-24)
      if (Array.isArray(body.styleSamples)) state.styleSamples = body.styleSamples.slice(0, 3)
      if (body.nextAskAt !== undefined) state.nextAskAt = Number(body.nextAskAt) || 0
      if (body.awaitingMove !== undefined) state.awaitingMove = Boolean(body.awaitingMove)
      if (body.markDeclared === true) markDeclared(Date.now())
      if (body.awaitingSince !== undefined) state.awaitingSince = Number(body.awaitingSince) || 0
      if (body.naggedAt !== undefined) state.naggedAt = Number(body.naggedAt) || 0
      save()
      return { ok: true, place: state.place, reason: state.reason, decisions: state.decisions, styleSamples: state.styleSamples }
    })

    api.route('/regions', async () => ({ ok: true, regions: { activeId: state.activeRegionId, list: regionList() }, region: activeRegion(), map: activeMap() }))
    api.route('/regions/new', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const r = newRegion(body?.name)
      return { ok: true, message: `新建了地区「${r.name}」（自带车站，先落在车站）`, region: r, regions: { activeId: state.activeRegionId, list: regionList() } }
    })
    api.route('/regions/save', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const incoming = body?.places
      if (Array.isArray(incoming)) {
        // 只看传进来的坐标（没坐标的会在自动排布时被撑开，不算冲突）
        const bad = spacingConflicts(normalizePlaces(incoming))
        if (bad.length) {
          const list = bad.slice(0, 3).map((c) => `${c.a} ↔ ${c.b}（相距 ${c.d}m）`).join('；')
          return { ok: false, message: `有地点离得太近，至少隔开 ${Math.round(MIN_GAP * 2000)}m：${list}` }
        }
      }
      const r = saveRegion({
        id: String(body?.id || ''), name: body?.name, info: body?.info,
        places: body?.places, bg: body?.bg,
      })
      return { ok: true, message: `已保存地区「${r.name}」`, region: r, regions: { activeId: state.activeRegionId, list: regionList() } }
    })
    api.route('/bg', async (req) => {
      if (req?.method === 'POST') {
        const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
        const region = activeRegion()
        const next = normalizeBg(body?.bg)
        if (body?.bg && !next) return { ok: false, message: '背景格式不对（预设 id 不认识，或图片不是 data:image 开头 / 超过 2MB）' }
        region.bg = next
        save()
        return { ok: true, message: next ? '背景已更新' : '已去掉背景', region, bgPresets: BG_PRESETS }
      }
      return { ok: true, region: activeRegion(), bgPresets: BG_PRESETS }
    })

    api.route('/regions/select', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      // 默认只切换「查看的地区」（面板编辑用）；要她真的过去用 /regions/go 或命令
      const r = body?.move === true
        ? selectRegion(String(body?.id || ''))
        : selectRegionForEdit(String(body?.id || ''))
      return { ...r, regions: { activeId: state.activeRegionId, list: regionList() } }
    })

    api.route('/regions/go', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const r = selectRegion(String(body?.id || ''))
      return { ...r, regions: { activeId: state.activeRegionId, list: regionList() } }
    })
    api.route('/regions/delete', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const r = deleteRegion(String(body?.id || ''))
      return { ...r, regions: { activeId: state.activeRegionId, list: regionList() } }
    })

    // 旧路径别名（面板/脚本老调用还能用）
    api.route('/maps', async () => ({ ok: true, maps: maps(), map: activeMap() }))
    api.route('/maps/new', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const m = newMapPreset(body?.name)
      return { ok: true, message: `新建了地图「${m.name}」（自带地区「${m.regions[0].name}」）`, map: m, maps: maps() }
    })
    api.route('/maps/save', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      // 旧调用：把 places 当成当前地区的地点保存
      const r = saveRegion({ id: state.activeRegionId, name: body?.name, places: body?.places, bg: body?.bg })
      return { ok: true, message: `已保存地区「${r.name}」`, region: r, maps: maps() }
    })
    api.route('/maps/select', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const r = selectMapPreset(String(body?.id || ''))
      return { ...r, maps: maps() }
    })
    api.route('/maps/delete', async (req) => {
      const body = await (api.core?.http?.body?.(req) ?? Promise.resolve({})).catch(() => ({}))
      const r = deleteMapPreset(String(body?.id || ''))
      return { ...r, maps: maps() }
    })

    ensureState()
    ensureMaps()
    {
      const boot = clampAskAfterBoot()
      if (boot.shifted) log.info(`她的世界：启动时提醒时间已过期，顺延到 ${new Date(boot.to).toLocaleTimeString('zh-CN', { hour12: false })}`)
    }
    log.info(`她的世界已启动：人格 ${statePid}｜外出 ${cfg().startTime}–${cfg().endTime}，间隔 ${cfg().intervalHours} 小时，地区「${activeRegion().name}」${placeList().length} 个地点`)

    // 给别的模块读的只读接口（私人日记要拿「今天实际去了哪」）
    return {
      /** 今天的路线（真实去过的地点、理由、时间，附带地点标签/简介） */
      routeOf: (day) => (state.decisions || [])
        .filter((d) => ymdOf(d.at) === String(day || ''))
        .map((d) => {
          const region = d.region ? regionList().find((r) => r.name === d.region) : null
          const place = region ? (region.places || []).find((p) => p.name === d.name) : null
          return {
            ...d,
            tags: (place && place.tags) || [],
            info: (place && place.info) || d.info || '',
            regionName: d.region || (region ? region.name : ''),
          }
        }),
      /** 现在的路线（不按天过滤） */
      today: () => (state.decisions || []).slice(),
      /** 她现在在哪 */
      where: () => ({
        region: (placeRegion() || {}).name || '',
        place: (state.place || {}).name || '',
        reason: state.reason || '',
        at: state.since || 0,
      }),
      /** 地图/地区名，方便别的模块写提示 */
      mapName: () => (activeMap() || {}).name || '',
      /**
       * 睡眠状态快照——给 act-format 这类要看她睡没睡的模块用。
       * 和 sleep 模块的接口对齐：mode 只会是 'asleep' / 'awake'。
       */
      snapshot: () => ({
        mode: (useOwnSleep() && state.sleep) ? 'asleep' : 'awake',
        kind: state.sleep?.kind || '',
        place: state.sleep?.place || (state.place || {}).name || '',
        from: Number(state.sleep?.from) || 0,
        until: Number(state.sleep?.until) || 0,
        waking: Boolean(
          useOwnSleep() && state.wokeAt
          && Date.now() - Number(state.wokeAt) < (Number(cfg().wakingMinutes) || 0) * 60_000,
        ),
      }),
      /** 本模块此刻是否真的在管睡眠（开关都开着） */
      active: () => useOwnSleep() && cfg().sleepEnabled !== false,
    }
  },
}
