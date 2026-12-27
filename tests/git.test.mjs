import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manage, patch, prepareTaskWorktree, projects, repository } from '../bridge-dist/bridge/git.js'

test('local branches, worktrees and diffs including untracked files with spaces', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pine-git-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'app')
  execFileSync('git', ['init', '-q', '-b', 'main', cwd])
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd })
  const change = (action, value, busy = []) => manage({ action, cwd, value }, () => busy)
  const path = 'a file.txt'
  const file = join(cwd, path)
  writeFileSync(file, 'first\n')
  assert.equal((await repository(cwd)).hasHead, false)
  await assert.rejects(prepareTaskWorktree(cwd), /initial commit/)
  assert.match(await patch({ cwd, path }), /\+first/)
  git('add', '.')
  git('-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'initial')
  assert.equal((await repository(cwd)).hasHead, true)
  await change('create', 'dev')
  assert.equal((await repository(cwd)).branch, 'dev')
  await assert.rejects(change('switch', 'main', [cwd]), /running tasks/)
  await change('switch', 'main')
  writeFileSync(file, 'second\n')
  assert.match(await patch({ cwd, path }), /-first\n\+second/)
  await assert.rejects(change('switch', 'dev'), /Commit or stash/)
  await assert.rejects(patch({ cwd, path: '../secret' }), /no longer changed/)
  const tree = await change('addTree', 'feature/demo')
  assert.equal((await repository(tree)).branch, 'feature/demo')
  assert.equal((await repository(cwd)).trees.length, 2)
  git('-C', tree, 'branch', '-m', 'feature/renamed')
  assert.deepEqual((await projects([tree]))[tree], { root: cwd, worktree: tree, branch: 'feature/renamed' })
  await assert.rejects(change('removeTree', tree, [tree]), /running/)
  await assert.rejects(change('removeTree', cwd), /linked worktree/)
  await change('removeTree', tree)
  assert.equal((await repository(cwd)).trees.length, 1)
})

test('project grouping uses Git checkout identity without merging unrelated folders', async t => {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pine-groups-')))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const root = join(temp, 'original', 'app')
  const other = join(temp, 'unrelated', 'app')
  const container = join(temp, 'worktrees', 'app')
  const tree = join(container, 'workspace-23')
  const nested = join(tree, 'src')
  const ordinary = join(container, 'notes')
  const pruned = join(temp, 'old tree')
  const missing = join(container, 'workspace-24')
  const unknown = join(temp, 'missing')
  for (const cwd of [root, other]) execFileSync('git', ['init', '-q', '-b', 'main', cwd])
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd: root })
  git('-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'initial')
  git('worktree', 'add', '-q', '--detach', tree)
  assert.equal((await repository(tree)).hasHead, true)
  mkdirSync(nested)
  mkdirSync(ordinary)
  mkdirSync(pruned)
  writeFileSync(join(pruned, '.git'), 'gitdir: ' + join(root, '.git/worktrees/old') + '\n')

  assert.equal(await repository(ordinary), null)
  await assert.rejects(repository(pruned)) // A broken checkout must not default to in-place edits.
  const groups = await projects([missing, nested, tree, root, other, ordinary, pruned, unknown, tree])
  assert.deepEqual(groups[tree], { root, worktree: tree, branch: 'Detached HEAD' })
  assert.deepEqual(groups[nested], groups[tree])
  assert.deepEqual(groups[pruned], { root, worktree: pruned })
  assert.deepEqual(groups[missing], { root, worktree: missing })
  for (const cwd of [root, other, ordinary, unknown]) assert.deepEqual(groups[cwd], { root: cwd })
})
