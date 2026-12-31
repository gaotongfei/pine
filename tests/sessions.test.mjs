import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { after, test } from 'node:test'

// Real Pi SDK against a local streaming endpoint. Never load the user's
// extensions, credentials, projects or history in this suite.
const previous = process.cwd()
const root = mkdtempSync(join(tmpdir(), 'pine-sdk-'))
process.chdir(root)
const home = join(process.cwd(), 'home')
mkdirSync(home)
process.env.HOME = home
process.env.PI_CODING_AGENT_DIR = join(root, 'agent')
delete process.env.PI_CODING_AGENT_SESSION_DIR
const dir = process.env.PI_CODING_AGENT_DIR
const pine = join(home, '.pine')
const agent = join(pine, 'agent')
const sessions = join(pine, 'sessions')
const chats = join(pine, 'chats')
const project = join(root, 'project')
mkdirSync(project)
mkdirSync(dir)
mkdirSync(agent, { recursive: true })
writeFileSync(join(agent, 'AGENTS.md'), 'pine-context-marker')
writeFileSync(join(project, 'AGENTS.md'), 'project-context-marker')
writeFileSync(join(project, 'answer.txt'), 'project-file-marker')

const requests = []
const resumeRead = Promise.withResolvers()
const titleRequests = []
const nextStepRequests = []
const stepPending = Promise.withResolvers()
const stepCancelled = Promise.withResolvers()
const releaseTitle = Promise.withResolvers()
const releaseWorktreeTitle = Promise.withResolvers()
const beforeCheckout = Promise.withResolvers()
const namingWorktree = Promise.withResolvers()
const worktreeTitleCancelled = Promise.withResolvers()
const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  const body = JSON.parse(raw)
  const last = body.messages.at(-1)
  const text = typeof last.content === 'string' ? last.content : last.content[0]?.text
  const naming = /session title/i.test(body.messages[0].content)
  const suggesting = /most likely next message/i.test(body.messages[0].content)
  if (naming) titleRequests.push(body)
  else if (suggesting) nextStepRequests.push(body)
  else requests.push(body)
  if (naming && text === 'title unavailable') {
    res.writeHead(400)
    res.end('Title request failed')
    return
  }
  res.writeHead(200, { 'Content-Type': 'text/event-stream' })
  function send(delta, finish_reason = null) {
    const choices = [{ index: 0, delta, finish_reason }]
    res.write('data: ' + JSON.stringify({ id: 'test', model: 'tiny', choices }) + '\n\n')
  }
  function call(name, ...inputs) {
    send({ role: 'assistant', tool_calls: inputs.map((args, index) => ({
      index, id: 'call_' + name + (index ? '_' + index : ''), type: 'function', function: { name, arguments: JSON.stringify(args) },
    })) })
    send({}, 'tool_calls')
  }
  if (naming) {
    if (text === 'slow title') await releaseTitle.promise
    if (text === 'slow worktree title') await releaseWorktreeTitle.promise
    if (text === 'stop before checkout') {
      beforeCheckout.resolve()
      return
    }
    const worktree = /Git branch/.test(body.messages[0].content)
    if (text === 'wait for stop' && worktree) {
      namingWorktree.resolve()
      res.once('close', () => worktreeTitleCancelled.resolve())
      return
    }
    send({ role: 'assistant', content: '  “' })
    if (worktree) send({ content: text.startsWith('write: ') ? 'fix: ' : 'feat: ' })
    send({ content: text.startsWith('write: ') ? 'Update   answer.txt / output!”  ' : 'First   request summary”  ' })
    send({}, 'stop')
  } else if (suggesting) {
    if (text.includes('slow next step')) {
      stepPending.resolve()
      res.once('close', () => stepCancelled.resolve())
      return
    }
    send({ role: 'assistant', content: '  “Show   me an example”\nAnother idea' })
    send({}, 'stop')
  } else if (/Conventional Commits subject/.test(body.messages[0].content)) {
    send({ role: 'assistant', content: 'fix: correct saved answer\nExtra explanation' })
    send({}, 'stop')
  } else if (/Draft a GitHub pull request/.test(body.messages[0].content)) {
    const draft = { title: 'Improve formatting', description: '## Summary\n\nUse the new format.' }
    send({ role: 'assistant', content: JSON.stringify(draft) })
    send({}, 'stop')
  } else if (last.role === 'user' && text?.startsWith('clarify')) {
    const questions = [{ question: 'Which format?', options: ['CSV', 'JSON'] }]
    if (text === 'clarify twice') questions.push({ question: 'Which fields?' })
    call('ask_user', ...questions)
  } else if (last.role === 'user' && text === 'look up docs') {
    call('web_search', { query: 'public docs' })
  } else if (last.role === 'tool' && last.tool_call_id === 'call_web_search') {
    call('web_fetch', { url: 'https://docs.example.com/guide#section' })
  } else if (last.role === 'user' && text?.startsWith('write: ')) {
    call('write', { path: 'answer.txt', content: text.slice(7) })
  } else if (last.role === 'user' && text?.startsWith('file tool: ')) {
    const [name, ...inputs] = JSON.parse(text.slice('file tool: '.length))
    call(name, ...inputs)
  } else if (last.role === 'user' && (text === 'please read' || text === 'pause then read')) {
    if (text === 'pause then read') {
      send({ role: 'assistant', content: 'Reading…' })
      await resumeRead.promise
    }
    call('read', { path: 'answer.txt' })
  } else {
    send({ role: 'assistant', content: 'Hello ' })
    if (text === 'wait for stop') return
    send({ content: 'there!' })
    send({}, 'stop')
  }
  res.end('data: [DONE]\n\n')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
after(async () => {
  await shutdown()
  server.closeAllConnections()
  server.close()
  process.chdir(previous)
  rmSync(root, { recursive: true, force: true })
})
writeFileSync(join(dir, 'models.json'), JSON.stringify({
  providers: { 'pine-test': {
    api: 'openai-completions', apiKey: 'local', baseUrl: 'http://127.0.0.1:' + server.address().port + '/v1',
    models: [{ id: 'tiny', name: 'Local test', input: ['text', 'image'] }],
  } },
}))
writeFileSync(join(agent, 'settings.json'), JSON.stringify({
  defaultProvider: 'pine-test', defaultModel: 'tiny', defaultThinkingLevel: 'low', retry: { enabled: false },
}))

const { pi } = await import('../bridge-dist/bridge/sdk.js')
const {
  prompt, answer, history, list, stop, catalog, runningFolders, previewFile, openHtmlFile, revealFile, shutdown,
  lookupPullRequest, generatePullRequest, createPullRequest, previewCommit, generateCommitMessage, quickCommit, pushStatus, pushBranch,
} = await import('../bridge-dist/bridge/sessions.js')
const { prepareTaskWorktree, projects, repository } = await import('../bridge-dist/bridge/git.js')
function input(cwd, text) {
  const id = (cwd ? 'pine-task-' : 'pine-chat-') + randomUUID()
  return { id, cwd, model: 'pine-test/tiny', level: 'off', text, attachments: [] }
}

const activeTools = () => requests.at(-1).tools.map(t => t.function.name).sort()
const web = ['web_fetch', 'web_search']
const coding = ['ask_user', 'bash', 'edit', 'read', 'write']

