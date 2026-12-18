// 主人身份自定义回答模块（owner-identity-qa）
// 只在别人问起主人/归属时回答；身份事实全部来自模块配置，模块自身不编造、不改动事实。
// 不使用文件、网络、进程或插件内部对象，所以 capabilities 声明为空数组。

const MODULE_ID = 'owner-identity-qa';

// 未配置项一律走这些默认值，保证任何情况下都有兜底回答。
const DEFAULTS = {
  ownerName: '久言',
  ownerTitle: '老大',
  ownerQq: '8367672',
  extraBio: '',
  strict: false
};

// 每类身份事实至少 3 条口语化模板。模板里的 {ownerName}/{ownerTitle}/{ownerQq}/{extraBio}
// 在发送前由配置值填充；模板本身不含任何身份事实。
const DEFAULT_STYLES = {
  owner: [
    '我家{ownerTitle}叫{ownerName}，企鹅号{ownerQq}，我可是有家的人啦(//▽//)',
    '养我的人叫{ownerName}，你也可以喊他{ownerTitle}~',
    '{ownerName}的呀，我是他的小鱼。',
    '我是{ownerName}的机器人，平时跟着{ownerTitle}混。',
    '我归{ownerName}管，{ownerQq}就是我家的门牌号。'
  ],
  name: [
    '我家{ownerTitle}叫{ownerName}，记住啦？',
    '{ownerName}，就是养我那个人呀。',
    '他叫{ownerName}，我天天跟着他。',
    '名字是{ownerName}~别人叫我小鱼，我叫他{ownerTitle}。'
  ],
  title: [
    '我管他叫{ownerTitle}，你跟着叫就行~',
    '平时喊他{ownerTitle}，叫{ownerName}他也应。',
    '{ownerTitle}是我对他的称呼，外人也可以这么叫。',
    '叫{ownerTitle}就好啦，听着亲切。'
  ],
  qq: [
    '他企鹅号是{ownerQq}，别记错咯。',
    '{ownerName}的企鹅号：{ownerQq}，有事找他~',
    '企鹅号{ownerQq}，这是我家{ownerTitle}的。',
    '你要找他？{ownerQq}，报我名字也行。'
  ],
  bio: [
    '对了，{extraBio}',
    '再补一句：{extraBio}',
    '{ownerTitle}还给过一句介绍：{extraBio}',
    '关于他，我还能说一句——{extraBio}'
  ]
};

// 触发规则按「具体 → 综合」排序：问 QQ / 称呼 / 名字先归到对应类别，
// 泛问「你的主人是谁 / who is your master」才走 owner 综合话术。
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
    cat: 'owner',
    re: /(?:谁养的你|谁养的|是谁养的|你是谁(?:的|家)|你是谁的|你的主人是谁|你主人是谁|主人是谁|谁是你的主人|你的主人|你主人是谁家的|你属于谁|你归谁|谁是你的|你是谁的机器人|你是谁的机器人|你是谁的助手)|who\s+is\s+your\s+(?:master|owner)|who\s+owns\s+you|who\s+made\s+you|your\s+(?:master|owner)\s+is\s+who|你是谁的(?:小鱼|机器人|助手|bot)/i
  }
];

function asText(value, fallback) {
  const text = String(value ?? '').trim();
  return text || fallback;
}

/** 把配置为 flat 数组或按类别分组的对象，统一成每类至少 3 条的模板池。 */
function normalizeStyles(raw) {
  const result = {};
  for (const cat of Object.keys(DEFAULT_STYLES)) {
    let pool = [];
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && Array.isArray(raw[cat])) {
      pool = raw[cat].filter((line) => typeof line === 'string' && line.trim()).map((line) => line.trim());
    }
    // 用户给了就用用户的（strict 才不会混入内置话术）；没给才用内置至少 3 条的兜底。
    // 建议每组配 3 条以上以获得变化，但少配也照样工作，不报错。
    result[cat] = pool.length ? pool : DEFAULT_STYLES[cat];
  }
  if (Array.isArray(raw)) {
    const flat = raw.filter((line) => typeof line === 'string' && line.trim()).map((line) => line.trim());
    if (flat.length) result.owner = flat;
  }
  return result;
}

