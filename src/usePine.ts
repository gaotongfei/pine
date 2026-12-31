import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Attachment, Folder, Line, Model, Project, Question, Repository, SendMode, Thread, Update } from '../shared/protocol'
import { notify, request } from './bridge'
import {
  canArchive, createSessionArchive, projectRemoval, readRemovedProjects, saveProjectRemoval, sessionLists, worktreeForArchive,
  type ProjectRemoval,
} from './sessionArchive'
import { parentTasks, sameSelection, type SideSelection, type SideTask } from './sideChats'
import { useRuntime } from './useRuntime'

export type Workspace = 'worktree' | 'chat' | 'local'

export interface Task extends Thread {
  sideChats?: SideTask[] // Derived for top-level sessions only.
  sidePrefix?: string // Snapshot of the rendered message before a new side chat's selection.
  workspace?: Workspace // Explicit draft choice; otherwise use the project's default.
  creatingWorktree?: boolean
  lines?: Line[]
  version?: string
  model?: string
  level?: string
  draft?: string
  nextStep?: Extract<Update, { type: 'nextStep' }>
  files?: Attachment[]
  running?: string
  sendMode?: SendMode
  queue?: Extract<Update, { type: 'queue' }>
  question?: Question & { draft?: string; sending?: boolean; error?: string }
  partial?: { role: 'assistant'; text: string; streamId?: string }
  error?: string
  loading?: boolean
  unread?: boolean
}

export const nameOf = (path: string) => path.split('/').filter(Boolean).pop() || path
export const reason = (e: unknown) => e instanceof Error ? e.message : String(e)
export const isDraft = (task: Task) => task.updated === 0

function fresh(cwd: Folder, workspace?: Workspace): Task {
  const prefix = cwd === null ? 'pine-chat-' : workspace === 'chat' ? 'pine-ask-' : 'pine-task-'
  return {
    id: prefix + crypto.randomUUID(), cwd, workspace, updated: 0,
    title: cwd === null || workspace === 'chat' ? 'New chat' : 'New task', lines: [],
  }
}

function applyUpdate(task: Task, event: Exclude<Update, { type: 'branch' }>): Partial<Task> {
  if (event.type === 'delta') return {
    partial: { role: 'assistant', text: (task.partial?.text ?? '') + event.text, streamId: event.streamId },
  }
  if (event.type === 'worktree') return {
    cwd: event.cwd, creatingWorktree: false, running: task.running === 'Stopping' ? 'Stopping' : 'Starting Pi',
  }
  if (event.type === 'status') return task.running === 'Stopping' ? {} : { running: event.text }
  if (event.type === 'title') return { title: event.text, updated: Date.now() }
  if (event.type === 'nextStep') return { nextStep: event }
  if (event.type === 'queue') return { queue: event }
  if (event.type === 'question') return { question: event.question ?? undefined }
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
  return { lines, partial: undefined }
}

