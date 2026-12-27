import { useEffect, useRef, useState } from 'react'
import type { Attachment, Catalog, Folder, Line, Project, Repository, SendMode, Thread, Update } from '../shared/protocol'
import { connect, notify, request } from './bridge'
import { readArchive, sessionLists, updateArchive, worktreeForArchive } from './sessionArchive'

export type Workspace = 'worktree' | 'chat' | 'local'

export interface Task extends Thread {
  workspace?: Workspace // Explicit draft choice; otherwise use the project's default.
  creatingWorktree?: boolean
  lines?: Line[]
  version?: string
  model?: string
  level?: string
  draft?: string
  files?: Attachment[]
  running?: string
  sendMode?: SendMode
  queue?: Extract<Update, { type: 'queue' }>
  partial?: string
  error?: string
  loading?: boolean
  unread?: boolean
}

export const nameOf = (path: string) => path.split('/').filter(Boolean).pop() || path
export const reason = (e: unknown) => e instanceof Error ? e.message : String(e)
export const isDraft = (task: Task) => task.updated === 0
export const canArchive = (task: Task) => !isDraft(task) && !task.running && !task.draft && !task.files?.length

function fresh(cwd: Folder, workspace?: Workspace): Task {
  const prefix = cwd === null ? 'pine-chat-' : workspace === 'chat' ? 'pine-ask-' : 'pine-task-'
  return {
    id: prefix + crypto.randomUUID(), cwd, workspace, updated: 0, pine: true,
    title: cwd === null || workspace === 'chat' ? 'New chat' : 'New task', lines: [],
  }
}

function applyUpdate(task: Task, event: Update): Partial<Task> {
  if (event.type === 'delta') return { partial: (task.partial ?? '') + event.text }
  if (event.type === 'worktree') return {
    cwd: event.cwd, creatingWorktree: false, running: task.running === 'Stopping' ? 'Stopping' : 'Starting Pi',
  }
  if (event.type === 'status') return task.running === 'Stopping' ? {} : { running: event.text }
  if (event.type === 'title') return { title: event.text, updated: Date.now() }
  if (event.type === 'queue') return { queue: event }
  const { line } = event
  const lines = [...(task.lines ?? [])]
  if (line.role === 'tool' && line.output !== undefined) {
    const i = lines.findLastIndex(item => item.role === 'tool' && item.callId === line.callId)
    const existing = lines[i]
    if (existing?.role === 'tool') {
      lines[i] = { ...line, args: existing.args }
      return { lines }
    }
  }
  lines.push(line)
  return { lines, partial: '' }
}

