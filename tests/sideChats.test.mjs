import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canArchive, projectRemoval, sessionLists } from '../src/sessionArchive.ts'
import { parentTasks, passageStart, sameSelection } from '../src/sideChats.ts'
import { panelSize } from '../src/panelSize.ts'

const parent = { id: 'parent', cwd: '/project', updated: 1 }
const anchor = { parentId: parent.id, message: 1, start: 6, role: 'assistant', text: 'again' }
const chat = { id: 'chat', cwd: parent.cwd, updated: 2, side: anchor }

test('side chats belong only to their parent, including after archive and restore', () => {
  const other = { ...chat, id: 'other', side: { ...anchor, start: 20 } }
  const missing = { ...chat, id: 'missing', side: { ...anchor, parentId: 'unknown' } }
  const wrongFolder = { ...chat, id: 'wrongFolder', cwd: null }
  const threads = { other, wrongFolder, parent, chat, missing }
  const tasks = parentTasks(threads)
  assert.deepEqual(Object.keys(tasks), ['parent'])
  assert.equal(parent.sideChats, undefined)
  assert.deepEqual(tasks.parent.sideChats, [other, chat])
  assert.deepEqual(sessionLists(tasks, new Set(['parent'])), { sessions: [], archived: [tasks.parent] })
  assert.deepEqual(sessionLists(parentTasks(threads), new Set()), { sessions: [tasks.parent], archived: [] })
})

test('running side chats and unsent side drafts protect the parent from archiving and project removal', () => {
  for (const pending of [{ running: 'Thinking' }, { question: {} }, { draft: 'Not yet' }, { files: [{}] }]) {
    const tasks = parentTasks({ parent, chat: { ...chat, ...pending } })
    assert.equal(canArchive(tasks.parent), false)
    const lists = sessionLists(tasks, new Set([parent.id]))
    assert.deepEqual(lists.sessions, [tasks.parent])
    assert.ok(projectRemoval(parent.cwd, [], lists, path => path).blocked)
  }
})

test('only the same passage reopens a side chat, not repeated text or another conversation', () => {
  assert.equal(sameSelection(anchor, { ...anchor, prefix: 'again ' }), true)
  for (const change of [{ parentId: 'other' }, { message: 2 }, { role: 'user' }, { start: 0 }, { text: 'gain' }]) {
    assert.equal(sameSelection(anchor, { ...anchor, ...change }), false)
  }
})

test('identical passages on sibling Pi branches stay separate, while legacy and live anchors reopen', () => {
  const saved = { ...anchor, messageId: 'first', streamId: 'reply' }
  assert.equal(sameSelection(saved, { ...saved, messageId: 'other' }), false)
  assert.equal(sameSelection({ ...anchor, streamId: 'reply' }, saved), true)
  assert.equal(sameSelection({ ...anchor, streamId: 'other' }, saved), false)
  assert.equal(sameSelection(anchor, saved), true)
})

test('anchors prefer the exact rendered offset and tolerate unambiguous Markdown reflow', () => {
  assert.equal(passageStart('again again', anchor), 6)
  assert.equal(passageStart('🔎  **again', anchor), 6)
  assert.equal(passageStart('🔎 again', anchor), 3)
  assert.equal(passageStart('again and again', anchor), undefined)
  assert.equal(passageStart('replaced', anchor), undefined)
})

test('the side panel leaves space for both composers and overlays only when they cannot fit', () => {
  assert.equal(panelSize('side-chat', 1260, 1006).width, 410)
  assert.equal(panelSize('side-chat', 1260, 1006, 1000).width, 606)
  assert.deepEqual(panelSize('side-chat', 1000, 750), { width: 350, min: 350, max: 350, overlay: false })
  assert.equal(panelSize('side-chat', 820, 620).overlay, true)
})