export function usePine(pinned: string[], refreshGit: () => void, sideId?: string) {
  const [first] = useState(() => fresh(null))
  const [threads, setTasks] = useState<Record<string, Task>>({ [first.id]: first })
  const tasks = parentTasks(threads)
  const running = Object.values(threads).filter(t => t.running)
  const [archivedIds, setArchivedIds] = useState(() => new Set<string>())
  const [removedProjects, setRemovedProjects] = useState(readRemovedProjects)
  const [active, setActive] = useState(first.id)
  const selected = useRef(active)
  const [projects, setProjects] = useState<Record<string, Project>>({})
  const [revision, checkHistory] = useState(0)
  const [historyStatus, setHistoryStatus] = useState<'loading' | 'ready' | 'failed'>()
  const [error, setError] = useState('')
  const task = tasks[active]
  const side = task.sideChats?.find(t => t.id === sideId)
  const selectedSide = useRef<string | undefined>(undefined)
  useLayoutEffect(() => { selectedSide.current = side?.id }, [side?.id])
  const visible = (id: string) => selected.current === id || selectedSide.current === id
  const { sessions, archived } = sessionLists(tasks, archivedIds)
  const latest = useRef({ tasks, projects, openTask, newTask })
  useLayoutEffect(() => { latest.current = { tasks, projects, openTask, newTask } })
  const [archive] = useState(() => createSessionArchive(request, ids => {
    setArchivedIds(ids)
    const view = latest.current
    const current = view.tasks[selected.current]
    if (current && ids.has(current.id) && canArchive(current)) view.newTask(null)
  }, setError))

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

  function setWorktreeBranch(path: string, branch?: string) {
    setProjects(old => Object.fromEntries(Object.entries(old).map(([cwd, project]) =>
      [cwd, project.worktree === path ? { ...project, branch } : project])))
  }

  async function resolveProjects(paths: string[]) {
    const info = await request('projects', [...new Set(paths)])
    setProjects(old => ({ ...old, ...info }))
  }

  async function refresh() {
    setHistoryStatus('loading')
    // Startup also comes through here. Archive errors must not block session indexing.
    const archiveRefresh = archive.refresh()
    const started = Date.now()
    try {
      const threads = await request('list', null)
      // Older, deleted worktrees may need the original checkout to resolve their archive group after unpinning.
      await resolveProjects([...pinned, ...removedProjects, ...threads.flatMap(t => t.cwd ? [t.cwd] : [])])
      checkHistory(v => v + 1)
      setTasks(previous => {
        const next: Record<string, Task> = {}
        for (const t of threads) {
          const prior = previous[t.id]
          next[t.id] = prior?.running || (prior && prior.updated >= started)
            ? prior
            : { ...prior, ...t, lines: prior?.draft || visible(t.id) ? prior?.lines : undefined }
        }
        for (const t of Object.values(previous)) {
          if (!next[t.id] && (isDraft(t) || t.draft || t.files?.length || t.running || t.updated >= started || visible(t.id) || t.error)) next[t.id] = t
        }
        return next
      })
      await archiveRefresh
      setHistoryStatus('ready')
    } catch (e) {
      setHistoryStatus('failed')
      setError(reason(e))
    }
  }

  const runtime = useRuntime(event => {
    if (event.type === 'branch') {
      setWorktreeBranch(event.worktree, event.branch)
      refreshGit()
      return
    }
    if (event.type === 'worktree') setProjects(old => ({ ...old, [event.cwd]: event.project }))
    patch(event.id, old => applyUpdate(old, event))
    if (event.type === 'question' && event.question && (!visible(event.id) || !document.hasFocus())) {
      notify('Pine · Waiting for your answer', event.question.text.slice(0, 160)).catch(() => {})
    }
  }, refresh)
  const { catalog, fatal } = runtime

  useEffect(() => {
    if (!runtime.status?.version || fatal || runtime.changing) return
    window.addEventListener('focus', archive.refresh)
    return () => window.removeEventListener('focus', archive.refresh)
  }, [runtime.status, runtime.changing, fatal, archive])

  const paused = !!runtime.changing || !!fatal
  useHistory(task, paused, revision, patch)
  useHistory(side, paused, revision, patch)

  // Closing an untouched selection leaves no marker. Keep drafts and running chats reachable.
  useEffect(() => () => {
    if (!sideId) return
    setTasks(all => {
      const old = all[sideId]
      if (!old?.side || !isDraft(old) || old.draft || old.files?.length) return all
      const next = { ...all }
      delete next[sideId]
      return next
    })
  }, [sideId])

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

  function openTranscript(t: Task) {
    patch(t.id, { unread: false, loading: !t.lines, error: t.lines ? t.error : undefined })
  }

  function openTask(t: Task) {
    select(t.id)
    openTranscript(t)
    if (t.id === active) checkHistory(v => v + 1)
  }

  function openSide(target: SideSelection | string) {
    const existing = task.sideChats?.find(t => typeof target === 'string' ? t.id === target : sameSelection(t.side, target))
    if (existing) {
      openTranscript(existing)
      return existing.id
    }
    if (typeof target === 'string' || target.parentId !== active) return
    const { prefix, ...anchor } = target
    const id = 'pine-side-' + crypto.randomUUID()
    const chat: SideTask = {
      id, cwd: task.cwd, title: 'Side chat', updated: 0, lines: [], workspace: 'chat', side: anchor, sidePrefix: prefix,
      model: task.model, level: task.level,
    }
    setTasks(all => ({ ...all, [id]: chat }))
    return id
  }

  function newTask(cwd: Folder, moveDraft = false, workspace?: Workspace) {
    if (cwd && moveDraft && isDraft(task) && task.workspace === 'chat') workspace ??= 'chat'
    const t = fresh(cwd, workspace)
    if (cwd && !projects[cwd] && runtime.status?.version && !fatal) {
      void resolveProjects([cwd]).catch(e => setError(reason(e)))
    }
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

  async function setArchived(t: Task, archived: boolean) {
    const current = tasks[t.id]
    if (!current || (archived && !canArchive(current))) return
    const saved = await archive.update(t.id, archived)
    // Do not undo navigation or discard a draft edited while the restore was pending.
    const view = latest.current
    if (saved && !archived && selected.current === active && view.tasks[t.id]) view.openTask(view.tasks[t.id])
    return saved
  }

  function archiveTree(t: Task, ids = archivedIds) {
    const { tasks, projects } = latest.current
    const current = tasks[t.id]
    if (current && canArchive(current)) return worktreeForArchive(current, sessionLists(tasks, ids).sessions, projects)
  }

  function planRemoval(root: string) {
    const plan = projectRemoval(projectOf(root), pinned, { sessions, archived }, projectOf)
    if (historyStatus === 'loading' || runtime.changing) plan.blocked = 'Wait for history to finish loading.'
    else if (historyStatus !== 'ready' || (pinned.includes(root) && !projects[root])) {
      plan.blocked = 'Refresh history in Settings before removing a project.'
    }
    return plan
  }

  async function removeProject(plan: ProjectRemoval) {
    try {
      const roots = await saveProjectRemoval(plan, removedProjects, archive.merge)
      if (!roots) return false
      setRemovedProjects(roots)
    } catch (e) {
      setError('Could not remove project: ' + reason(e))
      return false
    }
    // Empty drafts have no saved history to archive.
    if (plan.drafts.length) setTasks(all => {
      const next = { ...all }
      for (const id of plan.drafts) delete next[id]
      return next
    })
    if (plan.drafts.includes(selected.current)) latest.current.newTask(null)
    return true
  }

  const models = catalog?.models ?? []
  function controls(task: Task) {
    const model = models.find(m => m.key === task.model) ?? models.find(m => m.key === catalog?.defaultModel)
    const level = [task.level, catalog?.defaultLevel, 'medium'].find(l => l && model?.levels.includes(l)) ?? model?.levels[0] ?? 'off'
    return {
      task, model, level,
      update: (changes: Partial<Task>) => patch(task.id, changes),
      send: (workspace?: Workspace) => send(task, model, level, task.side ? 'chat' : workspace),
      answer: (text: string | null) => answer(task, text),
      stop: () => stop(task),
    }
  }

  async function send(task: Task, model: Model | undefined, level: string, workspace?: Workspace) {
    if (runtime.changing || runtime.login || fatal || task.creatingWorktree || (isDraft(task) && task.cwd && !workspace)) return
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
      ...(!task.running && { running: undefined, queue: undefined, question: undefined, sendMode: undefined }),
      // Until Git succeeds, stopping or failing leaves a retryable worktree draft.
      ...(old.creatingWorktree && { updated: 0, creatingWorktree: false, workspace: 'worktree' }),
      draft: old.draft || text, files: old.files?.length ? old.files : attachments,
    })
    // Pi emits each user line when delivered, which may be after later steering messages.
    patch(id, {
      draft: '', files: [], nextStep: undefined, sendMode: undefined, updated: Date.now(), error: undefined,
      ...(!task.running && {
        running: newWorktree ? 'Naming and creating worktree' : 'Starting Pi', creatingWorktree: newWorktree,
        partial: undefined, model: model.key, level,
      }),
    })
    setError('')
    try {
      const side = task.side && task.sidePrefix !== undefined ? { ...task.side, prefix: task.sidePrefix } : undefined
      const result = await request('prompt', { id, cwd, side, newWorktree, text, attachments, model: model.key, level, mode })
      if (!result) return
      patch(id, old => result.stopped && old.creatingWorktree ? restore(old) : ({
        running: undefined, queue: undefined, question: undefined, sendMode: undefined, partial: undefined, unread: !visible(id),
        title: result.title || old.title, updated: Date.now(), version: result.version ?? old.version,
        sidePrefix: result.version ? undefined : old.sidePrefix,
        lines: result.stopped ? [...old.lines!, { role: 'note', text: 'Stopped' }] : old.lines,
      }))
      if (!result.stopped && (!visible(id) || !document.hasFocus())) {
        notify(cwd && !task.side ? nameOf(cwd) + ' · Task finished' : 'Pine · Reply ready', result.title || task.title).catch(() => {})
      }
    } catch (e) {
      patch(id, old => ({ ...restore(old), error: reason(e), unread: !visible(id) }))
    }
  }

  function answer(task: Task, text: string | null) {
    const { id, question } = task
    if (!question || question.sending || task.running === 'Stopping') return
    const { requestId } = question
    patch(id, { question: { ...question, sending: true, error: undefined } })
    // Only the bridge dismisses the question. Another one may arrive before this reply.
    request('answer', { id, requestId, text }).catch(e => {
      patch(id, old => old.question?.requestId === requestId
        ? { question: { ...question, error: reason(e) } } : {})
    })
  }

  function stop(task: Task) {
    if (!task.running) return
    patch(task.id, { running: 'Stopping' })
    request('stop', task.id).catch(e => setError(reason(e)))
  }

  return {
    ...controls(task), side: side && controls(side), openSide, sessions, archived, running, models, catalog,
    loading: historyStatus === 'loading', fatal, error, runtime, removedProjects, planRemoval, removeProject,
    archiveTree, worktreeRemoved: setWorktreeBranch,
    refresh, newTask, openTask, setArchived, setError, projectOf, worktreeOf, syncBranches,
  }
}

export type Pine = ReturnType<typeof usePine>
export type ChatControls = NonNullable<Pine['side']>

// A Pi CLI process may append an answer after we displayed its tool calls.
// Check only visible, idle sessions. An unchanged check returns no transcript.
function useHistory(task: Task | undefined, paused: boolean, revision: number,
  patch: (id: string, changes: Partial<Task> | ((old: Task) => Partial<Task>)) => void) {
  const watchId = task && (task.loading || task.version) && !task.running && !task.error && !paused ? task.id : null
  useEffect(() => {
    if (!watchId || !task) return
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
}
