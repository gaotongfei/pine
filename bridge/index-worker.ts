import { isSideChat, pineSessionKind, type SideAnchor, type Thread } from '../shared/protocol.js'
import { sideAnchor, sideChatType } from './sideChat.js'
import { pi } from './sdk.js'

const sessionDir = process.env.PINE_INDEX_SESSION_DIR
if (!sessionDir) throw new Error('Missing Pine session directory.')
// Pi's listAll builds full searchable transcripts. Keep those temporary
// allocations off the agent event loop and release the heap after indexing.
const sessions = await pi.SessionManager.listAll(sessionDir)
const index = new Map<string, Thread & { path: string }>()
for (const s of sessions) {
  let side: SideAnchor | undefined
  if (isSideChat(s.id)) {
    try {
      const entry = pi.SessionManager.open(s.path).getEntries().find(e => e.type === 'custom_message' && e.customType === sideChatType)
      if (entry?.type === 'custom_message') side = sideAnchor(entry.details)
    } catch { /* A missing or unreadable child must not break the rest of history. */ }
    if (!side) continue
  }
  const kind = pineSessionKind(side?.parentId ?? s.id)
  if (!kind) continue
  index.set(s.id, {
    id: s.id, path: s.path, side,
    cwd: kind === 'chat' ? null : s.cwd,
    title: (s.name || s.firstMessage || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 100),
    updated: s.modified.getTime(),
  })
}
process.send!([...index.values()].sort((a, b) => b.updated - a.updated))
