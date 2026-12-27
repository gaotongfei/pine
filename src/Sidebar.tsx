import { useEffect, useRef, useState } from 'react'
import {
  Archive, ArchiveRestore, Bell, Check, ChevronDown, ChevronRight, CircleAlert, Ellipsis, Folder, FolderOpen, FolderPlus,
  GitFork, LoaderCircle, MessageCircle, PanelLeft, Plus, RefreshCw, Search, Settings2, SquarePen, Trash2,
} from 'lucide-react'
import { allowNotifications } from './bridge'
import { Close, Dialog, PineMark, Shortcut } from './common'
import { readWorktreeChoice, writeWorktreeChoice, type ArchiveWorktree, type WorktreeChoice } from './sessionArchive'
import { canArchive, isDraft, nameOf, reason, type Pine, type Task } from './usePine'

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

export function WorktreeTag({ tree }: { tree: ReturnType<Pine['worktreeOf']> }) {
  return tree ? <span className="worktree-tag truncate" title={`${tree.label}\n${tree.path}`}>{tree.label}</span> : null
}

function TaskIcon({ t }: { t: Task }) {
  if (t.running) return <LoaderCircle className="spin mint"/>
  if (t.error) return <CircleAlert className="danger"/>
  if (t.unread) return <span className="unread"/>
  return <MessageCircle/>
}

export type DialogName = 'settings' | 'search' | 'running' | 'archive'

type SidebarProps = {
  pine: Pine; folders: string[]; pick: () => void; collapse: () => void
  showDialog: (name: DialogName) => void; archive: (task: Task) => void
}

