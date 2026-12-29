import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, beforeEach, test } from 'node:test'
import { promisify } from 'node:util'
import {
  archiveSession, createSessionArchive, projectRemoval, readRemovedProjects, readWorktreeChoice, saveProjectRemoval,
  sessionLists, sidebarHistory, worktreeForArchive, writeWorktreeChoice,
} from '../src/sessionArchive.ts'

const home = await fs.mkdtemp(join(tmpdir(), 'pine-archive-'))
process.env.HOME = home
const pine = join(home, '.pine')
const file = join(pine, 'archived-sessions.json')
after(() => fs.rm(home, { recursive: true, force: true }))
assert.equal((await import('../bridge-dist/bridge/paths.js')).archiveFile, file)
const bridge = await import('../bridge-dist/bridge/sessionArchive.js')
const request = (method, input) => bridge[method](input)

function app(send = request) {
  let ids = new Set()
  const errors = []
  const archive = createSessionArchive(send, next => { ids = next }, message => errors.push(message))
  return { ...archive, errors, get ids() { return ids } }
}

const legacy = 'pine.archivedSessions'
const data = new Map()
beforeEach(async () => {
  data.clear()
  await fs.rm(pine, { recursive: true, force: true })
})
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
  removeItem: key => data.delete(key),
} })

test('remembering either archive choice persists, and reset or invalid storage always asks', t => {
  assert.equal(readWorktreeChoice(), 'ask')
  writeWorktreeChoice('delete')
  assert.equal(readWorktreeChoice(), 'delete')
  writeWorktreeChoice('keep')
  assert.equal(readWorktreeChoice(), 'keep')
  writeWorktreeChoice('ask')
  assert.equal(readWorktreeChoice(), 'ask')
  data.set('pine.worktreeOnArchive', 'true')
  assert.equal(readWorktreeChoice(), 'ask')
  t.mock.method(localStorage, 'getItem', () => { throw new Error('Storage unavailable') })
  assert.equal(readWorktreeChoice(), 'ask')
})

test('archiving a subfolder targets the linked checkout, never the main folder or another open session', () => {
  const root = '/project', worktree = '/trees/demo', branch = 'feature'
  const task = { id: 'a', cwd: worktree + '/src' }
  const main = { id: 'b', cwd: root }
  const chat = { id: 'c', cwd: null }
  const sessions = [task, main, chat]
  const project = { root, worktree, branch }
  const projects = { [task.cwd]: project, [main.cwd]: { root }, '/alias': project }
  assert.deepEqual(worktreeForArchive(task, sessions, projects), { root, path: worktree, branch })
  assert.equal(worktreeForArchive(main, sessions, projects), undefined)
  assert.equal(worktreeForArchive(chat, sessions, projects), undefined)
  for (const cwd of [worktree, worktree + '/tests', '/alias']) {
    const sibling = { id: 'd', cwd, updated: 0 }
    assert.equal(worktreeForArchive(task, [...sessions, sibling], projects), undefined)
  }
  for (const branch of [undefined, 'Detached HEAD']) {
    assert.equal(worktreeForArchive(task, sessions, { [task.cwd]: { ...project, branch } }), undefined)
  }
})

test('new tasks appear above earlier drafts and saved sessions, newest first', () => {
  const old = { id: 'old', updated: 1 }
  const recent = { id: 'recent', updated: 2 }
  const draft = { id: 'draft', updated: 0, draft: 'Unsent' }
  const fresh = { id: 'fresh', updated: 0 }
  const { sessions } = sessionLists({ old, recent, draft, fresh }, new Set())
  assert.deepEqual(sessions, [fresh, draft, recent, old])
})

test('a shared archive never hides an active run or unsent changes in this window', () => {
  const running = { id: 'run', updated: 3, running: 'Thinking' }
  const draft = { id: 'draft', updated: 2, draft: 'Unsent' }
  const files = { id: 'files', updated: 1, files: [{}] }
  const tasks = { running, draft, files }
  const ids = new Set(['run', 'draft', 'files'])
  assert.deepEqual(sessionLists(tasks, ids), { sessions: [running, draft, files], archived: [] })
})

