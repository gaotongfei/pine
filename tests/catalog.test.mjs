import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'

test('Pi refresh discovers compatible chat models, bypasses freshness on demand and survives offline', async t => {
  const home = mkdtempSync(join(tmpdir(), 'pine-models-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  // node --test runs each file in its own process. Never consult real credentials.
  for (const key of Object.keys(process.env)) delete process.env[key]
  Object.assign(process.env, { HOME: home, PI_CODING_AGENT_DIR: join(home, 'agent'), OPENAI_API_KEY: 'fake' })
  const { pi } = await import('../bridge-dist/bridge/sdk.js')
  const { catalog } = await import('../bridge-dist/bridge/sessions.js')
  const runtime = await pi.ModelRuntime.create()
  const template = runtime.getModels('openai')[0]
  await runtime.dispose()
  const calls = []
  let offline = false
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    calls.push({ url: new URL(input), headers: new Headers(init.headers) })
    if (offline) throw new Error('Offline')
    return Response.json({ models: [
      { ...template, id: 'new-chat', name: `New chat ${calls.length}` },
      { ...template, id: 'future-type', type: 'not-supported' },
    ] }, { headers: { 'last-modified': 'Sun, 01 Jan 2090 00:00:00 GMT', etag: 'rev1' } })
  })
  const model = c => c.models.find(m => m.key === 'openai/new-chat')
  assert.equal(model(await catalog()), undefined)
  assert.equal(calls.length, 0)
  const fresh = await catalog('background')
  assert.equal(model(fresh).name, 'New chat 1')
  assert.equal(fresh.models.some(m => m.key.endsWith('/future-type')), false)
  assert.equal(calls[0].url.origin + calls[0].url.pathname, 'https://pi.dev/api/models/providers/openai')
  assert.ok(calls[0].headers.get('user-agent').includes(pi.VERSION))
  assert.equal(calls[0].headers.has('authorization'), false)
  await catalog('background')
  assert.equal(calls.length, 1)
  assert.equal(model(await catalog('refresh')).name, 'New chat 2')
  assert.equal(calls[1].headers.get('if-none-match'), 'rev1')
  // A new prompt creates a different ModelRuntime. It must see the update now.
  const next = await pi.ModelRuntime.create()
  assert.equal(next.getModel('openai', 'new-chat').name, 'New chat 2')
  await next.dispose()
  offline = true
  const fallback = await catalog('refresh')
  assert.match(fallback.warning, /cached/)
  assert.equal(model(fallback).name, 'New chat 2')
  const count = calls.length
  process.env.PI_OFFLINE = '1'
  assert.equal(model(await catalog('refresh')).name, 'New chat 2')
  assert.equal(calls.length, count)
})