export function Sidebar({ pine, folders, pick, collapse, showDialog, archive }: SidebarProps) {
  const { task, sessions, archived, newTask, openTask, projectOf, worktreeOf } = pine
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
    return <div className="task-row" key={t.id}>
      <button ref={active ? activeRow : undefined} title={tooltip}
        className={'nav task ' + (active ? 'active' : '')} onClick={() => openTask(t)}>
        <TaskIcon t={t}/><span className="truncate">{draft && t.draft ? t.draft : t.title}</span>
        <WorktreeTag tree={worktreeOf(t)}/>
        {!draft && <time>{ago(t.updated)}</time>}
      </button>
      {canArchive(t) && <button className="icon archive" title="Archive session" aria-label={'Archive session: ' + t.title}
        onClick={() => archive(t)}><Archive/></button>}
    </div>
  }
  const chats = sessions.filter(t => t.cwd === null && (!isDraft(t) || t.draft || t.files?.length))
  const visible = all ? folders : folders.filter((f, i) => i < 7 || activeFolder === f || sessions.some(t => folderOf(t) === f && t.running))
  return <aside className="sidebar">
    <div className="sidebar-top" data-tauri-drag-region>
      <button className="icon" title="Hide sidebar (⌘B)" onClick={collapse}><PanelLeft/></button>
    </div>
    <div className="primary-nav">
      <button className={'nav ' + (task.cwd === null && isDraft(task) ? 'active' : '')} onClick={() => newTask(null)}>
        <SquarePen/>New chat<Shortcut>⌘ N</Shortcut>
      </button>
      <button className="nav" onClick={() => showDialog('search')}><Search/>Search<Shortcut>⌘ K</Shortcut></button>
      <button className="nav" onClick={() => showDialog('archive')}>
        <Archive/>Archived sessions{!!archived.length && <small className="push">{archived.length}</small>}
      </button>
    </div>
    <div className="side-scroll">
      <div className="section-label">Projects
        <button className="icon" title="Open project folder (⌘O)" aria-label="Open project folder" onClick={pick}><FolderPlus/></button>
      </div>
      {!folders.length && !pine.loading && <button className="nav muted" onClick={pick}><Plus/>Open project</button>}
      {pine.loading && !folders.length && <div className="hint"><LoaderCircle className="spin"/>Loading Pi history</div>}
      {visible.map((folder, i) => {
        const children = sessions.filter(t => folderOf(t) === folder)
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
      <button className="icon" title="Settings (⌘,)" onClick={() => showDialog('settings')}><Settings2/></button>
    </div>
  </aside>
}

export function SearchDialog({ mode, folders, pine, close }: {
  mode: Exclude<DialogName, 'settings'>; folders: string[]; pine: Pine; close: () => void
}) {
  const archive = mode === 'archive'
  const [query, set] = useState(mode === 'running' ? 'is:running' : '')
  const [index, select] = useState(0)
  const activeRow = useRef<HTMLButtonElement>(null)
  const q = query.trim().toLowerCase()
  const sessions = (archive ? pine.archived : pine.sessions).filter(t => {
    if (q === 'is:running') return !!t.running
    return (!isDraft(t) || t.draft) && [t.title, t.draft, t.cwd, t.cwd && pine.projectOf(t.cwd), t.pine ? 'pine' : 'pi'].join(' ').toLowerCase().includes(q)
  })
  const projects = archive ? [] : folders.filter(f => f.toLowerCase().includes(q))
  const entries = [...sessions, ...projects]
  function choose(entry: Task | string) {
    if (typeof entry === 'string') pine.newTask(entry)
    else if (archive) pine.setArchived(entry, false)
    else pine.openTask(entry)
    close()
  }
  useEffect(() => { activeRow.current?.scrollIntoView({ block: 'nearest' }) }, [index])
  return <Dialog label={archive ? 'Archived sessions' : 'Search'} close={close}>
    <div className="search-input">
      {archive ? <Archive/> : <Search/>}
      <input autoFocus placeholder={archive ? 'Search archived sessions…' : 'Search tasks, chats, or project paths…'} value={query}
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
    <div className="search-results">
      <div className="overline">{q ? entries.length + ' results' : archive ? 'Archived sessions' : 'Recent sessions'}</div>
      {entries.map((item, i) => {
        const folder = typeof item === 'string'
        return <button key={folder ? item : item.id} className={'nav ' + (index === i ? 'active' : '')}
          ref={index === i ? activeRow : undefined} onClick={() => choose(item)}>
          {folder ? <Folder/> : <TaskIcon t={item}/>}
          <span className="truncate">{folder ? 'New task in ' + nameOf(item) : item.title}</span>
          {!folder && <><WorktreeTag tree={pine.worktreeOf(item)}/><Origin task={item}/></>}
          <small className="truncate">{folder ? item : item.cwd ? nameOf(pine.projectOf(item.cwd)) : 'Chat'}</small>
          {archive && <span className="row restore"><ArchiveRestore/>Restore</span>}
        </button>
      })}
      {!entries.length && <p className="hint">{!archive ? 'No matching sessions or projects.' : q ? 'No matching archived sessions.' :
        'Hover over a session in the sidebar and choose Archive to move it here.'}</p>}
    </div>
    <div className="dialog-foot"><Shortcut>↑ ↓</Shortcut> Navigate <Shortcut>↵</Shortcut> {archive ? 'Restore and open' : 'Open'}</div>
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

export function Settings({ pine, close }: { pine: Pine; close: () => void }) {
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
  return <Dialog label="Settings" close={close}>
    <div className="dialog-heading">Settings<Close onClick={close}/></div>
    <div className="settings">
      <div className="row"><PineMark size={18}/>Pi SDK {pine.catalog?.version}<span className="muted">· {pine.models.length} models</span>
        <button className="btn push" disabled={pine.loading} onClick={pine.refresh}><RefreshCw className={pine.loading ? 'spin' : ''}/>Refresh</button>
      </div>
      <p>Pine uses your local Pi models and credentials. Use Pi’s /login command to connect a provider.</p>
      <p>Agent settings and instructions live in <code>~/.pine/agent/</code>.</p>
      <button className="row notify" role="switch" aria-checked={enabled} onClick={toggle}><Bell/>Notify when background tasks finish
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
        'New chat': '⌘ N', 'Open project': '⌘ O', 'Search': '⌘ K', 'Toggle sidebar': '⌘ B',
        'Review changes': '⌘ ⇧ D', 'Interrupt agent': 'esc', 'New line': '⇧ ↵',
      }).map(([name, keys]) => <div key={name} className="row">{name}<Shortcut>{keys}</Shortcut></div>)}
    </div>
  </Dialog>
}
