// 在最后一道口子上决定这条消息怎么处理：整条不发、只去掉中招的那几段、还是原样放过。
// 纯函数，不碰 api，测试里直接喂消息段。

import { analyze } from './patterns.mjs'

const textOf = (seg) => (seg && seg.type === 'text' ? String(seg.data?.text ?? '') : '')

/**
 * @param {Array} segments OneBot 消息段
 * @param {object} opts { mode, off, extra, note }
 * @returns {{ block: boolean, segments?: Array, hits: string[], dropped: number }}
 */
export function filterMessage(segments, opts = {}) {
	const list = Array.isArray(segments) ? segments : []
	const mode = opts.mode === 'block' ? 'block' : 'strip'
	const hits = new Set()

	for (const seg of list) {
		for (const key of analyze(textOf(seg), opts)) hits.add(key)
	}
	// 语音的实际内容在备注里；备注中招就当这条语音也不该发。
	const noteHit = list.some((seg) => seg?.type === 'record') && analyze(String(opts.note ?? ''), opts).length > 0
	if (noteHit) hits.add('voice')

	if (hits.size === 0) return { block: false, segments: list, hits: [], dropped: 0 }
	if (mode === 'block') return { block: true, hits: [...hits], dropped: list.length }

	const kept = list.filter((seg) => {
		if (seg?.type === 'record' && noteHit) return false
		return !analyze(textOf(seg), opts).length
	})
	if (kept.length === 0) return { block: true, hits: [...hits], dropped: list.length }
	return { block: false, segments: kept, hits: [...hits], dropped: list.length - kept.length }
}

/** 设置里那几行「只在这些聊天生效」：空 = 全部。 */
export function inScope(chatId, chats) {
	const lines = String(chats ?? '')
		.split(/[\s,，]+/)
		.map((s) => s.trim())
		.filter(Boolean)
	if (!lines.length) return true
	const id = String(chatId ?? '')
	return lines.some((line) => line === id || id.endsWith(`:${line}`) || line === id.split(':').pop())
}
