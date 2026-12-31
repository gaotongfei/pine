import { existsSync, mkdirSync, statSync } from 'node:fs'
import { fork } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import type { AgentSession, AgentSessionEvent, ModelRuntime, ResourceLoader, SessionManager, SessionMessageEntry } from '@earendil-works/pi-coding-agent'
import { ASK_USER, isProjectChat, isSideChat, pineSessionKind, type API, type Catalog, type Folder, type History, type Line, type Project, type Prompt, type Thread, type Update } from '../shared/protocol.js'
import { accountProviders } from './accounts.js'
import { commitChanges, commitPreview, commitSnapshot } from './commits.js'
import { prepareTaskWorktree, renameTaskBranch, splitTaskTitle } from './git.js'
import { openProjectHtml, openWebLink, readFilePreview, revealProjectFile } from './links.js'
import { agentDir, chatDir, sessionsDir } from './paths.js'
import { askUserPrompts, chatSystemPrompt, commitSystemPrompt, nextStepSystemPrompt, pullRequestSystemPrompt, sideChatContext, titleSystemPrompt } from './prompts.js'
import { publishPullRequest, pullRequest, pullRequestChanges } from './pullRequests.js'
import { createQuestions } from './questions.js'
import { pushTarget, pushToRemote } from './remotes.js'
import { ai, pi, sdkArgs } from './sdk.js'
import { projectFileTools } from './projectTools.js'
import { beforeSelection, replyStream, sideAnchor, sideChatType } from './sideChat.js'
import { webTools } from './web.js'

// Pine owns the agent profile. ModelRuntime still uses Pi's models and credentials.
mkdirSync(agentDir, { recursive: true, mode: 0o700 })
const chatToolNames = [ASK_USER, ...webTools.map(tool => tool.name)]
const globalSettings = () => pi.SettingsManager.create(chatDir, agentDir, { projectTrusted: false })
const sessionDir = () => process.env.PI_CODING_AGENT_SESSION_DIR || globalSettings().getSessionDir() || sessionsDir
const stored = new Map<string, { path: string; cwd: string | null }>()
interface Run {
  cwd: string | null
  stopped: boolean
  manager?: SessionManager
  stream?: ReturnType<typeof replyStream>
  titleController: AbortController
  session?: AgentSession
  questions: ReturnType<typeof createQuestions>
  send: (input: Prompt) => Promise<void>
}
const runs = new Map<string, Run>()
const pendingNextSteps = new Map<string, AbortController>()
const closing = new AbortController()

export const getDeviceId = () => globalSettings().getOrCreateDeviceId()
export const agentsRunning = () => runs.size > 0

export async function catalog(mode: 'background' | 'refresh' | null = null): Promise<Catalog> {
  // Restore the same Pi cache that new prompts read. Pi handles credentials,
  // version-compatible provider catalogs, freshness, and atomic cache writes.
  const runtime = await pi.ModelRuntime.create()
  try {
    let warning: string | undefined
    if (mode && process.env.PI_OFFLINE === undefined) {
      const result = await runtime.refresh({
        allowNetwork: true, force: mode === 'refresh', signal: AbortSignal.timeout(12_000),
      })
      if (result.aborted || result.errors.size) warning = 'Some providers could not refresh. Using cached models.'
    } else if (mode) warning = 'Pi is offline. Using cached models.'
    const settings = globalSettings()
    const models = (await runtime.getAvailable()).map(model => ({
      key: model.provider + '/' + model.id, provider: model.provider,
      name: model.name || model.id, levels: ai.getSupportedThinkingLevels(model),
      images: model.input.includes('image'),
    }))
    const preferred = settings.getDefaultProvider() + '/' + settings.getDefaultModel()
    return {
      models, providers: accountProviders(runtime), version: pi.VERSION, warning,
      defaultModel: models.find(m => m.key === preferred)?.key ?? models[0]?.key,
      defaultLevel: settings.getDefaultThinkingLevel() ?? 'medium',
    }
  } finally {
    await runtime.dispose()
  }
}

