import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readArchive, sessionLists, updateArchive } from '../src/sessionArchive.ts'

const data = new Map()
Object.defineProperty(globalThis, 'localStorage', { value: {
  getItem: key => data.get(key) ?? null,
  setItem: (key, value) => data.set(key, value),
  removeItem: key => data.delete(key),
} })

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
