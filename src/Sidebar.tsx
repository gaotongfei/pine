import { useEffect, useRef, useState } from 'react'
import {
  Archive, ArchiveRestore, Bell, Briefcase, Check, ChevronDown, ChevronRight, CircleAlert, Ellipsis, Folder, FolderMinus, FolderOpen, FolderPlus,
  GitFork, LoaderCircle, MessageCircle, MessageCircleQuestionMark, PanelLeft, Plus, RefreshCw, Search, Settings2, SquarePen, Star, Trash2,
} from 'lucide-react'
import { isProjectChat, type Folder as FolderPath } from '../shared/protocol'
import { Accounts, ConnectAccount } from './Accounts'
import { allowNotifications } from './bridge'
import { Close, Dialog, PineMark, Shortcut } from './common'
import { ResizablePanel } from './ResizablePanel'
import {
  canArchive, readStarred, readWorktreeChoice, toggleStar, writeWorktreeChoice,
  type ArchiveWorktree, type ProjectRemoval, type WorktreeChoice,
} from './sessionArchive'
import { isDraft, nameOf, reason, type Pine, type Task } from './usePine'

const buildBranch = import.meta.env.VITE_PINE_BUILD_BRANCH

function ago(date: number) {
  const mins = Math.floor((Date.now() - date) / 60_000)
  if (mins < 1) return 'now'
  if (mins < 60) return mins + 'm'
  if (mins < 1440) return Math.floor(mins / 60) + 'h'
  return Math.floor(mins / 1440) + 'd'
}

export function WorktreeTag({ tree }: { tree: ReturnType<Pine['worktreeOf']> }) {
  return tree ? <span className="worktree-tag truncate" title={`${tree.label}\n${tree.path}`}>{tree.label}</span> : null
}

const waiting = (t: Task) => t.question || t.sideChats?.some(s => s.question)
const isRunning = (t: Task) => t.running || t.sideChats?.some(s => s.running)
const unread = (t: Task) => t.unread || t.sideChats?.some(s => s.unread)

function TaskIcon({ t }: { t: Task }) {
  if (waiting(t)) return <MessageCircleQuestionMark className="mint" aria-label="Waiting for your answer"/>
  if (isRunning(t)) return <LoaderCircle className="spin mint"/>
  if (t.error) return <CircleAlert className="danger"/>
  if (unread(t)) return <span className="unread"/>
  if (t.cwd && !isProjectChat(t.id)) return <Briefcase aria-label="Work"/>
  return <MessageCircle aria-label="Chat"/>
}

export type DialogName = 'settings' | 'search' | { archive: FolderPath } | { remove: string }

type SidebarProps = {
  pine: Pine; folders: string[]; archives: Map<FolderPath, Task[]>; pick: () => void; collapse: () => void
  showDialog: (name: DialogName) => void; archive: (task: Task) => void
}

