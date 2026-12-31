// 暂离自然归来后的续聊：从真实聊天流水里找出离开前刚聊过的人。
// 这里只做纯数据筛选和提示词拼装，不直接操作聊天或模型。

export const AWAY_RETURN_DEFAULTS = {
  enabled: false,
  owner: true,
  whitelist: true,
  windowMin: 5,
};

const MAX_CONTEXT_LINES = 8;
const MAX_LINE_CHARS = 120;

export function normalizeAwayReturnSettings(settings = {}) {
  const rawWindow = Number(settings.awayReturnWindowMin);
  return {
    enabled: settings.awayReturnEnabled === true,
    owner: settings.awayReturnOwner !== false,
    whitelist: settings.awayReturnWhitelist !== false,
    windowMin: Number.isFinite(rawWindow) && rawWindow > 0
      ? Math.min(60, Math.max(1, Math.round(rawWindow)))
      : AWAY_RETURN_DEFAULTS.windowMin,
  };
}

export function allowedPrivateChatIds({ ownerQQ = '', allowPrivate = [], allowOwner = true, allowWhitelist = true } = {}) {
  const ids = new Set();
  const owner = String(ownerQQ || '').trim();
  if (allowOwner && owner) ids.add(`private:${owner}`);
  if (allowWhitelist && Array.isArray(allowPrivate)) {
    for (const raw of allowPrivate) {
      const qq = String(raw || '').trim();
      if (qq) ids.add(`private:${qq}`);
    }
  }
  return ids;
}

export function logDayKeys(fromMs, toMs) {
  const from = Number(fromMs);
  const to = Number(toMs);
  if (!Number.isFinite(from) || !Number.isFinite(to) || to < from) return [];
  const day = new Date(from);
  day.setHours(0, 0, 0, 0);
  const last = new Date(to);
  last.setHours(0, 0, 0, 0);
  const keys = [];
  while (day <= last) {
    const y = day.getFullYear();
    const m = String(day.getMonth() + 1).padStart(2, '0');
    const d = String(day.getDate()).padStart(2, '0');
    keys.push(`${y}-${m}-${d}`);
    day.setDate(day.getDate() + 1);
  }
  return keys;
}

function isUsableRow(row) {
  if (!row || !row.chatId || row.forgottenAt) return false;
  if (!Number.isFinite(Number(row.t))) return false;
  const text = typeof row.text === 'string' ? row.text.trim() : '';
  if (!text || row.who === '系统' || text.startsWith('【系统】')) return false;
  return true;
}

function oneLine(text) {
  const flat = String(text || '').replace(/\s+/g, ' ').trim();
  return flat.length > MAX_LINE_CHARS ? `${flat.slice(0, MAX_LINE_CHARS)}…` : flat;
}

/**
 * 在归来时挑一个唯一聊天。
 * - 暂离开始前 windowMin 分钟内，同一个允许私聊里双方各至少一条有效日志；
 * - 该聊天在归来后不能已经有新聊天（避免打断对方/重复续聊）；
 * - 本次归来有同聊暂离堆积或外发队列的，也不续聊。
 */
export function pickAwayReturnCandidate({
  rows = [],
  startedAt,
  endedAt,
  windowMin = AWAY_RETURN_DEFAULTS.windowMin,
  allowedChatIds = new Set(),
  blockedChatIds = new Set(),
} = {}) {
  const start = Number(startedAt);
  const end = Number(endedAt);
  const minutes = Number.isFinite(Number(windowMin)) ? Math.max(1, Math.min(60, Number(windowMin))) : 5;
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const windowStart = start - minutes * 60_000;
  const allowed = allowedChatIds instanceof Set ? allowedChatIds : new Set(allowedChatIds || []);
  const blocked = blockedChatIds instanceof Set ? blockedChatIds : new Set(blockedChatIds || []);

  const contexts = new Map();
  const afterReturn = new Set();
  for (const row of rows) {
    if (!isUsableRow(row)) continue;
    const chatId = String(row.chatId || '');
    if (!allowed.has(chatId) || blocked.has(chatId)) continue;
    const t = Number(row.t);
    if (t > end) {
      afterReturn.add(chatId);
      continue;
    }
    if (t >= windowStart && t <= start) {
      if (!contexts.has(chatId)) contexts.set(chatId, []);
      contexts.get(chatId).push(row);
    }
  }

  let best = null;
  for (const [chatId, allRows] of contexts) {
    if (afterReturn.has(chatId)) continue;
    const context = allRows.slice().sort((a, b) => Number(a.t) - Number(b.t));
    const hasHuman = context.some(row => row.who !== 'bot');
    const hasBot = context.some(row => row.who === 'bot');
    if (!hasHuman || !hasBot) continue;
    const lastAt = Number(context[context.length - 1].t);
    const recentHuman = [...context].reverse().find(row => row.who !== 'bot');
    const name = String(recentHuman?.nickname || recentHuman?.who || '对方').trim() || '对方';
    const candidate = {
      chatId,
      userId: chatId.replace(/^private:/, ''),
      name,
      lastAt,
      context: context.slice(-MAX_CONTEXT_LINES).map(row => ({
        t: Number(row.t),
        who: row.who,
        isBot: row.who === 'bot',
        text: String(row.text).trim(),
      })),
    };
    if (!best || candidate.lastAt > best.lastAt || (candidate.lastAt === best.lastAt && candidate.chatId < best.chatId)) {
      best = candidate;
    }
  }
  return best;
}

export function buildAwayReturnPrompt(candidate, { ownerName = '主人' } = {}) {
  const name = candidate?.isOwner ? (ownerName || '主人') : (candidate?.name || '对方');
  const lines = (candidate?.context || []).map(row => `${row.isBot ? '你' : name}：${oneLine(row.text)}`);
  return [
    `【系统提醒，不是${name}说的话】你刚离开了一小会儿，现在回来了。离开前你们正聊到：`,
    ...lines,
    '旧消息只用来定位话题：不要逐条重答，也不要复述它们。若还有话接，就顺着刚才的话题自然补一句（把没说完的话说完、轻轻追问一句，或分享一句回来后的感受）；如果没话接、不想打扰，或觉得对方正忙，就只输出 [沉默]。',
    candidate?.isOwner
      ? '可以用你平时的语气自然提一句刚回来了，不要解释成系统通知。'
      : '对方不是主人，不要提具体去洗手间、洗澡等私人细节。',
    '这一轮不要调用任何工具，直接输出要发的正文（或 [沉默]）；不要提及这条系统提醒。',
  ].join('\n');
}
