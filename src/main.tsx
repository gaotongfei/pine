import { useCallback, useEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { open } from '@tauri-apps/plugin-dialog'
import {
  ChevronRight, Files, Folder, GitBranch, LoaderCircle, MessageCircle, MessageCircleQuestionMark, PanelLeft,
} from 'lucide-react'
import { isProjectChat, type API, type Repository } from '../shared/protocol'
import { ConnectAccount } from './Accounts'
import { request } from './bridge'
import { Close, PineMark } from './common'
import { Composer } from './Composer'
import { GitPanel, PullRequestLink } from './GitPanel'
import { readWorktreeChoice, writeWorktreeChoice, type ArchiveWorktree } from './sessionArchive'
import { ArchiveDialog, Origin, SearchDialog, Settings, Sidebar, WorktreeTag, type DialogName } from './Sidebar'
import { Transcript } from './Transcript'
import { isDraft, nameOf, reason, usePine, type Task, type Workspace } from './usePine'
import './styles.css'

function App() {
  const [pinned, setPinned] = useState<string[]>(() => JSON.parse(localStorage.projects || '[]'))
  const pine = usePine(pinned)
  const { task, sessions, openTask, newTask, setError, projectOf, runtime } = pine
  const { cwd } = task
  const [sidebar, showSidebar] = useState(true)
  const [dialog, setDialog] = useState<DialogName | 'connect' | { task: Task; tree: ArchiveWorktree }>()
  const [panel, showPanel] = useState<'changes' | 'file' | 'git'>()
  const [file, setFile] = useState<API['previewFile'][0]>()
  const openFile = useCallback((href: string) => {
    setFile({ id: task.id, href })
    showPanel('file')
  }, [task.id])
  const filesOpen = panel === 'changes' || panel === 'file'
  const [git, setGit] = useState<{ cwd: string; repo: Repository | null }>()
  const repo = git?.cwd === cwd ? git.repo : undefined
  const [revision, setRevision] = useState(0)
  const running = sessions.filter(t => t.running)
  const waiting = running.filter(t => t.question).length
  const hasAccount = pine.catalog?.providers.some(p => p.status)
  const canConnect = pine.catalog && !runtime.fatal && !running.length && !runtime.changing && !runtime.login
  const connectAccount = () => setDialog(canConnect ? 'connect' : 'settings')
  const folders = [...new Set([...pinned, ...sessions.flatMap(t => t.cwd ? [t.cwd] : [])].map(projectOf))]
  const inFolder = running.filter(t => t.cwd === cwd).length
  const refresh = () => setRevision(r => r + 1)

  useEffect(() => {
    setGit(undefined)
    showPanel(undefined)
  }, [cwd])
  useEffect(() => {
    if (!cwd || !runtime.status?.version || runtime.fatal) return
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
  }, [cwd, revision, inFolder, runtime.status, runtime.fatal])

  useEffect(() => {
    try { localStorage.projects = JSON.stringify(pinned) }
    catch (e) { setError('Could not save pinned projects: ' + reason(e)) }
  }, [pinned])

  function removed(path: string) {
    setPinned(paths => paths.filter(f => f !== path && !f.startsWith(path + '/')))
    pine.worktreeRemoved(path)
  }
  function archive(t: Task, choice = readWorktreeChoice(), remember = false) {
    const tree = pine.archiveTree(t)
    if (tree && choice === 'ask') {
      setDialog({ task: t, tree })
      return
    }
    setDialog(undefined)
    // Never remove files unless the session was successfully archived first.
    if (!pine.setArchived(t, true) || !tree) return
    if (remember) {
      try { writeWorktreeChoice(choice) }
      catch (e) { setError('Could not save your worktree preference: ' + reason(e)) }
    }
    if (choice !== 'delete') return
    if (typeof dialog === 'object' && (dialog.tree.path !== tree.path || dialog.tree.branch !== tree.branch)) {
      setError('Session archived. The worktree changed and was not deleted.')
      return
    }
    void request('manage', { cwd: tree.root, action: 'removeTree', value: tree.path, expectedBranch: tree.branch })
      .then(() => { removed(tree.path); refresh() })
      .catch(e => setError(`Session archived. Could not delete worktree “${tree.branch}”: ${reason(e)}`))
  }
  function project(path: string, moveDraft = false, workspace?: Workspace) {
    setPinned(paths => [path, ...paths.filter(f => f !== path)])
    newTask(path, moveDraft, workspace)
  }
  async function pick(moveDraft = false) {
    try {
      const path = await open({ directory: true, multiple: false, title: 'Choose a project folder' })
      if (path) project(path, moveDraft)
    } catch (e) { setError(reason(e)) }
  }
  function togglePanel(next: 'changes' | 'git') {
    if (!repo) return
    refresh()
    showPanel(next === panel || (next === 'changes' && filesOpen) ? undefined : next)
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
    {sidebar && <Sidebar {...{ pine, folders, archive }} pick={() => pick()} collapse={() => showSidebar(false)}
      showDialog={setDialog}/>}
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
          }}>{waiting ? <><MessageCircleQuestionMark/>{waiting === running.length ? waiting : `${waiting} of ${running.length}`} waiting</>
            : <><LoaderCircle className="spin"/>{running.length} running</>}</button>}
          {repo && <>
            {repo.branches.includes(repo.branch) && <PullRequestLink key={`${repo.root}:${repo.branch}`} repo={repo} onError={setError}/>}
            <button className={'pick ' + (panel === 'git' ? 'selected' : '')}
              title="Branches and worktrees" onClick={() => togglePanel('git')}><GitBranch/><span className="truncate">{repo.branch}</span></button>
            <button className={'icon changes ' + (filesOpen ? 'selected' : '')}
              title="Review changes (⌘⇧D)" onClick={() => togglePanel('changes')}>
              <Files/>{repo.changes.length > 0 && <small>{repo.changes.length}</small>}
            </button>
          </>}
        </div>
      </header>
      {(pine.error || pine.fatal) && <div className="banner">
        <span>{pine.fatal || pine.error}</span>
        {pine.fatal ? <button className="btn" onClick={() => setDialog('settings')}>Pi Runtime</button> :
          <Close onClick={() => setError('')}/>}
      </div>}
      <div className="work-area">
        <section className={'chat ' + (isDraft(task) ? 'empty' : '')}>
          {isDraft(task) ? <div className="intro">
            <div className="art"><PineMark size={52}/></div>
            {runtime.status && !runtime.status.version ? <>
              <h1>Set up Pi</h1>
              <p>Pine needs Pi to run agents. Install a private copy without changing your command-line tools.</p>
              <button className="btn solid" disabled={!!runtime.changing} onClick={() => runtime.change('install')}>
                {runtime.changing ? <><LoaderCircle className="spin"/>Installing Pi…</> : 'Install Pi for Pine'}
              </button>
              {runtime.message && <p role="status">{runtime.message}</p>}
            </> : pine.catalog && !pine.models.length && !pine.fatal ? <>
              <h1>{hasAccount ? 'No chat models available' : 'Connect an AI account'}</h1>
              <p>{hasAccount ? runtime.refreshing ? 'Checking for available models…' : 'Check your accounts or refresh models in Settings.'
                : 'Sign in with a subscription or use an API key to start chatting.'}</p>
              {hasAccount ? <button className="btn solid" onClick={() => setDialog('settings')}>Manage accounts</button> :
                <button className="btn solid" disabled={!canConnect} onClick={connectAccount}>Choose provider</button>}
            </> : <h1>{cwd && !isProjectChat(task.id) ? 'What should we work on?' : 'What can I help with?'}</h1>}
          </div> : <Transcript key={task.id} task={task} openFile={openFile}/>}
          <Composer pine={pine} repo={repo} folders={folders} pick={() => pick(true)} connectAccount={connectAccount}/>
        </section>
        {panel && cwd && (repo || panel === 'file') && <GitPanel key={filesOpen ? task.id : 'git'} cwd={cwd} repo={repo}
          view={panel} select={showPanel} file={file?.id === task.id ? file : undefined}
          refresh={refresh} close={() => showPanel(undefined)} open={path => project(path, false, 'local')}
          removed={removed}/>}
      </div>
    </main>
    {dialog === 'settings' && <Settings pine={pine} close={() => setDialog(undefined)}/>}
    {dialog === 'connect' && <ConnectAccount pine={pine} close={() => setDialog(undefined)}/>}
    {typeof dialog === 'object' && <ArchiveDialog {...dialog} close={() => setDialog(undefined)}
      choose={(choice, remember) => archive(dialog.task, choice, remember)}/>}
    {typeof dialog === 'string' && dialog !== 'settings' && dialog !== 'connect' && <SearchDialog {...{ folders, pine }} mode={dialog} close={() => setDialog(undefined)}/>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