export async function list(): Promise<Thread[]> {
  const entries = await new Promise<(Thread & { path: string })[]>((resolve, reject) => {
    const worker = fork(new URL('./index-worker.js', import.meta.url), sdkArgs, {
      execPath: process.execPath, execArgv: [], stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      env: { ...process.env, PINE_INDEX_SESSION_DIR: sessionDir() },
    })
    worker.once('message', rows => resolve(rows as (Thread & { path: string })[]))
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('Session indexing stopped before returning results.')))
  })
  return entries.map(({ path, ...thread }) => {
    stored.set(thread.id, { path, cwd: thread.cwd })
    return thread
  })
}

function projectCwd(id: string) {
  const cwd = stored.get(id)?.cwd
  if (!cwd) throw new Error('File links require a project session.')
  return cwd
}

export async function openHtmlFile({ id, href }: API['openHtmlFile'][0]) {
  return openProjectHtml(projectCwd(id), href)
}

export async function revealFile({ id, href }: API['revealFile'][0]) {
  return revealProjectFile(projectCwd(id), href)
}

export async function previewFile({ id, href }: API['previewFile'][0]) {
  return readFilePreview(projectCwd(id), href)
}

function open(id: string) {
  const entry = stored.get(id)
  if (!entry || !existsSync(entry.path)) throw new Error('Session no longer exists. Refresh history.')
  const manager = pi.SessionManager.open(entry.path)
  if (manager.getSessionId() !== id) throw new Error('Session file changed. Refresh history.')
  return manager
}

type Message = AgentSession['messages'][number]
type Assistant = Extract<Message, { role: 'assistant' }>
const assistantText = (message: Assistant) => message.content.filter(c => c.type === 'text').map(c => c.text).join('')
const clip = (s: string) => s.length > 60_000 ? s.slice(0, 60_000) + '\n… truncated' : s

function toLines(message: Message): Line[] {
  if (message.role === 'user') {
    if (typeof message.content === 'string') return [{ role: 'user', text: message.content }]
    const text = message.content.filter(c => c.type === 'text').map(c => c.text).join('\n')
    const images = message.content.filter(c => c.type === 'image').map(c => 'data:' + c.mimeType + ';base64,' + c.data)
    return [{ role: 'user', text, images }]
  }
  if (message.role === 'assistant') {
    const lines: Line[] = []
    const text = assistantText(message)
    if (text) lines.push({ role: 'assistant', text, timestamp: message.timestamp })
    for (const call of message.content) {
      if (call.type === 'toolCall') {
        lines.push({ role: 'tool', callId: call.id, name: call.name, args: clip(JSON.stringify(call.arguments, null, 2)) })
      }
    }
    if (message.stopReason === 'error' && message.errorMessage) {
      lines.push({ role: 'note', text: message.errorMessage })
    }
    return lines
  }
  if (message.role === 'toolResult') {
    const details = message.details as { diff?: unknown; question?: unknown; answer?: unknown } | undefined
    const clarification = message.toolName === ASK_USER && !message.isError && typeof details?.question === 'string'
      && (typeof details.answer === 'string' || details.answer === null)
      ? { question: details.question, answer: details.answer } : undefined
    return [{
      role: 'tool', callId: message.toolCallId, name: message.toolName, args: '', clarification,
      output: clip(message.content.filter(c => c.type === 'text').map(c => c.text).join('\n')),
      failed: message.isError, diff: typeof details?.diff === 'string' ? clip(details.diff) : undefined,
    }]
  }
  if (message.role === 'bashExecution') return [{
    role: 'tool', callId: String(message.timestamp), name: 'bash', args: message.command,
    output: clip(message.output), failed: !!message.exitCode,
  }]
  return []
}

