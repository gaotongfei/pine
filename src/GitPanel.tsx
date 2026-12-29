import { useEffect, useState } from 'react'
import {
  ArrowUpRight, Check, ChevronRight, GitBranch, GitFork, GitMerge, GitPullRequest, GitPullRequestClosed,
  GitPullRequestCreate, GitPullRequestDraft, LoaderCircle, Plus, RefreshCw, Trash2,
} from 'lucide-react'
import type { API, Change, GitAction, PullRequestAction, Repository } from '../shared/protocol'
import { request } from './bridge'
import { Close, Diff } from './common'
import { FileViewer } from './FileViewer'
import { ResizablePanel } from './ResizablePanel'
import { reason } from './usePine'

const pullIcons = {
  Open: GitPullRequest, Draft: GitPullRequestDraft, Merged: GitMerge, Closed: GitPullRequestClosed, Create: GitPullRequestCreate,
}

function pullTitle(pr: PullRequestAction, branch: string) {
  if (pr.status !== 'Create') return `${pr.title}\n${pr.status} · View #${pr.number} on GitHub`
  if (!pr.pushed) return `Push ${branch} before creating a pull request.\nCompare branches on GitHub`
  if (pr.base === branch) return 'Choose branches for a pull request on GitHub'
  return `Create a pull request on GitHub\n${branch} → ${pr.base}`
}

export function PullRequestLink({ repo, onError }: { repo: Repository; onError: (message: string) => void }) {
  const [pr, setPr] = useState<PullRequestAction | null>(null)
  useEffect(() => {
    let stale = false
    const { root, branch } = repo
    request('pullRequest', { root, branch }).catch(() => null).then(result => {
      if (!stale) setPr(result)
    })
    return () => { stale = true }
  }, [repo])
  if (!pr) return null
  const Icon = pullIcons[pr.status]
  const create = pr.status === 'Create'
  return <button role="link" className="pull-request" data-status={pr.status} title={pullTitle(pr, repo.branch)}
    aria-label={create ? 'Create PR on GitHub' : `View ${pr.status.toLowerCase()} pull request #${pr.number} on GitHub: ${pr.title}`}
    onClick={() => request('openPullRequest', pr.url).catch(e => onError(reason(e)))}>
    <Icon/>{create ? 'Create PR' : `#${pr.number}`}<ArrowUpRight/>
  </button>
}

function FileDiff({ file, cwd }: { file: Change; cwd: string }) {
  const [open, set] = useState(false)
  const [text, show] = useState<string>()
  useEffect(() => {
    if (!open) return
    let stale = false
    request('patch', { cwd, path: file.path }).then(value => {
      if (!stale) show(value || 'No text changes')
    }).catch(e => { if (!stale) show(reason(e)) })
    return () => { stale = true }
  }, [open, cwd, file])
  return <div className="file-diff">
    <button className="nav" title={file.path} onClick={() => set(!open)}>
      <ChevronRight className={open ? 'expanded' : ''}/><span className="truncate">{file.path}</span>
      <code className={file.status.includes('D') ? 'danger' : 'mint'}>{file.status === '??' ? 'U' : file.status}</code>
    </button>
    {open && (text ? <Diff text={text}/> : <div className="hint">Loading diff…</div>)}
  </div>
}

type Props = {
  cwd: string; repo?: Repository | null; view: 'changes' | 'file' | 'git'
  select: (view: 'changes' | 'file') => void; file?: API['previewFile'][0]
  refresh: () => void; close: () => void; open: (path: string) => void; removed: (path: string) => void
}

