import assert from 'node:assert/strict'
import { test } from 'node:test'
import { panelSize } from '../src/panelSize.ts'

test('the default layout keeps the original panel widths and narrow-window overlay', () => {
  assert.equal(panelSize('sidebar', 1260, 1260).width, 254)
  assert.equal(panelSize('git-panel', 1260, 1006).width, 340)
  assert.equal(panelSize('sidebar', 1100, 1100).width, 227)
  const compact = panelSize('git-panel', 1100, 873)
  assert.equal(compact.width, 355)
  assert.equal(compact.overlay, true)
  assert.equal(panelSize('git-panel', 1101, 847).overlay, false)
})

test('wide panels leave room for chat and recover their preferred widths when space returns', () => {
  for (const viewport of [1101, 1260, 1920]) {
    const sidebar = panelSize('sidebar', viewport, viewport, 2000)
    const available = viewport - sidebar.width
    const git = panelSize('git-panel', viewport, available, 2000)
    assert.ok(available - git.width >= 400)
    assert.ok(git.width >= 260)
  }
  assert.equal(panelSize('git-panel', 1260, 1006, 800).width, 606)
  assert.equal(panelSize('git-panel', 1260, 1260, 800).width, 800)
})

test('minimums protect the controls and the overlay can grow across the chat', () => {
  assert.equal(panelSize('sidebar', 820, 820, 1).width, 200)
  assert.equal(panelSize('git-panel', 820, 620, 1).width, 260)
  assert.equal(panelSize('git-panel', 820, 620, 520).width, 520)
  assert.equal(panelSize('git-panel', 820, 620, 1000).width, 572)
})
