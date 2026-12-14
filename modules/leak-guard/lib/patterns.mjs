// 「内部的话」大概长什么样：复述对方原话的口吻、对策略的自述、评分字段、系统/提示词的名字、
// 插件报错原句。每一类都能单独关掉——宁可漏一条，也别把正常聊天拦住。

/** 类别 key → 面板上看到的名字。 */
export const CATEGORIES = {
	echo: '复述对方原话（「用户说：…」）',
	strategy: '自述策略（「我需要保持冷淡」）',
	score: '评分字段（「好感度15/100」）',
	block: '后台分节标题（「【这些别学】」「（现在是…）」）',
	meta: '系统 / 提示词的名字',
	stack: '插件报错原句',
}

export const ALL = Object.keys(CATEGORIES)

const RULES = {
	// 把对方的请求原文抄回群里。正常聊天不会这么起头，只有推算过程会。
	echo: [
		/^\s*(?:用户|对方|群友)\s*(?:说|问|想要|希望|要求|表示)\s*[：:]/,
		/(?:用户|对方|群友)\s*(?:说|问)\s*[「“"『]/,
		/(?:用户|对方|群友)\s*(?:又问|还在问|接着说|的要求是)/,
	],
	// 把自己的算计说出来：该冷淡、该装、该维持人设。
	strategy: [
		/我(?:需要|得|应该|要)(?:保持|装作|假装|表现得|显得)[^。！？\n]{0,8}(?:冷淡|疏离|距离|人设|角色|温柔|克制|不在意)/,
		/(?:保持|维持)[^。！？\n]{0,4}(?:人设|冷淡|疏离感|距离感)/,
		/(?:作为|身为)[^。！？\n]{0,8}(?:AI|ai|人工智能|语言模型|智能助手|机器人)/,
	],
	// 好感度、信赖这类只有插件内部才有的数字。
	score: [
		/(?:好感度|信赖|亲密|亲密度|信任度)\s*[:：]\s*-?\d/,
		/(?:好感度|信赖|亲密|亲密度|信任度)\s*-?\d+(?:\.\d+)?\s*\/\s*100/,
	],
	// 后台提示词里的分节标题。整段被顺手抄进回复时，这些标题是最好认的记号：
	// 「【这些别学】」「【真人怎么说的】」「（现在是 2026-12-14 22:44 周一）」。
	block: [
		/【(?:这些别学|真人怎么说的|本条请求来源|当前本机时间|现在做|可以从这些方向里想|你心里还惦记着|你之前在这个聊天里主动说过|最近你看到的|最近你已经主动说过|为什么是这件事|这次先冒出来的目标假设|重要状态|此刻身体与作息体感|你自己的见闻)[^】]{0,12}】/,
		/【目的】[\s\S]{0,120}?【需求】/,
		/[(（]现在是\s*20\d\d[-\/年]\d{1,2}[-\/月]\d{1,2}/,
		/\[memsearch\]|内部备忘/,
	],
	// 系统提示、人设文件这些名字本身就是内部的东西。
	meta: [
		/系统提示|提示词|人设设定|人设文件|规则里说|规则第\s*\d+\s*条|API\.md|plugin\.json|config\.json|modules-data/i,
	],
	// 报错原文，连堆栈一起。给外人看见等于把本机结构贴出去。
	stack: [
		/\b(?:TypeError|ReferenceError|SyntaxError|RangeError|URIError|ENOENT|EACCES|ECONNREFUSED|ECONNRESET|ERR_[A-Z_]+)\b/,
		/Cannot read propert(?:y|ies)/i,
		/\bis not a function\b/,
		/at\s+[^\n()]{0,60}\([^\s()]+:\d+:\d+\)/,
		/at\s+node:internal/,
		/\bUnhandledPromiseRejection\b/,
	],
}

/** 把设置里那几行关键词也当成规则，一行一个，长的先试。 */
function extraRules(extra) {
	const words = String(extra ?? '')
		.split(/\r?\n/)
		.map((s) => s.trim())
		.filter((s) => s.length >= 2)
		.sort((a, b) => b.length - a.length)
		.slice(0, 200)
	return words.map((w) => new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'))
}

/** 这段文字命中的是哪几类（去重、按固定顺序）。off 里的类别不查。 */
export function analyze(text, { off = [], extra = '' } = {}) {
	if (typeof text !== 'string' || !text.trim()) return []
	const plain = text.normalize('NFKC').replace(/\p{Cf}/gu, '')
	const skipped = new Set(off)
	const hits = []
	for (const key of ALL) {
		if (skipped.has(key)) continue
		if (RULES[key].some((re) => re.test(plain))) hits.push(key)
	}
	if (extraRules(extra).some((re) => re.test(plain))) hits.push('extra')
	return hits
}

/** 命中时拿去写日志的一小段，别把整句话抄进日志。 */
export function excerpt(text, limit = 30) {
	const s = String(text ?? '').replace(/\s+/g, ' ').trim();
	return s.length > limit ? `${s.slice(0, limit)}…` : s;
}
