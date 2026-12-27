import type { Task } from './usePine'

const storageKey = 'pine.archivedSessions'

// Pi owns the history. Pine only remembers which session IDs to hide.
export function readArchive(): Set<string> {
  try {
    const ids = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    if (Array.isArray(ids)) return new Set(ids.filter(id => typeof id === 'string'))
  } catch { /* If storage is unavailable or malformed, show all sessions. */ }
  return new Set()
}

export function updateArchive(ids: ReadonlySet<string>, id: string, archived: boolean) {
  const next = new Set(ids)
  if (archived) next.add(id)
  else next.delete(id)
  if (next.size) localStorage.setItem(storageKey, JSON.stringify([...next]))
  else localStorage.removeItem(storageKey)
  return next
}

export function sessionLists(tasks: Record<string, Task>, ids: ReadonlySet<string>) {
  const sessions: Task[] = []
  const archived: Task[] = []
  for (const task of Object.values(tasks).sort((a, b) => b.updated - a.updated)) {
    if (ids.has(task.id)) archived.push(task)
    else sessions.push(task)
  }
  return { sessions, archived }
}