test('standalone chats stream, accept attachments, and never receive local tools or context files', { timeout: 12000 }, async () => {
  const models = await catalog()
  assert.equal(models.defaultModel, 'pine-test/tiny')
  assert.equal(models.defaultLevel, 'low')
  const message = input(null, 'summarize')
  message.attachments.push({ name: 'note.txt', mime: 'text/plain', content: 'user-provided-note' })
  const events = []
  const named = Promise.withResolvers()
  const suggested = Promise.withResolvers()
  await prompt(message, e => {
    events.push(e)
    if (e.type === 'title') named.resolve(e)
    if (e.type === 'nextStep') suggested.resolve(e)
  })
  assert.deepEqual(await named.promise, { id: message.id, type: 'title', text: 'First request summary' })
  await assert.rejects(previewFile({ id: message.id, href: 'answer.txt', cwd: project }), /project session/)
  await assert.rejects(openHtmlFile({ id: message.id, href: 'index.html', cwd: project }), /project session/)
  await assert.rejects(revealFile({ id: message.id, href: 'answer.txt', cwd: project }), /project session/)
  assert.equal(titleRequests.length, 1)
  const naming = titleRequests[0]
  assert.equal(naming.model, 'tiny')
  assert.doesNotMatch(naming.messages[0].content, /Git branch|hotfix/)
  assert.equal(naming.tools?.length ?? 0, 0)
  assert.match(JSON.stringify(naming.messages.at(-1)), /summarize.*note\.txt/)
  assert.doesNotMatch(JSON.stringify(naming.messages), /context-marker|user-provided-note/)
  const replyAt = history(message.id).lines.at(-1).timestamp
  assert.deepEqual(await suggested.promise, { id: message.id, type: 'nextStep', text: 'Show me an example', replyAt })
  const step = nextStepRequests[0]
  assert.equal(step.model, 'tiny')
  assert.equal(step.tools?.length ?? 0, 0)
  assert.match(JSON.stringify(step.messages.at(-1)), /summarize.*Hello there!/)
  assert.doesNotMatch(JSON.stringify(step.messages), /context-marker|user-provided-note/)
  assert.ok(events.some(e => e.type === 'delta' && e.text.includes('Hello')))
  assert.deepEqual(activeTools(), ['ask_user', ...web])
  const transcript = JSON.stringify(requests.at(-1).messages)
  assert.match(transcript, /user-provided-note/)
  assert.doesNotMatch(transcript, /context-marker/)
  assert.ok(pi.SessionManager.findById(chats, message.id, sessions))
  const threads = await list()
  const saved = threads.find(t => t.id === message.id)
  assert.ok(saved)
  assert.equal(saved.cwd, null)
  assert.equal(saved.title, 'First request summary')
  assert.deepEqual(history(saved.id).lines.map(line => line.role), ['user', 'assistant'])
  assert.equal(history(saved.id).lines.at(-1).text, 'Hello there!')
  const next = await prompt({ ...message, attachments: [], text: 'follow up' }, () => {})
  assert.equal(next.title, saved.title)
  assert.equal(titleRequests.length, 1)
  assert.equal(history(saved.id).lines.filter(l => l.role === 'user').length, 2)
  await assert.rejects(prompt({ ...message, cwd: project }, () => {}), /folder/)
})

function sideChat(parent, text, selection = {}) {
  const message = selection.message ?? 1
  const source = history(parent.id).lines.filter(l => l.role === 'user' || l.role === 'assistant')[message]
  return { ...input(parent.cwd, text), id: 'pine-side-' + randomUUID(), side: {
    parentId: parent.id, message, messageId: source?.messageId, role: 'assistant', start: 6, prefix: 'Hello ', text: 'there', ...selection,
  } }
}

test('side chats snapshot through the selection, keep their own history and reopen without later turns', async () => {
  const parent = input(null, 'earlier question')
  await prompt(parent, () => {})
  await prompt({ ...parent, text: 'later question' }, () => {})
  const original = history(parent.id)
  const child = sideChat(parent, 'explain that')
  await assert.rejects(prompt({ ...child, side: { ...child.side, message: 4 } }, () => {}), /conversation has changed/)
  await assert.rejects(prompt({ ...child, side: { ...child.side, start: 0 } }, () => {}), /side chat selection/)
  const events = []
  await prompt(child, event => events.push(event))
  assert.deepEqual(activeTools(), ['ask_user', ...web])
  const messages = JSON.stringify(requests.at(-1).messages)
  assert.match(messages, /earlier question.*Hello there.*selectedText.*there.*explain that/)
  assert.doesNotMatch(messages, /later question|Hello there!|context-marker/)
  assert.ok(events.some(e => e.id === child.id && e.type === 'delta'))
  const { prefix, ...anchor } = child.side
  const saved = (await list()).find(t => t.id === child.id)
  assert.deepEqual(saved.side, anchor)
  assert.equal(saved.cwd, null)
  const savedChat = history(child.id)
  assert.deepEqual(savedChat.lines.map(l => l.text), ['explain that', 'Hello there!'])
  assert.equal(savedChat.model, child.model)
  assert.equal(savedChat.level, child.level)
  await prompt({ ...child, side: undefined, text: 'one more question' }, () => {})
  assert.deepEqual(activeTools(), ['ask_user', ...web])
  const followUp = JSON.stringify(requests.at(-1).messages)
  assert.match(followUp, /earlier question.*explain that.*one more question/)
  assert.equal(followUp.match(/selectedText/g).length, 1)
  assert.doesNotMatch(followUp, /later question/)
  assert.deepEqual(history(parent.id).lines, original.lines)
  await assert.rejects(prompt({ ...child, cwd: project }, () => {}), /folder/)
})

test('the selected Pi entry pins context even if another branch has the same text and ordinal', async () => {
  const parent = input(project, 'original topic')
  const cli = pi.SessionManager.create(project, sessions, { id: parent.id })
  const user = content => cli.appendMessage({ role: 'user', content, timestamp: Date.now() })
  const reply = () => cli.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Hello there!' }], stopReason: 'stop', timestamp: Date.now() })
  const common = user('common question')
  reply()
  user('original topic')
  const selected = reply()
  await list()
  const child = sideChat(parent, 'explain this', { message: 3 })
  assert.equal(child.side.messageId, selected)
  cli.branch(common)
  reply()
  user('unrelated later question')
  const replacement = reply()
  assert.equal(history(parent.id).lines.at(-1).messageId, replacement)
  for (const messageId of [undefined, 'missing', common]) {
    await assert.rejects(prompt({ ...child, side: { ...child.side, messageId } }, () => {}), /selection|conversation has changed/)
  }
  await prompt(child, () => {})
  const messages = JSON.stringify(requests.at(-1).messages)
  assert.match(messages, /original topic.*Hello there.*explain this/)
  assert.doesNotMatch(messages, /unrelated later question/)
  assert.equal((await list()).find(t => t.id === child.id).side.messageId, selected)
  assert.equal(history(parent.id).lines.at(-1).messageId, replacement)
})

