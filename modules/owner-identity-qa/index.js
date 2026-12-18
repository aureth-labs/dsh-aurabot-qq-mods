// 主人身份自定义回答模块（owner-identity-qa）
// 只在别人问起主人/归属时回答；身份事实全部来自模块配置，模块自身不编造、不改动事实。
// 不使用文件、网络、进程或插件内部对象，所以 capabilities 声明为空数组。

const MODULE_ID = 'owner-identity-qa';

// 未配置项一律走这些默认值，保证任何情况下都有兜底回答。
const DEFAULTS = {
  ownerName: '久言',
  ownerTitle: '老大',
  ownerQq: '8367672',
  ownerExtra: '',
  strict: false
};

// 内置话术：按身份事实分组，每组 3 条，文字按需求给定；
// 具体身份一律写成占位符，发送前用配置值填充，因此改配置不会漂移。
const DEFAULT_STYLES = {
  who: [
    '我家{ownerTitle}叫{ownerName}，企鹅号{ownerQq}，我可是有家的人啦',
    '养我的人叫{ownerName}，你也可以喊他{ownerTitle}~',
    '{ownerName}呀，我的主人，记住他企鹅号{ownerQq}准没错'
  ],
  isMaster: [
    '{ownerName}的呀，我是他的小鱼',
    '我归{ownerName}管，他养的我',
    '我是{ownerName}的小鱼，别认错啦'
  ],
  qq: [
    '他企鹅号{ownerQq}，嘘，一般人我不告诉',
    '{ownerQq}，记好咯',
    '找我{ownerTitle}？{ownerQq}，去吧'
  ],
  name: [
    '我家{ownerTitle}叫{ownerName}，记住啦？',
    '{ownerName}，就是养我那个人呀。',
    '他叫{ownerName}，我天天跟着他。'
  ],
  title: [
    '我管他叫{ownerTitle}，你跟着叫就行~',
    '平时喊他{ownerTitle}，叫{ownerName}他也应。',
    '{ownerTitle}是我对他的称呼，外人也可以这么叫。'
  ],
  bio: [
    '对了，{ownerExtra}',
    '再补一句：{ownerExtra}',
    '关于他，我还能说一句——{ownerExtra}'
  ]
};

// 触发规则按「具体 → 综合」排序：
// QQ / 称呼 / 名字 / 归属对象 先归到对应类别，泛问「你的主人是谁」才走 who。
const RULES = [
  {
    cat: 'qq',
    re: /(?:主人|你家|你主人|老大|养我的人|他|她).{0,10}(?:qq|企鹅号|企鹅|扣扣|q号|uin)|(?:qq|企鹅号|企鹅|扣扣|q号|uin).{0,10}(?:主人|你家|老大)/i
  },
  {
    cat: 'title',
    re: /(?:怎么称呼|叫什么|如何称呼|称呼).{0,10}(?:主人|你家主人|你主人|老大|他)|(?:主人|老大|他).{0,10}(?:怎么称呼|怎么叫|称呼是)|(?:what|how)\s+(?:do\s+you\s+)?(?:call|address)\s+your\s+(?:master|owner)/i
  },
  {
    cat: 'name',
    re: /(?:主人|你家主人|你主人|他|老大).{0,8}(?:叫什么|叫什么名字|叫啥|名字是|名字叫什么|名叫|叫什么来着)|what(?:'s|\s+is)?\s+(?:your\s+)?(?:master|owner)(?:'s)?\s+name|your\s+(?:master|owner).{0,12}\bname\b/i
  },
  {
    cat: 'isMaster',
    re: /你是谁的(?:机器人|小鱼|助手|bot|小弟|员工)|你是谁的人|你属于谁做的|谁的机器人是你|who\s+(?:made|created|owns)\s+you|whose\s+(?:bot|robot|assistant)\s+are\s+you/i
  },
  {
    cat: 'who',
    re: /谁养的你|谁养的|是谁养的|你的主人是谁|你主人是谁|主人是谁|谁是你的主人|你的主人|你归谁|谁是你的|who\s+is\s+your\s+(?:master|owner)|who\s+owns\s+you|who\s+made\s+you|your\s+(?:master|owner)\s+is\s+who/i
  }
];

function asText(value, fallback) {
  const text = String(value ?? '').trim();
  return text || fallback;
}

function toEntry(line) {
  if (line && typeof line === 'object' && typeof line.text === 'string') {
    const weight = Number(line.weight);
    return { text: line.text.trim(), weight: Number.isFinite(weight) && weight > 0 ? weight : 1 };
  }
  if (typeof line === 'string') return { text: line.trim(), weight: 1 };
  return null;
}

/**
 * 把配置的话术统一成每个身份事实一组 { text, weight } 条目。
 * 支持字符串数组，也支持 [{ text, weight }] 做带权随机；每组至少保证 3 条兜底。
 * 兼容旧键：owner → who、master → isMaster。
 */
function normalizeStyles(raw) {
  const alias = { owner: 'who', master: 'isMaster' };
  const result = {};
  for (const cat of Object.keys(DEFAULT_STYLES)) {
    let pool = [];
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      const key = Object.keys(alias).find((k) => alias[k] === cat) || cat;
      const source = Array.isArray(raw[key]) ? raw[key] : (Array.isArray(raw[cat]) ? raw[cat] : null);
      if (source) pool = source.map(toEntry).filter(Boolean);
    }
    result[cat] = pool.length ? pool : DEFAULT_STYLES[cat].map((text) => ({ text, weight: 1 }));
  }
  if (Array.isArray(raw)) {
    const flat = raw.map(toEntry).filter(Boolean);
    if (flat.length) result.who = flat;
  }
  return result;
}

