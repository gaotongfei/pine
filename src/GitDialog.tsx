import { useEffect, useRef, useState, type ReactNode } from 'react'
import { GitBranch, LoaderCircle, Sparkles } from 'lucide-react'
import type { API, Model } from '../shared/protocol'
import { request } from './bridge'
import { Close, Dialog } from './common'
import { reason } from './usePine'

export interface GitDialogProps {
  id: string; model?: Model; close: () => void; refresh: () => void
}

export function GitDialog({ label, action, generate, hint, submit, children, close, refresh }: {
  label: string; action: string; hint?: string; children: ReactNode
  generate?: () => Promise<void>; submit?: () => Promise<void>; close: () => void; refresh: () => void
}) {
  const fields = useRef<HTMLFieldSetElement>(null)
  const [busy, setBusy] = useState<'generate' | 'submit'>()
  const [error, setError] = useState('')
  const submitting = busy === 'submit'
  useEffect(() => { fields.current?.querySelector('input')?.focus() }, [])

  async function run(mode: 'generate' | 'submit') {
    const perform = mode === 'submit' ? submit : generate
    if (busy || !perform) return
    setBusy(mode)
    setError('')
    try {
      await perform()
      if (mode === 'submit') {
        close()
        refresh()
      }
    } catch (e) { setError(reason(e)) }
    finally { setBusy(undefined) }
  }

  return <Dialog label={label} close={() => { if (!submitting) close() }}>
    <div className="dialog-heading">{label}{!submitting && <Close onClick={close}/>}</div>
    <fieldset className="git-fields" ref={fields} disabled={!!busy}>
      {children}
      {error && <div className="error" role="alert">{error}</div>}
    </fieldset>
    <div className="dialog-foot">
      <button className="btn" disabled={!!busy || !generate} onClick={() => run('generate')}
        title={hint ?? 'Select a model to generate a draft'}>
        {busy === 'generate' ? <><LoaderCircle className="spin"/>Generating…</> : <><Sparkles/>Generate with AI</>}
      </button>
      <button className="btn push" disabled={submitting} onClick={close}>Cancel</button>
      <button className="btn solid" disabled={!!busy || !submit} onClick={() => run('submit')}>
        {submitting && <LoaderCircle className="spin"/>}{action}
      </button>
    </div>
  </Dialog>
}

export function QuickCommitDialog({ id, model, close, refresh }: GitDialogProps) {
  const [preview, setPreview] = useState<API['previewCommit'][1]>()
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  useEffect(() => {
    let stale = false
    request('previewCommit', { id }).then(result => {
      if (!stale) setPreview(result)
    }).catch(e => { if (!stale) setError(reason(e)) })
    return () => { stale = true }
  }, [id])
  const target = preview?.target
  return <GitDialog label="Quick Commit" action="Commit" close={close} refresh={refresh}
    hint={model && `Use ${model.name} to draft a Conventional Commits subject from the changes listed here`}
    generate={target && model ? async () => setMessage(await request('generateCommitMessage', { id, target, model: model.key })) : undefined}
    submit={target && message.trim() ? () => request('quickCommit', { id, target, message }) : undefined}>
    {preview ? <>
      <div className="row git-branches"><GitBranch/><code className="truncate" title={preview.target.branch}>{preview.target.branch}</code>
        <span className="push">{preview.target.staged ? 'Staged changes only' : 'All changes'} · {preview.files.length} {preview.files.length === 1 ? 'file' : 'files'}</span>
      </div>
      <div className="commit-files" aria-label="Files to commit">
        {preview.files.map(file => <div className="row" key={file.path}>
          <code className={file.status === 'D' ? 'danger' : 'mint'}>{file.status}</code>
          <span className="truncate" title={file.path}>{file.path}</span>
        </div>)}
      </div>
    </> : error ? <div className="error" role="alert">{error}</div> : <span>Checking changes…</span>}
    <label>Commit message<input required value={message} placeholder="Summarize the change" onChange={e => setMessage(e.target.value)}/></label>
    <span>{target?.staged && 'Unstaged changes won’t be included. '}This commit won’t be pushed.</span>
  </GitDialog>
}