export function Sidebar({ pine, folders, archives, pick, collapse, showDialog, archive }: SidebarProps) {
  const { task, sessions, newTask, openTask, projectOf, worktreeOf } = pine
  const folderOf = (t: Task) => t.cwd && projectOf(t.cwd)
  const activeFolder = folderOf(task)
  const [starredIds, setStarredIds] = useState(readStarred)
  const [expanded, set] = useState<Record<string, boolean>>({})
  const [all, showAll] = useState(false)
  const activeRow = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (activeFolder) set(prev => ({ ...prev, [activeFolder]: true }))
    requestAnimationFrame(() => activeRow.current?.scrollIntoView({ block: 'nearest' }))
  }, [task.id, activeFolder])
  function star(id: string) {
    try { setStarredIds(toggleStar(starredIds, id)) }
    catch (e) { pine.setError('Could not update starred sessions: ' + reason(e)) }
  }
  function row(t: Task) {
    const active = task.id === t.id
    const draft = isDraft(t)
    const starred = starredIds.has(t.id)
    return <div className="task-row" key={t.id}>
      <button ref={active ? activeRow : undefined} title={t.title}
        className={'nav task ' + (active ? 'active' : '')} onClick={() => openTask(t)}>
        <TaskIcon t={t}/><span className="truncate">{draft && t.draft ? t.draft : t.title}</span>
        <WorktreeTag tree={worktreeOf(t)}/>
        {!draft && <time>{ago(t.updated)}</time>}
      </button>
      {canArchive(t) && <button className="icon archive" title="Archive session" aria-label={'Archive session: ' + t.title}
        onClick={() => archive(t)}><Archive/></button>}
      {!draft && <button className="icon star" title={starred ? 'Unstar session' : 'Star session'}
        aria-label={'Star session: ' + t.title} aria-pressed={starred} onClick={() => star(t.id)}><Star/></button>}
    </div>
  }
  function archiveRow(folder: FolderPath) {
    const count = archives.get(folder)?.length
    if (!count) return null
    const label = folder === null ? 'Archived chats' : 'Archived sessions'
    const title = `${label} (${count})${folder ? ' · ' + folder : ''}`
    return <button className="nav archive-link" title={title} aria-label={title} aria-haspopup="dialog"
      onClick={() => showDialog({ archive: folder })}>
      <Archive/><span className="truncate">{label}</span><span>({count})</span><ChevronRight className="push"/>
    </button>
  }
  const chats = sessions.filter(t => t.cwd === null && (!isDraft(t) || t.draft || t.files?.length))
  const visible = all ? folders : folders.filter((f, i) => i < 7 || activeFolder === f || sessions.some(t => folderOf(t) === f && isRunning(t)))
  return <ResizablePanel panel="sidebar">
    <div className="sidebar-top" data-tauri-drag-region>
      <button className="icon" title="Hide sidebar (⌘B)" onClick={collapse}><PanelLeft/></button>
    </div>
    <div className="primary-nav">
      <button className={'nav ' + (task.cwd === null && isDraft(task) ? 'active' : '')} onClick={() => newTask(null)}>
        <SquarePen/>New chat<Shortcut>⌘ N</Shortcut>
      </button>
      <button className="nav" onClick={() => showDialog('search')}><Search/>Search<Shortcut>⌘ K</Shortcut></button>
    </div>
    <div className="side-scroll">
      <div className="section-label">Projects
        <button className="icon" title="Open project folder (⌘O)" aria-label="Open project folder" onClick={pick}><FolderPlus/></button>
      </div>
      {!folders.length && !pine.loading && <button className="nav muted" onClick={pick}><Plus/>Open project</button>}
      {pine.loading && !folders.length && <div className="hint"><LoaderCircle className="spin"/>Loading history</div>}
      {visible.map((folder, i) => {
        const children = sessions.filter(t => folderOf(t) === folder)
        const empty = !children.length && !archives.has(folder)
        const running = children.find(waiting) ?? children.find(isRunning)
        const open = expanded[folder] ?? (i === 0 && !task.cwd)
        return <div key={folder} className="folder-group">
          <div className="folder-line">
            <button className="nav project" aria-expanded={open} title={folder} onClick={() => {
              if (empty) newTask(folder)
              set({ ...expanded, [folder]: !open })
            }}>
              {open ? <ChevronDown/> : <ChevronRight/>}
              {open ? <FolderOpen/> : <Folder/>}<span className="truncate">{nameOf(folder)}</span>
              {!open && (running ? <TaskIcon t={running}/> : children.some(unread) && <span className="unread"/>)}
            </button>
            <button className="icon remove-project" title="Remove project from Pine" aria-label={'Remove project: ' + folder}
              aria-haspopup="dialog" onClick={() => showDialog({ remove: folder })}><FolderMinus/></button>
            <button title={'New task in ' + nameOf(folder)} className="icon plus" onClick={() => newTask(folder)}><Plus/></button>
          </div>
          {open && <div className="nested">
            {children.map(row)}
            {empty && <button className="nav muted" onClick={() => newTask(folder)}><Plus/>New task</button>}
            {archiveRow(folder)}
          </div>}
        </div>
      })}
      {folders.length > 7 && <button className="nav more" onClick={() => showAll(!all)}>
        <Ellipsis/>{all ? 'Show fewer projects' : 'Show all ' + folders.length + ' projects'}
      </button>}
      <div className="section-label">Chats<button className="icon" title="New chat" onClick={() => newTask(null)}><Plus/></button></div>
      {chats.map(row)}
      {!chats.length && !archives.has(null) && <div className="hint">No standalone chats yet</div>}
      {archiveRow(null)}
    </div>
    <div className="sidebar-footer">
      <PineMark size={19}/><strong>Pine</strong>
      {buildBranch && <small className="truncate" title={`Local build: ${buildBranch}`}>{buildBranch}</small>}
      <button className="icon" title="Settings (⌘,)" onClick={() => showDialog('settings')}>
        {pine.runtime.latest?.newer && pine.runtime.status?.version && <span className="unread" title="Pi update available"/>}<Settings2/>
      </button>
    </div>
  </ResizablePanel>
}

