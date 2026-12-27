import assert from 'node:assert/strict'
import { test } from 'node:test'
import { defaultForDraft, readModelDefault, writeModelDefault } from '../src/modelDefault.ts'

const choice = { model: 'provider/model/v1', level: 'high' }
const catalog = { models: [{ key: choice.model, levels: ['off', 'high'] }] }

test('Pine saves and clears a model and effort together, ignoring corrupt storage', () => {
  const data = new Map()
  Object.defineProperty(globalThis, 'localStorage', { value: {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
  } })
  assert.equal(readModelDefault(), undefined)
  writeModelDefault(choice)
  assert.deepEqual(readModelDefault(), choice)
  data.set('pine.modelDefault', '{')
  assert.equal(readModelDefault(), undefined)
  writeModelDefault({ ...choice, level: 'off' })
  assert.equal(readModelDefault().level, 'off')
  writeModelDefault(undefined)
  assert.equal(readModelDefault(), undefined)
})

test('only unselected drafts get a default, and only once the model is available', () => {
  assert.equal(defaultForDraft(choice, undefined, {}), undefined)
  assert.equal(defaultForDraft(choice, { models: [] }, {}), undefined)
  assert.deepEqual(defaultForDraft(choice, catalog, {}), choice)
  assert.equal(defaultForDraft(choice, catalog, { model: 'other/model' }), undefined)
  assert.equal(defaultForDraft(choice, catalog, { level: 'off' }), undefined)
  assert.deepEqual(defaultForDraft({ ...choice, level: 'unavailable' }, catalog, {}), { model: choice.model })
})
