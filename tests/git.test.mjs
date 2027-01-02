import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { isStartedCodingTask } from '../bridge-dist/shared/protocol.js'

const home = realpathSync(mkdtempSync(join(tmpdir(), 'pine-git-home-')))
process.env.HOME = home
after(() => rmSync(home, { recursive: true, force: true }))
const { manage, patch, prepareTaskWorktree, projects, renameTaskBranch, repository } = await import('../bridge-dist/bridge/git.js')
const { openPullRequest, publishPullRequest, pullRequest, pullRequestChanges } = await import('../bridge-dist/bridge/pullRequests.js')
const { commitChanges, commitPreview, commitSnapshot } = await import('../bridge-dist/bridge/commits.js')
const { pushTarget, pushToRemote } = await import('../bridge-dist/bridge/remotes.js')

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
  const parent = join(home, '.pine', 'worktrees', 'app')
  assert.equal(tree, join(parent, 'workspace-1'))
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
  const reopened = await change('addTree', 'feature/renamed')
  assert.equal(reopened, join(parent, 'workspace-2')) // Saved sessions may still reference the removed folder.
  assert.equal((await repository(reopened)).branch, 'feature/renamed')
})

test('a late AI name cannot rename a manually switched branch or overwrite existing refs', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pine-rename-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'initial')
  // Git resolves a linked workspace container to its real path when listing worktrees.
  const container = join(home, '.pine', 'worktrees')
  mkdirSync(container, { recursive: true })
  symlinkSync(mkdtempSync(join(home, 'volume-')), join(container, basename(cwd)))
  const create = await prepareTaskWorktree(cwd)
  const { project } = await create()
  git('-C', project.worktree, 'switch', '-qc', 'manual')
  assert.equal(await renameTaskBranch(project, 'Fix output'), undefined)
  assert.deepEqual((await repository(project.worktree)).branches.sort(), ['main', 'manual', project.branch])
  git('-C', project.worktree, 'switch', '-q', project.branch)
  git('branch', 'fix-output/topic')
  git('branch', 'fix-output-2')
  const other = await create()
  const names = await Promise.all([renameTaskBranch(project, 'Fix output!'), renameTaskBranch(other.project, 'Fix output!')])
  assert.deepEqual(names, ['fix-output-3', 'fix-output-4'])
  assert.equal((await repository(project.worktree)).branch, 'fix-output-3')
  assert.equal(await renameTaskBranch(project, 'Something else'), undefined)
})

test('generated branch prefixes respect Git ref conflicts and never allow arbitrary paths', async t => {
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'pine-prefix-')))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd })
  git('init', '-q', '-b', 'main')
  git('-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--no-gpg-sign', '--allow-empty', '-qm', 'initial')
  git('branch', 'feat/highlight-sessions/topic')
  git('branch', 'hotfix')
  git('branch', 'hotfix-restore-login')
  const create = await prepareTaskWorktree(cwd)
  assert.equal((await create('feat: Highlight sessions')).project.branch, 'feat/highlight-sessions-2')
  assert.equal((await create('hotfix: Restore login')).project.branch, 'hotfix-restore-login-2')
  assert.equal((await create('refactor: Centralize ../system/prompts')).project.branch, 'refactor/centralize-system-prompts')
  assert.equal((await create('unknown: Update docs')).project.branch, 'unknown-update-docs')
})

test('Commit, Push and PR creation are hidden on new tasks and in both chat modes', () => {
  const task = { id: 'pine-task-' + crypto.randomUUID(), cwd: '/example', updated: 1, lines: [{ role: 'user', text: 'Start' }] }
  assert.equal(isStartedCodingTask(task), true)
  assert.equal(isStartedCodingTask({ ...task, updated: 0 }), false)
  assert.equal(isStartedCodingTask({ ...task, lines: [] }), false)
  assert.equal(isStartedCodingTask({ ...task, id: 'pine-ask-' + crypto.randomUUID() }), false)
  assert.equal(isStartedCodingTask({ ...task, id: 'pine-chat-' + crypto.randomUUID(), cwd: null }), false)
})

function commitProject() {
  const cwd = mkdtempSync(join(home, 'quick-commit-'))
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trimEnd()
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Pine')
  git('config', 'user.email', 'pine@example.invalid')
  git('config', 'commit.gpgSign', 'false')
  return { cwd, git }
}

