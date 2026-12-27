import type { DatabaseSync } from 'node:sqlite'
import type { MessageHit } from '../shared/protocol.js'
import { searchTerms, termPattern } from '../shared/search.js'

type Candidate = { hit: MessageHit; exact: boolean; rank: number; timestamp: number }

// SQLite's default FTS5 rank is BM25: lower is better.
function compare(a: Candidate, b: Candidate) {
  return Number(b.exact) - Number(a.exact) || a.rank - b.rank || b.timestamp - a.timestamp || b.hit.message - a.hit.message
}

export function findHits(db: DatabaseSync, query: string): MessageHit[] {
  const terms = searchTerms(query)
  if (!terms.length || query.includes('\0')) return []
  const phrase = termPattern([terms.join(' ')])
  const keyword = termPattern(terms)
  const short: RegExp[] = []
  const indexed: string[] = []
  for (const term of terms) {
    // Trigrams count Unicode code points. Check shorter terms literally, only
    // scanning all messages when there isn't a longer term to narrow the set.
    if (Array.from(term).length < 3) short.push(termPattern([term]))
    else indexed.push('"' + term.replaceAll('"', '""') + '"')
  }
  const rows = indexed.length ? db.prepare(`
    SELECT m.session, m.message, m.role, m.text, m.timestamp, f.rank
    FROM messages_fts f JOIN messages m ON m.rowid = f.rowid
    WHERE messages_fts MATCH ?
  `).iterate(indexed.join(' AND ')) : db.prepare('SELECT *, 0 AS rank FROM messages').iterate()

  const best = new Map<string, Candidate>()
  for (const row of rows) {
    const text = row.text as string
    if (!short.every(pattern => pattern.test(text))) continue
    const exact = phrase.exec(text)
    const found = exact ?? keyword.exec(text)
    if (!found) continue
    const start = found.index
    const end = start + Math.min(found[0].length, 72)
    const hit: MessageHit = {
      id: row.session as string, message: row.message as number, role: row.role as MessageHit['role'],
      before: (start > 24 ? '…' : '') + text.slice(Math.max(0, start - 24), start),
      match: text.slice(start, end),
      after: text.slice(end, end + 60) + (end + 60 < text.length ? '…' : ''),
    }
    const candidate = { hit, exact: !!exact, rank: row.rank as number, timestamp: row.timestamp as number }
    const prior = best.get(hit.id)
    if (!prior || compare(candidate, prior) < 0) best.set(hit.id, candidate)
  }
  return [...best.values()].sort(compare).map(candidate => candidate.hit)
}
