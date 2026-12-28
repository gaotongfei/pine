import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

// Each test file runs in its own process. Isolate both Pi's credentials and Pine's settings.
const home = mkdtempSync(join(tmpdir(), 'pine-accounts-'))
after(() => rmSync(home, { recursive: true, force: true }))
for (const key of Object.keys(process.env)) delete process.env[key]
process.env.HOME = home
process.env.PI_CODING_AGENT_DIR = join(home, 'pi')
const { Accounts } = await import('../bridge-dist/bridge/accounts.js')
const { catalog, getDeviceId } = await import('../bridge-dist/bridge/sessions.js')
const { pi } = await import('../bridge-dist/bridge/sdk.js')
const auth = join(home, 'pi/auth.json')
const credentials = () => existsSync(auth) ? JSON.parse(readFileSync(auth)) : {}
const provider = (result, id) => result.providers.find(p => p.id === id)

function fixture(onUpdate) {
  const events = [], opened = []
  const accounts = new Accounts(event => {
    events.push(event)
    onUpdate?.(event, accounts)
  }, getDeviceId, async url => opened.push(new URL(url)))
  return { accounts, events, opened }
}

test('Pi owns key storage and model availability; environment credentials cannot be disconnected', async () => {
  const before = await catalog()
  assert.equal(before.models.length, 0)
  assert.match(provider(before, 'openai').oauth, /ChatGPT/)
  assert.ok(provider(before, 'openai').apiKey)
  assert.equal(provider(before, 'openai-codex').apiKey, undefined)
  const { accounts, events } = fixture(({ id, prompt }, flow) => {
    if (!prompt) return
    assert.equal(prompt.type, 'secret')
    const answer = value => flow.answer({ id, step: prompt.step, value })
    assert.throws(() => answer('  '), /Enter a value/)
    assert.throws(() => answer(' !command'), /key itself/)
    assert.throws(() => answer('$ENV_VAR'), /key itself/)
    answer('  test-secret-key  ')
  })
  const input = { id: 'key', provider: 'openai', method: 'api_key' }
  assert.equal(await accounts.change(input), true)
  assert.deepEqual(credentials().openai, { type: 'api_key', key: 'test-secret-key' })
  const connected = await catalog()
  assert.ok(connected.models.some(m => m.provider === 'openai'))
  assert.equal(provider(connected, 'openai').stored, true)
  assert.doesNotMatch(JSON.stringify({ events, connected }), /test-secret-key/)
  await assert.rejects(accounts.change(input), /Refresh models/)
  const remove = { ...input, method: 'disconnect' }
  await accounts.change(remove)
  assert.equal(credentials().openai, undefined)
  assert.equal((await catalog()).models.length, 0)
  process.env.OPENAI_API_KEY = 'only-in-environment'
  try {
    const ambient = await catalog()
    assert.equal(provider(ambient, 'openai').status, 'Environment')
    assert.doesNotMatch(JSON.stringify(ambient), /only-in-environment/)
    await assert.rejects(accounts.change(remove), /Refresh models/)
  } finally { delete process.env.OPENAI_API_KEY }
})

test('multi-step prompts reject stale answers; cancelling leaves no partial credential', async () => {
  const { accounts, events } = fixture(({ id, prompt }, flow) => {
    if (!prompt) return
    if (prompt.type === 'secret') flow.answer({ id, step: prompt.step, value: 'partial-key' })
    else {
      assert.equal(prompt.type, 'text')
      assert.throws(() => flow.answer({ id, step: prompt.step - 1, value: 'late' }), /expired/)
      flow.cancel(id)
    }
  })
  assert.equal(await accounts.change({ id: 'multi', provider: 'cloudflare-ai-gateway', method: 'api_key' }), false)
  assert.equal(events.filter(e => e.prompt).length, 2)
  assert.equal(credentials()['cloudflare-ai-gateway'], undefined)
  assert.doesNotMatch(JSON.stringify(events), /partial-key/)
})

