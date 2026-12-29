import type { Folder, Project } from '../shared/protocol'
import type { Task } from './usePine'

const storageKey = 'pine.archivedSessions'
const worktreeKey = 'pine.worktreeOnArchive'

export type WorktreeChoice = 'ask' | 'keep' | 'delete'
export type ArchiveWorktree = { root: string; path: string; branch: string }

export function readWorktreeChoice(): WorktreeChoice {
  try {
    const choice = localStorage.getItem(worktreeKey)
    if (choice === 'keep' || choice === 'delete') return choice
  } catch { /* Never infer permission to delete from a storage error. */ }
  return 'ask'
}

export function writeWorktreeChoice(choice: WorktreeChoice) {
  if (choice === 'ask') localStorage.removeItem(worktreeKey)
  else localStorage.setItem(worktreeKey, choice)
}

export function worktreeForArchive(task: Task, sessions: Task[], projects: Record<string, Project>): ArchiveWorktree | undefined {
  const project = task.cwd ? projects[task.cwd] : undefined
  // Missing or pruned checkouts can have a display group but no live branch.
  if (!project?.worktree || !project.branch || project.branch === 'Detached HEAD') return
  const { root, worktree: path, branch } = project
  if (path === root || sessions.some(other => other.id !== task.id && other.cwd && (
    projects[other.cwd]?.worktree === path || other.cwd === path || other.cwd.startsWith(path + '/')
  ))) return
  return { root, path, branch }
}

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
    else if (task.updated === 0) sessions.unshift(task) // Drafts arrive in creation order, oldest first.
    else sessions.push(task)
  }
  return { sessions, archived }
}

// Append archive-only roots to the sidebar without adding them to Search or the composer.
export function sidebarHistory(folders: string[], archived: Task[], projectOf: (cwd: string) => string) {
  const roots = new Set(folders)
  const archives = new Map<Folder, Task[]>()
  for (const task of archived) {
    const root = task.cwd === null ? null : projectOf(task.cwd)
    if (root !== null) roots.add(root)
    const group = archives.get(root)
    if (group) group.push(task)
    else archives.set(root, [task])
  }
  return { folders: [...roots], archives }
}
