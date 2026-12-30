import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findMatches, highlightCurrent } from '../src/sessionSearch.ts'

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

test('fallback highlighting follows reflow and stops observing when the match is cleared', t => {
  const markers = new Set(), observed = new Set()
  const conversation = {}
  const panel = {
    scrollLeft: 0, scrollTop: 40,
    getBoundingClientRect: () => ({ left: 100, top: 50 }),
    querySelector: selector => selector === '.conversation' ? conversation : null,
    append: marker => markers.add(marker),
  }
  let resize
  let rects = [{ left: 400, top: 80, width: 60, height: 16 }]
  const dom = {
    CSS: {},
    document: { createElement: () => ({ style: {}, remove() { markers.delete(this) } }) },
    Range: class {
      setStart(node) { this.startContainer = node }
      setEnd() {}
      getClientRects() { return rects }
    },
    ResizeObserver: class {
      constructor(callback) { resize = callback }
      observe(element) { observed.add(element) }
      disconnect() { observed.clear() }
    },
  }
  Object.assign(globalThis, dom)
  t.after(() => { for (const key of Object.keys(dom)) delete globalThis[key] })

  const node = { data: 'wrap here', parentElement: { closest: () => panel } }
  const clear = highlightCurrent(findMatches([[node]], node.data)[0])
  const positions = () => [...markers].map(m => [m.style.left, m.style.top, m.style.width])
  assert.deepEqual(positions(), [['300px', '70px', '60px']])
  assert.ok(observed.has(panel) && observed.has(conversation))
  rects = [{ left: 280, top: 80, width: 30, height: 16 }, { left: 110, top: 100, width: 30, height: 16 }]
  resize()
  assert.deepEqual(positions(), [['180px', '70px', '30px'], ['10px', '90px', '30px']])
  clear()
  assert.equal(markers.size, 0)
  assert.equal(observed.size, 0)
})