test('messages delivered live carry the same Pi IDs as history, including a completed stream', async () => {
  const parent = input(null, 'first turn')
  const events = []
  await prompt(parent, e => events.push(e))
  const saved = history(parent.id).lines
  assert.ok(saved.every(l => l.messageId))
  assert.deepEqual(events.filter(e => e.type === 'line').map(e => e.line.messageId), saved.map(l => l.messageId))
  const { streamId } = events.find(e => e.type === 'delta')
  assert.ok(streamId)
  assert.equal(saved.at(-1).streamId, streamId)
  const child = sideChat(parent, 'ask later', { messageId: undefined, streamId })
  await prompt({ ...parent, text: 'newer turn' }, () => {})
  await assert.rejects(prompt({ ...child, side: { ...child.side, streamId: 'missing' } }, () => {}), /conversation has changed/)
  await prompt(child, () => {})
  const messages = JSON.stringify(requests.at(-1).messages)
  assert.match(messages, /first turn.*Hello there.*ask later/)
  assert.doesNotMatch(messages, /newer turn/)
  assert.equal((await list()).find(t => t.id === child.id).side.messageId, saved.at(-1).messageId)
})

test('older saved side chats without message IDs reopen with their original snapshot', async () => {
  const parent = input(null, 'original conversation')
  await prompt(parent, () => {})
  const child = sideChat(parent, 'follow up')
  const anchor = { parentId: parent.id, role: 'assistant', message: 1, start: 6, text: 'there' }
  const legacy = pi.SessionManager.create(chats, sessions, { id: child.id })
  legacy.appendCustomMessageEntry('pine-side-chat', 'legacy snapshot', false, anchor)
  legacy.appendMessage({ role: 'user', content: 'earlier side question', timestamp: Date.now() })
  assert.deepEqual((await list()).find(t => t.id === child.id).side, anchor)
  await prompt({ ...child, side: undefined }, () => {})
  assert.match(JSON.stringify(requests.at(-1).messages), /legacy snapshot.*earlier side question.*follow up/)
})

test('a side question can run during a stream without stopping or waiting for its parent', { timeout: 12000 }, async t => {
  const parent = input(null, 'wait for stop')
  const ready = Promise.withResolvers()
  const waiting = prompt(parent, e => { if (e.type === 'delta') ready.resolve(e) })
  t.after(() => stop(parent.id))
  const { streamId } = await ready.promise
  assert.ok(streamId)
  const child = sideChat(parent, 'what does that mean?', { text: 'Hello', prefix: '', start: 0, streamId })
  await prompt(child, () => {})
  assert.match(JSON.stringify(requests.at(-1).messages), /wait for stop.*Hello.*what does that mean/)
  await stop(parent.id)
  assert.equal((await waiting).stopped, true)
  assert.equal(history(child.id).lines.at(-1).text, 'Hello there!')
})

test('side chats from coding tasks and project chats stay read-only, including on resume', async () => {
  for (const kind of ['task', 'ask']) {
    const parent = { ...input(project, 'project question'), id: `pine-${kind}-${randomUUID()}` }
    await prompt(parent, () => {})
    const child = sideChat(parent, 'please read', { message: 0, role: 'user', start: 0, prefix: '', text: 'project' })
    await assert.rejects(prompt({ ...child, newWorktree: true }, () => {}), /new project task/)
    await assert.rejects(prompt({ ...child, cwd: null }, () => {}), /folder/)
    await assert.rejects(prompt({ ...child, id: input(project, '').id }, () => {}), /side chat ID/)
    await assert.rejects(prompt({ ...child, side: undefined }, () => {}), /side chat selection/)
    await prompt(child, () => {})
    assert.deepEqual(activeTools(), ['ask_user', 'find', 'grep', 'ls', 'read', ...web])
    const transcript = JSON.stringify(requests.at(-1).messages)
    assert.match(transcript, /project-file-marker/)
    assert.doesNotMatch(transcript, /context-marker|project question|Hello there!/)
    assert.equal((await list()).find(t => t.id === child.id).cwd, project)
    await prompt({ ...child, side: undefined, text: 'write: forbidden' }, () => {})
    assert.deepEqual(activeTools(), ['ask_user', 'find', 'grep', 'ls', 'read', ...web])
    assert.equal(readFileSync(join(project, 'answer.txt'), 'utf8'), 'project-file-marker')
  }
})

test('project file tools stay inside the selected folder in new and resumed side chats and project chats', async () => {
  const cwd = join(root, 'scoped')
  const sibling = cwd + '-other'
  mkdirSync(cwd)
  mkdirSync(sibling)
  writeFileSync(join(cwd, 'inside.txt'), 'allowed-marker')
  writeFileSync(join(sibling, 'outside.txt'), 'outside-marker')
  symlinkSync(sibling, join(cwd, 'outside-dir'))
  symlinkSync(join(sibling, 'outside.txt'), join(cwd, 'outside-file'))
  symlinkSync(join(cwd, 'inside.txt'), join(cwd, 'inside-link'))
  const tool = (name, ...inputs) => 'file tool: ' + JSON.stringify([name, ...inputs])
  const read = tool('read', { path: '../scoped-other/outside.txt' }, { path: join(sibling, 'outside.txt') },
    { path: 'outside-file' }, { path: 'outside-dir/outside.txt' })
  const parent = input(cwd, 'original question')
  await prompt(parent, () => {})
  const child = sideChat(parent, read)
  const ask = { ...input(cwd, read), id: 'pine-ask-' + randomUUID() }
  for (const chat of [child, ask]) {
    await prompt(chat, () => {})
    const results = history(chat.id).lines.filter(l => l.role === 'tool')
    assert.equal(results.length, 4)
    assert.ok(results.every(l => l.failed && /inside this project/.test(l.output)))
    await list()
    for (const name of ['ls', 'find', 'grep']) {
      const text = tool(name, ...[sibling, '..', 'outside-dir'].map(path => name === 'ls' ? { path } : { path, pattern: 'outside' }))
      await prompt({ ...chat, side: undefined, text }, () => {})
      const denied = history(chat.id).lines.filter(l => l.role === 'tool' && l.name === name)
      assert.equal(denied.length, 3)
      assert.ok(denied.every(l => l.failed && /inside this project/.test(l.output)))
    }
    const resumed = tool('read', { path: 'inside-link' }, { path: join(cwd, 'inside.txt') }, { path: 'outside-file' })
    await prompt({ ...chat, side: undefined, text: resumed }, () => {})
    const reads = history(chat.id).lines.filter(l => l.role === 'tool' && l.name === 'read').slice(-3)
    assert.deepEqual(reads.map(l => l.failed), [false, false, true])
    assert.deepEqual(reads.slice(0, 2).map(l => l.output), ['allowed-marker', 'allowed-marker'])
    assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /outside-marker/)
    await prompt({ ...chat, side: undefined, text: tool('ls', {}) }, () => {})
    assert.match(requests.at(-1).messages.at(-1).content, /inside\.txt/)
  }
})

