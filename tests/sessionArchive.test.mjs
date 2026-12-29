import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import {
  projectRemoval, readArchive, readRemovedProjects, readStarred, readWorktreeChoice, saveProjectRemoval,
  sessionLists, sidebarHistory, toggleStar, updateArchive, worktreeForArchive, writeWorktreeChoice,
} from '../src/sessionArchive.ts'

const data = new Map()
beforeEach(() => data.clear())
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

test('stars persist by session ID independently of order, archiving and restoring', () => {
  const task = { id: 'task', cwd: '/project', updated: 1 }
  const chat = { id: 'chat', cwd: null, updated: 2 }
  const initial = readStarred()
  const starred = toggleStar(initial, task.id)
  assert.equal(initial.size, 0)
  assert.deepEqual(readStarred(), new Set(['task']))
  assert.deepEqual(sessionLists({ task, chat }, readArchive()).sessions, [chat, task])

  toggleStar(starred, chat.id)
  updateArchive(readArchive(), task.id, true)
  updateArchive(readArchive(), task.id, false)
  assert.deepEqual(readStarred(), new Set(['task', 'chat']))
  toggleStar(readStarred(), task.id)
  assert.deepEqual(readStarred(), new Set(['chat']))
  toggleStar(readStarred(), chat.id)
  assert.equal(data.size, 0)
})

test('a failed star toggle keeps the previous stars', t => {
  const starred = toggleStar(readStarred(), 'task')
  t.mock.method(localStorage, 'removeItem', () => { throw new Error('Storage unavailable') })
  assert.throws(() => toggleStar(starred, 'task'), /Storage unavailable/)
  assert.deepEqual(starred, new Set(['task']))
  assert.deepEqual(readStarred(), starred)
})

