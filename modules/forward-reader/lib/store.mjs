// 还没展开的转发：按聊天记一批，等下一轮「交给她的内容」里出现 [合并转发] 时用掉。
//
// 只在内存里，不落盘；超过缓存时间就丢掉（转发 ID 过期之后也拉不到了）。

export function createStore({ ttlMs, maxPerChat = 5 }) {
  const chats = new Map()

  const prune = () => {
    const deadline = Date.now() - ttlMs()
    for (const [chatId, list] of chats) {
      const kept = list.filter((batch) => batch.at >= deadline)
      if (kept.length) chats.set(chatId, kept)
      else chats.delete(chatId)
    }
  }

  const listOf = (chatId) => chats.get(String(chatId || '')) || []

  return {
    push(chatId, refs) {
      prune()
      const key = String(chatId || '')
      const list = chats.get(key) || []
      const batch = { at: Date.now(), refs: refs.slice(), used: false, failed: false }
      list.push(batch)
      while (list.length > maxPerChat) list.shift()
      chats.set(key, list)
      return batch
    },

    /** 最近一批还没展开的；给他一个 chatId 就只在这个聊天里找。 */
    take(chatId) {
      prune()
      if (!chatId) {
        let newest = null
        for (const list of chats.values()) {
          for (const batch of list) if (!batch.used && (!newest || batch.at > newest.at)) newest = batch
        }
        return newest
      }
      const list = listOf(chatId)
      for (let i = list.length - 1; i >= 0; i--) if (!list[i].used) return list[i]
      return null
    },

    /** 最近一批（不管用没用），给 /转发 和工具回看用。 */
    latest(chatId) {
      prune()
      const list = listOf(chatId)
      return list[list.length - 1] || null
    },

    mark(batch, patch) {
      if (batch) Object.assign(batch, patch)
    },

    pendingCount(chatId) {
      prune()
      return listOf(chatId).filter((batch) => !batch.used).length
    },
  }
}
