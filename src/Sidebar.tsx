import { useEffect, useRef, useState } from 'react'
import {
  Bell, Check, ChevronDown, ChevronRight, CircleAlert, Ellipsis, Folder, FolderOpen, FolderPlus,
  LoaderCircle, MessageCircle, PanelLeft, Plus, RefreshCw, Search, Settings2, SquarePen,
} from 'lucide-react'
import type { MessageHit } from '../shared/protocol'
import { searchTerms, termPattern } from '../shared/search'
import { allowNotifications, request } from './bridge'
import { Close, Dialog, PineMark, Shortcut } from './common'
import { isDraft, nameOf, reason, type Pine, type Task } from './usePine'

function ago(date: number) {
  const mins = Math.floor((Date.now() - date) / 60_000)
  if (mins < 1) return 'now'
  if (mins < 60) return mins + 'm'
  if (mins < 1440) return Math.floor(mins / 60) + 'h'
  return Math.floor(mins / 1440) + 'd'
}

export function Origin({ task }: { task: Task }) {
  if (!task.pine || isDraft(task)) return null
  return <span className="origin" title="Created in Pine">Pine</span>
}

export function WorktreeTag({ path }: { path?: string }) {
  return path ? <span className="worktree-tag truncate" title={path}>{nameOf(path)}</span> : null
}

function TaskIcon({ t }: { t: Task }) {
  if (t.running) return <LoaderCircle className="spin mint"/>
  if (t.error) return <CircleAlert className="danger"/>
  if (t.unread) return <span className="unread"/>
  return <MessageCircle/>
}

type SidebarProps = {
  pine: Pine; folders: string[]; ordered: Task[]; pick: () => void; collapse: () => void
  settings: () => void; search: () => void
}

export function Sidebar({ pine, folders, ordered, pick, collapse, settings, search }: SidebarProps) {
  const { task, newTask, openTask, projectOf, worktreeOf } = pine
  const folderOf = (t: Task) => t.cwd && projectOf(t.cwd)
  const activeFolder = folderOf(task)
  const [expanded, set] = useState<Record<string, boolean>>({})
  const [all, showAll] = useState(false)
  const activeRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (activeFolder) set(prev => ({ ...prev, [activeFolder]: true }))
    requestAnimationFrame(() => activeRow.current?.scrollIntoView({ block: 'nearest' }))
  }, [task.id, activeFolder])
  function row(t: Task) {
    const active = task.id === t.id
    const draft = isDraft(t)
    const tooltip = t.pine && !draft ? `${t.title}\nCreated in Pine` : t.title
    return <button key={t.id} ref={active ? activeRow : undefined} title={tooltip}
      className={'nav task ' + (active ? 'active' : '')} onClick={() => openTask(t)}>
      <TaskIcon t={t}/><span className="truncate">{draft && t.draft ? t.draft : t.title}</span>
      <WorktreeTag path={worktreeOf(t)}/>
      {!draft && <time>{ago(t.updated)}</time>}
    </button>
  }
  const chats = ordered.filter(t => t.cwd === null && (!isDraft(t) || t.draft || t.files?.length))
  const visible = all ? folders : folders.filter((f, i) => i < 7 || activeFolder === f || ordered.some(t => folderOf(t) === f && t.running))
  return <aside className="sidebar">
    <div className="sidebar-top" data-tauri-drag-region>
      <button className="icon" title="Hide sidebar (⌘B)" onClick={collapse}><PanelLeft/></button>
    </div>
    <div className="primary-nav">
      <button className={'nav ' + (task.cwd === null && isDraft(task) ? 'active' : '')} onClick={() => newTask(null)}>
        <SquarePen/>New chat<Shortcut>⌘ N</Shortcut>
      </button>
      <button className="nav" onClick={search}><Search/>Search<Shortcut>⌘ K</Shortcut></button>
    </div>
    <div className="side-scroll">
      <div className="section-label">Projects
        <button className="icon" title="Open project folder (⌘O)" aria-label="Open project folder" onClick={pick}><FolderPlus/></button>
      </div>
      {!folders.length && !pine.loading && <button className="nav muted" onClick={pick}><Plus/>Open project</button>}
      {pine.loading && !folders.length && <div className="hint"><LoaderCircle className="spin"/>Loading Pi history</div>}
      {visible.map((folder, i) => {
        const children = ordered.filter(t => folderOf(t) === folder)
        const running = children.some(t => t.running)
        const open = expanded[folder] ?? (i === 0 && !task.cwd)
        return <div key={folder} className="folder-group">
          <div className="folder-line">
            <button className="nav project" aria-expanded={open} title={folder} onClick={() => {
              if (!children.length) newTask(folder)
              set({ ...expanded, [folder]: !open })
            }}>
              {open ? <ChevronDown/> : <ChevronRight/>}
              {open ? <FolderOpen/> : <Folder/>}<span className="truncate">{nameOf(folder)}</span>
              {!open && (running ? <LoaderCircle className="spin mint"/> : children.some(t => t.unread) && <span className="unread"/>)}
            </button>
            <button title={'New task in ' + nameOf(folder)} className="icon plus" onClick={() => newTask(folder)}><Plus/></button>
          </div>
          {open && <div className="nested">
            {children.map(row)}
            {!children.length && <button className="nav muted" onClick={() => newTask(folder)}><Plus/>New task</button>}
          </div>}
        </div>
      })}
      {folders.length > 7 && <button className="nav more" onClick={() => showAll(!all)}>
        <Ellipsis/>{all ? 'Show fewer projects' : 'Show all ' + folders.length + ' projects'}
      </button>}
      <div className="section-label">Chats<button className="icon" title="New chat" onClick={() => newTask(null)}><Plus/></button></div>
      {chats.map(row)}
      {!chats.length && <div className="hint">No standalone chats yet</div>}
    </div>
    <div className="sidebar-footer">
      <PineMark size={19}/><strong>Pine</strong>
      <button className="icon" title="Settings (⌘,)" onClick={settings}><Settings2/></button>
    </div>
  </aside>
}

