import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isLocalApp } from '../scripts/tauri.mjs'

test('development and local app-only builds show the build branch', () => {
  assert.ok(isLocalApp(['dev']))
  assert.ok(isLocalApp(['build']))
  assert.ok(isLocalApp(['build', '--target', 'aarch64-apple-darwin', '-b', 'app']))
})

test('installers and release builds keep the plain Pine name', () => {
  assert.equal(isLocalApp(['build'], 'true'), false)
  for (const flags of [
    ['--bundles', 'dmg'], ['-bdmg'], ['--bundles=app,dmg'], ['-b', 'app', 'dmg'],
    ['--config', 'release.json'], ['--ci'], ['--no-bundle'],
  ]) {
    assert.equal(isLocalApp(['build', ...flags]), false, flags.join(' '))
  }
})
