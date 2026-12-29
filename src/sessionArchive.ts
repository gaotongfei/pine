import type { Folder, Project } from '../shared/protocol'
import type { Task } from './usePine'

const storageKey = 'pine.archivedSessions'
const starredKey = 'pine.starredSessions'
const removedKey = 'pine.removedProjects'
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

function readSet(key: string): Set<string> {
  try {
    const values = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (Array.isArray(values)) return new Set(values.filter(value => typeof value === 'string'))
  } catch { /* If storage is unavailable or malformed, show all history. */ }
  return new Set()
}

export const readArchive = () => readSet(storageKey)
export const readStarred = () => readSet(starredKey)
export const readRemovedProjects = () => readSet(removedKey)

function updateSet(key: string, ids: ReadonlySet<string>, id: string, include: boolean) {
  const next = new Set(ids)
  if (include) next.add(id)
  else next.delete(id)
  if (next.size) localStorage.setItem(key, JSON.stringify([...next]))
  else localStorage.removeItem(key)
  return next
}

export function updateArchive(ids: ReadonlySet<string>, id: string, archived: boolean) {
  return updateSet(storageKey, ids, id, archived)
}

export function toggleStar(ids: ReadonlySet<string>, id: string) {
  return updateSet(starredKey, ids, id, !ids.has(id))
}

export function projectRemoval(root: string, pinned: string[], history: ReturnType<typeof sessionLists>, projectOf: (cwd: string) => string) {
  const inProject = (t: Task) => t.cwd !== null && projectOf(t.cwd) === root
  const members = history.sessions.filter(inProject)
  const blocked = members.some(t => t.running || t.question) ? 'Finish or stop the running tasks in this project first.'
    : members.some(t => t.draft || t.files?.length) ? 'Send or clear unsent messages and attachments in this project first.' : ''
  return {
    root, blocked, hasArchive: history.archived.some(inProject),
    pinned: pinned.filter(path => projectOf(path) !== root),
    ids: members.filter(t => t.updated !== 0).map(t => t.id),
    drafts: members.filter(t => t.updated === 0).map(t => t.id),
  }
}

export type ProjectRemoval = ReturnType<typeof projectRemoval>

// Project removal only changes Pine's lists, never the worktrees or transcripts.
export function saveProjectRemoval(plan: ProjectRemoval, archived: ReadonlySet<string>, removed: ReadonlySet<string>) {
  if (plan.blocked) throw new Error(plan.blocked)
  const ids = new Set([...archived, ...plan.ids])
  const roots = new Set(removed)
  if (plan.ids.length || plan.hasArchive) roots.add(plan.root)
  // Keep pins and archive visibility in sync if storage fills up mid-update.
  const written = new Map<string, string | null>()
  try {
    for (const [key, values] of [['projects', plan.pinned], [removedKey, [...roots]], [storageKey, [...ids]]] as const) {
      const before = localStorage.getItem(key)
      const after = JSON.stringify(values)
      if (before === after) continue
      localStorage.setItem(key, after)
      written.set(key, before)
    }
  } catch (e) {
    for (const [key, value] of [...written].reverse()) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
    throw e
  }
  return { ids, roots }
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

// Reopening a removed folder makes its archive reachable again without restoring any sessions.
export function sidebarHistory(folders: string[], archived: Task[], projectOf: (cwd: string) => string, removed?: ReadonlySet<string>) {
  const roots = new Set(folders)
  const archives = new Map<Folder, Task[]>()
  for (const task of archived) {
    const root = task.cwd === null ? null : projectOf(task.cwd)
    if (root !== null && !removed?.has(root)) roots.add(root)
    const group = archives.get(root)
    if (group) group.push(task)
    else archives.set(root, [task])
  }
  return { folders: [...roots], archives }
}
