import { useCallback, useEffect, useRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { open } from '@tauri-apps/plugin-dialog'
import {
  ChevronRight, Files, Folder, GitBranch, GitCommitHorizontal, LoaderCircle, MessageCircle, PanelLeft,
} from 'lucide-react'
import { isProjectChat, isStartedCodingTask, type API, type PullRequestTarget, type Repository } from '../shared/protocol'
import { ConnectAccount } from './Accounts'
import { request } from './bridge'
import { Close, PineMark } from './common'
import { Composer } from './Composer'
import { FindInSession } from './FindInSession'
import { CommitDialog } from './GitDialog'
import { GitPanel } from './GitPanel'
import { PullRequestDialog, RemoteActions } from './PullRequest'
import { ResizablePanel } from './ResizablePanel'
import { archiveSession, readWorktreeChoice, sidebarHistory, type ArchiveWorktree } from './sessionArchive'
import { ArchiveDialog, RemoveProjectDialog, SearchDialog, Settings, Sidebar, WorktreeTag, type DialogName } from './Sidebar'
import { Transcript } from './Transcript'
import { isDraft, nameOf, reason, usePine, type Task, type Workspace } from './usePine'
import './styles.css'

function App() {
  const [pinned, setPinned] = useState<string[]>(() => JSON.parse(localStorage.projects || '[]'))
  const [revision, setRevision] = useState(0)
  const refresh = () => setRevision(r => r + 1)
  const [panel, showPanel] = useState<'changes' | 'file' | 'git' | { side: string }>()
  const pine = usePine(pinned, refresh, typeof panel === 'object' ? panel.side : undefined)
  const { task, side, running, sessions, newTask, setError, projectOf, runtime } = pine
  const { cwd } = task
  const [sidebar, showSidebar] = useState(true)
  const [finding, setFinding] = useState(false)
  const findInput = useRef<HTMLInputElement>(null)
  const transcript = useRef<HTMLDivElement>(null)
  const [dialog, setDialog] = useState<DialogName | 'connect' | 'commit' | { task: Task; tree: ArchiveWorktree } | { pr: PullRequestTarget }>()
  const coding = isStartedCodingTask(task)
  const [file, setFile] = useState<API['previewFile'][0]>()
  const openFile = useCallback((href: string) => {
    setFile({ id: task.id, href })
    showPanel('file')
  }, [task.id])
  const filesOpen = panel === 'changes' || panel === 'file'
  const [git, setGit] = useState<{ cwd: string; repo: Repository | null }>()
  const repo = git?.cwd === cwd ? git.repo : undefined
  const hasAccount = pine.catalog?.providers.some(p => p.status)
  const canConnect = pine.catalog && !runtime.fatal && !running.length && !runtime.changing && !runtime.login
  const connectAccount = () => setDialog(canConnect ? 'connect' : 'settings')
  const folders = [...new Set([...pinned, ...sessions.flatMap(t => t.cwd ? [t.cwd] : [])].map(projectOf))]
  const history = sidebarHistory(folders, pine.archived, projectOf, pine.removedProjects)
  const removal = typeof dialog === 'object' && 'remove' in dialog ? pine.planRemoval(dialog.remove) : undefined
  const archiveView = typeof dialog === 'object' && 'archive' in dialog
    ? { folder: dialog.archive, sessions: history.archives.get(dialog.archive) ?? [] } : undefined
  const pendingArchive = typeof dialog === 'object' && 'tree' in dialog ? dialog : undefined
  const inFolder = running.filter(t => t.cwd === cwd).length

  useEffect(() => {
    setFinding(false)
    showPanel(current => typeof current === 'object' ? undefined : current)
  }, [task.id])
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
    try {
      const value = JSON.stringify(pinned)
      if (localStorage.projects !== value) localStorage.projects = value
    } catch (e) { setError('Could not save pinned projects: ' + reason(e)) }
  }, [pinned])

  function removed(path: string) {
    setPinned(paths => paths.filter(f => f !== path && !f.startsWith(path + '/')))
    pine.worktreeRemoved(path)
  }
  function archive(t: Task, choice = readWorktreeChoice(), remember = false) {
    const tree = pendingArchive?.tree ?? pine.archiveTree(t)
    if (tree && choice === 'ask') {
      setDialog({ task: t, tree })
      return
    }
    setDialog(undefined)
    void archiveSession(pine, t, tree, choice, remember, deleteWorktree)
  }
  function deleteWorktree(tree: ArchiveWorktree) {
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
        if (finding) { e.preventDefault(); setFinding(false) }
        else if (panel) showPanel(undefined)
        else if (task.running) pine.stop()
        return
      }
      if (!e.metaKey && !e.ctrlKey) return
      switch (e.key.toLowerCase()) {
        case 'f':
          if (e.altKey || e.shiftKey) return
          setFinding(true)
          findInput.current?.focus()
          findInput.current?.select()
          break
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
    {sidebar && <Sidebar {...history} pine={pine} archive={archive} pick={() => pick()} collapse={() => showSidebar(false)}
      showDialog={setDialog}/>}
    <main>
      <header data-tauri-drag-region="deep">
        {!sidebar && <button className="icon" title="Show sidebar (⌘B)" onClick={() => showSidebar(true)}><PanelLeft/></button>}
        <div className="crumbs">
          {cwd ? <>
            <Folder/><span className="truncate" title={cwd}>{nameOf(projectOf(cwd))}</span>
            <WorktreeTag tree={pine.worktreeOf(task)}/><ChevronRight/>
          </> : <MessageCircle/>}
          <strong className="truncate">{task.title}</strong>
          {isProjectChat(task.id) && <span className="chat-tag">Chat</span>}
        </div>
        {repo && <div className="header-actions">
          {coding && repo.changes.length > 0 && repo.branch !== 'Detached HEAD' && <button className="commit-button"
            title="Commit" aria-label="Commit" aria-haspopup="dialog" onClick={() => setDialog('commit')}>
            <GitCommitHorizontal/><span>Commit</span>
          </button>}
          {repo.branches.includes(repo.branch) && <RemoteActions key={`${repo.root}:${repo.branch}`} repo={repo}
            taskId={coding ? task.id : undefined} onCreate={pr => setDialog({ pr })} onError={setError} refresh={refresh}/>}
          <button className={'pick ' + (panel === 'git' ? 'selected' : '')}
            title="Branches and worktrees" onClick={() => togglePanel('git')}><GitBranch/><span className="truncate">{repo.branch}</span></button>
          <button className={'icon changes ' + (filesOpen ? 'selected' : '')}
            title="Review changes (⌘⇧D)" onClick={() => togglePanel('changes')}>
            <Files/>{repo.changes.length > 0 && <small>{repo.changes.length}</small>}
          </button>
        </div>}
      </header>
      {(pine.error || pine.fatal) && <div className="banner">
        <span>{pine.fatal || pine.error}</span>
        {pine.fatal ? <button className="btn" onClick={() => setDialog('settings')}>Pi Runtime</button> :
          <Close onClick={() => setError('')}/>}
      </div>}
      <div className="work-area">
        <section className={'chat ' + (isDraft(task) ? 'empty' : '')}>
          {finding && <FindInSession task={task} transcript={transcript} input={findInput} close={() => setFinding(false)}/>}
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
          </div> : <Transcript key={task.id} task={task} openFile={openFile} scroll={transcript} finding={finding}
            activeSide={side?.task.id} openSide={target => {
              const id = pine.openSide(target)
              if (id) showPanel({ side: id })
            }}/>}
          <Composer pine={pine} repo={repo} folders={folders} pick={() => pick(true)} connectAccount={connectAccount} finding={finding}/>
        </section>
        {side && <ResizablePanel panel="side-chat">
          <div className="panel-header"><MessageCircle className="mint"/><strong>Side chat</strong>
            <span className="chat-tag">{cwd ? 'Read only' : 'No local files'}</span>
            <span className="push"/><Close onClick={() => showPanel(undefined)}/>
          </div>
          <blockquote className="side-quote">{side.task.side?.text}</blockquote>
          <section className="chat" key={side.task.id} aria-label="Side chat">
            <Transcript task={side.task} openFile={openFile}/>
            <Composer pine={pine} side={side} connectAccount={connectAccount} finding={finding}/>
          </section>
        </ResizablePanel>}
        {typeof panel === 'string' && cwd && (repo || panel === 'file') && <GitPanel key={filesOpen ? task.id : 'git'} cwd={cwd} repo={repo}
          view={panel} select={showPanel} file={file?.id === task.id ? file : undefined}
          refresh={refresh} close={() => showPanel(undefined)} open={path => project(path, false, 'local')}
          removed={removed}/>}
      </div>
    </main>
    {dialog === 'commit' && <CommitDialog id={task.id} model={pine.model} close={() => setDialog(undefined)} refresh={refresh}/>}
    {typeof dialog === 'object' && 'pr' in dialog && <PullRequestDialog target={dialog.pr} id={task.id} model={pine.model}
      dirty={!!repo?.changes.length} close={() => setDialog(undefined)} refresh={refresh}/>}
    {dialog === 'settings' && <Settings pine={pine} close={() => setDialog(undefined)}/>}
    {dialog === 'connect' && <ConnectAccount pine={pine} close={() => setDialog(undefined)}/>}
    {removal && <RemoveProjectDialog plan={removal} close={() => setDialog(undefined)} remove={async () => {
      if (await pine.removeProject(removal)) setPinned(removal.pinned)
      setDialog(undefined)
    }}/>}
    {pendingArchive && <ArchiveDialog {...pendingArchive} close={() => setDialog(undefined)}
      choose={(choice, remember) => archive(pendingArchive.task, choice, remember)}/>}
    {(dialog === 'search' || archiveView) && <SearchDialog {...{ folders, pine }} archive={archiveView} close={() => setDialog(undefined)}/>}
  </div>
}

createRoot(document.getElementById('root')!).render(<App/>)
