import { pineSessionKind, type SideAnchor } from '../shared/protocol.js'

export const sideChatType = 'pine-side-chat'

// Only return the anchor, never the saved model context or arbitrary session metadata.
export function sideAnchor(value: unknown): SideAnchor | undefined {
  if (!value || typeof value !== 'object') return
  const { parentId, message, role, start, text } = value as SideAnchor
  if (typeof parentId !== 'string' || !pineSessionKind(parentId) || (role !== 'user' && role !== 'assistant') ||
      !Number.isSafeInteger(message) || message < 0 || !Number.isSafeInteger(start) || start < 0 ||
      typeof text !== 'string' || !text.trim()) return
  return { parentId, message, role, start, text }
}