function submoduleProject() {
  const source = commitProject()
  writeFileSync(join(source.cwd, 'a file.txt'), 'original\n')
  writeFileSync(join(source.cwd, 'old'), 'removed\n')
  source.git('add', '.')
  source.git('commit', '-qm', 'initial')
  const { cwd, git } = commitProject()
  const add = (dir, path) => git('-C', dir, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', source.cwd, path)
  add('.', 'wallet')
  git('commit', '-qm', 'track wallet')
  return { cwd, git, add }
}

test('Changes lists and diffs files inside a dirty submodule, not just its gitlink', async () => {
  const { cwd, git } = submoduleProject()
  const wallet = join(cwd, 'wallet')
  git('-C', wallet, 'switch', '-q', '--detach')
  const path = 'wallet/-new file'
  writeFileSync(join(cwd, path), 'new content\n')
  assert.deepEqual((await repository(cwd)).changes, [{ path, status: '??' }])
  assert.match(await patch({ cwd, path }), /\+new content/)
  await assert.rejects(manage({ cwd, action: 'create', value: 'other' }, () => []), /Commit or stash/)

  writeFileSync(join(cwd, 'a file.txt'), 'parent only\n')
  writeFileSync(join(wallet, 'a file.txt'), 'staged\n')
  git('-C', wallet, 'add', 'a file.txt')
  writeFileSync(join(wallet, 'a file.txt'), 'edited\n')
  rmSync(join(wallet, 'old'))
  const { changes } = await repository(cwd)
  assert.deepEqual(changes, [
    { path: 'wallet/a file.txt', status: 'MM' }, { path: 'wallet/old', status: 'D' },
    { path, status: '??' }, { path: 'a file.txt', status: '??' },
  ])
  assert.match(await patch({ cwd, path: 'wallet/a file.txt' }), /-original\n\+edited/)
  assert.match(await patch({ cwd, path: 'wallet/old' }), /-removed/)
  assert.match(await patch({ cwd, path: 'a file.txt' }), /\+parent only/)
  await assert.rejects(patch({ cwd, path: 'wallet/../a file.txt' }), /no longer changed/)
  rmSync(join(cwd, path))
  await assert.rejects(patch({ cwd, path }), /no longer changed/)
  assert.deepEqual((await commitPreview(cwd)).files, [{ path: 'a file.txt', status: 'A' }])
  assert.equal(git('-C', wallet, 'show', ':a file.txt'), 'staged')
})

test('Changes preserves submodule commit updates alongside nested dirty files', async () => {
  const { cwd, git, add } = submoduleProject()
  add('wallet', 'libs/inner module')
  git('-C', 'wallet', '-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '-qm', 'add nested module')
  const pointer = { path: 'wallet', status: 'M' }
  assert.deepEqual((await repository(cwd)).changes, [pointer])
  const path = 'wallet/libs/inner module/a file.txt'
  writeFileSync(join(cwd, path), 'nested\n')
  const edited = { path, status: 'M' }
  assert.deepEqual((await repository(cwd)).changes, [pointer, edited])
  assert.match(await patch({ cwd, path: 'wallet' }), /Subproject commit/)
  assert.match(await patch({ cwd, path }), /-original\n\+nested/)
  git('add', 'wallet')
  assert.deepEqual((await repository(cwd)).changes, [{ ...pointer, status: 'MM' }, edited])
  git('commit', '-qm', 'update wallet')
  assert.deepEqual((await repository(cwd)).changes, [edited])
})

test('Commit previews without staging and commits all new, edited and deleted files when the index is clean', async () => {
  const { cwd, git } = commitProject()
  writeFileSync(join(cwd, '.gitignore'), 'private.txt\n')
  writeFileSync(join(cwd, 'private.txt'), 'do not include')
  writeFileSync(join(cwd, 'old'), 'original')
  const first = await commitPreview(cwd)
  assert.equal(first.target.head, null)
  assert.equal(first.target.staged, false)
  assert.deepEqual(first.files.map(file => file.path), ['.gitignore', 'old'])
  assert.throws(() => readFileSync(join(cwd, '.git/index')), { code: 'ENOENT' })
  await commitSnapshot(cwd, first.target, 'chore: initialize')
  assert.equal(git('status', '--porcelain'), '')
  await assert.rejects(commitPreview(cwd), /no changes/)
  const tree = join(home, 'quick-commit-worktree')
  git('worktree', 'add', '-q', '-b', 'feature', tree)
  rmSync(join(tree, 'old'))
  writeFileSync(join(tree, '.gitignore'), 'private.txt\nother\n')
  writeFileSync(join(tree, '-new file'), 'new content')
  const { target, files } = await commitPreview(tree)
  assert.equal(target.branch, 'feature')
  assert.deepEqual(files.map(file => file.status).sort(), ['A', 'D', 'M'])
  assert.match((await commitChanges(tree, target)).diff, /\+new content/)
  assert.equal(git('-C', tree, 'diff', '--cached'), '')
  await commitSnapshot(tree, target, 'feat: update content')
  assert.equal(git('-C', tree, 'status', '--porcelain'), '')
  assert.equal(git('show', 'feature:-new file'), 'new content')
  assert.equal(git('log', '-1', '--format=%s'), 'chore: initialize')
})

test('Commit installs the updated index when Git is interrupted during post-commit', async () => {
  const { cwd, git } = commitProject()
  mkdirSync(join(cwd, '.git/hooks'), { recursive: true })
  // Send the same signal as the bridge timeout after Git advances HEAD, without waiting 20 seconds.
  writeFileSync(join(cwd, '.git/hooks/post-commit'), '#!/bin/sh\nkill -TERM "$PPID"\n', { mode: 0o755 })
  for (const text of ['initial', 'updated']) {
    writeFileSync(join(cwd, 'file'), text)
    const { target } = await commitPreview(cwd)
    assert.equal(target.staged, false)
    await commitSnapshot(cwd, target, `fix: ${text}`)
    assert.equal(git('log', '-1', '--format=%P'), target.head ?? '')
    assert.equal(git('rev-parse', 'HEAD^{tree}'), target.tree)
    assert.equal(git('show', ':file'), text)
    assert.equal(git('status', '--porcelain'), '')
    await assert.rejects(commitPreview(cwd), /no changes/)
  }
})

test('Commit does not install the private index if a failed hook moved HEAD to an unrelated tree', async () => {
  const { cwd, git } = commitProject()
  git('commit', '--allow-empty', '-qm', 'initial')
  const other = git('commit-tree', 'HEAD^{tree}', '-p', 'HEAD', '-m', 'unrelated')
  writeFileSync(join(cwd, 'file'), 'pending')
  const { target } = await commitPreview(cwd)
  mkdirSync(join(cwd, '.git/hooks'), { recursive: true })
  writeFileSync(join(cwd, '.git/hooks/pre-commit'), `#!/bin/sh
git update-ref HEAD ${other}
echo 'hook rejected commit' >&2
exit 1
`, { mode: 0o755 })
  await assert.rejects(commitSnapshot(cwd, target, 'fix: update'), /hook rejected commit/)
  assert.equal(git('rev-parse', 'HEAD'), other)
  assert.equal(git('status', '--porcelain'), '?? file')
})

test('Commit rejects stale contents, changed staging, another index lock and failing hooks without losing changes', async () => {
  const { cwd, git } = commitProject()
  git('commit', '--allow-empty', '-qm', 'initial')
  const file = join(cwd, 'file')
  const index = join(cwd, '.git/index')
  writeFileSync(file, 'one')
  const { target } = await commitPreview(cwd)
  writeFileSync(file, 'two')
  await assert.rejects(commitSnapshot(cwd, undefined, 'fix: update'), /Review/)
  await assert.rejects(commitSnapshot(cwd, target, '  '), /commit message/)
  await assert.rejects(commitSnapshot(cwd, target, 'fix: update'), /changed/)
  assert.equal(git('diff', '--cached'), '')
  git('add', 'file')
  await assert.rejects(commitChanges(cwd, target), /changed/)
  await assert.rejects(commitSnapshot(cwd, target, 'fix: update'), /changed/)
  const staged = await commitPreview(cwd)
  const saved = readFileSync(index)
  writeFileSync(index + '.lock', 'another operation')
  await assert.rejects(commitSnapshot(cwd, staged.target, 'fix: update'), /busy/)
  assert.equal(readFileSync(index + '.lock', 'utf8'), 'another operation')
  rmSync(index + '.lock')
  mkdirSync(join(cwd, '.git/hooks'), { recursive: true })
  writeFileSync(join(cwd, '.git/hooks/pre-commit'), '#!/bin/sh\necho "hook failed" >&2\nexit 1\n', { mode: 0o755 })
  await assert.rejects(commitSnapshot(cwd, staged.target, 'fix: update'), /hook failed/)
  assert.deepEqual(readFileSync(index), saved)
  assert.equal(readFileSync(file, 'utf8'), 'two')
  assert.equal(git('log', '-1', '--format=%s'), 'initial')
})

test('Push counts new and published branch commits on a non-GitHub remote and leaves the index and worktree alone', async () => {
  const { cwd, git } = commitProject()
  const remote = mkdtempSync(join(home, 'team-'))
  git('init', '--bare', '-q', '-b', 'main', remote)
  git('remote', 'add', 'team', remote)
  const commit = message => git('commit', '--allow-empty', '-qm', message)
  commit('initial')
  git('push', '-q', 'team', 'main')
  const branch = 'feat/new'
  git('switch', '-qc', branch)
  assert.equal(await pushTarget(cwd, branch), null)
  commit('first')
  const stale = await pushTarget(cwd, branch)
  commit('second')
  await assert.rejects(pushToRemote(cwd, stale), /Refresh Git/)
  assert.equal(git('ls-remote', 'team', `refs/heads/${branch}`), '')
  const target = await pushTarget(cwd, branch)
  assert.equal(target.remote, 'team')
  assert.equal(target.count, 2)
  await pushToRemote(cwd, target)
  assert.equal(await pushTarget(cwd, branch), null)
  commit('follow-up')
  const next = await pushTarget(cwd, branch)
  assert.equal(next.count, 1)
  const file = join(cwd, 'draft')
  writeFileSync(file, 'staged')
  git('add', 'draft')
  writeFileSync(file, 'unstaged')
  await pushToRemote(cwd, next)
  assert.equal(git('rev-parse', 'HEAD'), next.head)
  assert.equal(git('ls-remote', 'team', `refs/heads/${branch}`), `${next.head}\trefs/heads/${branch}`)
  assert.equal(git('show', ':draft'), 'staged')
  assert.equal(readFileSync(file, 'utf8'), 'unstaged')
  assert.equal(await pushTarget(cwd, branch), null)
  git('switch', '-q', 'main')
  commit('local default branch change')
  assert.equal(await pushTarget(cwd, 'main'), null)
  assert.equal(await pushTarget(cwd, branch), null)
})

test('Push respects the configured push remote and rejects a changed destination even with identical tips', async () => {
  const { cwd, git } = commitProject()
  git('commit', '--allow-empty', '-qm', 'initial')
  for (const name of ['origin', 'fork']) {
    const dir = mkdtempSync(join(home, `${name}-`))
    git('init', '--bare', '-q', '-b', 'main', dir)
    git('remote', 'add', name, dir)
    git('push', '-q', name, 'main')
  }
  git('switch', '-qc', 'topic')
  git('commit', '--allow-empty', '-qm', 'local')
  git('config', 'branch.topic.remote', 'origin')
  git('config', 'branch.topic.pushRemote', 'fork')
  const target = await pushTarget(cwd, 'topic')
  assert.equal(target.remote, 'fork')
  const fork = git('remote', 'get-url', 'fork')
  assert.ok(!JSON.stringify(target).includes(fork))
  git('remote', 'set-url', 'fork', git('remote', 'get-url', 'origin'))
  await assert.rejects(pushToRemote(cwd, target), /Refresh Git/)
  assert.equal(git('ls-remote', 'origin', 'refs/heads/topic'), '')
  git('remote', 'set-url', 'fork', fork)
  await pushToRemote(cwd, target)
  assert.equal(git('ls-remote', 'fork', 'refs/heads/topic'), `${target.head}\trefs/heads/topic`)
  assert.equal(git('ls-remote', 'origin', 'refs/heads/topic'), '')
})

test('Push requires a known default and a single destination, and cannot overwrite a diverged remote branch', async () => {
  const { cwd, git } = commitProject()
  const remote = mkdtempSync(join(home, 'team-'))
  git('init', '--bare', '-q', '-b', 'main', remote)
  git('remote', 'add', 'origin', remote)
  git('commit', '--allow-empty', '-qm', 'initial')
  git('switch', '-qc', 'feature')
  git('commit', '--allow-empty', '-qm', 'local change')
  assert.equal(await pushTarget(cwd, 'feature'), null)
  git('push', '-q', 'origin', 'main')
  const target = await pushTarget(cwd, 'feature')
  git('switch', '-qc', 'other', 'main')
  git('commit', '--allow-empty', '-qm', 'other contributor')
  git('push', '-q', 'origin', 'other:refs/heads/feature')
  git('switch', '-q', 'feature')
  await assert.rejects(pushToRemote(cwd, target), /Refresh Git/)
  const diverged = await pushTarget(cwd, 'feature')
  await assert.rejects(pushToRemote(cwd, diverged), /Could not push/)
  assert.equal(git('ls-remote', 'origin', 'refs/heads/feature'), `${git('rev-parse', 'other')}\trefs/heads/feature`)
  git('remote', 'set-url', '--add', '--push', 'origin', remote)
  git('remote', 'set-url', '--add', '--push', 'origin', join(home, 'another'))
  assert.equal(await pushTarget(cwd, 'feature'), null)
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
  assert.equal(await lookup([]), null) // No verified commit IDs.
  assert.equal(await lookup(null), null)
  assert.equal(await lookup([], base), null)
  assert.equal(await lookup([{ ...pr, state: 'OPEN', url: 'https://example.org/pull/17' }]), null)
  writeFileSync(join(root, 'response'), JSON.stringify({
    data: { repository: { url, defaultBranchRef: { name: base }, ref: null } }, errors: [{ message: 'Unavailable' }],
  }) + '\n')
  assert.equal(await pullRequest({ root, branch }), null)
  writeFileSync(join(root, 'response'), 'not JSON\n')
  assert.equal(await pullRequest({ root, branch }), null)
})

// Use a real bare remote for ls-remote and push. Only its displayed URL is stubbed.
function prProject(t, fetchUrl = 'git@github.com:example/pine.git', pushUrl = fetchUrl) {
  const root = mkdtempSync(join(home, 'pr-'))
  const origin = join(root, 'origin.git')
  const base = 'release/v1'
  const branch = 'feat/fix#17&more'
  const path = process.env.PATH
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
    cwd: root, env: { ...process.env, PATH: path }, encoding: 'utf8',
  }).trim()
  git('init', '--bare', '-q', '-b', base, origin)
  git('init', '-q', '-b', base)
  git('config', 'user.name', 'Pine')
  git('config', 'user.email', 'pine@example.invalid')
  git('remote', 'add', 'origin', origin)
  git('commit', '--allow-empty', '-qm', 'initial')
  git('push', '-q', 'origin', base)
  const baseOid = git('rev-parse', 'HEAD')
  const file = join(root, 'change')
  const commit = value => {
    writeFileSync(file, value)
    git('add', 'change')
    git('commit', '-qm', value)
    return git('rev-parse', 'HEAD')
  }
  writeFileSync(join(root, 'git'), `#!/bin/sh
    if [ "$3 $4" = 'remote get-url' ]; then
      if [ "$5" = '--push' ]; then printf '%s\\n' '${pushUrl}'; else printf '%s\\n' '${fetchUrl}'; fi
      exit 0
    fi
    PATH="$PINE_TEST_PATH" exec git "$@"
  `, { mode: 0o755 })
  process.env.PINE_TEST_PATH = path
  process.env.PATH = root
  t.after(() => { process.env.PATH = path; delete process.env.PINE_TEST_PATH })
  return { root, git, branch, base, baseOid, commit, file }
}

