import type { Folder, Project } from '../shared/protocol'
import type { request as bridgeRequest } from './bridge'
import type { Pine, Task } from './usePine'

const legacyKey = 'pine.archivedSessions'
const removedKey = 'pine.removedProjects'
const worktreeKey = 'pine.worktreeOnArchive'
const reason = (e: unknown) => e instanceof Error ? e.message : String(e)

export const canArchive = (task: Task) => task.updated !== 0 && !task.running && !task.question && !task.draft && !task.files?.length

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

export function readRemovedProjects(): Set<string> {
  try {
    const values = JSON.parse(localStorage.getItem(removedKey) ?? '[]')
    if (Array.isArray(values)) return new Set(values.filter(value => typeof value === 'string'))
  } catch { /* If storage is unavailable or malformed, show all history. */ }
  return new Set()
}

// Each webview origin gets one import. A failed merge leaves the source intact for retry.
async function migrateArchive(request: typeof bridgeRequest, error: (message: string) => void) {
  const raw = localStorage.getItem(legacyKey)
  if (raw === null) return
  const ids = JSON.parse(raw)
  if (!Array.isArray(ids)) throw new Error(`Expected a session ID list in ${legacyKey}.`)
  const merge = ids.filter(id => typeof id === 'string' && id.length > 0)
  const saved = await request('updateArchive', { merge })
  try {
    if (localStorage.getItem(legacyKey) === raw) localStorage.removeItem(legacyKey)
  } catch (e) {
    error(`Sessions migrated, but could not clear ${legacyKey}: ${reason(e)}`)
  }
  return saved
}

export function createSessionArchive(request: typeof bridgeRequest, apply: (ids: Set<string>) => void, error: (message: string) => void) {
  let initialized = false
  async function load() {
    if (!initialized) {
      try {
        const saved = await migrateArchive(request, error)
        initialized = true
        if (saved) return saved
      } catch (e) {
        error('Could not migrate archived sessions: ' + reason(e))
      }
    }
    return request('readArchive', null)
  }

  // Serialize requests, not just replies: a focus read must not race a pending write.
  let pending: Promise<Set<string> | undefined> = Promise.resolve(undefined)
  function run(action: string, operation: () => Promise<string[]>) {
    pending = pending.then(async () => {
      try {
        const ids = new Set(await operation())
        apply(ids)
        return ids
      } catch (e) {
        error(`Could not ${action} archived sessions: ${reason(e)}`)
      }
    })
    return pending
  }
  return {
    refresh: () => run('load', load),
    update: (id: string, archived: boolean) => run('update', () => request('updateArchive', { id, archived })),
    merge: (ids: string[]) => run('update', () => request('updateArchive', { merge: ids })),
  }
}

export async function archiveSession(pine: Pick<Pine, 'setArchived' | 'archiveTree' | 'setError'>, task: Task,
  tree: ArchiveWorktree | undefined, choice: WorktreeChoice, remember: boolean, remove: (tree: ArchiveWorktree) => void) {
  const saved = await pine.setArchived(task, true)
  if (!saved?.has(task.id) || !tree) return
  if (remember) {
    try { writeWorktreeChoice(choice) }
    catch (e) { pine.setError('Could not save your worktree preference: ' + reason(e)) }
  }
  if (choice !== 'delete') return
  // Another instance may have restored a sibling in this checkout since confirmation.
  const current = pine.archiveTree(task, saved)
  if (current?.path !== tree.path || current.branch !== tree.branch || current.root !== tree.root) {
    pine.setError('Session archived. The worktree changed and was not deleted.')
    return
  }
  remove(tree)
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
export async function saveProjectRemoval(plan: ProjectRemoval, removed: ReadonlySet<string>, merge: ReturnType<typeof createSessionArchive>['merge']) {
  if (plan.blocked) throw new Error(plan.blocked)
  const roots = new Set(removed)
  if (plan.ids.length || plan.hasArchive) roots.add(plan.root)
  // Stage local preferences first so a failed write never requires undoing another build's archive changes.
  const written = new Map<string, string | null>()
  let saved = false
  try {
    for (const [key, values] of [['projects', plan.pinned], [removedKey, [...roots]]] as const) {
      const before = localStorage.getItem(key)
      const after = JSON.stringify(values)
      if (before === after) continue
      localStorage.setItem(key, after)
      written.set(key, before)
    }
    if (plan.ids.length && !await merge(plan.ids)) return
    saved = true
    return roots
  } finally {
    if (!saved) for (const [key, value] of [...written].reverse()) {
      if (value === null) localStorage.removeItem(key)
      else localStorage.setItem(key, value)
    }
  }
}

export function sessionLists(tasks: Record<string, Task>, ids: ReadonlySet<string>) {
  const sessions: Task[] = []
  const archived: Task[] = []
  for (const task of Object.values(tasks).sort((a, b) => b.updated - a.updated)) {
    // An archive from another build must not hide local drafts or running tasks.
    if (ids.has(task.id) && canArchive(task)) archived.push(task)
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