export function SearchDialog({ archive, folders, pine, close }: {
  archive?: { folder: FolderPath; sessions: Task[] }; folders: string[]; pine: Pine; close: () => void
}) {
  const input = useRef<HTMLInputElement>(null)
  const [query, set] = useState('')
  const [index, select] = useState(0)
  const activeRow = useRef<HTMLButtonElement>(null)
  const q = query.trim().toLowerCase()
  const sessions = (archive ? archive.sessions : pine.sessions).filter(t => {
    if (archive) return !q || [t.title, pine.worktreeOf(t)?.label].join(' ').toLowerCase().includes(q)
    if (q === 'is:running') return !!isRunning(t)
    return (!isDraft(t) || t.draft) && [t.title, t.draft, t.cwd, t.cwd && pine.projectOf(t.cwd)].join(' ').toLowerCase().includes(q)
  })
  const projects = archive ? [] : folders.filter(f => f.toLowerCase().includes(q))
  const entries = [...sessions, ...projects]
  function choose(entry: Task | string) {
    if (typeof entry === 'string') pine.newTask(entry)
    else if (archive) void pine.setArchived(entry, false)
    else pine.openTask(entry)
    close()
  }
  useEffect(() => { input.current?.focus() }, [])
  useEffect(() => { activeRow.current?.scrollIntoView({ block: 'nearest' }) }, [index])
  const label = !archive ? 'Search' : archive.folder ? 'Archived sessions in ' + nameOf(archive.folder) : 'Archived chats'
  const placeholder = !archive ? 'Search tasks, chats, or project paths…' : archive.folder ? 'Search titles or branches…' : 'Search archived chats…'
  return <Dialog label={label} close={close}>
    {archive && <div className="dialog-heading">
      <div className="row archive-heading">
        {archive.folder ? <>
          <Folder className="mint"/><span className="mint truncate" title={archive.folder}>{nameOf(archive.folder)}</span>
          <ChevronRight/>Archived sessions
        </> : <><MessageCircle className="mint"/>Archived chats</>}
        <small>{archive.sessions.length}</small>
      </div>
      <Close onClick={close}/>
    </div>}
    <div className="search-input">
      <Search/>
      <input ref={input} aria-label={placeholder} placeholder={placeholder} value={query}
        onChange={e => { set(e.target.value); select(0) }}
        onKeyDown={e => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            select(Math.max(0, Math.min(entries.length - 1, index + (e.key === 'ArrowDown' ? 1 : -1))))
          }
          if (e.key === 'Enter' && entries[index] && !e.nativeEvent.isComposing) {
            e.preventDefault()
            choose(entries[index])
          }
        }}/>
      <Shortcut>esc</Shortcut>
    </div>
    <div className={'search-results' + (archive ? ' archive-results' : '')}>
      {(!archive || q) && <div className="overline">{q ? entries.length + ' results' : 'Recent sessions'}</div>}
      {entries.map((item, i) => {
        const folder = typeof item === 'string'
        return <button key={folder ? item : item.id} className={'nav ' + (index === i ? 'active' : '')}
          ref={index === i ? activeRow : undefined} onClick={() => choose(item)}>
          {folder ? <Folder/> : <TaskIcon t={item}/>}
          {archive && !folder ? <>
            <span className="truncate">{item.title}<WorktreeTag tree={pine.worktreeOf(item)}/></span>
            <small>{ago(item.updated)}</small>
            <span className="row restore"><ArchiveRestore/>Restore</span>
          </> : <>
            <span className="truncate">{folder ? 'New task in ' + nameOf(item) : item.title}</span>
            {!folder && <WorktreeTag tree={pine.worktreeOf(item)}/>}
            <small className="truncate">{folder ? item : item.cwd ? nameOf(pine.projectOf(item.cwd)) : 'Chat'}</small>
          </>}
        </button>
      })}
      {!entries.length && <p className="hint">{archive ? 'No matching archived sessions.' : 'No matching sessions or projects.'}</p>}
    </div>
    <div className="dialog-foot"><Shortcut>↑ ↓</Shortcut> Navigate <Shortcut>↵</Shortcut> {archive ? 'Restore and open' : 'Open'}</div>
  </Dialog>
}