test('CLI creation checks commits, push consent and checkout identity, and publishes only the reviewed commit', async t => {
  const { root, git, branch, base, baseOid, commit, file } = prProject(t)
  const lookup = (remoteHead, defaultHead = baseOid) => {
    const ref = remoteHead ? { target: { oid: remoteHead }, associatedPullRequests: { nodes: [] } } : null
    const repository = { url: 'https://github.com/example/pine', defaultBranchRef: { name: base, target: { oid: defaultHead } }, ref }
    writeFileSync(join(root, 'response'), JSON.stringify({ data: { repository } }) + '\n')
    return pullRequest({ root, branch })
  }
  writeFileSync(join(root, 'gh'), `#!/bin/sh
    [ "$GH_PROMPT_DISABLED" = 1 ] || exit 1
    if [ "$1 $2" = 'api graphql' ]; then
      IFS= read -r reply < response || exit 1
      printf '%s' "$reply"
    elif [ "$1 $2" = 'pr create' ]; then
      printf '%s\\0' "$@" > created
    else exit 1; fi
  `, { mode: 0o755 })
  const later = commit('later default branch change')
  await lookup(null)
  assert.equal(await pullRequest({ root, branch: base }), null)
  git('switch', '-qc', branch, baseOid)
  writeFileSync(file, 'not committed')
  assert.equal(await lookup(null), null)
  assert.equal(await lookup(null, later), null) // Behind, not ahead.
  const first = commit('first')
  const target = await lookup(null)
  assert.deepEqual(target, { status: 'Create', repository: 'example/pine', base, branch, head: first, baseOid, pushed: false, browser: false })
  const input = { target, title: 'Handle & preserve "quotes"', description: '## Changes\n\n- $test' }
  await assert.rejects(publishPullRequest(root, { ...input, title: '  ' }), /Invalid/)
  await assert.rejects(publishPullRequest(root, { ...input, target: { ...target, pushed: true } }), /changed/)
  git('push', '-q', 'origin', branch)
  assert.equal((await lookup(first)).pushed, true)
  const head = commit('second')
  await assert.rejects(publishPullRequest(root, input), /changed/)
  assert.equal(git('ls-remote', 'origin', `refs/heads/${branch}`), `${first}\trefs/heads/${branch}`)
  const current = await lookup(first)
  assert.equal(current.pushed, false) // Existing remote branch with unpublished commits.
  writeFileSync(file, 'staged but not committed')
  git('add', 'change')
  writeFileSync(file, 'unstaged')
  assert.equal(await publishPullRequest(root, { ...input, target: current }), undefined)
  assert.equal(git('ls-remote', 'origin', `refs/heads/${branch}`), `${head}\trefs/heads/${branch}`)
  assert.equal(git('rev-parse', 'HEAD'), head)
  assert.equal(git('show', ':change'), 'staged but not committed')
  assert.equal(readFileSync(file, 'utf8'), 'unstaged')
  assert.deepEqual(readFileSync(join(root, 'created'), 'utf8').split('\0'), [
    'pr', 'create', '--repo', 'github.com/example/pine', '--base', base, '--head', branch,
    '--title', input.title, '--body', input.description, '',
  ])
})