/** 随机取一条，且尽量避开上一次用过的那条，满足「反复追问话术不同」。 */
function pickDifferent(pool, state, key) {
  const arr = pool.length ? pool : ['(暂无配置话术)'];
  let index = Math.floor(Math.random() * arr.length);
  if (arr.length > 1 && state.last[key] === index) index = (index + 1) % arr.length;
  state.last[key] = index;
  return arr[index];
}

function fill(template, facts) {
  return String(template)
    .replaceAll('{ownerName}', facts.ownerName)
    .replaceAll('{ownerTitle}', facts.ownerTitle)
    .replaceAll('{ownerQq}', facts.ownerQq)
    .replaceAll('{extraBio}', facts.extraBio);
}

/**
 * strict=false 时只在整句后加一点本地口语化点缀（不动身份事实字段）。
 * strict=true 时原样输出模板填充结果，一个字都不加。
 */
function decorate(text, strict) {
  if (strict) return text;
  const tails = ['', '', '~', '呀', '啦', '嘿嘿', '(*^▽^*)'];
  return text + tails[Math.floor(Math.random() * tails.length)];
}

function classify(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  for (const rule of RULES) if (rule.re.test(raw)) return rule.cat;
  return null;
}

function answerFor(cat, facts, styles, state) {
  const pool = styles[cat] && styles[cat].length ? styles[cat] : DEFAULT_STYLES[cat];
  let text = fill(pickDifferent(pool, state, cat), facts);

  // 额外简介只在配置了这个字段时才附上，避免出现「对了，」这种空话。
  if (facts.extraBio && cat === 'owner') {
    const bioPool = styles.bio && styles.bio.length ? styles.bio : DEFAULT_STYLES.bio;
    text += '\n' + fill(pickDifferent(bioPool, state, 'bio'), facts);
  }
  return decorate(text, facts.strict);
}

function readFacts(api) {
  const config = api.settings?.() || {};
  return {
    ownerName: asText(config.ownerName, DEFAULTS.ownerName),
    ownerTitle: asText(config.ownerTitle, DEFAULTS.ownerTitle),
    ownerQq: asText(config.ownerQq, DEFAULTS.ownerQq),
    extraBio: asText(config.extraBio, DEFAULTS.extraBio),
    strict: config.strict === true || config.strict === 'true'
  };
}

export default {
  id: MODULE_ID,
  name: '主人身份自定义回答',
  version: '1.0.0',
  api: 1,
  description: '别人问起主人/归属时按配置回答；身份事实以配置为准，话术随机、自然、不主动刷身份。',

  defaults: {
    ...DEFAULTS,
    styles: DEFAULT_STYLES
  },

  settings: [
    { key: 'ownerName', label: '主人名称', type: 'text', placeholder: '久言', hint: '主人叫什么。所有话术里的名字都从这里取。' },
    { key: 'ownerTitle', label: '称呼', type: 'text', placeholder: '老大', hint: '你平时怎么称呼主人，如「老大」「久言哥」。' },
    { key: 'ownerQq', label: '企鹅号', type: 'text', placeholder: '8367672', hint: '主人的 QQ 号，填数字即可。' },
    { key: 'extraBio', label: '额外简介', type: 'text', placeholder: '', hint: '可选。填了之后，泛问归属时会附一句介绍；留空就不附。' },
    {
      key: 'styles',
      label: '话术风格',
      type: 'textarea',
      hint: '可选。JSON 对象，按 owner / name / title / qq / bio 分组，每组至少 3 条；可用 {ownerName}{ownerTitle}{ownerQq}{extraBio} 占位符。留空用内置话术。'
    },
    { key: 'strict', label: '只用配置话术', type: 'switch', hint: '开启后原样输出模板，不加任何语气点缀；关闭时会在句尾随机加本地口语化语气词，身份事实不变。' }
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
        if (!answer) return false; // 理论上不会发生，兜底也不让空回复冒出去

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
