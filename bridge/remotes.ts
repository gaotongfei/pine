import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import type { PushTarget } from '../shared/protocol.js'
import { git } from './git.js'

const run = promisify(execFile)
export async function gh(cwd: string, args: string[], timeout: number) {
  const env: NodeJS.ProcessEnv = {
    ...process.env, GH_REPO: undefined, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1',
  }
  // Dock launches omit Homebrew. Search it last without changing the agent's PATH.
  if (process.platform === 'darwin') env.PATH = `${env.PATH || '/usr/bin:/bin'}:/opt/homebrew/bin:/usr/local/bin`
  const { stdout } = await run('gh', args, { cwd, timeout, maxBuffer: 64 * 1024, env })
  return stdout
}

export function githubRepo(url: string) {
  return /^(?:https:\/\/(?:[^/\s@]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w-]+\/(?!\.{1,2}$)[\w.-]+)$/i.exec(url.replace(/\/$/, ''))?.[1]
}

async function repositoryId(root: string, name: string) {
  const endpoint = `repos/${name}`
  try {
    const data = await gh(root, ['api', '--hostname', 'github.com', endpoint], 8000)
    return JSON.parse(data).id
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
    // Without gh, only public redirects can be verified. Never forward Git credentials.
    const response = await fetch(`https://api.github.com/${endpoint}`, { signal: AbortSignal.timeout(8000) })
    if (response.ok) return (await response.json() as { id?: number }).id
  }
}

// GitHub redirects old names after a transfer. Only accept a different name
// if GitHub confirms both refer to the same immutable repository ID.
async function sameGithubRepo(root: string, a: string, b: string) {
  if (a.toLowerCase() === b.toLowerCase()) return true
  const [left, right] = await Promise.all([a, b].map(name => repositoryId(root, name).catch(() => undefined)))
  return Number.isSafeInteger(left) && left > 0 && left === right
}

async function remoteUrl(root: string, name: string, push = false) {
  const urls = await git(root, 'remote', 'get-url', ...(push ? ['--push'] : []), '--all', '--', name)
  // A single git push can otherwise publish to several destinations.
  const url = urls.replace(/\n$/, '')
  if (url && !/[\r\n]/.test(url)) return url
}

const remoteRepo = (url: string) => githubRepo(url.replace(/\.git\/?$/, ''))

// Match the URL for the operation: fetch and push can use different repos,
// and gh may have selected an upstream instead of the user's fork.
export async function githubRemote(root: string, match?: { repository: string; push?: boolean }) {
  const names = (await git(root, 'remote')).trim().split('\n').filter(Boolean)
  const candidates = match || names.length === 1 ? names : names.filter(name => name === 'origin')
  const aliases = []
  for (const name of candidates) {
    const url = await remoteUrl(root, name, match?.push)
    const repository = url && remoteRepo(url)
    if (!repository) continue
    if (!match || repository.toLowerCase() === match.repository.toLowerCase()) return { name, repository }
    aliases.push({ name, repository })
  }
  // Prefer a direct match before looking up transfers, especially with forks.
  if (match) for (const remote of aliases) {
    if (await sameGithubRepo(root, remote.repository, match.repository)) return remote
  }
}

export const oid = /^[0-9a-f]{40}$/

export async function remoteTips(root: string, remote: string, branch: string) {
  const ref = `refs/heads/${branch}`
  const refs = await git(root, 'ls-remote', '--symref', '--', remote, 'HEAD', ref)
  const base = /^ref: refs\/heads\/(\S+)\tHEAD$/m.exec(refs)?.[1]
  const tips = new Map(refs.trimEnd().split('\n').map(line => {
    const [hash, name] = line.split('\t')
    return [name, hash]
  }))
  const baseOid = tips.get('HEAD')
  const remoteHead = tips.get(ref) ?? null
  if (base && baseOid && oid.test(baseOid) && (remoteHead === null || oid.test(remoteHead))) return { base, baseOid, remoteHead }
}

// Resolve a newer remote tip without moving refs or replacing the user's FETCH_HEAD.
export async function ensureCommit(root: string, sha: string, remote: () => Promise<string | undefined>) {
  try { await git(root, 'cat-file', '-e', sha) }
  catch (error) {
    if ((error as { code?: number }).code !== 1) throw error
    const name = await remote()
    if (!name) throw new Error('No matching fetch remote.')
    await git(root, 'fetch', '--no-tags', '--no-prune', '--no-recurse-submodules', '--no-write-fetch-head',
      '--refmap=', '--', name, sha)
  }
}

export async function pushTarget(root: string, branch: string): Promise<PushTarget | null> {
  if (!branch || (await git(root, 'branch', '--show-current')).trim() !== branch) return null
  // Respect Git's branch pushRemote, remote.pushDefault and tracking remote.
  const [configured, remotes, commit] = await Promise.all([
    git(root, 'for-each-ref', '--format=%(push:remotename)', `refs/heads/${branch}`),
    git(root, 'remote'), git(root, 'rev-parse', '--verify', 'HEAD'),
  ])
  const names = remotes.trim().split('\n').filter(Boolean)
  const remote = configured.trim() || (names.length === 1 ? names[0] : 'origin')
  if (!names.includes(remote)) return null
  const [source, destination] = await Promise.all([remoteUrl(root, remote), remoteUrl(root, remote, true)])
  if (!source || !destination) return null
  if (source !== destination) {
    const a = remoteRepo(source), b = remoteRepo(destination)
    if (!a || !b || !await sameGithubRepo(root, a, b)) return null
  }
  const tips = await remoteTips(root, remote, branch)
  const head = commit.trim()
  if (!tips || tips.base === branch || tips.remoteHead === head) return null
  // For a first push, count only the commits unique to the new branch.
  const from = tips.remoteHead ?? tips.baseOid
  await ensureCommit(root, from, async () => remote)
  if (!tips.remoteHead) await git(root, 'merge-base', from, head)
  const count = Number(await git(root, 'rev-list', '--count', `${from}..${head}`, '--'))
  if (!Number.isSafeInteger(count) || count <= 0) return null
  const revision = createHash('sha256').update(JSON.stringify([destination, tips.base, tips.remoteHead, from])).digest('hex')
  return { remote, branch, head, count, revision }
}

// Both PR creation and standalone pushes publish exactly the approved commit,
// never the index, a moving HEAD, extra tags or a forced update.
export async function pushCommit(root: string, remote: string, branch: string, head: string) {
  await git(root, 'push', '--no-force', '--no-follow-tags', '--recurse-submodules=no', '--', remote, `${head}:refs/heads/${branch}`)
    .catch(() => { throw new Error(`Could not push ${branch}. Check Git access and whether the remote branch has changed.`) })
}

export async function pushToRemote(root: string, expected: PushTarget) {
  const current = await pushTarget(root, expected.branch).catch(() => null)
  if (!current || current.head !== expected.head || current.remote !== expected.remote ||
      current.revision !== expected.revision || current.count !== expected.count) {
    throw new Error('Could not verify the branch, destination or commits. Refresh Git before pushing.')
  }
  await pushCommit(root, current.remote, current.branch, current.head)
}
