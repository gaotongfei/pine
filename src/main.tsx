import { useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { open } from '@tauri-apps/plugin-dialog'
import {
  ChevronRight, Files, Folder, GitBranch, LoaderCircle, MessageCircle, PanelLeft,
} from 'lucide-react'
import { isProjectChat, type Repository } from '../shared/protocol'
import { request } from './bridge'
import { Close, PineMark } from './common'
import { Composer } from './Composer'
import { GitPanel, PullRequestLink } from './GitPanel'
import { Origin, SearchDialog, Settings, Sidebar, WorktreeTag } from './Sidebar'
import { Transcript } from './Transcript'
import { isDraft, nameOf, reason, usePine, type Workspace } from './usePine'
import './styles.css'

function App() {
  const [pinned, setPinned] = useState<string[]>(() => JSON.parse(localStorage.projects || '[]'))
  const pine = usePine(pinned)
  const { task, tasks, openTask, newTask, setError, projectOf } = pine
  const { cwd } = task
  const [sidebar, showSidebar] = useState(true)
  const [dialog, setDialog] = useState<'settings' | 'search' | 'running'>()
  const [panel, showPanel] = useState<'changes' | 'git'>()
  const [git, setGit] = useState<{ cwd: string; repo: Repository | null }>()
  const repo = git?.cwd === cwd ? git.repo : undefined
  const [revision, setRevision] = useState(0)
  const ordered = Object.values(tasks).sort((a, b) => b.updated - a.updated)
  const running = ordered.filter(t => t.running)
  const folders = [...new Set([...pinned, ...ordered.flatMap(t => t.cwd ? [t.cwd] : [])].map(projectOf))]
  const inFolder = running.filter(t => t.cwd === cwd).length
  const refresh = () => setRevision(r => r + 1)

  useEffect(() => {
    setGit(undefined)
    showPanel(undefined)
  }, [cwd])
  useEffect(() => {
    if (!cwd) return
    const folder = cwd
    let stale = false
    function load() {
      request('git', folder).then(repo => {
        if (stale) return
        setGit({ cwd: folder, repo })
        if (repo) pine.syncBranches(repo.trees)
      }).catch(e => {
        if (stale) return
        setGit(undefined)
        setError(reason(e))
      })
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      stale = true
      window.removeEventListener('focus', load)
    }
  }, [cwd, revision, inFolder])

  function pin(paths: string[]) {
    localStorage.projects = JSON.stringify(paths)
    setPinned(paths)
  }
  function project(path: string, moveDraft = false, workspace?: Workspace) {
    pin([path, ...pinned.filter(f => f !== path)])
    newTask(path, moveDraft, workspace)
  }
  async function pick(moveDraft = false) {
    try {
      const path = await open({ directory: true, multiple: false, title: 'Choose a project folder' })
      if (path) project(path, moveDraft)
    } catch (e) { setError(reason(e)) }
  }
  function togglePanel(next: typeof panel) {
    if (!repo) return
    refresh()
    showPanel(next === panel ? undefined : next)
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (dialog || e.defaultPrevented || e.isComposing) return
      if (e.key === 'Escape') {
        if (panel) showPanel(undefined)
        else if (task.running) pine.stop()
        return
      }
      if (!e.metaKey && !e.ctrlKey) return
      switch (e.key.toLowerCase()) {
        case 'k': setDialog('search'); break
        case 'n': newTask(null); break
        case 'o': void pick(); break
        case 'b': showSidebar(!sidebar); break
        case 'd': if (!e.shiftKey) return; togglePanel('changes'); break
        case ',': setDialog('settings'); break
        default: return
      }
      e.preventDefault()
    }
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  })

  return <div className={'shell' + (sidebar ? '' : ' no-sidebar')}>
    {sidebar && <Sidebar {...{ pine, folders, ordered }} pick={() => pick()} collapse={() => showSidebar(false)}
      search={() => setDialog('search')} settings={() => setDialog('settings')}/>}
    <main>
      <header data-tauri-drag-region>
        {!sidebar && <button className="icon" title="Show sidebar (⌘B)" onClick={() => showSidebar(true)}><PanelLeft/></button>}
        <div className="crumbs" data-tauri-drag-region>
          {cwd ? <>
            <Folder/><span className="truncate" title={cwd}>{nameOf(projectOf(cwd))}</span>
            <WorktreeTag tree={pine.worktreeOf(task)}/><ChevronRight/>
          </> : <MessageCircle/>}
          <strong className="truncate">{task.title}</strong>
          {isProjectChat(task.id) && <span className="origin">Chat · read only</span>}
          <Origin task={task}/>
        </div>
        <div className="header-actions">
          {!!running.length && <button className="busy-count" title="Running agents" onClick={() => {
            if (running.length === 1) openTask(running[0])
            else setDialog('running')
          }}><LoaderCircle className="spin"/>{running.length} running</button>}
          {repo && <>
            {repo.branches.includes(repo.branch) && <PullRequestLink key={`${repo.root}:${repo.branch}`} repo={repo} onError={setError}/>}
            <button className={'pick ' + (panel === 'git' ? 'selected' : '')}
              title="Branches and worktrees" onClick={() => togglePanel('git')}><GitBranch/><span className="truncate">{repo.branch}</span></button>
            <button className={'icon changes ' + (panel === 'changes' ? 'selected' : '')}
              title="Review changes (⌘⇧D)" onClick={() => togglePanel('changes')}>
              <Files/>{repo.changes.length > 0 && <small>{repo.changes.length}</small>}
            </button>
          </>}
        </div>
      </header>
      {(pine.error || pine.fatal) && <div className="banner">
        <span>{pine.fatal || pine.error}</span>
        {pine.fatal ? <button className="btn" onClick={() => location.reload()}>Reload</button> :
          <Close onClick={() => setError('')}/>}
      </div>}
      <div className="work-area">
        <section className={'chat ' + (isDraft(task) ? 'empty' : '')}>
          {isDraft(task) ? <div className="intro">
            <div className="art"><PineMark size={52}/></div>
            <h1>{cwd && !isProjectChat(task.id) ? 'What should we work on?' : 'What can I help with?'}</h1>
          </div> : <Transcript key={task.id} task={task}/>}
          <Composer pine={pine} repo={repo} folders={folders} pick={() => pick(true)}/>
        </section>
        {panel && repo && cwd && <GitPanel key={panel} cwd={cwd} repo={repo} changes={panel === 'changes'}
          refresh={refresh} close={() => showPanel(undefined)} open={path => project(path, false, 'local')}
          removed={path => pin(pinned.filter(f => f !== path))}/>}
      </div>
    </main>
    {dialog === 'settings' && <Settings pine={pine} close={() => setDialog(undefined)}/>}
    {(dialog === 'search' || dialog === 'running') && <SearchDialog {...{ ordered, folders, pine }}
      initial={dialog === 'running' ? 'is:running' : ''} close={() => setDialog(undefined)}/>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