export function RemoveProjectDialog({ plan, remove, close: cancel }: {
  plan: ProjectRemoval; remove: () => Promise<void>; close: () => void
}) {
  const [saving, setSaving] = useState(false)
  const close = () => { if (!saving) cancel() }
  const count = plan.ids.length
  return <Dialog label="Remove project?" close={close}>
    <div className="dialog-heading">Remove project?<Close onClick={close}/></div>
    <div className="settings archive-options">
      <strong>{nameOf(plan.root)}</strong>
      <p className="worktree-path">{plan.root}</p>
      {plan.blocked ? <p role="alert">{plan.blocked}</p> : <>
        <p>Pine will remove this project from the sidebar{count > 0 && ` and archive ${count} ${count === 1 ? 'session' : 'sessions'}`}.</p>
        <p>No files or worktrees will be deleted. {(count > 0 || plan.hasArchive) && 'Reopen the folder with ⌘O to access archived sessions.'}</p>
      </>}
    </div>
    <div className="dialog-foot">
      <button className="btn" disabled={saving} onClick={close}>Cancel</button>
      <button className="btn push danger" disabled={saving || !!plan.blocked} onClick={() => {
        setSaving(true)
        void remove()
      }}><FolderMinus/>Remove project</button>
    </div>
  </Dialog>
}

export function ArchiveDialog({ task, tree, choose, close }: {
  task: Task; tree: ArchiveWorktree; close: () => void
  choose: (choice: 'keep' | 'delete', remember: boolean) => void
}) {
  const [remember, setRemember] = useState(false)
  return <Dialog label="Delete worktree too?" close={close}>
    <div className="dialog-heading">Delete worktree too?<Close onClick={close}/></div>
    <div className="settings archive-options">
      <strong>Archiving “{task.title}”</strong>
      <p className="worktree-path">{tree.path}</p>
      <p>Deleting this folder also removes ignored files. Pine keeps the Git branch <strong>{tree.branch}</strong> and session history. Restoring the session won’t recreate the folder.</p>
      <label className="row"><input type="checkbox" checked={remember} onChange={e => setRemember(e.target.checked)}/>
        Remember my choice <small>Change it in Settings</small>
      </label>
    </div>
    <div className="dialog-foot">
      <button className="btn" onClick={close}>Cancel</button>
      <button className="btn push" onClick={() => choose('keep', remember)}>Archive only</button>
      <button className="btn danger" onClick={() => choose('delete', remember)}><Trash2/>Archive and delete</button>
    </div>
  </Dialog>
}