test('standalone and project chats search and read public pages without sending the session to Exa', async t => {
  const original = globalThis.fetch
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return original(url, init)
    assert.equal(String(url), 'https://mcp.exa.ai/mcp')
    assert.equal(init.redirect, 'error')
    assert.equal(new Headers(init.headers).has('authorization'), false)
    assert.doesNotMatch(init.body, /context-marker|project-file-marker|look up docs|pine-sdk-/)
    const { id, method, params } = JSON.parse(init.body)
    if (method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (method === 'initialize') return Response.json({ jsonrpc: '2.0', id, result: {
      protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'test', version: '1' },
    } })
    assert.equal(method, 'tools/call')
    calls.push(params)
    const text = params.name === 'web_search_exa' ? 'URL: https://docs.example.com/guide' : 'Fetched page text'
    return Response.json({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }] } })
  })
  for (const message of [input(null, 'look up docs'), { ...input(project, 'look up docs'), id: 'pine-ask-' + randomUUID() }]) {
    calls.length = 0
    await prompt(message, () => {})
    assert.deepEqual(calls.map(c => c.name), ['web_search_exa', 'web_fetch_exa'])
    assert.equal(calls[0].arguments.query, 'public docs')
    assert.deepEqual(calls[1].arguments.urls, ['https://docs.example.com/guide'])
    const steps = history(message.id).lines.filter(l => l.role === 'tool')
    assert.deepEqual(steps.map(l => l.output), ['URL: https://docs.example.com/guide', 'Fetched page text'])
    assert.match(JSON.stringify(requests.at(-1).messages), /Fetched page text/)
  }
})

test('web_fetch rejects local and credentialed links before contacting Exa', async t => {
  const { webTools } = await import('../bridge-dist/bridge/web.js')
  const page = webTools.find(tool => tool.name === 'web_fetch')
  const send = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected network request') })
  for (const url of ['file:///etc/hosts', 'http://localhost', 'http://127.1', 'https://[::1]', 'https://test:secret@example.com']) {
    await assert.rejects(async () => page.execute('read', { url }), /public HTTP/)
  }
  assert.equal(send.mock.callCount(), 0)
})

test('stopping a chat cancels an in-flight web lookup', { timeout: 5000 }, async t => {
  const original = globalThis.fetch
  const started = Promise.withResolvers()
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url).startsWith('http://127.0.0.1:')) return original(url, init)
    started.resolve(init.signal)
    return new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(init.signal.reason)))
  })
  const message = input(null, 'look up docs')
  const running = prompt(message, () => {})
  const signal = await started.promise
  await stop(message.id)
  assert.equal(signal.aborted, true)
  assert.equal((await running).stopped, true)
})

test('a slow project title does not block replies or lose a follow-up', { timeout: 12000 }, async () => {
  const message = input(project, 'slow title')
  const named = Promise.withResolvers()
  await prompt(message, e => { if (e.type === 'title') named.resolve(e.text) })
  await prompt({ ...message, text: 'next question' }, () => {})
  releaseTitle.resolve()
  assert.equal(await named.promise, 'First request summary')
  assert.equal((await list()).find(t => t.id === message.id).title, 'First request summary')
  assert.deepEqual(history(message.id).lines.map(l => l.text), ['slow title', 'Hello there!', 'next question', 'Hello there!'])
})

test('a slow next step never blocks a new prompt or replaces its suggestion', { timeout: 12000 }, async () => {
  const message = input(project, 'slow next step')
  const stale = []
  await prompt(message, e => { if (e.type === 'nextStep') stale.push(e) })
  await stepPending.promise
  assert.deepEqual(runningFolders(), [])
  const suggested = Promise.withResolvers()
  await prompt({ ...message, text: 'please read' }, e => { if (e.type === 'nextStep') suggested.resolve(e) })
  await stepCancelled.promise
  const step = await suggested.promise
  assert.deepEqual(stale, [])
  assert.equal(step.replyAt, history(message.id).lines.at(-1).timestamp)
  const context = JSON.stringify(nextStepRequests.at(-1).messages)
  assert.match(context, /please read.*Hello there!/)
  assert.doesNotMatch(context, /slow next step|context-marker|project-file-marker/)
})

test('a failed title request leaves the reply and session usable', { timeout: 12000 }, async () => {
  const message = input(null, 'title unavailable')
  const named = Promise.withResolvers()
  await prompt(message, e => { if (e.type === 'title') named.resolve(e.text) })
  assert.equal(await named.promise, message.text)
  assert.equal(history(message.id).lines.at(-1).text, 'Hello there!')
  const count = titleRequests.length
  await prompt({ ...message, text: 'try again' }, () => {})
  assert.equal(titleRequests.length, count)
})

test('an image-only chat sends the image to the agent and just its name for the title', { timeout: 12000 }, async () => {
  const message = input(null, '')
  const content = 'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAIAAACQkWg2AAAAGElEQVQoz2NkaGAgCTCRpnxUw6iGoaQBALsfAKDLA616AAAAAElFTkSuQmCC'
  message.attachments.push({ name: 'dot.png', mime: 'image/png', content })
  const named = Promise.withResolvers()
  await prompt(message, e => { if (e.type === 'title') named.resolve(e.text) })
  assert.equal(await named.promise, 'First request summary')
  const naming = JSON.stringify(titleRequests.at(-1).messages)
  assert.match(naming, /dot\.png/)
  assert.doesNotMatch(naming, /image_url|base64/)
  const user = requests.at(-1).messages.at(-1)
  assert.ok(user.content.some(part => part.type === 'image_url' && part.image_url.url.startsWith('data:image/png;base64,')))
  assert.equal(history(message.id).lines[0].images.length, 1)
})

test('project sessions use their own working folder and record tool calls', async () => {
  const message = input(project, 'please read')
  const events = []
  await prompt(message, e => events.push(e))
  assert.deepEqual(activeTools(), coding)
  assert.ok(pi.SessionManager.findById(project, message.id, sessions))
  assert.match(JSON.stringify(requests.at(-1).messages), /pine-context-marker/)
  assert.match(JSON.stringify(requests.at(-1).messages), /project-context-marker/)
  assert.match(JSON.stringify(requests.at(-1).messages), /project-file-marker/)
  assert.ok(events.some(e => e.type === 'line' && e.line.role === 'tool' && e.line.output))
  const lines = history(message.id).lines
  assert.equal(lines.filter(line => line.role === 'tool').length, 1)
  assert.match(lines.find(line => line.role === 'tool').args, /answer.txt/)
})

function asking(t, message) {
  const questions = []
  let ready = Promise.withResolvers()
  const done = prompt(message, event => {
    if (event.type !== 'question') return
    questions.push(event.question)
    if (event.question) ready.resolve(event.question)
  })
  t.after(() => stop(message.id))
  return {
    done, questions,
    async next() {
      const question = await Promise.race([ready.promise, done.then(() => { throw new Error('No question received') })])
      ready = Promise.withResolvers()
      return { id: message.id, requestId: question.requestId }
    },
  }
}

