import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manage, openPullRequest, patch, prepareTaskWorktree, projects, pullRequest, repository } from '../bridge-dist/bridge/git.js'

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
  const remove = { cwd, action: 'removeTree', value: tree, expectedBranch: 'feature/renamed' }
  await assert.rejects(manage({ ...remove, expectedBranch: 'feature/demo' }, () => []), /branch has changed/)
  await assert.rejects(manage(remove, () => [join(tree, 'src')]), /running/)
  const untracked = join(tree, 'notes.txt')
  writeFileSync(untracked, 'not committed')
  await assert.rejects(manage(remove, () => []), /uncommitted/)
  rmSync(untracked)
  await manage(remove, () => [])
  const after = await repository(cwd)
  assert.equal(after.trees.length, 1)
  assert.ok(after.branches.includes('feature/renamed'))
})

test('GitHub links use the selected worktree and distinguish no PR from a failed lookup', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pine-github-')))
  const path = process.env.PATH
  t.after(() => {
    process.env.PATH = path
    rmSync(root, { recursive: true, force: true })
  })
  // Keep the stub first even for failed lookups, so we never use the user's Homebrew gh.
  process.env.PATH = root
  const branch = 'feat/fix#17&more'
  writeFileSync(join(root, 'gh'), `#!/bin/sh
    [ "$1 $2" = 'api graphql' ] && [ "$GH_PROMPT_DISABLED" = 1 ] || exit 1
    printf '%s' "$PATH" > gh-path
    printf '%s\\n' "$@" > args
    IFS= read -r reply < response || exit 1
    printf '%s' "$reply"
  `, { mode: 0o755 })
  assert.equal(await pullRequest({ root, branch }), null) // No response yet: the stub exits with an error.
  assert.equal(process.env.PATH, root)
  assert.equal(readFileSync(join(root, 'gh-path'), 'utf8'),
    process.platform === 'darwin' ? `${root}:/opt/homebrew/bin:/usr/local/bin` : root)
  const url = 'https://github.com/example/pine'
  const base = 'release/v1'
  function lookup(nodes, head = branch) {
    const ref = nodes && { associatedPullRequests: { nodes } }
    const repository = { url, defaultBranchRef: { name: base }, ref }
    writeFileSync(join(root, 'response'), JSON.stringify({ data: { repository } }) + '\n')
    return pullRequest({ root, branch: head })
  }
  const pr = { number: 17, title: 'Feature', url: `${url}/pull/17` }
  const merged = { ...pr, state: 'MERGED', number: 20, url: `${url}/pull/20` }
  assert.deepEqual(await lookup([merged, { ...pr, state: 'OPEN', isDraft: true }]), { ...pr, status: 'Draft' })
  assert.ok(readFileSync(join(root, 'args'), 'utf8').split('\n').includes(`ref=refs/heads/${branch}`))
  assert.deepEqual(await lookup([{ ...pr, state: 'OPEN' }]), { ...pr, status: 'Open' })
  assert.equal((await lookup([merged])).status, 'Merged')
  assert.equal((await lookup([{ ...pr, state: 'CLOSED' }])).status, 'Closed')
  assert.deepEqual(await lookup([]), {
    status: 'Create', base, pushed: true, url: `${url}/compare/release%2Fv1...feat%2Ffix%2317%26more?expand=1`,
  })
  assert.deepEqual(await lookup(null), { status: 'Create', base, pushed: false, url: `${url}/compare` })
  assert.equal((await lookup([], base)).url, `${url}/compare`)
  assert.equal(await lookup([{ ...pr, state: 'OPEN', url: 'https://example.org/pull/17' }]), null)
  writeFileSync(join(root, 'response'), JSON.stringify({
    data: { repository: { url, defaultBranchRef: { name: base }, ref: null } }, errors: [{ message: 'Unavailable' }],
  }) + '\n')
  assert.equal(await pullRequest({ root, branch }), null)
  writeFileSync(join(root, 'response'), 'not JSON\n')
  assert.equal(await pullRequest({ root, branch }), null)
})

test('the PR opener rejects anything outside GitHub pull requests and comparisons', async () => {
  for (const url of [
    'file:///tmp/test', 'https://github.com@example.org/pine/app/pull/1', 'https://github.com/pine/app/settings',
    'https://github.com/pine/../pull/1', 'https://github.com/pine/app/compare/main...dev?redirect=elsewhere',
  ]) await assert.rejects(openPullRequest(url), /Invalid GitHub/)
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