function PiRuntime({ pine }: { pine: Pine }) {
  const r = pine.runtime
  const { status, changing, latest } = r
  const source = status?.source && { existing: 'Existing CLI', managed: 'Pine-managed', development: 'Development' }[status.source]
  const running = pine.running.length > 0
  const busy = !!changing || running || pine.loading || r.refreshing || !!r.login
  const connected = !!status?.version && !r.fatal
  const install = !connected || status.source !== 'managed' || latest?.newer
  return <>
    <div className="row"><PineMark size={18}/><strong>Pi Runtime</strong>
      <span className="muted">{status?.version ? `${status.version} · ${source}` : 'Not connected'}</span>
      {changing && <LoaderCircle className="spin push"/>}
    </div>
    <div className="row runtime-actions">
      <span className="muted">Latest: {latest?.version ?? '—'}</span>
      <button className="btn push" disabled={r.checking || !!changing} onClick={r.check}>
        {r.checking ? 'Checking…' : 'Check for updates'}
      </button>
      {install && <button className="btn solid" disabled={busy} onClick={() => r.change('install')}>
        {changing === 'install' ? 'Installing…' : !connected ? 'Install Pi' : status.source === 'managed' ? 'Update Pi' : 'Install for Pine'}
      </button>}
    </div>
    {(r.fatal || status?.rollback) && <div className="row runtime-actions">
      {r.fatal && <button className="btn" disabled={busy} onClick={() => r.change('start')}>Retry connection</button>}
      {status?.rollback && <button className="btn push" disabled={busy} onClick={() => r.change('rollback')}>Roll back to {status.rollback}</button>}
    </div>}
    {running && <p>Wait for running agents to finish before changing Pi.</p>}
    {status?.source === 'existing' && <p>Installing for Pine leaves your Pi CLI unchanged.</p>}
    <button className="row notify" role="switch" aria-checked={r.automatic} onClick={r.toggleChecks}>
      Check for Pi updates automatically<span className="toggle">{r.automatic && <Check/>}</span>
    </button>
    <div className="row runtime-actions">{pine.models.length} models
      <button className="btn push" disabled={!connected || !!changing || r.refreshing || !!r.login} onClick={r.refreshModels}>
        <RefreshCw className={r.refreshing ? 'spin' : ''}/>Refresh models
      </button>
      <button className="btn" disabled={!connected || !!changing || pine.loading} onClick={pine.refresh}>Refresh history</button>
    </div>
    {r.message && <p role="status">{r.message}</p>}
  </>
}

export function Settings({ pine, close }: { pine: Pine; close: () => void }) {
  const [connecting, setConnecting] = useState(false)
  const [enabled, set] = useState(localStorage.notifications !== 'off')
  const [worktree, setWorktree] = useState(readWorktreeChoice)
  const [error, setError] = useState('')
  function changeWorktree(choice: WorktreeChoice) {
    setError('')
    try {
      writeWorktreeChoice(choice)
      setWorktree(choice)
    } catch (e) { setError('Could not save your worktree preference: ' + reason(e)) }
  }
  async function toggle() {
    setError('')
    try {
      if (!enabled && !(await allowNotifications())) throw new Error('Allow Pine notifications in System Settings.')
      localStorage.notifications = enabled ? 'off' : 'on'
      set(!enabled)
    } catch (e) { setError(reason(e)) }
  }
  if (connecting) return <ConnectAccount pine={pine} close={() => setConnecting(false)}/>
  return <Dialog label="Settings" close={close}>
    <div className="dialog-heading">Settings<Close onClick={close}/></div>
    <div className="settings">
      <Accounts pine={pine} connect={() => setConnecting(true)}/>
      <PiRuntime pine={pine}/>
      <p>Agent settings and instructions live in <code>~/.pine/agent/</code>.</p>
      <button className="row notify" role="switch" aria-checked={enabled} onClick={toggle}><Bell/>Notify when background tasks finish or need input
        <span className="toggle">{enabled && <Check/>}</span>
      </button>
      <label className="row worktree-choice"><GitFork/>When archiving a session
        <select className="btn push" value={worktree} onChange={e => changeWorktree(e.target.value as WorktreeChoice)}>
          <option value="ask">Ask every time</option>
          <option value="keep">Keep worktree</option>
          <option value="delete">Delete worktree</option>
        </select>
      </label>
      <p>Only clean worktrees not used by another open session can be deleted. Deletion keeps the Git branch but removes ignored files.</p>
      {error && <p className="error">{error}</p>}
      <div className="overline">Keyboard shortcuts</div>
      {Object.entries({
        'New chat': '⌘ N', 'Open project': '⌘ O', 'Search': '⌘ K', 'Find in session': '⌘ F',
        'Toggle sidebar': '⌘ B', 'Review changes': '⌘ ⇧ D', 'Interrupt agent': 'esc', 'New line': '⇧ ↵',
      }).map(([name, keys]) => <div key={name} className="row">{name}<Shortcut>{keys}</Shortcut></div>)}
    </div>
  </Dialog>
}