function useMessageSearch(query: string) {
  const [reply, setReply] = useState<{ query: string; hits?: Map<string, MessageHit> }>()
  useEffect(() => {
    if (!query) return
    let stale = false
    const timer = window.setTimeout(async () => {
      try {
        const hits = await request('search', query)
        if (!stale) setReply({ query, hits: new Map(hits.map(hit => [hit.id, hit])) })
      } catch {
        if (!stale) setReply({ query })
      }
    }, 150)
    return () => { stale = true; window.clearTimeout(timer) }
  }, [query])
  return reply?.query === query ? reply : undefined
}

const resultKey = (entry: Task | string) => typeof entry === 'string' ? entry : entry.id

export function SearchDialog({ ordered, folders, pine, close, initial = '' }: {
  ordered: Task[]; folders: string[]; pine: Pine; close: () => void; initial?: string
}) {
  const [query, set] = useState(initial)
  const [selected, select] = useState<string>()
  const activeRow = useRef<HTMLButtonElement>(null)
  const q = query.trim().toLowerCase()
  const running = q === 'is:running'
  const reply = useMessageSearch(running || pine.loading ? '' : q)
  const searching = !!q && !running && !reply
  const terms = searchTerms(q)
  const keywords = terms.length > 1 ? termPattern(terms) : undefined
  function matches(value?: string | null) {
    const text = value?.toLowerCase()
    return text !== undefined && (!q || (terms.length > 0 && terms.every(term => text.includes(term))))
  }
  const titles: Task[] = [], paths: Task[] = []
  const messages = new Map<string, Task>()
  for (const t of ordered) {
    if (running) {
      if (t.running) titles.push(t)
    } else if (!isDraft(t) || t.draft) {
      if (matches(t.title) || matches(t.draft)) titles.push(t)
      else if (reply?.hits?.has(t.id)) messages.set(t.id, t)
      else if ([t.cwd, t.cwd && pine.projectOf(t.cwd), t.pine ? 'pine' : 'pi'].some(matches)) paths.push(t)
    }
  }
  // The bridge returns message hits in relevance order, not sidebar order.
  const ranked: Task[] = []
  reply?.hits?.forEach((_, id) => {
    const task = messages.get(id)
    if (task) ranked.push(task)
  })
  const projects = running ? [] : folders.filter(matches)
  const entries = [...titles, ...ranked, ...paths, ...projects]
  // Keep keyboard selection on the same row when message hits arrive.
  const index = Math.max(0, entries.findIndex(entry => resultKey(entry) === selected))
  function choose(entry: Task | string) {
    if (typeof entry === 'string') pine.newTask(entry)
    else pine.openTask(entry, reply?.hits?.get(entry.id))
    close()
  }
  useEffect(() => { activeRow.current?.scrollIntoView({ block: 'nearest' }) }, [index, q, reply])
  return <Dialog label="Search" close={close}>
    <div className="search-input">
      <Search/><input autoFocus placeholder="Search messages, titles, or project paths…" value={query}
        onChange={e => { set(e.target.value); select(undefined) }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing) return
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const next = Math.max(0, Math.min(entries.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1)))
            if (entries[next]) select(resultKey(entries[next]))
          }
          if (e.key === 'Enter' && entries[index]) choose(entries[index])
        }}/>
      <Shortcut>esc</Shortcut>
    </div>
    <div className="search-results">
      <div className="overline" role="status">{searching ? 'Searching messages…' : !q ? 'Recent sessions' :
        entries.length + (entries.length === 1 ? ' result' : ' results')}</div>
      {entries.map((item, i) => {
        const folder = typeof item === 'string'
        const hit = !folder && reply?.hits?.get(item.id)
        return <button key={resultKey(item)} className={'nav ' + (index === i ? 'active' : '')}
          ref={index === i ? activeRow : undefined} onClick={() => choose(item)}>
          <span className="row">
            {folder ? <Folder/> : <TaskIcon t={item}/>}
            <span className="truncate">{folder ? 'New task in ' + nameOf(item) : item.title}</span>
            {!folder && <><WorktreeTag path={pine.worktreeOf(item)}/><Origin task={item}/></>}
            <small className="truncate">{folder ? item : item.cwd ? nameOf(pine.projectOf(item.cwd)) : 'Chat'}</small>
          </span>
          {hit && <span className="search-preview truncate">
            {hit.role === 'user' ? 'You' : 'Pi'} · {hit.before}<mark>{hit.match}</mark>
            {keywords ? hit.after.split(keywords).map((part, j) => j % 2 ? <mark key={j}>{part}</mark> : part) : hit.after}
          </span>}
        </button>
      })}
      {reply && !reply.hits ? <p className="hint danger">Couldn’t search messages. Titles and projects are still available.</p> :
        !searching && !entries.length && <p className="hint">No matching messages, sessions, or projects.</p>}
    </div>
    <div className="dialog-foot"><Shortcut>↑ ↓</Shortcut> Navigate <Shortcut>↵</Shortcut> Open
      <span className="push">Use "quotes" for an exact phrase</span>
    </div>
  </Dialog>
}