function entryLines(manager: SessionManager, entry: SessionMessageEntry) {
  const lines = toLines(entry.message)
  for (const line of lines) {
    if (line.role === 'user' || line.role === 'assistant') line.messageId = entry.id
    if (line.role === 'assistant') line.streamId = replyStream(manager, entry.parentId, entry.message.timestamp)?.id
  }
  return lines
}

function fileVersion(path: string) {
  const stat = statSync(path, { bigint: true })
  return [stat.ino, stat.size, stat.mtimeNs].join(':')
}

export function history(id: string, version?: string): History | null {
  const entry = stored.get(id)
  if (!entry) throw new Error('Session not found. Refresh history.')
  // Read the stamp first: an append during parsing must trigger another read.
  const current = fileVersion(entry.path)
  if (current === version) return null
  const manager = open(id)
  const lines: Line[] = []
  const tools = new Map<string, number>()
  let model, level
  for (const entry of manager.getBranch()) {
    if (entry.type === 'model_change') model = entry.provider + '/' + entry.modelId
    if (entry.type === 'thinking_level_change') level = entry.thinkingLevel
    if (entry.type !== 'message') continue
    for (const line of entryLines(manager, entry)) {
      if (line.role === 'tool') {
        const i = tools.get(line.callId)
        if (i !== undefined && line.output !== undefined) {
          // Match only pending calls; a later turn may reuse this ID.
          tools.delete(line.callId)
          const prev = lines[i]
          if (prev.role === 'tool') lines[i] = { ...line, args: prev.args }
          continue
        }
        if (line.output === undefined) tools.set(line.callId, lines.length)
      }
      lines.push(line)
    }
  }
  return { lines, model, level, version: current }
}

// Both chat modes skip extensions, skills, AGENTS.md, templates and shell commands.
function chatResources(project: boolean): ResourceLoader {
  return {
    getExtensions: () => ({ extensions: [], errors: [], runtime: pi.createExtensionRuntime() }),
    getSkills: () => ({ skills: [], diagnostics: [] }),
    getPrompts: () => ({ prompts: [], diagnostics: [] }),
    getThemes: () => ({ themes: [], diagnostics: [] }),
    getAgentsFiles: () => ({ agentsFiles: [] }),
    getSystemPrompt: () => chatSystemPrompt(project),
    getSystemPromptSource: () => undefined,
    getAppendSystemPrompt: () => [askUserPrompts.guidance],
    getAppendSystemPromptSources: () => [],
    extendResources: () => {},
    reload: async () => {},
  }
}

function projectSettings(cwd: string) {
  const trusted = new pi.ProjectTrustStore(agentDir).get(cwd) ?? (globalSettings().getDefaultProjectTrust() === 'always')
  return pi.SettingsManager.create(cwd, agentDir, { projectTrusted: trusted })
}

function validateNewId(id: string, folder: Folder) {
  const kind = pineSessionKind(id)
  if (!kind || (kind === 'chat') !== (folder === null)) {
    throw new Error('Invalid Pine session ID')
  }
}

function sideChatSeed(folder: Folder, side: Prompt['side']) {
  const selection = sideAnchor(side)
  if (!selection || typeof side?.prefix !== 'string' || side.prefix.length !== selection.start ||
      stored.get(selection.parentId)?.cwd !== folder) throw new Error('Invalid side chat selection or folder.')

  // Snapshot only the conversation, never a coding agent's system prompt, tools or later turns.
  const live = runs.get(selection.parentId)
  const parent = live?.manager ?? open(selection.parentId)
  const { entries, anchor } = beforeSelection(parent, selection, live?.stream)
  const conversation: { role: string; text: string }[] = []
  let message = 0
  for (const entry of entries) {
    if (entry.type !== 'message') continue
    for (const line of toLines(entry.message)) {
      if (line.role === 'user' || line.role === 'assistant') {
        conversation.push({ role: line.role, text: line.text })
        message++
      } else if (line.role === 'tool' && line.clarification) {
        const { question, answer } = line.clarification
        conversation.push({ role: 'assistant', text: question })
        if (answer !== null) conversation.push({ role: 'user', text: answer })
      }
    }
  }
  if (message !== anchor.message) {
    throw new Error('The original conversation has changed. Select the text again.')
  }
  conversation.push({ role: anchor.role, text: side.prefix + anchor.text })
  return { customType: sideChatType, content: sideChatContext(conversation, anchor.text), display: false, details: anchor }
}