test('archive follows session IDs across refresh and restart, without changing history or sibling tasks', async () => {
  const task = { id: 'task', cwd: '/project', title: 'First task', updated: 1 }
  const other = { id: 'other', cwd: task.cwd, title: task.title, updated: 2 }
  const chat = { id: 'chat', cwd: null, updated: 3 }
  const tasks = { task, other, chat }
  assert.deepEqual(await bridge.readArchive(), []) // No ~/.pine yet.
  const first = app()
  await first.refresh()
  await first.update(task.id, true)
  assert.deepEqual(sessionLists(tasks, first.ids), { sessions: [chat, other], archived: [task] })
  await first.update(chat.id, true)
  assert.deepEqual(JSON.parse(await fs.readFile(file, 'utf8')), ['task', 'chat'])
  assert.equal(data.has(legacy), false)

  const refreshed = { ...task, title: 'New title', updated: 4 }
  const reloaded = { ...tasks, task: refreshed }
  const second = app()
  await second.refresh()
  assert.deepEqual(sessionLists(reloaded, second.ids), { sessions: [other], archived: [refreshed, chat] })
  await second.update(task.id, false)
  assert.deepEqual(sessionLists(reloaded, second.ids), { sessions: [refreshed, other], archived: [chat] })
  await first.refresh()
  assert.deepEqual(first.ids, second.ids)
  await first.update(chat.id, false)
  assert.deepEqual(await bridge.readArchive(), [])
})

test('project archives use full roots, keep worktrees and project chats together, and separate standalone chats', () => {
  const root = '/one/app', other = '/two/app'
  const main = { id: 'main', cwd: root, updated: 1 }
  const tree = { id: 'tree', cwd: '/worktrees/app/workspace-1/src', updated: 5 }
  const removed = { id: 'removed', cwd: '/worktrees/app/workspace-2', updated: 3 }
  const ask = { id: 'pine-ask-00000000-0000-0000-0000-000000000001', cwd: root, updated: 4 }
  const sibling = { id: 'sibling', cwd: other, updated: 2 }
  const chat = { id: 'chat', cwd: null, updated: 6 }
  const tasks = { main, tree, removed, ask, sibling, chat }
  const { archived } = sessionLists(tasks, new Set(Object.values(tasks).map(t => t.id)))
  const projectOf = cwd => cwd === tree.cwd || cwd === removed.cwd ? root : cwd
  const { folders, archives } = sidebarHistory(['/pinned', root], archived, projectOf)
  assert.deepEqual(folders, ['/pinned', root, other])
  assert.equal(archives.has('/pinned'), false)
  assert.deepEqual(archives.get(root), [tree, ask, removed, main])
  assert.deepEqual(archives.get(other), [sibling])
  assert.deepEqual(archives.get(null), [chat])
})

test('an archive-only project stays reachable across reload and loses its archive row on last restore', async () => {
  const task = { id: 'a', cwd: '/only', updated: 1 }
  const chat = { id: 'b', cwd: null, updated: 2 }
  const tasks = { a: task, b: chat }
  const client = app()
  const history = () => {
    const { sessions, archived } = sessionLists(tasks, client.ids)
    return sidebarHistory(sessions.flatMap(t => t.cwd ? [t.cwd] : []), archived, cwd => cwd)
  }
  await bridge.updateArchive({ merge: [task.id, chat.id] })
  await client.refresh()
  assert.deepEqual(history().folders, [task.cwd])
  assert.deepEqual(history().archives.get(task.cwd), [task])
  await client.update(task.id, false)
  assert.deepEqual(history().folders, [task.cwd])
  assert.deepEqual(history().archives, new Map([[null, [chat]]]))
  await client.update(chat.id, false)
  assert.equal(history().archives.size, 0)
})

