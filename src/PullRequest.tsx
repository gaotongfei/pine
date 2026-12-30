import { useEffect, useState } from 'react'
import {
  ArrowRight, ArrowUp, ArrowUpRight, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestCreate,
  GitPullRequestDraft, LoaderCircle,
} from 'lucide-react'
import type { PullRequestAction, PullRequestTarget, PushTarget, Repository } from '../shared/protocol'
import { request } from './bridge'
import { GitDialog, type GitDialogProps } from './GitDialog'
import { reason } from './usePine'

const pullIcons = {
  Open: GitPullRequest, Draft: GitPullRequestDraft, Merged: GitMerge, Closed: GitPullRequestClosed,
}

export function RemoteActions({ repo, taskId, onCreate, onError, refresh }: {
  repo: Repository; taskId?: string; onCreate: (target: PullRequestTarget) => void; onError: (message: string) => void; refresh: () => void
}) {
  const [pr, setPr] = useState<PullRequestAction | null>(null)
  const [target, setTarget] = useState<PushTarget | null>(null)
  const [pushing, setPushing] = useState(false)
  useEffect(() => {
    let stale = false
    const { root, branch } = repo
    request('pullRequest', { root, branch, taskId }).catch(() => null).then(result => {
      if (!stale) setPr(result)
    })
    if (taskId) request('pushStatus', { id: taskId, branch }).catch(() => null).then(result => {
      if (!stale) setTarget(result)
    })
    return () => { stale = true }
  }, [repo, taskId])

  async function push() {
    if (!taskId || !target || pushing) return
    setPushing(true)
    onError('')
    try {
      await request('pushBranch', { id: taskId, target })
      setTarget(null)
      // Don't open a stale “Push & Create PR” dialog while GitHub refreshes.
      setPr(current => current?.status === 'Create' ? null : current)
    } catch (e) { onError(reason(e)) }
    finally {
      setPushing(false)
      refresh()
    }
  }

  return <>
    {taskId && target && <button className="push-branch" disabled={pushing} onClick={push}
      title={`Push ${target.count} ${target.count === 1 ? 'commit' : 'commits'} to ${target.remote}/${target.branch}`}>
      {pushing ? <><LoaderCircle className="spin"/>Pushing…</> : <><ArrowUp/>Push {target.count}</>}
    </button>}
    {pr && (taskId || pr.status !== 'Create') && <PullRequestButton pr={pr} onCreate={onCreate} onError={onError} pushing={pushing}/>}
  </>
}

function PullRequestButton({ pr, onCreate, onError, pushing }: {
  pr: PullRequestAction; onCreate: (target: PullRequestTarget) => void; onError: (message: string) => void; pushing: boolean
}) {
  if (pr.status === 'Create') return <button className="pull-request" data-status="Create" disabled={pushing}
    title={`Create a pull request\n${pr.branch} → ${pr.base}`} aria-haspopup="dialog" onClick={() => onCreate(pr)}>
    <GitPullRequestCreate/>Create PR
  </button>
  const Icon = pullIcons[pr.status]
  return <button role="link" className="pull-request" data-status={pr.status}
    title={`${pr.title}\n${pr.status} · View #${pr.number} on GitHub`}
    aria-label={`View ${pr.status.toLowerCase()} pull request #${pr.number} on GitHub: ${pr.title}`}
    onClick={() => request('openPullRequest', pr.url).catch(e => onError(reason(e)))}>
    <Icon/>#{pr.number}<ArrowUpRight/>
  </button>
}

export function PullRequestDialog({ target, id, model, dirty, close, refresh }: GitDialogProps & {
  target: PullRequestTarget; dirty: boolean
}) {
  const [{ title, description }, setDraft] = useState({ title: '', description: '' })
  const action = (target.pushed ? '' : 'Push & ') + (target.browser ? 'Open GitHub' : 'Create PR')
  return <GitDialog label="Create pull request" action={action} close={close} refresh={refresh}
    hint={model && `Use ${model.name} to draft both fields from committed changes, commit messages and this task’s conversation`}
    generate={model && (async () => setDraft(await request('generatePullRequest', { id, target, model: model.key })))}
    submit={title.trim() ? () => request('createPullRequest', { id, target, title: title.trim(), description }) : undefined}>
    <div className="row git-branches">
      <code className="truncate" title={target.branch}>{target.branch}</code><ArrowRight aria-label="into"/>
      <code className="truncate" title={target.base}>{target.base}</code>
      <span className="truncate push" title={target.repository}>{target.repository}</span>
    </div>
    <label>Title<input required placeholder="Summarize the change" value={title}
      onChange={e => setDraft({ title: e.target.value, description })}/></label>
    <label>Description<textarea rows={8} placeholder="Describe what changed and why (Markdown supported)"
      value={description} onChange={e => setDraft({ title, description: e.target.value })}/></label>
    {dirty && <span>Uncommitted changes won’t be included.</span>}
    {target.browser && <span>GitHub CLI isn’t installed. Finish creating the PR on GitHub.</span>}
  </GitDialog>
}
