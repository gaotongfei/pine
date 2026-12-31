import type { SessionManager } from '@earendil-works/pi-coding-agent'
import { pineSessionKind, type SideAnchor } from '../shared/protocol.js'

export const sideChatType = 'pine-side-chat'

// Only return the anchor, never the saved model context or arbitrary session metadata.
export function sideAnchor(value: unknown): SideAnchor | undefined {
  if (!value || typeof value !== 'object') return
  const { parentId, message, messageId, streamId, role, start, text } = value as SideAnchor
  if (typeof parentId !== 'string' || !pineSessionKind(parentId) || (role !== 'user' && role !== 'assistant') ||
      !Number.isSafeInteger(message) || message < 0 || !Number.isSafeInteger(start) || start < 0 ||
      (messageId !== undefined && (typeof messageId !== 'string' || !messageId)) ||
      (streamId !== undefined && (role !== 'assistant' || typeof streamId !== 'string' || !streamId)) ||
      typeof text !== 'string' || !text.trim()) return
  return { parentId, message, messageId, streamId, role, start, text }
}

// Pi saves the assistant entry only at message_end. Pin the branch to the preceding
// message meanwhile, ignoring metadata (e.g. a title may arrive during the stream).
export function replyStream(manager: SessionManager, afterId: string | null, timestamp: number) {
  while (afterId) {
    const entry = manager.getEntry(afterId)
    if (!entry) return
    if (entry.type === 'message') return { id: `${entry.id}:${timestamp}`, afterId: entry.id }
    afterId = entry.parentId
  }
}

export function beforeSelection(parent: SessionManager, anchor: SideAnchor, live?: ReturnType<typeof replyStream>) {
  let id = anchor.messageId
  if (!id && anchor.streamId) {
    if (live?.id === anchor.streamId) return { entries: parent.getBranch(live.afterId), anchor }
    // The reply finished while the side question was being composed. Never guess
    // between sibling replies or use the current leaf as a substitute.
    const matches = parent.getEntries().filter(e => e.type === 'message' && e.message.role === 'assistant' &&
      replyStream(parent, e.parentId, e.message.timestamp)?.id === anchor.streamId)
    if (matches.length === 1) id = matches[0].id
  }
  const entries = id ? parent.getBranch(id) : []
  const source = entries.pop()
  if (source?.type !== 'message' || source.id !== id || source.message.role !== anchor.role) {
    throw new Error('The original conversation has changed. Select the text again.')
  }
  return { entries, anchor: { ...anchor, messageId: source.id } }
}
