import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { API, PullRequestAction, PullRequestTarget } from '../shared/protocol.js'
import { git, partialGitOutput } from './git.js'
import { openWebLink } from './links.js'

const run = promisify(execFile)
async function gh(cwd: string, args: string[], timeout: number) {
  const env: NodeJS.ProcessEnv = {
    ...process.env, GH_REPO: undefined, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
  }
  // Dock launches omit Homebrew. Search it last without changing the agent's PATH.
  if (process.platform === 'darwin') env.PATH = `${env.PATH || '/usr/bin:/bin'}:/opt/homebrew/bin:/usr/local/bin`
  const { stdout } = await run('gh', args, { cwd, timeout, maxBuffer: 64 * 1024, env })
  return stdout
}

// Ask for the exact head ref, not unrelated PRs from forks with the same branch name.
const pullQuery = `query($owner: String!, $name: String!, $ref: String!) {
  repository(owner: $owner, name: $name) {
    url
    defaultBranchRef { name target { oid } }
    ref(qualifiedName: $ref) {
      target { oid }
      associatedPullRequests(first: 10, orderBy: {field: CREATED_AT, direction: DESC}) {
        nodes { number title url state isDraft }
      }
    }
  }
}`

function isPullRequestUrl(url: unknown): url is string {
  return typeof url === 'string' && /^https:\/\/github\.com\/[\w-]+\/(?!\.{1,2}\/)[\w.-]+\/pull\/[1-9]\d*$/.test(url)
}

export async function openPullRequest(url: string) {
  if (!isPullRequestUrl(url)) throw new Error('Invalid GitHub pull request link')
  await openWebLink(url)
}

