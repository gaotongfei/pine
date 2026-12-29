import { pineSessionKind, type Thread } from '../shared/protocol.js'
import { pi } from './sdk.js'

const sessionDir = process.env.PINE_INDEX_SESSION_DIR
if (!sessionDir) throw new Error('Missing Pine session directory.')
// Pi's listAll builds full searchable transcripts. Keep those temporary
// allocations off the agent event loop and release the heap after indexing.
const sessions = await pi.SessionManager.listAll(sessionDir)
const index = new Map<string, Thread & { path: string }>()
for (const s of sessions) {
  const kind = pineSessionKind(s.id)
  if (!kind) continue
  index.set(s.id, {
    id: s.id, path: s.path,
    cwd: kind === 'chat' ? null : s.cwd,
    title: (s.name || s.firstMessage || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 100),
    updated: s.modified.getTime(),
  })
}
process.send!([...index.values()].sort((a, b) => b.updated - a.updated))
