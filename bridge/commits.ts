import { existsSync } from 'node:fs'
import { copyFile, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Change, CommitTarget } from '../shared/protocol.js'
import { git, gitWithEnv, partialGitOutput } from './git.js'

type Command = (...args: string[]) => Promise<string>

// Review and generation use a private index and object store. On submit, use
// Git's exclusive index lock as the alternate index, installing it only once
// we know Git created the commit.
async function withIndex<T>(cwd: string, commit: boolean, run: (command: Command) => Promise<T>) {
  const root = (await git(cwd, 'rev-parse', '--show-toplevel')).replace(/\n$/, '')
  const dir = (await git(root, 'rev-parse', '--absolute-git-dir')).replace(/\n$/, '')
  if (['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'rebase-apply', 'rebase-merge', 'sequencer']
    .some(name => existsSync(join(dir, name)))) throw new Error('Finish the current Git operation before committing.')
  const original = join(dir, 'index')
  const temp = commit ? undefined : await mkdtemp(join(tmpdir(), 'pine-commit-'))
  const index = temp ? join(temp, 'index') : original + '.lock'
  if (!temp) {
    await writeFile(index, '', { flag: 'wx' }).catch(error => {
      if (error.code === 'EEXIST') throw new Error('Git is busy. Wait for the other operation to finish.')
      throw error
    })
  }
  let committed = false
  try {
    const env: NodeJS.ProcessEnv = { GIT_INDEX_FILE: index }
    if (temp) {
      const objects = await git(root, 'rev-parse', '--path-format=absolute', '--git-path', 'objects')
      env.GIT_OBJECT_DIRECTORY = temp
      env.GIT_ALTERNATE_OBJECT_DIRECTORIES = JSON.stringify(objects.trimEnd())
    }
    const command: Command = (...args) => gitWithEnv(root, env, ...args)
    try { await copyFile(original, index) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      await command('read-tree', '--empty') // An initial commit may not have an index yet.
    }
    const result = await run(command)
    if (commit) {
      committed = true
      await rename(index, original).catch(() => {
        throw new Error('Git created the commit but could not install the updated index. Check Git status before continuing.')
      })
    }
    return result
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true })
    else if (!committed) await rm(index, { force: true })
  }
}

async function snapshot(command: Command, expected?: CommitTarget) {
  const branch = (await command('branch', '--show-current')).trim()
  if (!branch) throw new Error('Check out a branch before committing.')
  const head = await command('rev-parse', '--verify', '--quiet', 'HEAD').then(s => s.trim()).catch(error => {
    if (error.code === 1) return null
    throw error
  })
  const list = () => command('diff', '--cached', '--name-status', '-z', '--no-renames', '--ignore-submodules=none', '--no-ext-diff', '--')
  let raw = await list()
  const staged = !!raw
  const changed = new Error('The branch, files, or staging changed. Reopen the Commit dialog to review the latest changes.')
  if (expected && (branch !== expected.branch || head !== expected.head || staged !== expected.staged)) throw changed
  if (!staged) {
    await command('add', '--all', '--')
    raw = await list()
  }
  if (!raw) throw new Error('There are no changes to commit.')
  const fields = raw.split('\0')
  const files: Change[] = []
  for (let i = 0; i < fields.length - 1; i += 2) {
    if (fields[i] === 'U') throw new Error('Resolve Git conflicts before committing.')
    files.push({ status: fields[i], path: fields[i + 1] })
  }
  const tree = (await command('write-tree')).trim()
  if (expected && tree !== expected.tree) throw changed
  return { target: { branch, head, tree, staged }, files }
}

export function commitPreview(cwd: string) {
  return withIndex(cwd, false, command => snapshot(command))
}

export async function commitChanges(cwd: string, target: CommitTarget) {
  if (!target) throw new Error('Review the changes first.')
  return withIndex(cwd, false, async command => {
    const { files } = await snapshot(command, target)
    const diff = await command('diff', '--cached', '--no-ext-diff', '--no-textconv', '--no-color', '--').catch(partialGitOutput)
    return { files: files.slice(0, 100), diff: diff.slice(0, 40000) }
  })
}

// Git advances HEAD before running post-commit, so a timeout can follow a successful commit.
async function commitCompleted(command: Command, target: CommitTarget) {
  if ((await command('branch', '--show-current')).trim() !== target.branch) return false
  const tip = await command('log', '-1', '--no-show-signature', '--format=%H%n%P%n%T', 'HEAD', '--')
  const [head, parents, tree] = tip.trim().split('\n')
  if (head === target.head || parents !== (target.head ?? '')) return false
  // A pre-commit hook may have formatted files in the private index.
  return tree === target.tree || tree === (await command('write-tree')).trim()
}

export async function commitSnapshot(cwd: string, target: CommitTarget, message: string) {
  if (!target) throw new Error('Review the changes first.')
  const subject = message.trim()
  if (!subject || /[\r\n\0]/.test(subject)) throw new Error('Enter a single-line commit message.')
  await withIndex(cwd, true, async command => {
    await snapshot(command, target)
    await command('commit', '--quiet', '-m', subject).catch(async error => {
      if (await commitCompleted(command, target).catch(() => false)) return
      throw new Error(error.stderr?.trim() || 'Git could not create the commit. Check your Git settings and commit hooks.')
    })
  })
}