function githubRepo(url: string) {
  return /^(?:https:\/\/(?:[^/\s@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/(?!\.{1,2}$)[\w.-]+)$/i.exec(url.replace(/\/$/, ''))?.[1]
}

// Match the URL for the operation: fetch and push can use different repos,
// and gh may have selected an upstream instead of the user's fork.
async function githubRemote(root: string, match?: { repository: string; push?: boolean }) {
  const names = (await git(root, 'remote')).trim().split('\n').filter(Boolean)
  const candidates = match || names.length === 1 ? names : names.filter(name => name === 'origin')
  for (const name of candidates) {
    const urls = await git(root, 'remote', 'get-url', ...(match?.push ? ['--push'] : []), '--all', '--', name)
    const repository = githubRepo(urls.trimEnd().replace(/\.git\/?$/, ''))
    if (repository && (!match || repository.toLowerCase() === match.repository.toLowerCase())) return { name, repository }
  }
}

type Checkout = API['pullRequest'][0]
const oid = /^[0-9a-f]{40}$/

async function target({ root, branch }: Checkout, repository: string | undefined, base: string, baseOid: string,
  remoteHead: string | null, browser: boolean): Promise<PullRequestTarget | null> {
  if (!repository || !base || base === branch || !oid.test(baseOid) || (remoteHead !== null && !oid.test(remoteHead))) return null
  const [current, commit] = await Promise.all([git(root, 'branch', '--show-current'), git(root, 'rev-parse', '--verify', 'HEAD')])
  const head = commit.trim()
  if (current.trim() !== branch || head === baseOid) return null
  // Both GraphQL and ls-remote can report a tip newer than our last fetch.
  // Fetch only its history, without moving refs or replacing the user's FETCH_HEAD.
  try { await git(root, 'cat-file', '-e', baseOid) }
  catch (error) {
    if ((error as { code?: number }).code !== 1) throw error
    const remote = await githubRemote(root, { repository })
    if (!remote) return null
    await git(root, 'fetch', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head',
      '--refmap=', '--', remote.name, baseOid)
  }
  // A behind-only branch has no commits to propose. Require a known common history.
  const ancestor = await git(root, 'merge-base', baseOid, head)
  if (ancestor.trim() === head) return null
  return { status: 'Create', repository, branch, base, head, baseOid, pushed: remoteHead === head, browser }
}

async function browserTarget(checkout: Checkout) {
  const remote = await githubRemote(checkout.root)
  if (!remote) return null
  const ref = `refs/heads/${checkout.branch}`
  const refs = await git(checkout.root, 'ls-remote', '--symref', '--', remote.name, 'HEAD', ref)
  const base = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(refs)?.[1]
  const tips = new Map(refs.trimEnd().split('\n').map(line => {
    const [hash, name] = line.split('\t')
    return [name, hash]
  }))
  const baseOid = tips.get('HEAD')
  return base && baseOid ? target(checkout, remote.repository, base, baseOid, tips.get(ref) ?? null, true) : null
}

export async function pullRequest(checkout: Checkout, canCreate = true): Promise<PullRequestAction | null> {
  const { root, branch } = checkout
  try {
    const stdout = await gh(root, [
      'api', 'graphql', '--hostname', 'github.com', '-F', 'owner={owner}', '-F', 'name={repo}',
      '-f', `ref=refs/heads/${branch}`, '-f', `query=${pullQuery}`,
    ], 8000)
    const { data, errors } = JSON.parse(stdout)
    if (errors?.length) return null
    const repo = data.repository
    const prs = repo.ref === null ? [] : repo.ref.associatedPullRequests.nodes
    const pr = prs.find((p: { state: string }) => p.state === 'OPEN') ?? prs[0]
    if (pr) {
      const { number, title, url, state, isDraft } = pr
      if (typeof title !== 'string' || !Number.isSafeInteger(number) ||
          !isPullRequestUrl(url) || !url.endsWith(`/pull/${number}`)) return null
      const status = state === 'OPEN' ? (isDraft ? 'Draft' : 'Open') :
        state === 'MERGED' ? 'Merged' : state === 'CLOSED' ? 'Closed' : null
      return status ? { number, title, url, status } : null
    }
    if (!canCreate) return null
    const base = repo.defaultBranchRef
    return await target(checkout, githubRepo(repo.url), base.name, base.target.oid,
      repo.ref === null ? null : repo.ref.target.oid, false)
  } catch (error) {
    // Only a missing CLI warrants the browser path. A failed lookup is not proof of no PR.
    if (canCreate && (error as NodeJS.ErrnoException).code === 'ENOENT') return browserTarget(checkout).catch(() => null)
    return null
  }
}

async function verifiedTarget(root: string, expected: PullRequestTarget) {
  const current = await pullRequest({ root, branch: expected.branch })
  if (current?.status !== 'Create' || current.repository !== expected.repository || current.head !== expected.head ||
      current.base !== expected.base || current.baseOid !== expected.baseOid || current.browser !== expected.browser ||
      (!current.pushed && expected.pushed !== false)) {
    throw new Error('The branch or pull request changed. Refresh Git and reopen the dialog.')
  }
  return current
}

export async function pullRequestChanges(root: string, expected: PullRequestTarget) {
  const { head, baseOid } = await verifiedTarget(root, expected)
  const [commits, diff] = await Promise.all([
    git(root, 'log', '--format=%B', '-50', `${baseOid}..${head}`, '--').catch(partialGitOutput),
    git(root, 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--no-relative', `${baseOid}...${head}`, '--').catch(partialGitOutput),
  ])
  return { commits: commits.slice(0, 8000), diff: diff.slice(0, 40000) }
}

// Return a prefilled comparison only when gh is unavailable. The caller opens
// it outside the webview; CLI creation stays in Pine.
export async function publishPullRequest(root: string, input: API['createPullRequest'][0]) {
  const title = input.title.trim()
  const { description } = input
  if (!title || /[\r\n\0]/.test(title) || description.includes('\0')) throw new Error('Invalid pull request title or description.')
  const { repository, branch, base, head, browser, pushed } = await verifiedTarget(root, input.target)
  if (!pushed) {
    const remote = await githubRemote(root, { repository, push: true })
    if (!remote) throw new Error(`No matching GitHub push remote for ${repository}.`)
    // Push exactly the approved commit, never the index, a moving HEAD, or extra tags.
    await git(root, 'push', '--no-follow-tags', '--recurse-submodules=no', '--', remote.name, `${head}:refs/heads/${branch}`)
      .catch(() => { throw new Error(`Could not push ${branch}. Check Git access and whether the remote branch has changed.`) })
  }
  if (browser) {
    const compare = `${encodeURIComponent(base)}...${encodeURIComponent(branch)}`
    const query = new URLSearchParams({ expand: '1', title, body: description })
    return `https://github.com/${repository}/compare/${compare}?${query}`
  }
  await gh(root, ['pr', 'create', '--repo', `github.com/${repository}`, '--base', base, '--head', branch,
    '--title', title, '--body', description], 30000).catch(() => {
    throw new Error('GitHub CLI could not create the pull request. Check GitHub access and whether a PR already exists.')
  })
}