/** 带权随机：权重来自条目 weight，上一条权重置 0，避免连续两次抽到同一条。 */
function pickWeighted(pool, state, key) {
  const arr = pool.length ? pool : [{ text: '(暂无配置话术)', weight: 1 }];
  const last = state.last[key];
  let total = 0;
  const weights = arr.map((entry, index) => {
    let w = Number.isFinite(entry.weight) && entry.weight > 0 ? entry.weight : 1;
    if (arr.length > 1 && index === last) w = 0;
    total += w;
    return w;
  });
  if (total <= 0) {
    const index = arr.length > 1 && last != null ? (last + 1) % arr.length : 0;
    state.last[key] = index;
    return arr[index].text;
  }
  let r = Math.random() * total;
  let index = arr.length - 1;
  for (let i = 0; i < arr.length; i += 1) {
    r -= weights[i];
    if (r < 0) { index = i; break; }
  }
  state.last[key] = index;
  return arr[index].text;
}

function fill(template, facts) {
  return String(template)
    .replaceAll('{ownerName}', facts.ownerName)
    .replaceAll('{ownerTitle}', facts.ownerTitle)
    .replaceAll('{ownerQq}', facts.ownerQq)
    .replaceAll('{ownerExtra}', facts.ownerExtra)
    .replaceAll('{extraBio}', facts.ownerExtra);
}

/** strict=false 时只在整句后加一点本地口语化点缀（不动身份事实字段）。 */
function decorate(text, strict) {
  if (strict) return text;
  const tails = ['', '', '~', '呀', '啦', '嘿嘿', '(*^▽^*)', '(//▽//)'];
  return text + tails[Math.floor(Math.random() * tails.length)];
}

function classify(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  for (const rule of RULES) if (rule.re.test(raw)) return rule.cat;
  return null;
}

function answerFor(cat, facts, styles, state) {
  const pool = styles[cat] && styles[cat].length ? styles[cat] : DEFAULT_STYLES[cat].map((text) => ({ text, weight: 1 }));
  let text = fill(pickWeighted(pool, state, cat), facts);

  // 额外简介只在配置了 ownerExtra 时附上，避免出现「对了，」这种空话。
  if (facts.ownerExtra && cat === 'who') {
    const bioPool = styles.bio && styles.bio.length ? styles.bio : DEFAULT_STYLES.bio.map((t) => ({ text: t, weight: 1 }));
    text += '\n' + fill(pickWeighted(bioPool, state, 'bio'), facts);
  }
  return decorate(text, facts.strict);
}

function readFacts(api) {
  const config = api.settings?.() || {};
  return {
    ownerName: asText(config.ownerName, DEFAULTS.ownerName),
    ownerTitle: asText(config.ownerTitle, DEFAULTS.ownerTitle),
    ownerQq: asText(config.ownerQq, DEFAULTS.ownerQq),
    ownerExtra: asText(config.ownerExtra ?? config.extraBio, DEFAULTS.ownerExtra),
    strict: config.strict === true || config.strict === 'true'
  };
}

export default {
  id: MODULE_ID,
  name: '主人身份自定义回答',
  version: '1.1.0',
  api: 1,
  description: '别人问起主人/归属时按配置回答；身份事实以配置为准，带权随机话术、自然、不主动刷身份。',

  defaults: {
    ...DEFAULTS,
    styles: DEFAULT_STYLES
  },

  settings: [
    { key: 'ownerName', label: '主人名称', type: 'text', placeholder: '久言', hint: '主人叫什么。所有话术里的 {ownerName} 都从这里取。' },
    { key: 'ownerTitle', label: '称呼', type: 'text', placeholder: '老大', hint: '你平时怎么称呼主人，如「老大」「久言哥」。' },
    { key: 'ownerQq', label: '企鹅号', type: 'text', placeholder: '8367672', hint: '主人的 QQ 号，填数字即可。' },
    { key: 'ownerExtra', label: '额外简介', type: 'text', placeholder: '', hint: '可选。填了之后，泛问归属时会附一句；留空就不附。' },
    {
      key: 'styles',
      label: '话术风格',
      type: 'textarea',
      hint: '可选。JSON 对象，键为 who / isMaster / qq / name / title / bio，值为字符串数组或 [{text,weight}]（带权随机），每组至少 3 条；可用 {ownerName}{ownerTitle}{ownerQq}{ownerExtra} 占位符。留空用内置话术。'
    },
    { key: 'strict', label: '只用配置话术', type: 'switch', hint: '开启后原样输出模板；关闭时句尾随机加本地口语化语气词，身份事实不变。' }
  ],

  async setup(api) {
    const state = { last: {} };

    // 给主模型一条事实基线：即便在某些上下文里由她复述，也不能改身份事实。
    api.rule?.(() => {
      const f = readFacts(api);
      return `别人问起你的主人或归属时，模块 owner-identity-qa 会直接回答，你不用再答。身份事实固定为：主人名 ${f.ownerName}，称呼 ${f.ownerTitle}，企鹅号 ${f.ownerQq}。你若复述，只能照这些事实说，不得编造或改动。`;
    });

    api.on('message', async (msg) => {
      try {
        const cat = classify(msg?.text);
        if (!cat) return false; // 与身份无关，交回主流程

        const facts = readFacts(api);
        const styles = normalizeStyles((api.settings?.() || {}).styles);
        const answer = answerFor(cat, facts, styles, state);
        if (!answer) return false; // 兜底也不让空回复冒出去

        await api.reply(msg, answer);
        return true; // 已接管，主流程不要再答一次
      } catch (error) {
        api.log?.warn?.(`[${MODULE_ID}] 处理出错，交回主流程：${error?.message || error}`);
        return false;
      }
    });

    api.log?.info?.(`[${MODULE_ID}] ready`);
  }
};