function managerFor(id: string, folder: Folder, side?: Prompt['side']) {
  const storedSession = stored.get(id)
  if (storedSession) {
    if (storedSession.cwd !== folder) throw new Error('Cannot change an existing session’s folder.')
    if (existsSync(storedSession.path)) return { manager: open(id), created: false }
  }
  const seed = isSideChat(id) ? sideChatSeed(folder, side) : undefined
  if (!seed) validateNewId(id, folder)
  const manager = pi.SessionManager.create(folder ?? chatDir, sessionDir(), { id })
  mkdirSync(manager.getSessionDir(), { recursive: true, mode: 0o700 })
  stored.set(id, { cwd: folder, path: manager.getSessionFile()! })
  return { manager, created: true, seed }
}

function selectedModel(runtime: ModelRuntime, key: string) {
  const sep = key.indexOf('/')
  const model = runtime.getModel(key.slice(0, sep), key.slice(sep + 1))
  if (!model) throw new Error('Select an available Pi model.')
  return model
}

// Derive the checkout and conversation from the same started coding session.
// A dialog cannot authorize a commit or push in a frontend-supplied folder.
function codingTask(id: string) {
  const cwd = stored.get(id)?.cwd
  if (!cwd || pineSessionKind(id) !== 'task') throw new Error('This action requires a coding task.')
  const entries = (runs.get(id)?.manager ?? open(id)).getBranch()
  if (!entries.some(e => e.type === 'message' && e.message.role === 'user')) throw new Error('Start the task first.')
  return { cwd, entries }
}

export async function previewCommit({ id }: API['previewCommit'][0]) {
  return commitPreview(codingTask(id).cwd)
}

export async function quickCommit({ id, target, message }: API['quickCommit'][0]) {
  await commitSnapshot(codingTask(id).cwd, target, message)
}

