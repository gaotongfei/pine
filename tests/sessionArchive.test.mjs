import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  readArchive, readWorktreeChoice, sessionLists, updateArchive, worktreeForArchive, writeWorktreeChoice,
} from '../src/sessionArchive.ts'

const data = new Map()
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