test('questions pause in order, resume the same turn with choices or free text, and persist in history', { timeout: 12000 }, async t => {
  const message = input(project, 'clarify twice')
  const start = requests.length
  const run = asking(t, message)
  const first = await run.next()
  assert.equal(requests.length, start + 1)
  assert.deepEqual(activeTools(), coding)
  assert.match(JSON.stringify(requests.at(-1).messages), /Use ask_user to clarify/)
  assert.deepEqual(run.questions, [{ requestId: first.requestId, text: 'Which format?', options: ['CSV', 'JSON'] }])
  assert.throws(() => answer({ ...first, text: '  ' }), /answer or skip/)
  answer({ ...first, text: 'JSON' })
  const second = await run.next()
  assert.deepEqual(run.questions.slice(1), [null, { requestId: second.requestId, text: 'Which fields?', options: [] }])
  assert.throws(() => answer({ ...first, text: 'CSV' }), /no longer/)
  answer({ ...second, text: '  Name and\nemail  ' })
  assert.equal((await run.done).stopped, false)
  assert.equal(run.questions.at(-1), null)
  assert.equal(requests.length, start + 2)
  const results = requests.at(-1).messages.slice(-2)
  assert.deepEqual(results.map(m => m.role), ['tool', 'tool'])
  assert.deepEqual(results.map(m => m.content), ['User answered: JSON', 'User answered: Name and\nemail'])
  const lines = history(message.id).lines
  assert.deepEqual(lines.map(l => l.role), ['user', 'tool', 'tool', 'assistant'])
  assert.deepEqual(lines.slice(1, 3).map(l => l.clarification), [
    { question: 'Which format?', answer: 'JSON' }, { question: 'Which fields?', answer: 'Name and\nemail' },
  ])
})

test('chat and read-only questions are isolated; skipping does not imply consent', { timeout: 12000 }, async t => {
  const chat = asking(t, input(null, 'clarify'))
  const first = await chat.next()
  const ask = asking(t, { ...input(project, 'clarify'), id: 'pine-ask-' + randomUUID() })
  const second = await ask.next()
  assert.throws(() => answer({ ...first, id: second.id, text: 'JSON' }), /no longer/)
  answer({ ...second, text: null })
  await ask.done
  assert.match(requests.at(-1).messages.at(-1).content, /skipped.*consent/)
  assert.deepEqual(history(second.id).lines[1].clarification, { question: 'Which format?', answer: null })
  assert.equal(chat.questions.length, 1)
  answer({ ...first, text: 'TSV' })
  await chat.done
  assert.equal(requests.at(-1).messages.at(-1).content, 'User answered: TSV')
  assert.throws(() => answer({ ...first, text: 'late reply' }), /no longer/)
})

test('stop and interrupt dismiss pending questions even when a provider reuses a tool call ID', { timeout: 12000 }, async t => {
  const message = input(project, 'clarify')
  const run = asking(t, message)
  const first = await run.next()
  await prompt({ ...message, mode: 'interrupt' }, () => {})
  const second = await run.next()
  assert.equal(run.questions[1], null)
  assert.throws(() => answer({ ...first, text: 'late reply' }), /no longer/)
  await stop(message.id)
  assert.equal((await run.done).stopped, true)
  assert.equal(run.questions.at(-1), null)
  assert.throws(() => answer({ ...second, text: 'late reply' }), /no longer/)
  assert.deepEqual(runningFolders(), [])
  const lines = history(message.id).lines.filter(l => l.role === 'tool')
  assert.equal(lines.length, 2)
  assert.ok(lines.every(l => l.failed && !l.clarification))
})

function gitProject() {
  const cwd = mkdtempSync(join(process.cwd(), 'task repo '))
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd })
  git('init', '-q', '-b', 'main')
  const folder = join(cwd, 'app src')
  mkdirSync(folder)
  writeFileSync(join(folder, 'answer.txt'), 'committed')
  git('add', '.')
  git('-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'initial')
  writeFileSync(join(folder, 'answer.txt'), 'local changes')
  return { cwd, folder }
}

test('Commit drafts from staged content only and commits the edited subject without touching unstaged work', async () => {
  const { cwd, folder } = gitProject()
  const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  git('config', 'user.name', 'Pine')
  git('config', 'user.email', 'pine@example.invalid')
  git('config', 'commit.gpgSign', 'false')
  const file = join(folder, 'answer.txt')
  writeFileSync(file, 'staged answer')
  git('add', '.')
  writeFileSync(file, 'unstaged answer')
  writeFileSync(join(cwd, 'private.txt'), 'private content')
  const message = input(folder, 'conversation only')
  await prompt(message, () => {})
  const { id, model } = message
  const before = history(id)
  const { target, files } = await previewCommit({ id })
  assert.equal(target.staged, true)
  assert.deepEqual(files, [{ path: 'app src/answer.txt', status: 'M' }])
  const draft = await generateCommitMessage({ id, target, model })
  assert.equal(draft, 'fix: correct saved answer')
  const sent = requests.at(-1)
  assert.equal(sent.model, 'tiny')
  assert.equal(sent.tools?.length ?? 0, 0)
  assert.match(sent.messages.at(-1).content, /staged answer/)
  assert.doesNotMatch(JSON.stringify(sent.messages), /unstaged|private|conversation only|context-marker/)
  const chat = { ...input(folder, 'read only'), id: 'pine-ask-' + randomUUID() }
  await prompt(chat, () => {})
  for (const id of [chat.id, input(folder, 'unstarted').id]) {
    await assert.rejects(pushStatus({ id, branch: 'feature' }), /coding task/)
    await assert.rejects(pushBranch({ id, target: {} }), /coding task/)
    await assert.rejects(previewCommit({ id }), /coding task/)
    await assert.rejects(generateCommitMessage({ id, target, model }), /coding task/)
    await assert.rejects(quickCommit({ id, target, message: draft }), /coding task/)
  }
  await quickCommit({ id, target, message: 'fix: use the reviewed answer' })
  assert.equal(git('log', '-1', '--format=%s'), 'fix: use the reviewed answer')
  assert.equal(git('show', 'HEAD:app src/answer.txt'), 'staged answer')
  assert.equal(readFileSync(file, 'utf8'), 'unstaged answer')
  assert.match(git('status', '--porcelain'), /\?\? private.txt/)
  assert.equal(git('diff', '--cached'), '')
  assert.deepEqual(history(id), before)
})

