import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, rmdir } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { Change, GitAction, Project, Repository } from '../shared/protocol.js'

const run = promisify(execFile)
async function git(cwd: string, ...args: string[]) {
  const result = await run('git', ['--no-pager', '--literal-pathspecs', ...args], {
    cwd, maxBuffer: 3 * 1024 * 1024, timeout: 20_000,
    env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' },
  })
  return result.stdout
}

function parseTrees(raw: string) {
  return raw.split('\0\0').filter(Boolean).map(block => {
    const [path, ...fields] = block.split('\0')
    const ref = fields.find(field => field.startsWith('branch refs/heads/'))
    return { path: path.slice('worktree '.length), branch: ref?.slice('branch refs/heads/'.length) ?? 'Detached HEAD' }
  })
}

// A pruned worktree can still have a .git file pointing to the original
// checkout. Only accept Git's specific .git/worktrees/<id> layout.
async function prunedTree(cwd: string): Promise<Project | undefined> {
  const file = join(cwd, '.git')
  const stat = await lstat(file)
  if (!stat.isFile() || stat.size > 8192) return
  const pointer = (await readFile(file, 'utf8')).match(/^gitdir: (.+)\r?\n?$/)
  if (!pointer) return
  const worktrees = dirname(resolve(cwd, pointer[1]))
  const common = dirname(worktrees)
  if (basename(worktrees) !== 'worktrees' || basename(common) !== '.git') return
  if ((await lstat(common)).isDirectory()) return { root: dirname(common), worktree: cwd }
}

export async function projects(paths: string[]): Promise<Record<string, Project>> {
  const folders = [...new Set(paths.filter(isAbsolute))]
  const found = new Map<string, Project>()
  const missing: string[] = []
  const containers = new Map<string, Set<string>>()
  async function lookup(cwd: string) {
    if (found.has(cwd)) return
    const dir = await realpath(cwd).catch(() => undefined)
    if (!dir) {
      missing.push(cwd)
      return
    }
    // Git lists the main checkout first, even when queried from a linked
    // checkout. Avoid running status or reading diffs for sidebar entries.
    const raw = await git(dir, 'worktree', 'list', '--porcelain', '-z').catch(() => '')
    const trees = parseTrees(raw)
    if (!trees.length) {
      const previous = await prunedTree(dir).catch(() => undefined)
      if (previous) found.set(cwd, previous)
      return
    }
    const root = trees[0].path
    let match = ''
    for (const { path, branch } of trees) {
      found.set(path, path === root ? { root } : { root, worktree: path, branch })
      if ((dir === path || dir.startsWith(path + sep)) && path.length > match.length) match = path
      const parent = dirname(path)
      if (path !== root && basename(parent) === basename(root) && basename(dirname(parent)) === 'worktrees') {
        if (!containers.has(parent)) containers.set(parent, new Set())
        containers.get(parent)!.add(root)
      }
    }
    if (match) found.set(cwd, found.get(match)!)
  }
  // Bound process count on large Pi histories and reuse results for siblings.
  for (let i = 0; i < folders.length; i += 6) await Promise.all(folders.slice(i, i + 6).map(lookup))
  for (const cwd of missing) {
    // Deleted worktrees have no .git pointer. Only infer their display group
    // in a worktrees/<repo>/ container verified by an unambiguous sibling.
    const candidates = containers.get(dirname(cwd))
    if (!found.has(cwd) && candidates?.size === 1) found.set(cwd, { root: [...candidates][0], worktree: cwd })
  }
  return Object.fromEntries(folders.map(cwd => [cwd, found.get(cwd) ?? { root: cwd }]))
}

