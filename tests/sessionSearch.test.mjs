import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findMatches } from '../src/sessionSearch.ts'

const message = (...parts) => parts.map(data => ({ data }))

test('finds literal, case-insensitive occurrences in conversation order, including code', () => {
  const user = message('Try [a].* twice: [A].*')
  const code = message('const value = "[A].*"\n')
  const matches = findMatches([user, code], '[a].*')
  assert.deepEqual(matches.map(m => [m.startContainer, m.startOffset, m.endOffset]), [
    [user[0], 4, 9], [user[0], 17, 22], [code[0], 15, 20],
  ])
  assert.deepEqual(findMatches([user], ''), [])
  assert.deepEqual(findMatches([user], 'missing'), [])
})

test('phrases can span inline Markdown nodes but not separate messages', () => {
  const reply = message('Read the ', 'file', ' now', ' please')
  assert.deepEqual(findMatches([reply], 'the file now'), [{
    startContainer: reply[0], startOffset: 5, endContainer: reply[2], endOffset: 4,
  }])
  assert.deepEqual(findMatches([reply], 'file'), [{
    startContainer: reply[1], startOffset: 0, endContainer: reply[1], endOffset: 4,
  }])
  assert.deepEqual(findMatches([message('Read the '), message('file now')], 'the file'), [])
})

test('uses original DOM offsets for adjacent matches after Unicode characters', () => {
  const reply = message('İ🍏', '', '你好你好')
  assert.deepEqual(findMatches([[], reply], '你好').map(m => [m.startOffset, m.endOffset]), [[0, 2], [2, 4]])
  assert.equal(findMatches([message('İ🍏Example')], 'example')[0].startOffset, 3)
})