export function Settings({ pine, close }: { pine: Pine; close: () => void }) {
  const [enabled, set] = useState(localStorage.notifications !== 'off')
  const [error, setError] = useState('')
  async function toggle() {
    setError('')
    try {
      if (!enabled && !(await allowNotifications())) throw new Error('Allow Pine notifications in System Settings.')
      localStorage.notifications = enabled ? 'off' : 'on'
      set(!enabled)
    } catch (e) { setError(reason(e)) }
  }
  return <Dialog label="Settings" close={close}>
    <div className="dialog-heading">Settings<Close onClick={close}/></div>
    <div className="settings">
      <div className="row"><PineMark size={18}/>Pi SDK {pine.catalog?.version}<span className="muted">· {pine.models.length} models</span>
        <button className="btn push" disabled={pine.loading} onClick={pine.refresh}><RefreshCw className={pine.loading ? 'spin' : ''}/>Refresh</button>
      </div>
      <p>Models, credentials and sessions come from your local Pi installation. Use Pi’s /login command to connect a provider.</p>
      <button className="row notify" role="switch" aria-checked={enabled} onClick={toggle}><Bell/>Notify when background tasks finish
        <span className="toggle">{enabled && <Check/>}</span>
      </button>
      {error && <p className="danger">{error}</p>}
      <div className="overline">Keyboard shortcuts</div>
      {Object.entries({
        'New chat': '⌘ N', 'Open project': '⌘ O', 'Search': '⌘ K', 'Toggle sidebar': '⌘ B',
        'Review changes': '⌘ ⇧ D', 'Interrupt agent': 'esc', 'New line': '⇧ ↵',
      }).map(([name, keys]) => <div key={name} className="row">{name}<Shortcut>{keys}</Shortcut></div>)}
    </div>
  </Dialog>
}