async function changes(root: string): Promise<Change[]> {
  const raw = await git(root, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames')
  return raw.split('\0').filter(Boolean).map(record => ({
    status: record.slice(0, 2).trim(),
    path: record.slice(3),
  }))
}

export async function repository(cwd: string): Promise<Repository | null> {
  const root = await git(cwd, 'rev-parse', '--show-toplevel').then(s => s.trimEnd()).catch(error => {
    // Only a genuine non-repository should default to editing in place. Broken
    // checkouts, missing Git and permission errors require an explicit choice.
    if (error.stderr?.includes('not a git repository (or any')) return null
    throw error
  })
  if (!root) return null
  const [current, branches, worktrees, files] = await Promise.all([
    git(root, 'branch', '--show-current'),
    git(root, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads'),
    git(root, 'worktree', 'list', '--porcelain', '-z'),
    changes(root),
  ])
  const branch = current.trim()
  const names = branches.split('\n').filter(Boolean)
  return {
    root, branch: branch || 'Detached HEAD',
    // An unborn branch has a name but no ref. A detached HEAD has no branch name.
    hasHead: !branch || names.includes(branch),
    branches: names, changes: files, trees: parseTrees(worktrees),
  }
}

// Validate the folder and pin HEAD before waiting for the model to suggest a title.
export async function prepareTaskWorktree(cwd: string) {
  const [raw, prefix, head] = await Promise.all([
    git(cwd, 'worktree', 'list', '--porcelain', '-z'),
    git(cwd, 'rev-parse', '--show-prefix'),
    git(cwd, 'rev-parse', '--verify', 'HEAD^{commit}').then(s => s.trim()).catch(() => ''),
  ])
  if (!head) throw new Error('Make an initial commit before creating a worktree, or choose Current folder.')
  const trees = parseTrees(raw)
  const root = trees[0].path
  // Preserve a selected subfolder without silently widening it to the repo root.
  const subdir = prefix.trimEnd().replace(/\/$/, '')
  if (subdir) {
    const type = await git(cwd, 'cat-file', '-t', `${head}:${subdir}`).catch(() => '')
    if (type.trim() !== 'tree') throw new Error('This folder is not in HEAD. Commit it first or choose Current folder.')
  }
  return async function add(title: string) {
    // Only keep words, never path or ref syntax.
    const words = title.normalize('NFKC').toLowerCase().slice(0, 48).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)
    const base = words?.join('-') ?? 'task'
    const branches = await git(cwd, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads')
    // A branch like feature/demo also prevents creating feature.
    const taken = new Set(branches.split('\n').map(branch => branch.split('/')[0]))
    // The bridge runs in Pine's app data directory, outside the source checkout.
    const parent = join(process.cwd(), 'worktrees', basename(root))
    await mkdir(parent, { recursive: true })
    for (let n = 1; ; n++) {
      const name = n === 1 ? base : `${base}-${n}`
      const worktree = join(parent, name)
      if (taken.has(name) || trees.some(tree => tree.path === worktree)) continue
      // Reserve the directory atomically so identical titles can run in parallel.
      try {
        await mkdir(worktree)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
        throw error
      }
      try {
        await git(cwd, 'worktree', 'add', '-q', '-b', name, worktree, head)
        return { cwd: join(worktree, subdir), project: { root, worktree, branch: name } }
      } catch (error) {
        await rmdir(worktree).catch(() => {})
        throw error
      }
    }
  }
}

export async function patch({ cwd, path }: { cwd: string; path: string }) {
  const repo = await repository(cwd)
  const file = repo?.changes.find(change => change.path === path)
  if (!repo || !file) throw new Error('File is no longer changed. Refresh changes.')
  const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-color']
  if (file.status !== '??' && repo.hasHead) {
    return git(repo.root, ...flags, 'HEAD', '--', path)
  }
  // New files are absent from the index. --no-index returns 1 for differences.
  try {
    return await git(repo.root, ...flags, '--no-index', '--', '/dev/null', path)
  } catch (err) {
    const result = err as { code: number; stdout?: string }
    if (result.code === 1 && result.stdout !== undefined) return result.stdout
    throw err
  }
}

export async function manage({ cwd, action, value }: GitAction, busy: () => string[]) {
  const repo = await repository(cwd)
  if (!repo) throw new Error('Not a Git repository')
  const { root, trees, branches } = repo
  const isBusy = (folder: string) => busy().some(path => {
    const rel = relative(folder, path)
    return !rel.startsWith('..') && !isAbsolute(rel)
  })
  if (action === 'removeTree') {
    if (!trees.slice(1).some(tree => tree.path === value) || value === root) {
      throw new Error('Only a different linked worktree can be removed.')
    }
    if (isBusy(value)) throw new Error('An agent is running in that worktree.')
    if ((await changes(value)).length) throw new Error('Worktree has uncommitted changes.')
    await git(root, 'worktree', 'remove', '--', value)
    return cwd
  }
  if (!value || value.startsWith('-') || value.includes('\0')) throw new Error('Invalid branch name')
  await git(root, 'check-ref-format', '--branch', value)
  if (action === 'addTree') {
    const folder = resolve(dirname(root), basename(root) + '-' + value.replaceAll('/', '-'))
    const args = branches.includes(value) ? [folder, value] : ['-b', value, folder, 'HEAD']
    await git(root, 'worktree', 'add', ...args)
    return folder
  }
  if (isBusy(root)) throw new Error('Wait for running tasks before changing branches.')
  if (repo.changes.length) throw new Error('Commit or stash changes first, or create a worktree.')
  if (action === 'create') await git(root, 'switch', '-c', value)
  else if (action === 'switch' && branches.includes(value)) await git(root, 'switch', value)
  else throw new Error('Unknown branch')
  return cwd
}
