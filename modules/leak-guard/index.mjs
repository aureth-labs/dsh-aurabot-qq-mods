// 内部推理外泄过滤 —— 在最后发往 QQ 的那一道口子上兜一层。
//
// 模型偶尔会把后台的话顺手写进回复：「用户说：…」「我需要保持冷淡」「好感度15/100」，
// 插件报错也会被原样念出来。这些都不是她要说的内容，被打出来既糊又露底。
// 别的模块管得住「她的回复」，管不住插件自己直接发的；`send` 事件是唯一全经过的口子。
//
// 不联网、不读文件、不改配置；只在发出去之前看一眼，删掉中招的那几条。

import { filterMessage, inScope } from './lib/apply.mjs'
import { ALL, excerpt } from './lib/patterns.mjs'

const RULE = '【别把里面的话说出来】'
	+ '聊天里只写对方会看到的话：不要复述「用户说…」这类后台原话，'
	+ '不要报好感度、信赖、心情之类的内部数值，也不要把插件的报错原文或堆栈贴出去。'
	+ '被问到自己是怎么想的，用自己的话说个大概就行；不确定就说不记得。'

export default {
	id: 'leak-guard',
	name: '内部推理外泄过滤',
	version: '0.1.1',
	api: 1,
	description: '发出去之前把「用户说…」「我需要保持冷淡」「好感度15/100」和插件报错原句拦掉，只删中招的那一段。',
	defaults: {
		on: true,
		mode: 'strip',
		dryRun: false,
		off: '',
		extra: '',
		chats: '',
		logHit: true,
	},
	settings: [
		{ key: 'on', label: '开着', type: 'switch', hint: '关掉就什么都不拦' },
		{
			key: 'mode',
			label: '怎么处理',
			type: 'select',
			options: [
				{ value: 'strip', label: '只删中招的那一段' },
				{ value: 'block', label: '整条不发' },
			],
			hint: '默认只删中招的那一段，剩下的照发',
		},
		{ key: 'dryRun', label: '只记日志不拦', type: 'switch', hint: '先看看会命中什么，再决定拦不拦' },
		{ key: 'off', label: '不管哪几类', type: 'text', hint: `用逗号隔开，可选：${ALL.join(' / ')}` },
		{ key: 'extra', label: '另外要拦的关键词', type: 'textarea', hint: '一行一个，按原样比对，不分大小写' },
		{ key: 'chats', label: '只在哪些聊天生效', type: 'textarea', hint: '一行一个 chatId（group:123456 / private:123456）；留空是全部' },
		{ key: 'logHit', label: '命中时记一条日志', type: 'switch', hint: '日志里只放开头一小段' },
	],
	setup(api) {
		api.rule(() => RULE)

		let lastLogAt = 0
		let lastLogKey = ''

		const note = (chatId, hits, dropped) => {
			const s = api.settings()
			if (!s.logHit) return
			const key = `${chatId}|${hits.join(',')}`
			const now = Date.now()
			// 同一个聊天里同类命中会连着来，别把日志刷满。
			if (key === lastLogKey && now - lastLogAt < 30_000) return
			lastLogKey = key
			lastLogAt = now
			api.log.info(`内部推理外泄过滤：${chatId} 命中 ${hits.join('、')}，丢了 ${dropped} 段`)
		}

		api.on('send', (message, info = {}) => {
			const s = api.settings()
			if (!s.on) return
			if (!inScope(info.chatId, s.chats)) return

			const opts = {
				mode: s.mode,
				off: String(s.off || '').split(/[\s,，]+/).filter(Boolean),
				extra: s.extra,
				note: info.note,
			}
			const result = filterMessage(message, opts)
			if (!result.hits.length) return
			if (s.dryRun) {
				if (s.logHit) api.log.info(`内部推理外泄过滤（试运行）：${info.chatId} 会命中 ${result.hits.join('、')}，本该丢 ${result.dropped} 段`)
				return
			}
			note(info.chatId, result.hits, result.dropped)
			return result.block ? null : result.segments
		})

		return { excerpt }
	},
}