test('PR creation and standalone Push accept GitHub transfers only when both repository IDs match', async t => {
  const { root, git, branch, base, baseOid, commit } = prProject(t, 'https://github.com/team/pine.git', 'git@github.com:old/pine.git')
  git('switch', '-qc', branch)
  const head = commit('first')
  const repo = { url: 'https://github.com/team/pine', defaultBranchRef: { name: base, target: { oid: baseOid } }, ref: null }
  const reply = () => writeFileSync(join(root, 'response'), JSON.stringify({ data: { repository: repo } }) + '\n')
  reply()
  writeFileSync(join(root, 'gh'), `#!/bin/sh
    case "$1 $2" in
      'api graphql') IFS= read -r data < response && printf '%s' "$data" ;;
      'api --hostname')
        case "$4" in
          repos/team/pine) printf '%s' '{"id":42}' ;;
          repos/old/pine) IFS= read -r data < old-id && printf '%s' "$data" ;;
          *) exit 1 ;;
        esac ;;
      'pr create') printf '%s' "$@" >> created ;;
      *) exit 1 ;;
    esac
  `, { mode: 0o755 })
  const target = await pullRequest({ root, branch })
  const input = { target, title: 'Publish my change', description: '' }
  for (const old of [{ id: 43 }, {}]) {
    writeFileSync(join(root, 'old-id'), JSON.stringify(old) + '\n')
    assert.equal(await pushTarget(root, branch), null)
    await assert.rejects(publishPullRequest(root, input), /No matching GitHub/)
    assert.equal(git('ls-remote', 'origin', `refs/heads/${branch}`), '')
  }
  writeFileSync(join(root, 'old-id'), '{"id":42}\n')
  await publishPullRequest(root, input)
  const created = readFileSync(join(root, 'created'), 'utf8')
  assert.match(created, /github.com\/team\/pine/)
  assert.equal(await pushTarget(root, branch), null)
  repo.ref = { target: { oid: head }, associatedPullRequests: { nodes: [
    { state: 'OPEN', title: input.title, number: 38, url: `${repo.url}/pull/38` },
  ] } }
  reply()
  commit('follow-up')
  const latest = commit('resolve conflict')
  assert.equal((await pullRequest({ root, branch })).number, 38)
  const push = await pushTarget(root, branch)
  assert.equal(push.count, 2)
  await pushToRemote(root, push)
  assert.equal(git('ls-remote', 'origin', `refs/heads/${branch}`), `${latest}\trefs/heads/${branch}`)
  assert.equal(await pushTarget(root, branch), null)
  assert.equal(readFileSync(join(root, 'created'), 'utf8'), created) // No second PR.
})