export function usePine(pinned: string[]) {
  const [first] = useState(() => fresh(null))
  const [tasks, setTasks] = useState<Record<string, Task>>({ [first.id]: first })
  const [archivedIds, setArchivedIds] = useState(readArchive)
  const [active, setActive] = useState(first.id)
  const selected = useRef(active)
  const [catalog, setCatalog] = useState<Catalog>()
  const [projects, setProjects] = useState<Record<string, Project>>({})
  const [revision, checkHistory] = useState(0)
  const [loading, setLoading] = useState(true)
  const [fatal, setFatal] = useState('')
  const [error, setError] = useState('')
  const task = tasks[active]
  const { sessions, archived } = sessionLists(tasks, archivedIds)

  function patch(id: string, changes: Partial<Task> | ((old: Task) => Partial<Task>)) {
    setTasks(all => {
      const old = all[id]
      if (!old) return all
      return { ...all, [id]: { ...old, ...(typeof changes === 'function' ? changes(old) : changes) } }
    })
  }

  const projectOf = (cwd: string) => projects[cwd]?.root ?? cwd
  function worktreeOf(t: Task) {
    const project = t.cwd ? projects[t.cwd] : undefined
    if (project?.worktree) return { path: project.worktree, label: project.branch ?? nameOf(project.worktree) }
  }

  function syncBranches(trees: Repository['trees']) {
    // Git lists the main checkout first, even when refreshing from a linked worktree.
    const root = trees[0]?.path
    const branches = new Map(trees.map(tree => [tree.path, tree.branch]))
    setProjects(old => {
      const next = { ...old }
      for (const [cwd, project] of Object.entries(old)) {
        if (project.root !== root || !project.worktree) continue
        next[cwd] = { ...project, branch: branches.get(project.worktree) }
      }
      return next
    })
  }

  function worktreeRemoved(path: string) {
    setProjects(old => Object.fromEntries(Object.entries(old).map(([cwd, project]) =>
      [cwd, project.worktree === path ? { ...project, branch: undefined } : project])))
  }

  async function resolveProjects(paths: string[]) {
    const info = await request('projects', [...new Set(paths)])
    setProjects(old => ({ ...old, ...info }))
  }

  async function refresh() {
    setLoading(true)
    const started = Date.now()
    try {
      await Promise.all([
        request('catalog', null).then(setCatalog),
        request('list', null).then(async threads => {
          await resolveProjects([...pinned, ...threads.flatMap(t => t.cwd ? [t.cwd] : [])])
          checkHistory(v => v + 1)
          setTasks(previous => {
            const next: Record<string, Task> = {}
            for (const t of threads) {
              const prior = previous[t.id]
              next[t.id] = prior?.running || (prior && prior.updated >= started)
                ? prior
                : { ...prior, ...t, lines: prior?.draft || t.id === selected.current ? prior?.lines : undefined }
            }
            for (const t of Object.values(previous)) {
              if (!next[t.id] && (isDraft(t) || t.running || t.updated >= started || t.id === selected.current || t.error)) next[t.id] = t
            }
            return next
          })
        }),
      ])
    } catch (e) {
      setError(reason(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    connect(event => {
      if (event.type === 'worktree') setProjects(old => ({ ...old, [event.cwd]: event.project }))
      patch(event.id, old => applyUpdate(old, event))
    }, setFatal).then(refresh).catch(e => setFatal(reason(e)))
  }, [])

  // A Pi CLI process may append an answer after we displayed its tool calls.
  // Check only the visible, idle session. An unchanged check returns no transcript.
  const watchId = (task.loading || task.version) && !task.running && !task.error ? active : null
  useEffect(() => {
    if (!watchId) return
    const id = watchId
    let version = task.lines ? task.version : undefined
    let disposed = false
    let pending = false
    async function sync() {
      if (pending || document.hidden) return
      pending = true
      try {
        const data = await request('history', { id, version })
        if (disposed || !data) return
        version = data.version
        patch(id, old => {
          if (old.running) return {}
          // Refresh persisted content, not a draft or a pending model selection.
          return old.lines
            ? { lines: data.lines, version: data.version, loading: false }
            : { ...data, loading: false }
        })
      } catch (e) {
        if (!disposed && !version) patch(id, { loading: false, error: reason(e) })
      } finally {
        pending = false
      }
    }
    void sync()
    const timer = window.setInterval(sync, 1500)
    window.addEventListener('focus', sync)
    return () => {
      disposed = true
      window.clearInterval(timer)
      window.removeEventListener('focus', sync)
    }
  }, [watchId, revision])

  function select(id: string) {
    if (id !== active && isDraft(task) && !task.draft && !task.files?.length) {
      setTasks(all => {
        const next = { ...all }
        delete next[active]
        return next
      })
    }
    setActive(id)
    selected.current = id
    setError('')
  }

  function openTask(t: Task) {
    select(t.id)
    patch(t.id, { unread: false, loading: !t.lines, error: t.lines ? t.error : undefined })
    if (t.id === active) checkHistory(v => v + 1)
  }

  function newTask(cwd: Folder, moveDraft = false, workspace?: Workspace) {
    if (cwd && moveDraft && isDraft(task) && task.workspace === 'chat') workspace ??= 'chat'
    const t = fresh(cwd, workspace)
    if (cwd && !projects[cwd]) void resolveProjects([cwd]).catch(e => setError(reason(e)))
    if (moveDraft && isDraft(task)) {
      Object.assign(t, { draft: task.draft, files: task.files, model: task.model, level: task.level })
    }
    setTasks(all => {
      const copy = { ...all, [t.id]: t }
      if (isDraft(task) && moveDraft) delete copy[active]
      return copy
    })
    select(t.id)
  }

  function setArchived(t: Task, archive: boolean) {
    const current = tasks[t.id]
    if (!current || (archive && !canArchive(current))) return false
    try {
      setArchivedIds(updateArchive(archivedIds, t.id, archive))
    } catch (e) {
      setError('Could not update archived sessions: ' + reason(e))
      return false
    }
    if (!archive) openTask(current)
    else if (t.id === active) newTask(null)
    return true
  }

  const models = catalog?.models ?? []
  const model = models.find(m => m.key === task.model) ?? models.find(m => m.key === catalog?.defaultModel)
  const level = [task.level, catalog?.defaultLevel, 'medium'].find(l => l && model?.levels.includes(l)) ?? model?.levels[0] ?? 'off'

  async function send(workspace?: Workspace) {
    if (task.creatingWorktree || (isDraft(task) && task.cwd && !workspace)) return
    const text = task.draft?.trim() ?? ''
    const attachments = task.files ?? []
    if (!model || !task.lines || task.running === 'Stopping' || (!text && !attachments.length)) return
    if (attachments.some(f => f.mime.startsWith('image/')) && !model.images) {
      setError('Select an image-capable model to use these attachments.')
      return
    }
    const { id, cwd } = task
    const newWorktree = isDraft(task) && workspace === 'worktree'
    const mode = task.sendMode ?? 'steer'
    const restore = (old: Task): Partial<Task> => ({
      ...(!task.running && { running: undefined, queue: undefined, sendMode: undefined }),
      // Until Git succeeds, stopping or failing leaves a retryable worktree draft.
      ...(old.creatingWorktree && { updated: 0, creatingWorktree: false, workspace: 'worktree' }),
      draft: old.draft || text, files: old.files?.length ? old.files : attachments,
    })
    // Pi emits each user line when delivered, which may be after later steering messages.
    patch(id, {
      draft: '', files: [], sendMode: undefined, updated: Date.now(), error: undefined,
      ...(!task.running && {
        running: newWorktree ? 'Naming and creating worktree' : 'Starting Pi', creatingWorktree: newWorktree,
        partial: '', model: model.key, level,
      }),
    })
    setError('')
    try {
      const result = await request('prompt', { id, cwd, newWorktree, text, attachments, model: model.key, level, mode })
      if (!result) return
      patch(id, old => result.stopped && old.creatingWorktree ? restore(old) : ({
        running: undefined, queue: undefined, sendMode: undefined, partial: '', unread: selected.current !== id,
        title: result.title || old.title, updated: Date.now(), version: result.version ?? old.version,
        lines: result.stopped ? [...old.lines!, { role: 'note', text: 'Stopped' }] : old.lines,
      }))
      if (!result.stopped && (selected.current !== id || !document.hasFocus())) {
        notify(cwd ? nameOf(cwd) + ' · Task finished' : 'Pine · Reply ready', result.title || task.title).catch(() => {})
      }
    } catch (e) {
      patch(id, old => ({ ...restore(old), error: reason(e), unread: selected.current !== id }))
    }
  }

  function stop() {
    if (!task.running) return
    patch(active, { running: 'Stopping' })
    request('stop', active).catch(e => setError(reason(e)))
  }

  return {
    task, sessions, archived, model, models, catalog, level, loading, fatal, error,
    update: (changes: Partial<Task>) => patch(active, changes),
    archiveTree: (t: Task) => worktreeForArchive(t, sessions, projects), worktreeRemoved,
    refresh, newTask, openTask, setArchived, send, stop, setError, projectOf, worktreeOf, syncBranches,
  }
}

export type Pine = ReturnType<typeof usePine>
