import { execFile } from 'node:child_process'
import { lstat, mkdir, readFile, realpath, rmdir, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import type { Change, GitAction, Project, Repository } from '../shared/protocol.js'
import { worktreeRootsDir, worktreesDir } from './paths.js'
import { branchPrefixes } from './prompts.js'

const run = promisify(execFile)
export function git(cwd: string, ...args: string[]) {
  return gitWithEnv(cwd, {}, ...args)
}

export async function gitWithEnv(cwd: string, env: NodeJS.ProcessEnv, ...args: string[]) {
  const result = await run('git', ['--no-pager', '--literal-pathspecs', ...args], {
    cwd, maxBuffer: 3 * 1024 * 1024, timeout: 20_000,
    env: { ...process.env, LC_ALL: 'C', GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', ...env },
  })
  return result.stdout
}

// Large patches can exceed the buffer. AI drafts only need the prefix.
export function partialGitOutput(error: NodeJS.ErrnoException & { stdout?: string }) {
  if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && error.stdout) return error.stdout
  throw error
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

// Keep the display owner outside the checkout so Git cleanup can't erase it.
// One record per worktree lets parallel tasks save independently.
const rootFile = (worktree: string) => join(worktreeRootsDir, basename(dirname(worktree)), basename(worktree))

async function rememberRoot(worktree: string, root: string) {
  const file = rootFile(worktree)
  try {
    await mkdir(dirname(file), { recursive: true, mode: 0o700 })
    await writeFile(file, root, { flag: 'wx', mode: 0o600 })
  } catch { /* Optional display metadata must not block checkout or history. */ }
}

export async function projects(paths: string[]): Promise<Record<string, Project>> {
  const folders = [...new Set(paths.filter(isAbsolute))]
  const found = new Map<string, Project>()
  const missing = new Set<string>()
  const containers = new Map<string, Set<string>>()
  const linkedContainers = new Set<string>()
  function candidate(parent: string, root: string) {
    if (!containers.has(parent)) containers.set(parent, new Set())
    containers.get(parent)!.add(root)
  }
  async function lookup(cwd: string) {
    if (found.has(cwd)) return
    const dir = await realpath(cwd).catch(() => undefined)
    if (!dir) {
      missing.add(cwd)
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
    // The last task may already be gone, leaving only the pinned Git project.
    candidate(join(worktreesDir, basename(root)), root)
    let match = ''
    for (const { path, branch } of trees) {
      found.set(path, path === root ? { root } : { root, worktree: path, branch })
      if ((dir === path || dir.startsWith(path + sep)) && path.length > match.length) match = path
      const parent = dirname(path)
      if (path !== root && basename(parent) === basename(root) && basename(dirname(parent)) === 'worktrees') {
        candidate(parent, root)
        linkedContainers.add(parent)
      }
    }
    if (match) found.set(cwd, found.get(match)!)
  }
  // Bound process count on large Pi histories and reuse results for siblings.
  for (let i = 0; i < folders.length; i += 6) await Promise.all(folders.slice(i, i + 6).map(lookup))

  async function group(cwd: string): Promise<Project> {
    // A task may have started in a subfolder. Only Pine's own layout is
    // evidence for an existing non-Git folder (e.g. a recreated build cache).
    const [repo, name] = relative(worktreesDir, cwd).split(sep)
    const managed = repo !== '..' && !!name
    const worktree = managed ? join(worktreesDir, repo, name) : cwd
    const known = found.get(cwd) ?? found.get(worktree)
    if (managed && (!known || known.worktree === worktree)) {
      const saved = await readFile(rootFile(worktree), 'utf8').catch(() => '')
      if (known && !saved) await rememberRoot(worktree, known.root)
      if (!known && isAbsolute(saved) && basename(saved) === repo) return { root: saved, worktree }
    }
    if (known) return known
    // Outside Pine, preserve the narrower missing-directory + verified sibling rule.
    const parent = dirname(worktree)
    const candidates = containers.get(parent)
    if ((!managed && !missing.has(cwd)) || candidates?.size !== 1) return { root: cwd }
    const [root] = candidates
    // Backfill once a Git-linked sibling confirms the owner, not on a name match alone.
    if (managed && linkedContainers.has(parent)) await rememberRoot(worktree, root)
    return { root, worktree }
  }
  return Object.fromEntries(await Promise.all(folders.map(async cwd => [cwd, await group(cwd)] as const)))
}

type LocatedChange = { file: Change; prefix: string }

async function changes(root: string, target = '', prefix = ''): Promise<LocatedChange[]> {
  const raw = await git(root, 'status', '--porcelain=v2', '-z', '--untracked-files=all', '--no-renames')
  const files: LocatedChange[] = []
  for (const record of raw.split('\0')) {
    if (record.startsWith('? ')) {
      files.push({ file: { path: prefix + record.slice(2), status: '??' }, prefix })
      continue
    }
    // With renames disabled, v2 has 8 fields before ordinary paths and 10 before unmerged paths.
    const fields = record.split(' ')
    const [type, xy, sub] = fields
    if (type !== '1' && type !== 'u') continue
    const name = fields.slice(type === 'u' ? 10 : 8).join(' ')
    const path = prefix + name
    const entry = { file: { path, status: xy.replaceAll('.', '') }, prefix }
    // S<c><m><u> distinguishes a changed commit from modified or untracked contents.
    if (sub[0] !== 'S' || sub.slice(2) === '..') {
      files.push(entry)
      continue
    }
    if (target && target !== name && !target.startsWith(name + '/')) continue
    const child = join(root, name)
    let nested: LocatedChange[] = []
    try {
      // A missing checkout can resolve back to the parent. Only enter the exact Git-reported worktree.
      if (await repositoryRoot(child) === child) nested = await changes(child, target.slice(name.length + 1), path + '/')
    } catch { /* Keep the gitlink visible if the checkout becomes unavailable. */ }
    if (!nested.length || sub[1] === 'C' || xy !== '.M') files.push(entry)
    for (const item of nested) files.push(item)
  }
  return files
}

async function localBranches(cwd: string) {
  const raw = await git(cwd, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads')
  return raw.split('\n').filter(Boolean)
}

async function repositoryRoot(cwd: string) {
  return git(cwd, 'rev-parse', '--show-toplevel').then(s => s.replace(/\n$/, '')).catch(error => {
    // Only a genuine non-repository should default to editing in place. Broken
    // checkouts, missing Git and permission errors require an explicit choice.
    if (error.stderr?.includes('not a git repository (or any')) return null
    throw error
  })
}

export async function repository(cwd: string): Promise<Repository | null> {
  const root = await repositoryRoot(cwd)
  if (!root) return null
  const [current, branches, worktrees, files] = await Promise.all([
    git(root, 'branch', '--show-current'),
    localBranches(root),
    git(root, 'worktree', 'list', '--porcelain', '-z'),
    changes(root),
  ])
  const branch = current.trim()
  return {
    root, branch: branch || 'Detached HEAD',
    // An unborn branch has a name but no ref. A detached HEAD has no branch name.
    hasHead: !branch || branches.includes(branch),
    branches, changes: files.map(({ file }) => file), trees: parseTrees(worktrees),
  }
}

export function splitTaskTitle(suggestion: string) {
  const match = /^([a-z]+)[:/]\s*/i.exec(suggestion)
  if (match) {
    const prefix = match[1].toLowerCase()
    if (Object.hasOwn(branchPrefixes, prefix)) return { prefix, title: suggestion.slice(match[0].length) }
  }
  return { title: suggestion }
}

function branchFromTitle(suggestion: string) {
  // Only Pine supplies the slash. Never copy ref syntax or fall back to the raw user prompt.
  const { prefix, title } = splitTaskTitle(suggestion)
  const directory = prefix ? `${prefix}/` : ''
  const words = title.normalize('NFKC').toLowerCase().slice(0, 48 - directory.length).match(/[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu)
  return words ? directory + words.join('-') : undefined
}

function availableBranch(base: string, branches: string[]) {
  // A branch named 'feat' blocks 'feat/...'. Keep the type in a flat name in that case.
  const [prefix, slug] = base.split('/')
  if (slug && branches.includes(prefix)) base = `${prefix}-${slug}`
  // 'feat/demo/topic' blocks 'feat/demo', but not its siblings.
  const depth = base.includes('/') ? 2 : 1
  const taken = new Set(branches.map(branch => branch.split('/', depth).join('/')))
  let name = base
  for (let n = 2; taken.has(name); n++) name = `${base}-${n}`
  return name
}

async function addWorktree(cwd: string, trees: Repository['trees'], branches: string[], head: string, requested?: string) {
  const root = trees[0].path
  const container = join(worktreesDir, basename(root))
  await mkdir(container, { recursive: true })
  // Match the canonical paths Git reports, including when ~/.pine is a symlink.
  const parent = await realpath(container)
  for (let n = 1; ; n++) {
    const folder = `workspace-${n}`
    const worktree = join(parent, folder)
    if (trees.some(tree => tree.path === worktree)) continue
    // A conversation still points here even if its branch and checkout were deleted.
    if (await lstat(rootFile(worktree)).catch(() => false)) continue
    // Reserve the directory atomically, including across parallel first sends.
    try {
      await mkdir(worktree)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue
      throw error
    }
    try {
      const branch = requested ?? availableBranch(folder, branches)
      const args = branches.includes(branch) ? [worktree, branch] : ['-b', branch, worktree, head]
      await git(cwd, 'worktree', 'add', '-q', ...args)
      await rememberRoot(worktree, root)
      return { root, worktree, branch }
    } catch (error) {
      await rmdir(worktree).catch(() => {})
      throw error
    }
  }
}

// Select unique names against fresh refs. Git also shares a temporary reflog across branch renames.
const branchWrites = new Map<string, Promise<unknown>>()

async function writeBranch<T>(root: string, write: () => Promise<T>) {
  const previous = branchWrites.get(root) ?? Promise.resolve()
  const pending = previous.then(write, write)
  branchWrites.set(root, pending)
  try {
    return await pending
  } finally {
    if (branchWrites.get(root) === pending) branchWrites.delete(root)
  }
}

// Pin HEAD and validate the subfolder before waiting for the title.
export async function prepareTaskWorktree(cwd: string) {
  const [raw, prefix, head] = await Promise.all([
    git(cwd, 'worktree', 'list', '--porcelain', '-z'),
    git(cwd, 'rev-parse', '--show-prefix'),
    git(cwd, 'rev-parse', '--verify', 'HEAD^{commit}').then(s => s.trim()).catch(() => ''),
  ])
  if (!head) throw new Error('Make an initial commit before creating a worktree, or choose Current folder.')
  const trees = parseTrees(raw)
  // Preserve a selected subfolder without silently widening it to the repo root.
  const subdir = prefix.trimEnd().replace(/\/$/, '')
  if (subdir) {
    const type = await git(cwd, 'cat-file', '-t', `${head}:${subdir}`).catch(() => '')
    if (type.trim() !== 'tree') throw new Error('This folder is not in HEAD. Commit it first or choose Current folder.')
  }
  return function add(title?: string) {
    return writeBranch(trees[0].path, async () => {
      const branches = await localBranches(cwd)
      const base = title && branchFromTitle(title)
      const project = await addWorktree(cwd, trees, branches, head, base ? availableBranch(base, branches) : undefined)
      return { cwd: join(project.worktree, subdir), project }
    })
  }
}

export async function renameTaskBranch({ root, worktree, branch }: Required<Project>, title: string, signal?: AbortSignal) {
  const base = branchFromTitle(title)
  if (!base || base === branch) return
  return writeBranch(root, async () => {
    const [raw, branches] = await Promise.all([
      git(worktree, 'worktree', 'list', '--porcelain', '-z'), localBranches(worktree),
    ])
    // A delayed response must not rename a branch the user switched to or moved elsewhere.
    const trees = parseTrees(raw)
    if (signal?.aborted || trees[0]?.path !== root || !trees.some(t => t.path === worktree && t.branch === branch)) return
    const name = availableBranch(base, branches)
    await git(worktree, 'branch', '-m', branch, name)
    return name
  })
}

export async function patch({ cwd, path }: { cwd: string; path: string }) {
  const root = await repositoryRoot(cwd)
  const change = root && (await changes(root, path)).find(({ file }) => file.path === path)
  if (!root || !change) throw new Error('File is no longer changed. Refresh changes.')
  const { file, prefix } = change
  const dir = join(root, prefix)
  const name = path.slice(prefix.length)
  const flags = ['diff', '--no-ext-diff', '--no-textconv', '--no-color']
  if (prefix) flags.push(`--src-prefix=a/${prefix}`, `--dst-prefix=b/${prefix}`)
  const head = file.status !== '??' && await git(dir, 'rev-parse', '--verify', '--quiet', 'HEAD').catch(error => {
    if (error.code === 1) return null // Unborn branch.
    throw error
  })
  if (head) return git(dir, ...flags, 'HEAD', '--', name)
  // New files are absent from the index. --no-index returns 1 for differences.
  try {
    return await git(dir, ...flags, '--no-index', '--', '/dev/null', name)
  } catch (err) {
    const result = err as { code: number; stdout?: string }
    if (result.code === 1 && result.stdout !== undefined) return result.stdout
    throw err
  }
}

export async function manage({ cwd, action, value, expectedBranch }: GitAction, busy: () => string[]) {
  const repo = await repository(cwd)
  if (!repo) throw new Error('Not a Git repository')
  const { root, trees, branches } = repo
  const isBusy = (folder: string) => busy().some(path => {
    const rel = relative(folder, path)
    return !rel.startsWith('..') && !isAbsolute(rel)
  })
  if (action === 'removeTree') {
    const tree = trees.slice(1).find(tree => tree.path === value)
    if (!tree || value === root) throw new Error('Only a different linked worktree can be removed.')
    if (expectedBranch !== undefined && tree.branch !== expectedBranch) {
      throw new Error('The worktree branch has changed.')
    }
    if ((await changes(value)).length) throw new Error('Worktree has uncommitted changes.')
    if (isBusy(value)) throw new Error('An agent is running in that worktree.')
    await git(root, 'worktree', 'remove', '--', value)
    return cwd
  }
  if (!value || value.startsWith('-') || value.includes('\0')) throw new Error('Invalid branch name')
  await git(root, 'check-ref-format', '--branch', value)
  if (action === 'addTree') {
    const project = await addWorktree(root, trees, branches, 'HEAD', value)
    return project.worktree
  }
  if (isBusy(root)) throw new Error('Wait for running tasks before changing branches.')
  if (repo.changes.length) throw new Error('Commit or stash changes first, or create a worktree.')
  if (action === 'create') await git(root, 'switch', '-c', value)
  else if (action === 'switch' && branches.includes(value)) await git(root, 'switch', value)
  else throw new Error('Unknown branch')
  return cwd
}