test('a PR draft uses the coding task, its selected model and committed changes without running tools or appending history', async t => {
  const { cwd, folder } = gitProject()
  const git = (...args) => execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8' }).trim()
  const baseOid = git('rev-parse', 'HEAD')
  git('switch', '-qc', 'feature')
  writeFileSync(join(cwd, 'format.txt'), 'committed format')
  git('add', 'format.txt')
  git('-c', 'user.name=Pine', '-c', 'user.email=pine@example.invalid', 'commit', '--no-gpg-sign', '-qm', 'Change the output format')
  const head = git('rev-parse', 'HEAD')
  writeFileSync(join(cwd, 'format.txt'), 'not published')
  git('add', 'format.txt')
  const repository = {
    url: 'https://github.com/example/pine', defaultBranchRef: { name: 'main', target: { oid: baseOid } },
    ref: { target: { oid: head }, associatedPullRequests: { nodes: [] } },
  }
  writeFileSync(join(cwd, 'gh'), `#!/bin/sh
    [ "$1 $2" = 'api graphql' ] || exit 1
    printf '%s' '${JSON.stringify({ data: { repository } })}'
  `, { mode: 0o755 })
  const path = process.env.PATH
  process.env.PATH = cwd + ':' + path
  t.after(() => { process.env.PATH = path })
  const checkout = { root: cwd, branch: 'feature' }
  assert.equal(await lookupPullRequest(checkout), null)
  const message = input(folder, 'clarify format')
  const run = asking(t, message)
  answer({ ...await run.next(), text: 'JSON' })
  await run.done
  await prompt({ ...message, text: 'please read' }, () => {})
  const before = history(message.id)
  const target = await lookupPullRequest({ ...checkout, taskId: message.id })
  assert.equal(target.status, 'Create')
  const request = { id: message.id, model: message.model, target }
  const draft = await generatePullRequest(request)
  assert.deepEqual(draft, { title: 'Improve formatting', description: '## Summary\n\nUse the new format.' })
  const sent = requests.at(-1)
  assert.equal(sent.model, 'tiny')
  assert.equal(sent.tools?.length ?? 0, 0)
  const context = JSON.parse(sent.messages.at(-1).content)
  assert.match(context.conversation, /clarify format.*Which format\?.*JSON.*Hello there!.*please read/s)
  assert.match(context.diff, /\+committed format/)
  assert.equal(context.commits.trim(), 'Change the output format')
  assert.doesNotMatch(JSON.stringify(context), /not published|local changes|context-marker|toolResult/)
  assert.deepEqual(history(message.id), before)
  const chat = { ...input(folder, 'read only'), id: 'pine-ask-' + randomUUID() }
  await prompt(chat, () => {})
  for (const id of [chat.id, input(folder, 'unstarted').id]) {
    assert.equal(await lookupPullRequest({ ...checkout, taskId: id }), null)
    await assert.rejects(generatePullRequest({ ...request, id }), /coding task/)
    await assert.rejects(createPullRequest({ id, target, ...draft }), /coding task/)
  }
})

test('after five seconds a temporary branch lets replies and follow-ups finish before the same request renames it', { timeout: 12000 }, async t => {
  const { cwd } = gitProject()
  const message = { ...input(cwd, 'slow worktree title'), newWorktree: true }
  const events = []
  const renamed = Promise.withResolvers()
  t.after(() => releaseWorktreeTitle.resolve())
  const before = titleRequests.length
  const started = performance.now()
  let checkoutAt
  await prompt(message, e => {
    events.push(e)
    if (e.type === 'worktree') checkoutAt = performance.now()
    if (e.type === 'branch') renamed.resolve(e)
  })
  const tree = events[0]
  assert.equal(tree.type, 'worktree')
  assert.ok(checkoutAt - started >= 4900, 'checkout should wait for the five-second naming window')
  assert.equal(tree.project.branch, 'workspace-1')
  assert.equal(tree.cwd, join(pine, 'worktrees', basename(cwd), 'workspace-1'))
  assert.equal((await repository(tree.cwd)).branch, tree.project.branch)
  assert.equal(events.some(e => e.type === 'title' || e.type === 'branch'), false)
  assert.deepEqual(runningFolders(), [])
  await prompt({ ...input(tree.cwd, 'follow up'), id: message.id }, () => {})
  releaseWorktreeTitle.resolve()
  assert.deepEqual(await renamed.promise, {
    id: message.id, type: 'branch', worktree: tree.cwd, branch: 'feat/first-request-summary',
  })
  assert.equal((await repository(tree.cwd)).branch, 'feat/first-request-summary')
  assert.equal(events.find(e => e.type === 'title').text, 'First request summary')
  assert.equal(events.filter(e => e.type === 'worktree').length, 1)
  assert.equal(titleRequests.length, before + 1)
  assert.deepEqual(history(message.id).lines.map(l => l.text), ['slow worktree title', 'Hello there!', 'follow up', 'Hello there!'])
  const saved = (await list()).find(t => t.id === message.id)
  assert.equal(saved.cwd, tree.cwd)
  assert.equal(saved.title, 'First request summary')
})

test('parallel tasks start directly on unique branches for fast titles and resume in the same subfolder', { timeout: 12000 }, async () => {
  const { cwd, folder } = gitProject()
  const before = titleRequests.length
  async function edit(content) {
    const message = { ...input(folder, 'write: ' + content), newWorktree: true }
    const events = []
    await prompt(message, e => {
      events.push(e)
      if (e.type === 'worktree') {
        assert.ok(runningFolders().includes(e.cwd))
        assert.equal(readFileSync(join(e.cwd, 'answer.txt'), 'utf8'), 'committed')
      }
    })
    const tree = events[0]
    assert.equal(tree.type, 'worktree')
    assert.match(tree.project.branch, /^fix\/update-answer-txt-output(-2)?$/)
    assert.equal(events.some(e => e.type === 'branch'), false)
    assert.equal(tree.project.root, cwd)
    assert.equal(tree.cwd, join(tree.project.worktree, 'app src'))
    assert.equal(readFileSync(join(tree.cwd, 'answer.txt'), 'utf8'), content)
    return tree
  }
  const [a, b] = await Promise.all([edit('one'), edit('two')])
  assert.deepEqual(activeTools(), coding)
  const parent = join(pine, 'worktrees', basename(cwd))
  assert.deepEqual([a.project.worktree, b.project.worktree].sort(), [join(parent, 'workspace-1'), join(parent, 'workspace-2')])
  assert.deepEqual((await previewFile({ id: a.id, href: 'answer.txt#L1', cwd: folder })).lines, ['one'])
  await assert.rejects(previewFile({ id: a.id, href: join(b.cwd, 'answer.txt') }), /inside this project/)
  assert.equal(readFileSync(join(folder, 'answer.txt'), 'utf8'), 'local changes')
  const repo = await repository(cwd)
  assert.equal(repo.branch, 'main')
  assert.deepEqual(repo.branches.sort(), ['fix/update-answer-txt-output', 'fix/update-answer-txt-output-2', 'main'])
  assert.match(titleRequests[before].messages[0].content, /feat.*fix.*hotfix/)
  assert.deepEqual(repo.trees.map(t => t.branch).sort(), repo.branches)
  assert.deepEqual(await projects([a.cwd, b.cwd]), { [a.cwd]: a.project, [b.cwd]: b.project })
  const threads = await list()
  for (const tree of [a, b]) {
    assert.equal(repo.trees.find(t => t.path === tree.project.worktree).branch, tree.project.branch)
    const saved = threads.find(t => t.id === tree.id)
    assert.equal(saved.cwd, tree.cwd)
    assert.equal(saved.title, 'Update answer.txt / output!')
  }
  const next = { ...input(a.cwd, 'please read'), id: a.id }
  await prompt(next, () => {})
  assert.match(history(a.id).lines.filter(l => l.role === 'tool').at(-1).output, /one/)
  await assert.rejects(prompt({ ...next, cwd: folder }, () => {}), /folder/)
  await assert.rejects(prompt({ ...next, newWorktree: true }, () => {}), /new project task/)
  assert.equal((await repository(cwd)).trees.length, 3)
  assert.equal(titleRequests.length, before + 2)
})