export async function generateCommitMessage({ id, target, model }: API['generateCommitMessage'][0]) {
  const changes = await commitChanges(codingTask(id).cwd, target)
  const runtime = await pi.ModelRuntime.create()
  try {
    const line = await completeLine(runtime, selectedModel(runtime, model), commitSystemPrompt,
      JSON.stringify(changes), closing.signal, 30000)
    const subject = line.replace(/^["“`]+|["”`.]+$/g, '').trim()
    if (!/^[a-z]+(?:\([^)]+\))?!?: .+/.test(subject) || subject.length > 72) {
      throw new Error('Could not generate a short commit message. Try again or enter one manually.')
    }
    return subject
  } finally {
    await runtime.dispose()
  }
}

export async function pushStatus({ id, branch }: API['pushStatus'][0]) {
  const { cwd } = codingTask(id)
  return pushTarget(cwd, branch).catch(() => null)
}

export async function pushBranch({ id, target }: API['pushBranch'][0]) {
  await pushToRemote(codingTask(id).cwd, target)
}

// New tasks and chats can show existing PRs, but only a stored coding task
// may fetch objects, and only in its own checkout.
export function lookupPullRequest({ root, branch, taskId }: API['pullRequest'][0]) {
  const cwd = taskId && pineSessionKind(taskId) === 'task' && stored.get(taskId)?.cwd
  return pullRequest({ root: cwd || root, branch }, !!cwd)
}

export async function createPullRequest(input: API['createPullRequest'][0]) {
  const { cwd } = codingTask(input.id)
  const url = await publishPullRequest(cwd, input)
  if (url) await openWebLink(url)
}

export async function generatePullRequest({ id, target, model }: API['generatePullRequest'][0]) {
  const { cwd, entries } = codingTask(id)
  const changes = await pullRequestChanges(cwd, target)
  const text: string[] = []
  for (const entry of entries) {
    if (entry.type !== 'message') continue
    const message = entry.message
    if (message.role === 'user' || message.role === 'assistant') {
      const content = typeof message.content === 'string' ? message.content :
        message.content.filter(c => c.type === 'text').map(c => c.text).join('\n')
      const line = content.split('\n\n[Attached file: ', 1)[0].trim()
      if (line) text.push(`${message.role}: ${line.slice(0, 4000)}`)
    } else if (message.role === 'toolResult' && message.toolName === ASK_USER) {
      const [line] = toLines(message)
      if (line.role === 'tool' && line.clarification?.answer) {
        text.push(`assistant: ${line.clarification.question}\nuser: ${line.clarification.answer}`)
      }
    }
  }
  const conversation = [text[0], text.slice(1).join('\n').slice(-8000)].join('\n')
  const runtime = await pi.ModelRuntime.create()
  try {
    const reply = await runtime.completeSimple(selectedModel(runtime, model), {
      systemPrompt: pullRequestSystemPrompt,
      messages: [{ role: 'user', content: JSON.stringify({ ...changes, conversation }), timestamp: Date.now() }],
    }, {
      maxTokens: 1200, maxRetries: 0, disableContinuation: true,
      signal: AbortSignal.any([closing.signal, AbortSignal.timeout(45000)]),
    })
    if (reply.stopReason !== 'stop') throw new Error('Could not generate the pull request. Try again or enter it manually.')
    try {
      const { title, description } = JSON.parse(assistantText(reply).trim().replace(/^```(?:json)?\s*|\s*```$/gi, ''))
      if (typeof title === 'string' && title.trim() && typeof description === 'string' && description.trim()) {
        return { title: title.replace(/\s+/g, ' ').trim(), description: description.trim() }
      }
    } catch { /* Keep the user's draft when the model returns malformed JSON. */ }
    throw new Error('The model did not return a title and description. Try again or enter them manually.')
  } finally {
    await runtime.dispose()
  }
}

// Keep these requests separate from the agent's tools and session history.
async function completeLine(runtime: ModelRuntime, model: NonNullable<AgentSession['model']>,
  systemPrompt: string, content: string, signal: AbortSignal, timeout?: number) {
  const reply = await runtime.completeSimple(model, {
    systemPrompt, messages: [{ role: 'user', content, timestamp: Date.now() }],
  }, {
    maxTokens: 128, maxRetries: 0, disableContinuation: true,
    signal: timeout ? AbortSignal.any([signal, AbortSignal.timeout(timeout)]) : signal,
  }).catch(() => undefined)
  const raw = reply?.stopReason === 'stop' ? assistantText(reply) : ''
  return raw.trim().split(/\r?\n/, 1)[0].replace(/\s+/g, ' ')
}

async function suggestTitle(runtime: ModelRuntime, model: NonNullable<AgentSession['model']>, input: Prompt, signal: AbortSignal) {
  const { text, attachments } = input
  const content = [text, ...attachments.map(a => `[Attachment: ${a.name}]`)].join('\n').trim().slice(0, 4000)
  const title = await completeLine(runtime, model, titleSystemPrompt(input.newWorktree),
    content, signal, input.newWorktree ? undefined : 15_000)
  return title.replace(/^title:\s*/i, '').replace(/^["“`]+|["”`]+$/g, '').trim().slice(0, 80)
}

async function nameSession(titleRequest: Promise<string>, input: Prompt, signal: AbortSignal, emit: (update: Update) => void, project?: Required<Project>) {
  const { id, text, attachments } = input
  const suggestion = await titleRequest
  if (signal.aborted) return
  const title = input.newWorktree ? splitTaskTitle(suggestion).title : suggestion

  // A follow-up may have advanced the session while the title was being generated.
  const manager = runs.get(id)?.manager ?? open(id)
  if (manager.getSessionName()) return
  if (title) manager.appendSessionInfo(title)
  const fallback = (text || attachments[0]?.name || 'Untitled').replace(/\s+/g, ' ').slice(0, 100)
  emit({ id, type: 'title', text: title || fallback })
  if (project && title) {
    const branch = await renameTaskBranch(project, suggestion, signal)
    if (branch) emit({ id, type: 'branch', worktree: project.worktree, branch })
  }
}

export function runningFolders() {
  return [...runs.values()].flatMap(r => r.cwd ? [r.cwd] : [])
}

export function answer({ id, requestId, text }: API['answer'][0]) {
  const run = runs.get(id)
  if (!run || run.stopped) throw new Error('This session is no longer waiting for an answer.')
  run.questions.answer(requestId, text)
}

export async function stop(id: string) {
  const run = runs.get(id)
  if (!run) return
  run.stopped = true
  run.titleController.abort()
  await run.session?.abort()
}

const background = new Set<Promise<void>>()

export async function shutdown() {
  // A worktree title can still be pending after its run has left `runs`.
  closing.abort()
  for (const controller of pendingNextSteps.values()) controller.abort()
  for (const run of runs.values()) run.session?.dispose()
  await Promise.allSettled(background)
}

export async function prompt(input: Prompt, emit: (update: Update) => void) {
  const { id } = input
  const active = runs.get(id)
  const side = isSideChat(id)
  if (input.side && !side) throw new Error('Invalid side chat ID.')
  const projectChat = isProjectChat(id) || (side && input.cwd !== null)
  if (input.newWorktree) {
    if (!input.cwd || projectChat || active || stored.has(id)) throw new Error('Only a new project task can create a worktree.')
    validateNewId(id, input.cwd)
  }
  if (active) {
    if (active.cwd !== input.cwd) throw new Error('Cannot change an existing session’s folder.')
    if (active.stopped) throw new Error('This session is stopping.')
    await active.send(input)
    return null
  }
  pendingNextSteps.get(id)?.abort()
  const standalone = input.cwd === null
  const tools = standalone ? chatToolNames : projectChat ? ['read', 'grep', 'find', 'ls', ...chatToolNames] : undefined
  let created = false
  let titleRequest: Promise<string> | undefined
  let pendingRename: Required<Project> | undefined
  let naming: Promise<void> | undefined
  let suggesting: Promise<void> | undefined
  let runtime: ModelRuntime | undefined
  let pending: Promise<void>
  let response: Promise<void> | undefined
  const run: Run = {
    cwd: input.cwd, stopped: false, questions: createQuestions(id, emit), titleController: new AbortController(),
    send(next) {
      // Serialize startup, aborts and Pi's input hooks, not whole responses.
      const accepted = pending.then(() => submit(next))
      pending = accepted.catch(() => {})
      return accepted
    },
  }
  runs.set(id, run)
  const titleSignal = AbortSignal.any([run.titleController.signal, closing.signal])
  const promptSummaries = new Map<string, string>()
  const preview = (text: string) => (promptSummaries.get(text) ?? text).slice(0, 140) || 'Image'
  let lastUser: string | undefined
  let delta = ''
  let timer: NodeJS.Timeout | undefined
  const flush = () => {
    clearTimeout(timer)
    timer = undefined
    if (delta) emit({ id, type: 'delta', text: delta, streamId: run.stream?.id })
    delta = ''
  }
  const status = (text: string) => emit({ id, type: 'status', text })
  const onEvent = (e: AgentSessionEvent) => {
    if (e.type === 'message_update' && e.assistantMessageEvent.type === 'text_delta') {
      const manager = run.manager!
      run.stream ??= replyStream(manager, manager.getLeafId(), e.assistantMessageEvent.partial.timestamp)
      delta += e.assistantMessageEvent.delta
      timer ??= setTimeout(flush, 32)
    } else if (e.type === 'message_end') {
      flush()
      run.stream = undefined
      if (created && !side && !naming && !run.stopped && run.session?.model && !run.session.sessionName && e.message.role === 'user') {
        titleRequest ??= suggestTitle(run.session.modelRuntime, run.session.model, input, titleSignal)
        naming = nameSession(titleRequest, input, titleSignal, emit, pendingRename).catch(() => {})
      }
      // Pi appends the entry synchronously just after notifying message_end subscribers.
      queueMicrotask(() => {
        const manager = run.manager!
        const entry = manager.getLeafEntry()
        const lines = entry?.type === 'message' && entry.message === e.message ? entryLines(manager, entry) : toLines(e.message)
        for (const line of lines) {
          if (line.role === 'user') {
            // Delivery order can differ from send order. Only reuse known, attachment-free input.
            lastUser = promptSummaries.get(line.text)
            line.text = lastUser ?? line.text
          }
          emit({ id, type: 'line', line })
        }
      })
    } else if (e.type === 'queue_update') {
      emit({ id, type: 'queue', steering: e.steering.map(preview), followUp: e.followUp.map(preview) })
    } else if (e.type === 'tool_execution_start') status('Running ' + e.toolName)
    else if (e.type === 'tool_execution_end') status('Thinking')
    else if (e.type === 'auto_retry_start') status('Retrying · ' + e.attempt + '/' + e.maxAttempts)
    else if (e.type === 'compaction_start') status('Compacting context')
    else if (e.type === 'compaction_end') status('Thinking')
  }

  async function submit(next: Prompt) {
    const session = run.session
    if (!session || run.stopped) throw new Error('This session is stopping.')
    if (next.model !== input.model || next.level !== input.level) throw new Error('Cannot change models during a run.')
    const images = next.attachments.filter(a => a.mime.startsWith('image/'))
      .map(a => ({ type: 'image' as const, mimeType: a.mime, data: a.content }))
    if (images.length && !session.model?.input.includes('image')) throw new Error('Choose a model that supports images.')
    const files = next.attachments.filter(a => !a.mime.startsWith('image/'))
    const text = [next.text, ...files.map(a => '[Attached file: ' + a.name + ']\n' + a.content)].join('\n\n')
    promptSummaries.set(text, [next.text, ...files.map(a => '↳ ' + a.name)].join('\n'))

    if (next.mode === 'interrupt' && session.isStreaming) {
      status('Interrupting')
      await session.abort()
      if (run.stopped) return
    }
    if (!session.isStreaming) status('Thinking')
    await new Promise<void>((resolve, reject) => {
      const finished = session.prompt(text, {
        images, expandPromptTemplates: !tools,
        streamingBehavior: next.mode === 'queue' ? 'followUp' : 'steer',
        preflightResult(disposition) {
          if (disposition === 'started') {
            response = finished
            if (run.stopped) void session.abort()
          }
          resolve()
        },
      })
      finished.then(resolve, reject)
    })
  }

  async function suggestNextStep(session: AgentSession, user: string, reply: Assistant) {
    const assistant = assistantText(reply).trim()
    if (!session.model || !assistant) return
    const controller = new AbortController()
    pendingNextSteps.set(id, controller)
    try {
      const line = await completeLine(session.modelRuntime, session.model, nextStepSystemPrompt(!!tools),
        JSON.stringify({ user: user.slice(0, 2000), assistant: assistant.slice(-4000) }), controller.signal, 15_000)
      const text = line.replace(/^(?:next step|suggestion):\s*/i, '').replace(/^["“`](.*)["”`]$/, '$1').trim()
      if (!controller.signal.aborted && text && text.length <= 120 && !/^none\.?$/i.test(text)) {
        emit({ id, type: 'nextStep', text, replyAt: reply.timestamp })
      }
    } finally {
      if (pendingNextSteps.get(id) === controller) pendingNextSteps.delete(id)
    }
  }

  async function start() {
    const addWorktree = input.newWorktree ? await prepareTaskWorktree(input.cwd!) : undefined
    runtime = await pi.ModelRuntime.create()
    const model = selectedModel(runtime, input.model)
    const level = ai.getSupportedThinkingLevels(model).find(l => l === input.level)
    if (!level) throw new Error('Unsupported thinking level for this model.')
    if (run.stopped) return
    if (addWorktree) {
      // Limit the checkout wait, not the request: a late title can still rename the branch.
      titleRequest = suggestTitle(runtime, model, input, titleSignal)
      const initialTitle = await Promise.race([titleRequest, delay(5_000, undefined, { ref: false })])
      if (titleSignal.aborted) return
      const tree = await addWorktree(initialTitle)
      if (initialTitle === undefined) pendingRename = tree.project
      run.cwd = tree.cwd
      emit({ id, type: 'worktree', ...tree })
      if (run.stopped) return
    }
    const cwd = run.cwd ?? chatDir
    if (standalone) mkdirSync(chatDir, { recursive: true, mode: 0o700 })
    if (!cwd || !statSync(cwd).isDirectory()) throw new Error('The project folder is missing.')
    const info = managerFor(id, run.cwd, input.side)
    run.manager = info.manager
    created = info.created
    const files = projectChat && !standalone ? projectFileTools(cwd) : []
    const { session } = await pi.createAgentSession({
      cwd, agentDir, sessionManager: run.manager, modelRuntime: runtime, model, thinkingLevel: level,
      customTools: tools ? [run.questions.tool, ...webTools, ...files] : [run.questions.tool],
      ...(tools ? {
        noTools: 'all' as const, tools, excludeTools: ['mcp__*'],
        resourceLoader: chatResources(projectChat), settingsManager: pi.SettingsManager.inMemory(),
      } : { settingsManager: projectSettings(cwd) }),
    })
    run.session = session
    // Fail closed if an independently installed Pi runtime didn't override its built-ins.
    if (tools && (session.getActiveToolNames().some(name => !tools.includes(name)) ||
        files.some(tool => session.getToolDefinition?.(tool.name)?.execute !== tool.execute))) {
      throw new Error('Could not restrict tools for this conversation.')
    }
    if (!tools) await session.bindExtensions({})
    // Let Pi record the new session's model and effort before adding hidden context.
    if (info.seed) await session.sendCustomMessage(info.seed)
    if (run.stopped) return
    session.subscribe(onEvent)
    await submit(input)
  }

  try {
    pending = start()
    // An interrupt can replace the response while we're awaiting the previous one.
    let submitted
    do {
      submitted = pending
      await submitted
      await response
    } while (pending !== submitted)
    const last = run.session?.messages.at(-1)
    if (!run.stopped && last?.role === 'assistant' && last.stopReason === 'error') {
      throw new Error(last.errorMessage || 'Model request failed')
    }
    const file = run.manager?.getSessionFile()
    const result = {
      stopped: run.stopped, title: run.manager?.getSessionName(),
      version: file && existsSync(file) ? fileVersion(file) : undefined,
    }
    if (!run.stopped && run.session && lastUser !== undefined && last?.role === 'assistant' && last.stopReason === 'stop') {
      suggesting = suggestNextStep(run.session, lastUser, last)
    }
    return result
  } finally {
    flush()
    runs.delete(id)
    run.session?.dispose()
    // Setup may have failed before the first user message could take over the title request.
    if (titleRequest && !naming) run.titleController.abort()
    // Background completions share this runtime but must not block the next prompt.
    if (titleRequest || suggesting) {
      const done = Promise.allSettled([naming ?? titleRequest, suggesting]).then(() => runtime?.dispose()).catch(() => {})
      background.add(done)
      void done.finally(() => background.delete(done))
    } else await runtime?.dispose()
  }
}