export function GitPanel({ cwd, repo, view, select, file, refresh, close, open, removed }: Props) {
  const [revision, reloadFile] = useState(0)
  const [form, setForm] = useState<'create' | 'addTree'>()
  const [value, setValue] = useState('')
  const [confirm, setConfirm] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function run(action: GitAction['action'], value: string) {
    if (!repo) return
    setError('')
    setBusy(true)
    try {
      const path = await request('manage', { cwd, action, value })
      setForm(undefined)
      setConfirm(undefined)
      setValue('')
      if (action === 'removeTree') removed(value)
      if (action === 'addTree') open(path)
      else refresh()
    } catch (e) { setError(reason(e)) }
    finally { setBusy(false) }
  }
  function newForm(action: typeof form) {
    setValue('')
    setForm(action)
    setError('')
  }
  return <ResizablePanel panel="git-panel">
    <div className="panel-header">
      {view === 'git' ? <strong>Branches & worktrees</strong> : repo ?
        <div className="file-tabs" role="group" aria-label="File view">
          <button aria-pressed={view === 'changes'} onClick={() => select('changes')}>Changes</button>
          <button aria-pressed={view === 'file'} onClick={() => select('file')}>File</button>
        </div> : <strong>File</strong>}
      {busy && <LoaderCircle className="spin"/>}
      {view === 'file' ? <button className="icon push" title="Refresh file" disabled={!file}
        onClick={() => reloadFile(n => n + 1)}><RefreshCw/></button> :
        <button className="icon push" title="Refresh Git" onClick={refresh}><RefreshCw/></button>}
      <Close onClick={close}/>
    </div>
    {view === 'file' && (file ? <FileViewer key={revision} file={file}/> :
      <div className="hint">Select a file link in a reply to preview it here.</div>)}
    {repo && <div className="panel-body" hidden={view === 'file'}>
      {view !== 'git' ? <>
        <div className="hint">{repo.changes.length ? 'All uncommitted changes in this worktree' : 'Working tree clean'}</div>
        {repo.changes.map(file => <FileDiff key={file.path} file={file} cwd={cwd}/>)}
      </> : <>
        <div className="section-label">Local branches<button className="icon" title="New branch" onClick={() => newForm('create')}><Plus/></button></div>
        <div className="branch-list">
          {[repo.branch, ...repo.branches.filter(b => b !== repo.branch)].map(b => <button key={b} className="nav"
            disabled={busy || b === repo.branch} onClick={() => run('switch', b)}>
            <GitBranch/><span className="truncate">{b}</span>{b === repo.branch && <Check className="mint push"/>}
          </button>)}
        </div>
        <div className="section-label">Worktrees<button className="icon" title="New worktree" onClick={() => newForm('addTree')}><Plus/></button></div>
        {repo.trees.map((tree, i) => <div key={tree.path} className="tree">
          <div className="row">
            <button title={tree.path} className="nav" disabled={tree.path === repo.root || busy} onClick={() => open(tree.path)}>
              <GitFork/><span className="truncate">{tree.branch}<small className="truncate">{tree.path}</small></span>
              {tree.path !== repo.root && <ArrowUpRight/>}
            </button>
            {i > 0 && tree.path !== repo.root && <button className="icon" title="Remove worktree" onClick={() => setConfirm(tree.path)}><Trash2/></button>}
          </div>
          {tree.path === confirm && <div className="confirm">Remove this worktree from disk? The branch will be kept.
            <div className="row">
              <button className="btn" onClick={() => setConfirm(undefined)}>Cancel</button>
              <button className="btn danger" disabled={busy} onClick={() => run('removeTree', tree.path)}>Remove</button>
            </div>
          </div>}
        </div>)}
        {form ? <form onSubmit={e => { e.preventDefault(); void run(form, value.trim()) }}>
          <strong>{form === 'create' ? 'Create and switch branch' : 'Create worktree'}</strong>
          <input autoFocus placeholder="Branch name" value={value} onChange={e => setValue(e.target.value)}/>
          {form === 'addTree' && <p>Open a numbered workspace under ~/.pine/worktrees. A missing branch will be created from HEAD.</p>}
          <div className="row"><button type="button" className="btn" onClick={() => newForm(undefined)}>Cancel</button>
            <button className="btn solid" disabled={!value.trim() || busy}>Create</button></div>
        </form> : <div className="row actions">
          <button className="btn" onClick={() => newForm('create')}><Plus/>Branch</button>
          <button className="btn" onClick={() => newForm('addTree')}><Plus/>Worktree</button>
        </div>}
        {error && <p className="error">{error}</p>}
      </>}
    </div>}
  </ResizablePanel>
}
