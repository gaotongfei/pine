import { statSync } from 'node:fs'
import type { AgentSession } from '@earendil-works/pi-coding-agent'

export function fileVersion(path: string) {
  const stat = statSync(path, { bigint: true })
  return [stat.ino, stat.size, stat.mtimeNs].join(':')
}

// Keep the search index and the transcript in the same message order. An
// image-only prompt gets a row, but a tool-only assistant turn does not.
export function conversationLine(message: AgentSession['messages'][number]) {
  const { role } = message
  if (role !== 'user' && role !== 'assistant') return
  const text = typeof message.content === 'string' ? message.content : message.content
    .filter(c => c.type === 'text').map(c => c.text).join(role === 'user' ? '\n' : '')
  if (role === 'user' || text) return { role, text }
}