test('history recovers old Pine worktrees even if a tool recreated the folder', async () => {
  const { cwd: root } = gitProject()
  const container = join(pine, 'worktrees', basename(root))
  const sibling = join(container, 'active')
  execFileSync('git', ['worktree', 'add', '-q', '--detach', sibling], { cwd: root })
  const worktree = join(container, 'make-links-clickable')
  mkdirSync(join(worktree, '.vite', 'deps'), { recursive: true })
  const missing = join(container, 'removed')
  const groups = await projects([worktree, missing, sibling])
  assert.deepEqual(groups[worktree], { root, worktree })
  assert.deepEqual(groups[missing], { root, worktree: missing })
  assert.equal(groups[sibling].branch, 'Detached HEAD')

  // A known project can still identify an old task after the last worktree is gone.
  execFileSync('git', ['worktree', 'remove', sibling], { cwd: root })
  const recovered = await projects([worktree, sibling])
  assert.deepEqual(recovered[worktree], { root, worktree })
  assert.deepEqual(recovered[sibling], { root, worktree: sibling })
  const last = join(container, 'last')
  mkdirSync(join(last, '.vite'), { recursive: true })
  assert.deepEqual((await projects([root, last]))[last], { root, worktree: last })
  const other = join(home, 'another', basename(root))
  execFileSync('git', ['init', '-q', '-b', 'main', other])
  const ambiguous = join(container, 'unknown')
  assert.deepEqual((await projects([root, other, ambiguous]))[ambiguous], { root: ambiguous })
})

test('new tasks remember their project after Git removes the only checkout and branch', async () => {
  const { cwd: root, folder } = gitProject()
  const message = { ...input(folder, 'new task'), newWorktree: true }
  const events = []
  await prompt(message, e => events.push(e))
  const { cwd, project: { worktree, branch } } = events.find(e => e.type === 'worktree')
  execFileSync('git', ['worktree', 'remove', worktree], { cwd: root })
  execFileSync('git', ['branch', '-d', branch], { cwd: root })
  const saved = (await list()).find(t => t.id === message.id)
  assert.equal(saved.cwd, cwd)
  assert.deepEqual((await projects([saved.cwd]))[cwd], { root, worktree })
  const add = await prepareTaskWorktree(folder)
  assert.notEqual((await add(branch)).project.worktree, worktree)
  mkdirSync(join(cwd, '.vite'), { recursive: true })
  assert.deepEqual((await projects([cwd]))[cwd], { root, worktree })

  // The display fallback must never override a real repository at the same path.
  execFileSync('git', ['init', '-q', '-b', 'main', worktree])
  assert.deepEqual((await projects([cwd]))[cwd], { root: worktree })
})

test('a failed summary keeps the temporary branch without putting the prompt in Git', { timeout: 12000 }, async () => {
  const { cwd } = gitProject()
  execFileSync('git', ['branch', 'workspace-1/existing'], { cwd })
  const before = titleRequests.length
  const named = Promise.withResolvers()
  const events = []
  await prompt({ ...input(cwd, 'title unavailable'), newWorktree: true }, e => {
    events.push(e)
    if (e.type === 'title') named.resolve(e.text)
  })
  assert.equal(await named.promise, 'title unavailable')
  const tree = events.find(e => e.type === 'worktree')
  assert.equal(basename(tree.cwd), 'workspace-1')
  assert.equal((await repository(tree.cwd)).branch, 'workspace-1-2')
  assert.equal(events.some(e => e.type === 'branch'), false)
  assert.equal(history(tree.id).lines.at(-1).text, 'Hello there!')
  assert.equal(titleRequests.length, before + 1)
})

test('stopping during the naming window leaves the worktree draft retryable', { timeout: 12000 }, async () => {
  const { cwd } = gitProject()
  const message = { ...input(cwd, 'stop before checkout'), newWorktree: true }
  const before = requests.length
  const waiting = prompt(message, () => {})
  await beforeCheckout.promise
  await stop(message.id)
  assert.equal((await waiting).stopped, true)
  assert.equal(requests.length, before)
  assert.equal((await repository(cwd)).trees.length, 1)
  assert.throws(() => history(message.id), /Session not found/)
  await prompt({ ...message, text: 'retry' }, () => {})
  assert.equal((await repository(cwd)).trees.length, 2)
})

test('stopping a running worktree task cancels pending naming and preserves its checkout', { timeout: 12000 }, async () => {
  const { cwd } = gitProject()
  const message = { ...input(cwd, 'wait for stop'), newWorktree: true }
  const ready = Promise.withResolvers()
  const events = []
  const waiting = prompt(message, e => {
    events.push(e)
    if (e.type === 'delta') ready.resolve()
  })
  await Promise.all([namingWorktree.promise, ready.promise])
  await stop(message.id)
  assert.equal((await waiting).stopped, true)
  await worktreeTitleCancelled.promise
  const tree = events[0]
  assert.equal((await repository(tree.cwd)).branch, tree.project.branch)
  assert.equal(events.some(e => e.type === 'branch'), false)
  await prompt({ ...input(tree.cwd, 'retry'), id: message.id }, () => {})
  assert.equal((await repository(cwd)).trees.length, 2)
})

test('project Chat keeps web and read-only file tools on existing Ask IDs, including after reload', async () => {
  const { cwd, folder } = gitProject()
  const message = { ...input(folder, 'please read'), id: 'pine-ask-' + randomUUID() }
  await prompt(message, () => {})
  assert.match(JSON.stringify(requests.at(-1).messages), /local changes/)
  assert.deepEqual(activeTools(), ['ask_user', 'find', 'grep', 'ls', 'read', ...web])
  assert.doesNotMatch(JSON.stringify(requests.at(-1).messages), /context-marker/)
  assert.equal((await list()).find(t => t.id === message.id).cwd, folder)
  await prompt({ ...message, text: 'write: forbidden' }, () => {})
  assert.deepEqual(activeTools(), ['ask_user', 'find', 'grep', 'ls', 'read', ...web])
  assert.equal(readFileSync(join(folder, 'answer.txt'), 'utf8'), 'local changes')
  await assert.rejects(prompt({ ...message, newWorktree: true }, () => {}), /new project task/)
  assert.equal((await repository(cwd)).trees.length, 1)
})

test('failed worktree setup never runs the agent in the source checkout', async () => {
  const { cwd } = gitProject()
  const folder = join(cwd, 'untracked')
  mkdirSync(folder)
  const message = input(folder, 'write: in place')
  const count = requests.length
  const titles = titleRequests.length
  await assert.rejects(prompt({ ...message, newWorktree: true }, () => {}), /not in HEAD/)
  assert.equal(requests.length, count)
  assert.equal(titleRequests.length, titles)
  assert.deepEqual(runningFolders(), [])
  assert.throws(() => history(message.id), /Session not found/)
  // The user can explicitly retry in the current folder without creating a worktree.
  await prompt(message, () => {})
  assert.equal(readFileSync(join(folder, 'answer.txt'), 'utf8'), 'in place')
  assert.equal((await repository(cwd)).trees.length, 1)
})

test('an explicit session folder is used for both saving and listing', async t => {
  const custom = join(root, 'custom sessions')
  process.env.PI_CODING_AGENT_SESSION_DIR = custom
  t.after(() => { delete process.env.PI_CODING_AGENT_SESSION_DIR })
  const next = input(null, 'custom history')
  await prompt(next, () => {})
  assert.ok(pi.SessionManager.findById(chats, next.id, custom))
  const cli = pi.SessionManager.create(project, custom)
  cli.appendMessage({ role: 'user', content: 'shared directory', timestamp: Date.now() })
  assert.deepEqual((await list()).map(t => t.id), [next.id])
})