test('removal archives work and project chats together, unpins every alias and keeps history on reopen', async () => {
  writeWorktreeChoice('delete')
  const root = '/one/app', other = '/two/app', nested = root + '/other-repo'
  const tree = '/worktrees/app/workspace-1'
  const projectOf = path => [root + '/src', tree, tree + '/src'].includes(path) ? root : path
  const pinned = [root, other, tree, nested, root + '/src']
  const tasks = {
    main: { id: 'main', cwd: root, updated: 1 },
    work: { id: 'work', cwd: tree + '/src', updated: 2 },
    ask: { id: 'pine-ask-00000000-0000-0000-0000-000000000001', cwd: root + '/src', updated: 3 },
    old: { id: 'old', cwd: root, updated: 4 },
    other: { id: 'other', cwd: other, updated: 5, running: 'Working' },
    nested: { id: 'nested', cwd: nested, updated: 6 },
    chat: { id: 'chat', cwd: null, updated: 7 },
  }
  const client = app()
  await bridge.updateArchive({ merge: ['old', 'restored'] })
  await client.refresh()
  const plan = projectRemoval(root, pinned, sessionLists(tasks, client.ids), projectOf)
  assert.equal(plan.blocked, '')
  // Another build changed unrelated IDs after this window prepared the removal.
  await bridge.updateArchive({ id: 'restored', archived: false })
  await bridge.updateArchive({ id: 'earlier', archived: true })
  await saveProjectRemoval(plan, new Set(['/earlier']), client.merge)
  assert.deepEqual(client.ids, new Set(['old', 'earlier', 'main', 'work', tasks.ask.id]))
  assert.deepEqual(new Set(await bridge.readArchive()), client.ids)
  assert.equal(data.has(legacy), false)
  assert.equal(readWorktreeChoice(), 'delete')
  const pins = JSON.parse(data.get('projects'))
  assert.deepEqual(pins, [other, nested])
  const { sessions, archived } = sessionLists(tasks, client.ids)
  assert.deepEqual(sessions, [tasks.chat, tasks.nested, tasks.other])
  const removed = readRemovedProjects()
  assert.deepEqual(removed, new Set(['/earlier', root]))
  assert.deepEqual(sidebarHistory(pins, archived, projectOf, removed).folders, pins)
  const reopened = sidebarHistory([root, ...pins], archived, projectOf, removed)
  assert.deepEqual(reopened.folders, [root, ...pins])
  assert.deepEqual(reopened.archives.get(root), [tasks.old, tasks.ask, tasks.work, tasks.main])
  await client.update('work', false)
  assert.ok(sessionLists(tasks, client.ids).sessions.includes(tasks.work))
})

test('removing an archive-only project or a pin with an empty draft adds no phantom sessions', async () => {
  const projectOf = path => path
  const archived = [{ id: 'old', cwd: '/old', updated: 1 }, { id: 'keep', cwd: '/keep', updated: 2 }]
  const history = { archived, sessions: [{ id: 'empty', cwd: '/new', updated: 0 }] }
  const old = projectRemoval('/old', ['/new'], history, projectOf)
  await bridge.updateArchive({ merge: ['old', 'keep'] })
  await saveProjectRemoval(old, new Set(), assert.fail)
  const fresh = projectRemoval('/new', old.pinned, history, projectOf)
  assert.deepEqual(fresh.drafts, ['empty'])
  await saveProjectRemoval(fresh, readRemovedProjects(), assert.fail)
  assert.deepEqual(await bridge.readArchive(), ['old', 'keep'])
  assert.deepEqual(readRemovedProjects(), new Set(['/old']))
  assert.deepEqual(JSON.parse(data.get('projects')), [])
  assert.deepEqual(sidebarHistory([], archived, projectOf, readRemovedProjects()).folders, ['/keep'])
})

test('a running task, pending question or unsent content blocks the entire project removal', async () => {
  const task = { id: 'task', cwd: '/app', updated: 1 }
  for (const blocker of [{ running: 'Working' }, { question: {} }, { draft: 'Unsent' }, { files: [{}], updated: 0 }]) {
    const sibling = { ...task, id: 'sibling', ...blocker }
    const plan = projectRemoval('/app', ['/app'], { sessions: [task, sibling], archived: [] }, path => path)
    assert.ok(plan.blocked)
    await assert.rejects(saveProjectRemoval(plan, new Set(), assert.fail), { message: plan.blocked })
  }
  assert.equal(data.size, 0)
})

test('a failed bulk archive rolls back project visibility and pins', async () => {
  data.set('projects', '["/app"]')
  const before = new Map(data)
  const sessions = [{ id: 'task', cwd: '/app', updated: 1 }]
  const plan = projectRemoval('/app', ['/app'], { sessions, archived: [] }, path => path)
  const client = app(async () => { throw new Error('Disk full') })
  assert.equal(await saveProjectRemoval(plan, readRemovedProjects(), client.merge), undefined)
  assert.match(client.errors[0], /Disk full/)
  assert.equal(client.ids.size, 0)
  assert.deepEqual(data, before)
})

