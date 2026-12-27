import type { Thread } from '../shared/protocol.js'
import { pi } from './sdk.js'

// Pi's listAll builds full searchable transcripts. Keep those temporary
// allocations off the agent event loop and release the heap after indexing.
const sessions = await pi.SessionManager.listAll()
const customDir = process.argv[2]
if (customDir) sessions.push(...await pi.SessionManager.listAll(customDir))
const index = new Map<string, Thread & { path: string }>()
for (const s of sessions) {
  index.set(s.id, {
    id: s.id, path: s.path,
    cwd: s.id.startsWith('pine-chat-') ? null : s.cwd,
    title: (s.name || s.firstMessage || 'Untitled').replace(/\s+/g, ' ').trim().slice(0, 100),
    updated: s.modified.getTime(), pine: s.id.startsWith('pine-'),
  })
}
process.send!([...index.values()].sort((a, b) => b.updated - a.updated))