test('ChatGPT browser callback completes the real Pi login and retires the manual prompt', async t => {
  // Use a private ephemeral callback port instead of competing with a real login on port 1455.
  let server
  const listen = Server.prototype.listen
  t.mock.method(Server.prototype, 'listen', function (port, host, ready) {
    server = this
    return listen.call(this, 0, '127.0.0.1', ready)
  })
  const localFetch = globalThis.fetch
  const token = t.mock.method(globalThis, 'fetch', async () => Response.json({
    access_token: 'fake-access', refresh_token: 'fake-refresh', id_token: 'fake-id',
    expires_in: 3600, scope: 'chatgpt.tokens.use.direct',
  }))
  const waiting = Promise.withResolvers()
  const { accounts, opened, events } = fixture(event => {
    if (event.prompt?.type === 'manual_code') waiting.resolve(event)
  })
  const input = { id: 'oauth', provider: 'openai', method: 'oauth' }
  const done = accounts.change(input)
  t.after(() => accounts.cancel())
  const event = await Promise.race([waiting.promise, done])
  assert.equal(event.browser.label, 'auth.openai.com')
  assert.equal(opened[0].searchParams.get('agent_name_hint'), 'Pine')
  assert.match(opened[0].searchParams.get('ext_agent_host_id'), /^urn:uuid:/)
  await assert.rejects(accounts.change(input), /Finish/)
  const callback = new URL(`http://127.0.0.1:${server.address().port}/auth/callback`)
  callback.search = new URLSearchParams({ state: opened[0].searchParams.get('state'), client_id: 'test', code: 'private-code' })
  assert.equal((await localFetch(callback)).status, 200)
  assert.equal(await done, true)
  assert.equal(token.mock.callCount(), 1)
  assert.equal(credentials().openai.type, 'oauth')
  const result = await catalog()
  assert.equal(provider(result, 'openai').status, 'Signed in')
  assert.doesNotMatch(JSON.stringify({ result, events }), /fake-access|fake-refresh|private-code|code_challenge|"signal"/)
  await assert.rejects(accounts.open({ id: input.id, index: event.browser.index }), /expired/)
  await accounts.change({ ...input, method: 'disconnect' })

  // The fallback accepts a pasted redirect with the fresh state, not the old browser session.
  const manual = fixture(({ id, prompt }, flow) => {
    if (prompt?.type !== 'manual_code') return
    const url = manual.opened[0].searchParams
    const redirect = new URL(url.get('redirect_uri'))
    redirect.search = new URLSearchParams({ state: url.get('state'), client_id: 'test', code: 'pasted-code' })
    flow.answer({ id, step: prompt.step, value: redirect.href })
  })
  assert.equal(await manual.accounts.change({ ...input, id: 'manual' }), true)
  assert.equal(manual.opened[0].searchParams.get('ext_agent_host_id'), opened[0].searchParams.get('ext_agent_host_id'))
  assert.equal(token.mock.callCount(), 2)
  assert.doesNotMatch(JSON.stringify(manual.events), /pasted-code/)
  await manual.accounts.change({ ...input, method: 'disconnect' })
})

test('device login exposes the user code only and cancellation stops polling', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    device_auth_id: 'private-id', user_code: 'ABCD-1234', interval: 60,
  }))
  const waiting = Promise.withResolvers()
  const { accounts, events, opened } = fixture(({ id, prompt, browser }, flow) => {
    if (prompt) {
      assert.equal(prompt.type, 'select')
      const option = prompt.options.find(o => /device/i.test(o.label))
      flow.answer({ id, step: prompt.step, value: option.id })
    }
    if (browser) waiting.resolve(browser)
  })
  const id = 'device'
  const done = accounts.change({ id, provider: 'openai-codex', method: 'oauth' })
  t.after(() => accounts.cancel())
  const browser = await Promise.race([waiting.promise, done])
  assert.equal(browser.code, 'ABCD-1234')
  assert.equal(opened.length, 0)
  await accounts.open({ id, index: browser.index })
  assert.equal(opened[0].protocol, 'https:')
  accounts.cancel(id)
  assert.equal(await done, false)
  assert.doesNotMatch(JSON.stringify(events), /private-id/)
  assert.equal(credentials()['openai-codex'], undefined)
})

test('unsafe login links and sensitive provider errors never reach the browser', async t => {
  const { accounts, opened } = fixture()
  const input = { id: 'denied', provider: 'anthropic', method: 'oauth' }
  t.mock.method(pi.ModelRuntime.prototype, 'login', async (_, __, interaction) => {
    interaction.notify({ type: 'auth_url', url: 'file:///example' })
  })
  await assert.rejects(accounts.change(input), /Could not connect/)
  assert.deepEqual(opened, [])
  pi.ModelRuntime.prototype.login.mock.mockImplementation(async () => { throw new Error('sensitive-response') })
  await assert.rejects(accounts.change(input), e => !e.message.includes('sensitive-response'))
})