test('failed local preference writes prevent bulk archiving and roll back pins', async t => {
  data.set('projects', '["/app"]')
  const before = new Map(data)
  t.mock.method(localStorage, 'setItem', (key, value) => {
    if (key === 'pine.removedProjects') throw new Error('Storage full')
    data.set(key, value)
  })
  const sessions = [{ id: 'task', cwd: '/app', updated: 1 }]
  const plan = projectRemoval('/app', ['/app'], { sessions, archived: [] }, path => path)
  await assert.rejects(saveProjectRemoval(plan, readRemovedProjects(), assert.fail), /Storage full/)
  assert.deepEqual(data, before)
})

test('independent bridge processes serialize concurrent archives, restores and imports', async () => {
  const run = promisify(execFile)
  async function instance(changes) {
    const { stdout } = await run(process.execPath, ['--input-type=module', '-e', `
      import { readArchive, updateArchive } from './bridge-dist/bridge/sessionArchive.js'
      for (const change of ${JSON.stringify(changes)}) await updateArchive(change)
      console.log(JSON.stringify(await readArchive()))
    `], { env: { ...process.env, HOME: home } })
    return JSON.parse(stdout)
  }
  const ids = Array.from({ length: 16 }, (_, i) => String(i))
  await instance([{ merge: ['keep', ...ids] }])
  await Promise.all([
    instance(ids.map(id => ({ id, archived: false }))),
    instance(ids.map(id => ({ id: 'new' + id, archived: true }))),
    instance(ids.map(id => ({ merge: ['keep', 'legacy' + id] }))),
  ])
  const expected = ['keep', ...ids.flatMap(id => ['new' + id, 'legacy' + id])].sort()
  assert.deepEqual((await instance([])).sort(), expected)
  assert.deepEqual(await fs.readdir(pine), ['archived-sessions.json'])
})

test('each build merges its own legacy IDs once, without migrating worktree preferences', async () => {
  await bridge.updateArchive({ id: 'disk', archived: true })
  data.set(legacy, '[42, null, "dev", "disk", "dev"]')
  writeWorktreeChoice('keep')
  const dev = app()
  await dev.refresh()
  assert.deepEqual([...dev.ids], ['disk', 'dev'])
  assert.equal(data.has(legacy), false)
  assert.equal(readWorktreeChoice(), 'keep')

  data.set(legacy, '["prod", "dev"]')
  await dev.refresh()
  assert.deepEqual([...dev.ids], ['disk', 'dev'])
  const prod = app()
  await prod.refresh()
  assert.deepEqual([...prod.ids], ['disk', 'dev', 'prod'])
  assert.equal(data.has(legacy), false)
  await dev.update('disk', false) // Stale frontend must not overwrite prod's import.
  assert.deepEqual([...dev.ids], ['dev', 'prod'])
})

test('a failed import preserves both sources and retrying an unacknowledged write is idempotent', async () => {
  await bridge.updateArchive({ merge: ['disk'] })
  data.set(legacy, '["local"]')
  let attempts = 0
  const client = app(async (method, input) => {
    if (input?.merge) {
      assert.equal(data.get(legacy), '["local"]')
      if (++attempts === 1) throw new Error('Permission denied')
      if (attempts === 2) {
        await request(method, input)
        throw new Error('Disconnected')
      }
    }
    return request(method, input)
  })
  await client.refresh()
  assert.match(client.errors[0], /migrate.*Permission denied/)
  assert.deepEqual(await bridge.readArchive(), ['disk'])
  assert.ok(client.ids.has('disk'))
  await client.refresh()
  assert.equal(data.get(legacy), '["local"]')
  await client.refresh()
  assert.equal(data.has(legacy), false)
  assert.deepEqual(await bridge.readArchive(), ['disk', 'local'])
})

test('a failed legacy cleanup does not re-import restored sessions on focus', async t => {
  data.set(legacy, '["local"]')
  t.mock.method(localStorage, 'removeItem', () => { throw new Error('Storage unavailable') })
  const client = app()
  await client.refresh()
  assert.deepEqual([...client.ids], ['local'])
  assert.match(client.errors[0], /could not clear/)
  await client.update('local', false)
  await client.refresh()
  assert.deepEqual([...client.ids], [])
})