test('archive follows session IDs across refresh and restart, without changing history or sibling tasks', () => {
  const task = { id: 'task', cwd: '/project', title: 'First task', updated: 1 }
  const other = { id: 'other', cwd: task.cwd, title: task.title, updated: 2 }
  const chat = { id: 'chat', cwd: null, updated: 3 }
  const tasks = { task, other, chat }
  const ids = updateArchive(readArchive(), task.id, true)
  assert.deepEqual(sessionLists(tasks, ids), { sessions: [chat, other], archived: [task] })
  updateArchive(ids, chat.id, true)
  assert.deepEqual(JSON.parse(data.get('pine.archivedSessions')), ['task', 'chat'])

  const refreshed = { ...task, title: 'New title', updated: 4 }
  const reloaded = { ...tasks, task: refreshed }
  assert.deepEqual(sessionLists(reloaded, readArchive()), { sessions: [other], archived: [refreshed, chat] })
  updateArchive(readArchive(), task.id, false)
  assert.deepEqual(sessionLists(reloaded, readArchive()), { sessions: [refreshed, other], archived: [chat] })
  updateArchive(readArchive(), chat.id, false)
  assert.equal(readArchive().size, 0)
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

test('an archive-only project stays reachable across reload and loses its archive row on last restore', () => {
  const task = { id: 'a', cwd: '/only', updated: 1 }
  const chat = { id: 'b', cwd: null, updated: 2 }
  const tasks = { a: task, b: chat }
  const history = () => {
    const { sessions, archived } = sessionLists(tasks, readArchive())
    return sidebarHistory(sessions.flatMap(t => t.cwd ? [t.cwd] : []), archived, cwd => cwd)
  }
  updateArchive(updateArchive(new Set(), task.id, true), chat.id, true)
  assert.deepEqual(history().folders, [task.cwd])
  assert.deepEqual(history().archives.get(task.cwd), [task])
  updateArchive(readArchive(), task.id, false)
  assert.deepEqual(history().folders, [task.cwd])
  assert.deepEqual(history().archives, new Map([[null, [chat]]]))
  updateArchive(readArchive(), chat.id, false)
  assert.equal(history().archives.size, 0)
})

test('removal archives work and project chats together, unpins every alias and keeps history on reopen', () => {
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
  const prior = new Set(['old', 'earlier'])
  const plan = projectRemoval(root, pinned, sessionLists(tasks, prior), projectOf)
  assert.equal(plan.blocked, '')
  saveProjectRemoval(plan, prior, new Set(['/earlier']))
  assert.deepEqual(readArchive(), new Set(['old', 'earlier', 'main', 'work', tasks.ask.id]))
  assert.equal(readWorktreeChoice(), 'delete')
  const pins = JSON.parse(data.get('projects'))
  assert.deepEqual(pins, [other, nested])
  const { sessions, archived } = sessionLists(tasks, readArchive())
  assert.deepEqual(sessions, [tasks.chat, tasks.nested, tasks.other])
  const removed = readRemovedProjects()
  assert.deepEqual(removed, new Set(['/earlier', root]))
  assert.deepEqual(sidebarHistory(pins, archived, projectOf, removed).folders, pins)
  const reopened = sidebarHistory([root, ...pins], archived, projectOf, removed)
  assert.deepEqual(reopened.folders, [root, ...pins])
  assert.deepEqual(reopened.archives.get(root), [tasks.old, tasks.ask, tasks.work, tasks.main])
  updateArchive(readArchive(), 'work', false)
  assert.ok(sessionLists(tasks, readArchive()).sessions.includes(tasks.work))
})

test('removing an archive-only project or a pin with an empty draft adds no phantom sessions', () => {
  const projectOf = path => path
  const archived = [{ id: 'old', cwd: '/old', updated: 1 }, { id: 'keep', cwd: '/keep', updated: 2 }]
  const history = { archived, sessions: [{ id: 'empty', cwd: '/new', updated: 0 }] }
  const old = projectRemoval('/old', ['/new'], history, projectOf)
  saveProjectRemoval(old, new Set(['old', 'keep']), new Set())
  const fresh = projectRemoval('/new', old.pinned, history, projectOf)
  assert.deepEqual(fresh.drafts, ['empty'])
  saveProjectRemoval(fresh, readArchive(), readRemovedProjects())
  assert.deepEqual(readArchive(), new Set(['old', 'keep']))
  assert.deepEqual(readRemovedProjects(), new Set(['/old']))
  assert.deepEqual(JSON.parse(data.get('projects')), [])
  assert.deepEqual(sidebarHistory([], archived, projectOf, readRemovedProjects()).folders, ['/keep'])
})

test('a running task, pending question or unsent content blocks the entire project removal', () => {
  const task = { id: 'task', cwd: '/app', updated: 1 }
  for (const blocker of [{ running: 'Working' }, { question: {} }, { draft: 'Unsent' }, { files: [{}], updated: 0 }]) {
    const sibling = { ...task, id: 'sibling', ...blocker }
    const plan = projectRemoval('/app', ['/app'], { sessions: [task, sibling], archived: [] }, path => path)
    assert.ok(plan.blocked)
    assert.throws(() => saveProjectRemoval(plan, new Set(), new Set()))
  }
  assert.equal(data.size, 0)
})

test('a failed bulk archive rolls back project visibility and pins', t => {
  data.set('projects', '["/app"]')
  data.set('pine.archivedSessions', '["old"]')
  const before = new Map(data)
  t.mock.method(localStorage, 'setItem', (key, value) => {
    if (key === 'pine.archivedSessions') throw new Error('Storage full')
    data.set(key, value)
  })
  const sessions = [{ id: 'task', cwd: '/app', updated: 1 }]
  const plan = projectRemoval('/app', ['/app'], { sessions, archived: [] }, path => path)
  assert.throws(() => saveProjectRemoval(plan, readArchive(), readRemovedProjects()), /Storage full/)
  assert.deepEqual(data, before)
})

test('malformed archive data does not hide history and failed writes leave the current list intact', t => {
  data.set('pine.archivedSessions', '{')
  assert.equal(readArchive().size, 0)
  data.set('pine.archivedSessions', '[42, null, "task"]')
  const ids = readArchive()
  assert.deepEqual([...ids], ['task'])
  t.mock.method(localStorage, 'setItem', () => { throw new Error('Storage full') })
  assert.throws(() => updateArchive(ids, 'chat', true), /Storage full/)
  assert.deepEqual([...ids], ['task'])
})
