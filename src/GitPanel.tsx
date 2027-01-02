import { useEffect, useState } from 'react'
import { ChevronRight, RefreshCw } from 'lucide-react'
import type { API, Change, Repository } from '../shared/protocol'
import { request } from './bridge'
import { Close, Diff } from './common'
import { FileViewer } from './FileViewer'
import { ResizablePanel } from './ResizablePanel'
import { reason } from './usePine'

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
  cwd: string; repo?: Repository | null; view: 'changes' | 'file'
  select: (view: 'changes' | 'file') => void; file?: API['previewFile'][0]
  refresh: () => void; close: () => void
}

export function GitPanel({ cwd, repo, view, select, file, refresh, close }: Props) {
  const [revision, reloadFile] = useState(0)
  return <ResizablePanel panel="git-panel">
    <div className="panel-header">
      {repo ? <div className="file-tabs" role="group" aria-label="File view">
        <button aria-pressed={view === 'changes'} onClick={() => select('changes')}>Changes</button>
        <button aria-pressed={view === 'file'} onClick={() => select('file')}>File</button>
      </div> : <strong>File</strong>}
      {view === 'file' ? <button className="icon push" title="Refresh file" disabled={!file}
        onClick={() => reloadFile(n => n + 1)}><RefreshCw/></button> :
        <button className="icon push" title="Refresh Git" onClick={refresh}><RefreshCw/></button>}
      <Close onClick={close}/>
    </div>
    {view === 'file' && (file ? <FileViewer key={revision} file={file}/> :
      <div className="hint">Select a file link in a reply to preview it here.</div>)}
    {repo && <div className="panel-body" hidden={view === 'file'}>
      <div className="hint">{repo.changes.length ? 'All uncommitted changes in this worktree' : 'Working tree clean'}</div>
      {repo.changes.map(file => <FileDiff key={file.path} file={file} cwd={cwd}/>)}
    </div>}
  </ResizablePanel>
}
