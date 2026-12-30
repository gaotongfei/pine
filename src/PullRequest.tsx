import { useEffect, useState } from 'react'
import {
  ArrowRight, ArrowUpRight, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestCreate,
  GitPullRequestDraft,
} from 'lucide-react'
import type { PullRequestAction, PullRequestTarget, Repository } from '../shared/protocol'
import { request } from './bridge'
import { GitDialog, type GitDialogProps } from './GitDialog'
import { reason } from './usePine'

const pullIcons = {
  Open: GitPullRequest, Draft: GitPullRequestDraft, Merged: GitMerge, Closed: GitPullRequestClosed,
}

export function PullRequestButton({ repo, taskId, onCreate, onError }: {
  repo: Repository; taskId?: string; onCreate: (target: PullRequestTarget) => void; onError: (message: string) => void
}) {
  const [pr, setPr] = useState<PullRequestAction | null>(null)
  useEffect(() => {
    let stale = false
    const { root, branch } = repo
    request('pullRequest', { root, branch, taskId }).catch(() => null).then(result => {
      if (!stale) setPr(result)
    })
    return () => { stale = true }
  }, [repo, taskId])
  if (!pr) return null
  if (pr.status === 'Create') return !!taskId && <button className="pull-request" data-status="Create"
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