test('indexing ignores CLI sessions and Pine IDs outside the configured folder without changing files', async () => {
  const hidden = [
    pi.SessionManager.create(project),
    pi.SessionManager.create(project, sessions),
    pi.SessionManager.create(project, sessions, { id: 'pine-unrelated' }),
    pi.SessionManager.create(project, undefined, { id: 'pine-task-' + randomUUID() }),
  ]
  const originals = hidden.map(manager => {
    manager.appendMessage({ role: 'user', content: 'created in CLI', timestamp: Date.now() })
    return readFileSync(manager.getSessionFile())
  })
  const threads = await list()
  for (const [i, manager] of hidden.entries()) {
    const id = manager.getSessionId()
    assert.ok(!threads.some(t => t.id === id), id)
    assert.throws(() => history(id), /Session not found/)
    assert.deepEqual(readFileSync(manager.getSessionFile()), originals[i])
  }
})

test('a Pine task continued in the CLI shows external replies without reindexing', async () => {
  const id = 'pine-task-' + randomUUID()
  const cli = pi.SessionManager.create(project, sessions, { id })
  const timestamp = Date.now()
  cli.appendMessage({ role: 'user', content: 'test history', timestamp })
  cli.appendMessage({ role: 'assistant', content: [
    { type: 'toolCall', id: 'call_1', name: 'read', arguments: { path: 'answer.txt' } },
  ], stopReason: 'toolUse', timestamp })
  cli.appendMessage({ role: 'toolResult', toolCallId: 'call_1', toolName: 'read',
    content: [{ type: 'text', text: 'file contents' }], timestamp })
  await list()
  const snapshot = history(id)
  assert.equal(snapshot.lines.at(-1).role, 'tool')
  assert.equal(history(id, snapshot.version), null)
  cli.appendMessage({ role: 'assistant', content: [{ type: 'text', text: 'Final answer' }], stopReason: 'stop', timestamp })
  const fresh = history(id, snapshot.version)
  assert.deepEqual(fresh.lines.map(line => line.role), ['user', 'tool', 'assistant'])
  assert.equal(fresh.lines.at(-1).text, 'Final answer')
  assert.equal(history(id, fresh.version), null)
})

test('steering is the default and takes priority over queued follow-ups after a tool call', { timeout: 12000 }, async t => {
  const first = input(project, 'pause then read')
  const events = []
  const ready = Promise.withResolvers()
  const start = requests.length
  const suggested = Promise.withResolvers()
  const waiting = prompt(first, e => {
    events.push(e)
    if (e.type === 'delta') ready.resolve()
    if (e.type === 'nextStep') suggested.resolve(e)
  })
  t.after(() => resumeRead.resolve())
  await ready.promise
  const send = next => prompt({ ...first, ...next }, () => {})
  assert.equal(await send({ text: 'afterwards', mode: 'queue' }), null)
  assert.equal(await send({ text: 'use this', attachments: [{ name: 'hint.txt', mime: 'text/plain', content: 'hint-marker' }] }), null)
  assert.equal(requests.length, start + 1)
  assert.deepEqual(events.findLast(e => e.type === 'queue'), { id: first.id, type: 'queue', steering: ['use this\n↳ hint.txt'], followUp: ['afterwards'] })
  resumeRead.resolve()
  assert.equal((await waiting).stopped, false)
  await suggested.promise
  const context = JSON.stringify(nextStepRequests.at(-1).messages)
  assert.match(context, /afterwards/)
  assert.doesNotMatch(context, /pause then read|hint-marker|use this/)
  const calls = requests.slice(start)
  assert.equal(calls.length, 3)
  assert.equal(calls[1].messages.at(-2).role, 'tool')
  assert.match(JSON.stringify(calls[1].messages.at(-1)), /hint-marker/)
  assert.doesNotMatch(JSON.stringify(calls[1].messages), /afterwards/)
  assert.match(JSON.stringify(calls[2].messages.at(-1)), /afterwards/)
  const lines = events.filter(e => e.type === 'line').map(e => e.line)
  assert.deepEqual(lines.filter(l => l.role === 'user').map(l => l.text), ['pause then read', 'use this\n↳ hint.txt', 'afterwards'])
  assert.deepEqual(events.findLast(e => e.type === 'queue'), { id: first.id, type: 'queue', steering: [], followUp: [] })
  assert.deepEqual(history(first.id).lines.map(l => l.role), ['user', 'assistant', 'tool', 'user', 'assistant', 'user', 'assistant'])
})

test('interrupt aborts the live stream and sends immediately in the same chat without dropping queued work', { timeout: 12000 }, async () => {
  const first = input(null, 'wait for stop')
  const ready = Promise.withResolvers()
  const events = []
  const waiting = prompt(first, e => {
    events.push(e)
    if (e.type === 'delta') ready.resolve()
  })
  await ready.promise
  await prompt({ ...first, mode: 'queue', text: 'later' }, () => {})
  assert.equal(await prompt({ ...first, mode: 'interrupt', text: 'change course' }, () => {}), null)
  assert.equal((await waiting).stopped, false)
  const lines = history(first.id).lines
  assert.deepEqual(lines.filter(l => l.role === 'user').map(l => l.text), ['wait for stop', 'change course', 'later'])
  assert.equal(lines.at(-1).text, 'Hello there!')
  assert.equal(events.filter(e => e.type === 'line' && e.line.role === 'user').length, 3)
  assert.deepEqual(activeTools(), ['ask_user', ...web])
})

test('a send during startup waits for the session instead of starting another one', { timeout: 12000 }, async () => {
  const first = input(null, 'start')
  const waiting = prompt(first, () => {})
  const queued = prompt({ ...first, text: 'next', mode: 'queue' }, () => {})
  assert.equal(await queued, null)
  assert.equal((await waiting).stopped, false)
  assert.deepEqual(history(first.id).lines.map(l => l.text), ['start', 'Hello there!', 'next', 'Hello there!'])
})

test('different agents run concurrently, but a session cannot change folder or model; stop only cancels its target', { timeout: 12000 }, async () => {
  const slow = input(project, 'wait for stop')
  const ready = Promise.withResolvers()
  const waiting = prompt(slow, event => { if (event.type === 'delta') ready.resolve() })
  await ready.promise
  await assert.rejects(prompt({ ...slow, cwd: null }, () => {}), /folder/)
  await assert.rejects(prompt({ ...slow, model: 'other/model', mode: 'interrupt' }, () => {}), /model/)
  await prompt({ ...slow, text: 'do not run', mode: 'queue' }, () => {})
  const other = input(project, 'fast')
  const done = await prompt(other, () => {})
  assert.equal(done.stopped, false)
  await stop(slow.id)
  assert.equal((await waiting).stopped, true)
  assert.deepEqual(history(slow.id).lines.filter(l => l.role === 'user').map(l => l.text), ['wait for stop'])
  assert.equal(history(other.id).lines.at(-1).text, 'Hello there!')
})