function hideGitHubCli(t) {
  // Keep Homebrew out of the missing-binary test, even on a developer Mac.
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'linux' })
  t.after(() => Object.defineProperty(process, 'platform', platform))
}

for (const browser of [false, true]) {
  test(`${browser ? 'Browser' : 'CLI'} PR lookup resolves a remote-only base without moving local refs`, async t => {
    const { root, git, branch, base, baseOid, commit, file } = prProject(t)
    git('switch', '-qc', branch)
    const head = commit('task change')
    writeFileSync(file, 'uncommitted work')
    const other = mkdtempSync(join(home, 'contributor-'))
    git('clone', '-q', '--no-local', join(root, 'origin.git'), other)
    git('-C', other, '-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--allow-empty', '-qm', 'upstream')
    git('-C', other, 'push', '-q', 'origin', base)
    const remoteBase = git('-C', other, 'rev-parse', 'HEAD')
    if (browser) hideGitHubCli(t)
    else {
      const repository = { url: 'https://github.com/example/pine', defaultBranchRef: { name: base, target: { oid: remoteBase } }, ref: null }
      writeFileSync(join(root, 'gh'), `#!/bin/sh\nprintf '%s' '${JSON.stringify({ data: { repository } })}'\n`, { mode: 0o755 })
    }
    const fetchHead = join(root, '.git', 'FETCH_HEAD')
    writeFileSync(fetchHead, 'previous fetch\n')
    assert.equal(await pullRequest({ root, branch }, false), null) // Read-only status lookup.
    assert.throws(() => git('cat-file', '-e', remoteBase), { status: 1 })
    const target = await pullRequest({ root, branch })
    assert.deepEqual(target, { status: 'Create', repository: 'example/pine', base, branch, head, baseOid: remoteBase, pushed: false, browser })
    assert.equal(git('merge-base', remoteBase, head), baseOid)
    const changes = await pullRequestChanges(root, target)
    assert.equal(changes.commits.trim(), 'task change')
    assert.match(changes.diff, /\+task change/)
    assert.equal(git('rev-parse', `origin/${base}`), baseOid)
    assert.equal(readFileSync(fetchHead, 'utf8'), 'previous fetch\n')
    assert.equal(git('branch', '--show-current'), branch)
    assert.equal(git('rev-parse', 'HEAD'), head)
    assert.equal(readFileSync(file, 'utf8'), 'uncommitted work')
  })
}

test('only a missing CLI falls back to the default GitHub comparison with editable fields encoded', async t => {
  const { root, git, branch, base, commit } = prProject(t)
  hideGitHubCli(t)
  git('switch', '-qc', branch)
  const head = commit('publish me')
  const target = await pullRequest({ root, branch })
  assert.equal(target.browser, true)
  assert.equal(target.base, base)
  assert.equal(target.pushed, false)
  const input = { target, title: 'Fix #17 & more', description: '## Why?\n\nA+B & C 🎄' }
  const url = new URL(await publishPullRequest(root, input))
  assert.equal(url.origin + url.pathname, 'https://github.com/example/pine/compare/release%2Fv1...feat%2Ffix%2317%26more')
  assert.deepEqual(Object.fromEntries(url.searchParams), { expand: '1', title: input.title, body: input.description })
  assert.equal(git('ls-remote', 'origin', `refs/heads/${branch}`), `${head}\trefs/heads/${branch}`)
  assert.equal((await pullRequest({ root, branch })).pushed, true)
  writeFileSync(join(root, 'gh'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
  assert.equal(await pullRequest({ root, branch }), null) // Not authenticated or failed query.
})

test('the PR opener rejects anything outside GitHub pull requests', async () => {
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