test('malformed localStorage does not block reading the shared archive', async () => {
  await bridge.updateArchive({ merge: ['disk'] })
  data.set(legacy, '{')
  const client = app()
  await client.refresh()
  assert.deepEqual([...client.ids], ['disk'])
  assert.match(client.errors[0], /migrate/)
  assert.equal(data.get(legacy), '{')
})

test('malformed archive files are never overwritten, including during migration', async () => {
  await fs.mkdir(pine)
  const client = app()
  data.set(legacy, '["local"]')
  for (const raw of ['{', 'null', '{}', '["valid", 42]']) {
    await fs.writeFile(file, raw)
    assert.equal(await client.refresh(), undefined)
    assert.equal(await client.update('task', true), undefined)
    assert.match(client.errors.at(-1), /archived-sessions\.json/)
    assert.equal(await fs.readFile(file, 'utf8'), raw)
    assert.equal(data.get(legacy), '["local"]')
    assert.deepEqual(await fs.readdir(pine), ['archived-sessions.json'])
  }
  const task = { id: 'task', updated: 1 }
  assert.deepEqual(sessionLists({ task }, client.ids).sessions, [task])
})

test('failed reads and atomic replacements retain the last good archive and release the lock', async t => {
  const client = app()
  await client.refresh()
  await client.update('good', true)
  const prior = client.ids
  for (const method of ['readFile', 'rename']) {
    const failure = t.mock.method(fs, method, async () => { throw new Error('EACCES: permission denied') })
    syncBuiltinESMExports()
    try {
      if (method === 'readFile') assert.equal(await client.refresh(), undefined)
      assert.equal(await client.update('bad', true), undefined)
      assert.match(client.errors.at(-1), /permission denied/)
      assert.equal(client.ids, prior)
    } finally {
      failure.mock.restore()
      syncBuiltinESMExports()
    }
    assert.deepEqual(await bridge.readArchive(), ['good'])
    assert.deepEqual(await fs.readdir(pine), ['archived-sessions.json'])
  }
  assert.deepEqual(await client.update('good', false), new Set())
})

test('a slow refresh, update and focus reload cannot apply snapshots out of order', async () => {
  const read = Promise.withResolvers()
  const write = Promise.withResolvers()
  const calls = []
  const client = app((method, input) => {
    calls.push([method, input])
    return [read.promise, write.promise, ['a', 'b', 'c']][calls.length - 1]
  })
  const load = client.refresh()
  const save = client.update('b', true)
  const focus = client.refresh()
  read.resolve(['a'])
  await load
  await Promise.resolve()
  assert.deepEqual(calls, [['readArchive', null], ['updateArchive', { id: 'b', archived: true }]])
  assert.deepEqual([...client.ids], ['a'])
  write.resolve(['a', 'b'])
  await save
  await focus
  assert.deepEqual([...client.ids], ['a', 'b', 'c'])
})

test('archive and delete waits for persistence, fails closed, and rechecks the confirmed tree', async () => {
  const task = { id: 'task' }
  const tree = { root: '/repo', path: '/tree', branch: 'feature' }
  const write = Promise.withResolvers()
  const client = app(() => write.promise)
  const removed = []
  const pine = {
    setArchived: (task, archived) => client.update(task.id, archived),
    archiveTree: () => tree,
    setError: message => client.errors.push(message),
  }
  const archive = () => archiveSession(pine, task, tree, 'delete', true, value => removed.push(value))
  const pending = archive()
  await Promise.resolve()
  assert.deepEqual(removed, [])
  write.reject(new Error('Disk full'))
  await pending
  assert.deepEqual(removed, [])
  assert.equal(readWorktreeChoice(), 'ask')
  assert.match(client.errors.at(-1), /Disk full/)

  pine.setArchived = async () => new Set([task.id])
  pine.archiveTree = () => ({ ...tree, branch: 'changed' })
  await archive()
  assert.deepEqual(removed, [])
  assert.match(client.errors.at(-1), /changed/)
  pine.archiveTree = (_, ids) => ids.has('sibling') ? tree : undefined
  await archive()
  assert.deepEqual(removed, [])
  pine.setArchived = async () => new Set([task.id, 'sibling'])
  await archive()
  assert.deepEqual(removed, [tree])
  assert.equal(readWorktreeChoice(), 'delete')
})
