import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowUp, Box, Check, ChevronDown, Clock3, CornerUpRight, FileText, Folder, FolderPlus, Gauge, GitFork,
  MessageCircle, MessageCircleQuestionMark, Paperclip, Search, Square, Star, X,
} from 'lucide-react'
import { isProjectChat, type Attachment, type Repository } from '../shared/protocol'
import { Shortcut } from './common'
import { defaultForDraft, readModelDefault, writeModelDefault } from './modelDefault'
import { isDraft, nameOf, reason, type ChatControls, type Pine, type Workspace } from './usePine'

const workspaces = [
  { mode: 'worktree', label: 'New worktree', Icon: GitFork, hint: 'Create a separate branch from HEAD on send' },
  { mode: 'chat', label: 'Chat', Icon: MessageCircle, hint: 'Read files and search the web. No edits or commands.' },
  { mode: 'local', label: 'Current folder', Icon: Folder, hint: 'Edit files directly in this folder' },
] as const

function workspaceHint(workspace?: Workspace, repo?: Repository | null) {
  if (workspace === 'chat') return 'Read only · Web access'
  if (repo && !repo.hasHead) return 'Commit first to enable worktrees'
  if (workspace === 'local') return 'Edits here are shared'
  if (workspace === 'worktree') return repo?.changes.length ? 'Excludes uncommitted changes' : 'From HEAD on first send'
  return 'Choose how to work'
}

const sendModes = [
  { mode: 'steer', label: 'Steering', hint: 'Guide Pi after the current step' },
  { mode: 'interrupt', label: 'Interrupt', hint: 'Stop the current response and send' },
  { mode: 'queue', label: 'Queue', hint: 'Send after Pi finishes working' },
] as const

async function readFile(file: File): Promise<Attachment> {
  if (['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(file.type)) {
    if (file.size > 8 * 1024 * 1024) throw new Error('Images must be smaller than 8 MB.')
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',')[1])
      reader.onerror = () => reject(new Error('Cannot read ' + file.name))
      reader.readAsDataURL(file)
    })
    return { name: file.name, content: data, mime: file.type }
  }
  if (file.size > 128 * 1024) throw new Error('Text files must be smaller than 128 KB.')
  const text = await file.text()
  if (/\0|\uFFFD/.test(text) || file.type.startsWith('image/')) throw new Error('Attach text files, PNG, JPEG, GIF or WebP images.')
  return { name: file.name, content: text, mime: 'text/plain' }
}

function PendingMessages({ messages, steering }: { messages: string[]; steering?: boolean }) {
  const list = useRef<HTMLOListElement>(null)
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight
  }, [messages])

  if (!messages.length) return null
  const label = steering ? 'Steering' : 'Queued'
  return <div className={steering ? 'queue-group steering' : 'queue-group'}>
    <div className="row queue-heading">
      {steering ? <CornerUpRight/> : <Clock3/>}{label}
      {messages.length > 1 && <span>{messages.length}</span>}
    </div>
    <ol ref={list} role="list" aria-label={label}>
      {messages.map((text, i) => <li key={i}>{text}</li>)}
    </ol>
  </div>
}

function QuestionCard({ chat, question, autoFocus }: {
  chat: ChatControls; question: NonNullable<Pine['task']['question']>; autoFocus: boolean
}) {
  const { answer, stop, update, task } = chat
  const questionId = 'question-' + task.id
  const { text, options, draft = '', sending, error } = question
  const stopping = task.running === 'Stopping'
  const disabled = sending || stopping
  const input = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    // WebKit otherwise puts the cursor before a draft restored on task switch.
    const field = input.current!
    field.setSelectionRange(field.value.length, field.value.length)
  }, [])

  function submit() {
    if (draft.trim() && !disabled) answer(draft)
  }

  return <div className="composer-wrap">
    <div className="composer question" role="group" aria-labelledby={questionId}>
      <div className="row question-heading"><MessageCircleQuestionMark/>Question from Pi</div>
      <div className="question-body">
        <p id={questionId} aria-live="polite">{text}</p>
        {!!options.length && <div className="question-options">
          {options.map(option => <button className="btn" key={option} disabled={disabled}
            title="Send this answer" onClick={() => answer(option)}>{option}</button>)}
        </div>}
      </div>
      <textarea ref={input} rows={2} autoFocus={autoFocus} aria-label="Your answer" aria-describedby={questionId} disabled={disabled}
        placeholder={options.length ? 'Or type your own answer…' : 'Type your answer…'}
        value={draft} onChange={e => update({ question: { ...question, draft: e.target.value } })}
        onKeyDown={e => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault()
            submit()
          }
        }}/>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button className="send stop" title={task.side ? 'Stop side chat' : 'Stop agent (Esc)'} disabled={stopping} onClick={stop}><Square fill="currentColor"/></button>
        <button className="btn push" disabled={disabled} title="Continue without an answer" onClick={() => answer(null)}>Skip</button>
        <button className="btn solid" disabled={disabled || !draft.trim()} onClick={submit}>Send answer<ArrowUp/></button>
      </div>
    </div>
  </div>
}

export function Composer({ pine, side, repo, folders = [], pick, connectAccount, finding }: {
  pine: Pine; side?: ChatControls; repo?: Repository | null; folders?: string[]; pick?: () => void
  connectAccount: () => void; finding: boolean
}) {
  const { models, setError } = pine
  const chat = side ?? pine
  const { task, model, level, update, send, stop } = chat
  const autoFocus = !finding && (!pine.side || !!side)
  const files = task.files ?? []
  const last = task.lines?.at(-1)
  // A refreshed CLI session may have moved on since this suggestion was requested.
  const nextStep = !task.running && !task.draft && last?.role === 'assistant' && last.timestamp === task.nextStep?.replyAt
    ? task.nextStep?.text : undefined
  const tree = pine.worktreeOf(task)
  const [menu, setMenu] = useState<'model' | 'level' | 'folder' | 'workspace' | 'send' | null>(null)
  const draftProject = isDraft(task) && !!task.cwd
  // An unresolved Git lookup isn't a non-Git folder. Never race the lookup and edit in place.
  const defaultWorkspace = repo === undefined ? undefined : repo?.hasHead ? 'worktree' : 'local'
  const workspace = draftProject ? task.workspace ?? defaultWorkspace : undefined
  const choice = workspaces.find(w => w.mode === workspace)
  const ready = !draftProject || (workspace === 'worktree' ? repo?.hasHead : !!workspace)
  const delivery = sendModes.find(m => m.mode === task.sendMode) ?? sendModes[0]
  const stopping = task.running === 'Stopping'
  const [filter, setFilter] = useState('')
  const [savedDefault, setSavedDefault] = useState(readModelDefault)
  const isDefault = savedDefault?.model === model?.key && savedDefault?.level === level
  const [dragging, drag] = useState(false)
  const [reading, read] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const enabled = ready && !pine.runtime.changing && !pine.runtime.login && !pine.fatal && !!model && !!task.lines && !reading && !stopping && !task.creatingWorktree && (!!task.draft?.trim() || !!files.length)
  const visibleModels = models.filter(m => (m.name + ' ' + m.key).toLowerCase().includes(filter.toLowerCase()))

  function closeMenu() {
    setMenu(null)
    setFilter('')
  }

  // Seed only new drafts, including the first one while the catalog is loading.
  useLayoutEffect(() => {
    if (!isDraft(task)) return
    const choice = defaultForDraft(savedDefault, pine.catalog, task)
    if (choice) update(choice)
  }, [task.id, pine.catalog, savedDefault])

  function fitDraft() {
    const field = input.current
    if (!field) return
    field.style.height = 'auto'
    field.style.height = field.scrollHeight + 'px'
  }
  useLayoutEffect(fitDraft, [task.draft, task.id, task.question?.requestId, nextStep])
  useLayoutEffect(() => {
    // Observe the chat, not the textarea whose height we change.
    const chat = input.current?.closest('.chat')
    if (!chat) return
    const observer = new ResizeObserver(fitDraft)
    observer.observe(chat)
    return () => observer.disconnect()
  }, [task.question?.requestId])
  useEffect(() => {
    closeMenu()
    if (!task.loading && autoFocus) input.current?.focus()
  }, [task.id, task.loading, task.question?.requestId])
  useEffect(() => {
    if (!task.running && menu === 'send') closeMenu()
  }, [task.running, menu])
  useEffect(() => {
    if (!menu) return
    const click = (event: MouseEvent) => {
      if (!(event.target as Element).closest('.picker')) closeMenu()
    }
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closeMenu()
        input.current?.focus()
      }
    }
    document.addEventListener('pointerdown', click)
    document.addEventListener('keydown', key, true)
    return () => {
      document.removeEventListener('pointerdown', click)
      document.removeEventListener('keydown', key, true)
    }
  }, [menu])

  async function attach(list: File[]) {
    read(true)
    try {
      if (files.length + list.length > 6) throw new Error('Attach up to six files at once.')
      const next = [...files, ...await Promise.all(list.map(readFile))]
      if (next.reduce((size, f) => size + f.content.length, 0) > 16_000_000) throw new Error('Attachments exceed 12 MB.')
      update({ files: next })
      input.current?.focus()
    } catch (e) { setError(reason(e)) }
    finally { read(false) }
  }

  useEffect(() => {
    const here = (e: DragEvent) => !!(e.target instanceof Element && e.target.closest('.side-chat')) === !!task.side
    const over = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault()
        drag(here(e) && !task.question)
      }
    }
    const drop = (e: DragEvent) => {
      e.preventDefault()
      drag(false)
      if (here(e) && !task.question && e.dataTransfer?.files.length && !reading) void attach([...e.dataTransfer.files])
    }
    const leave = (e: DragEvent) => { if (!e.relatedTarget) drag(false) }
    window.addEventListener('dragover', over)
    window.addEventListener('drop', drop)
    window.addEventListener('dragleave', leave)
    return () => {
      window.removeEventListener('dragover', over)
      window.removeEventListener('drop', drop)
      window.removeEventListener('dragleave', leave)
    }
  })

  function toggle(next: typeof menu) {
    setFilter('')
    setMenu(menu === next ? null : next)
  }

  function toggleDefault() {
    if (!model) return
    const choice = isDefault ? undefined : { model: model.key, level }
    try {
      writeModelDefault(choice)
      setSavedDefault(choice)
    } catch (e) { setError('Could not save the model default: ' + reason(e)) }
  }

  function chooseModel(key: string) {
    update({ model: key })
    closeMenu()
    input.current?.focus()
  }

  function submit() {
    if (!enabled) return
    closeMenu()
    void send(workspace)
    input.current?.focus()
  }

  if (task.question) return <QuestionCard key={task.question.requestId} chat={chat} autoFocus={autoFocus} question={task.question}/>
  return <div className={'composer-wrap ' + (dragging ? 'dragging' : '')}>
    <div className="queued" aria-live="polite">
      {task.queue && <>
        <PendingMessages steering messages={task.queue.steering}/>
        <PendingMessages messages={task.queue.followUp}/>
      </>}
    </div>
    <div className="composer">
      {!!files.length && <div className="attachments">
        {files.map((file, i) => <div className="chip" key={i} title={file.name}>
          {file.mime.startsWith('image/') ? <img src={'data:' + file.mime + ';base64,' + file.content} alt=""/> : <FileText/>}
          <span className="truncate">{file.name}</span>
          <button aria-label={'Remove ' + file.name} onClick={() => update({ files: files.filter((_, j) => j !== i) })}><X/></button>
        </div>)}
      </div>}
      <textarea ref={input} rows={2} aria-label={task.side ? 'Message side chat' : 'Message Pi'}
        aria-keyshortcuts={nextStep ? 'Tab' : undefined}
        placeholder={nextStep ?? (task.side ? 'Ask about this selection…' : isProjectChat(task.id) ? 'Chat about this project…' : task.cwd ? 'Describe a task for Pi…' : 'Message Pi…')}
        value={task.draft ?? ''} onChange={e => update({ draft: e.target.value })}
        onPaste={e => {
          if (e.clipboardData.files.length) {
            e.preventDefault()
            void attach([...e.clipboardData.files])
          }
        }}
        onKeyDown={e => {
          if (e.nativeEvent.isComposing || e.shiftKey) return
          if (e.key === 'Tab' && nextStep && !e.ctrlKey && !e.metaKey && !e.altKey) {
            e.preventDefault()
            update({ draft: nextStep, nextStep: undefined })
          } else if (e.key === 'Enter') {
            e.preventDefault()
            submit()
          }
        }}/>
      <div className="compose-bar">
        <input hidden type="file" multiple ref={picker} onChange={e => {
          if (e.target.files?.length) void attach([...e.target.files])
          e.target.value = ''
        }}/>
        <button className="icon attach" title="Attach text files or images" disabled={reading} onClick={() => picker.current?.click()}><Paperclip/></button>
        <span className="divider"/>
        <div className="picker model-picker">
          <button className="pick" title={model?.key || 'Choose model'} disabled={!!task.running}
            onClick={() => toggle('model')}>
            <Box/><span className="truncate">{model?.name || (pine.catalog ? 'No models' : pine.runtime.changing ? 'Loading Pi…' : 'Pi unavailable')}</span><ChevronDown/>
          </button>
          {menu === 'model' && <div className="popover model-menu">
            <div className="search-input"><Search/><input autoFocus placeholder="Find a model…" value={filter}
              onChange={e => setFilter(e.target.value)} onKeyDown={e => {
                if (e.key === 'Enter' && visibleModels[0]) chooseModel(visibleModels[0].key)
              }}/></div>
            <div className="menu-list">
              {visibleModels.map(m => <button className="option" key={m.key} title={m.key} onClick={() => chooseModel(m.key)}>
                <span className="truncate">{m.name}<small>{m.provider}
                  {savedDefault?.model === m.key && <span className="mint"> · Default{m.levels.includes(savedDefault.level) && ` (${savedDefault.level})`}</span>}
                </small></span>{m.key === model?.key && <Check/>}
              </button>)}
              {!visibleModels.length && (models.length ? <p className="hint">No matches</p> :
                <button className="option mint" onClick={() => { closeMenu(); connectAccount() }}>
                  {pine.catalog ? 'Connect an AI account' : 'Set up Pi in Settings'}
                </button>)}
            </div>
            {model && <div className="row model-default">
              <span className="truncate" title={model.key}>{model.name}<small>Effort: <span className="capitalize">{level}</span></small></span>
              <button className="btn push" onClick={toggleDefault} disabled={!!task.running || !!task.loading}
                title={isDefault ? 'Use agent defaults for new chats and tasks' : 'Use this model and effort for new chats and tasks'}>
                <Star className={isDefault ? 'mint' : ''} fill={isDefault ? 'currentColor' : 'none'}/>
                {isDefault ? 'Clear default' : 'Set as default'}
              </button>
            </div>}
          </div>}
        </div>
        <div className="picker">
          <button className="pick" title="Thinking level" disabled={!model || !!task.running} onClick={() => toggle('level')}>
            <Gauge/><span className="capitalize">{level}</span><ChevronDown/>
          </button>
          {menu === 'level' && <div className="popover compact-menu">
            <div className="overline">Thinking</div>
            {model?.levels.map(l => <button key={l} className="option capitalize" onClick={() => {
              update({ level: l }); closeMenu(); input.current?.focus()
            }}>{l}{l === level && <Check/>}</button>)}
          </div>}
        </div>
        <div className="row push">
          {nextStep && <Shortcut>Tab to fill</Shortcut>}
          {task.running && <>
            <button className="send stop" title={task.side ? 'Stop side chat' : 'Stop agent (Esc)'} disabled={stopping} onClick={stop}><Square fill="currentColor"/></button>
            <div className="picker">
              <button className="pick" title="Send mode" aria-expanded={menu === 'send'} disabled={stopping || task.creatingWorktree}
                onClick={() => toggle('send')}>{delivery.label}<ChevronDown/></button>
              {menu === 'send' && <div className="popover send-menu">
                {sendModes.map(({ mode, label, hint }) => <button key={mode} className="option" aria-pressed={mode === delivery.mode}
                  onClick={() => { update({ sendMode: mode }); closeMenu(); input.current?.focus() }}>
                  <span>{label}<small>{hint}</small></span>{mode === delivery.mode && <Check/>}
                </button>)}
              </div>}
            </div>
          </>}
          <button className="send" aria-label="Send message" title={task.running ? delivery.hint + ' (Enter)' : 'Send (Enter)'}
            disabled={!enabled} onClick={submit}><ArrowUp/></button>
        </div>
      </div>
      {dragging && <div className="drop-zone"><Paperclip/>Drop files to attach</div>}
    </div>
    {isDraft(task) && !task.side && pick && <div className="under-bar">
      <div className="picker">
        <button className="pick" onClick={() => toggle('folder')}>
          {task.cwd ? <Folder/> : <MessageCircle/>}<span className="truncate" title={task.cwd ?? undefined}>
            {task.cwd ? nameOf(pine.projectOf(task.cwd)) : 'Chat only'}
            {tree && ' / ' + tree.label}
          </span><ChevronDown/>
        </button>
        {menu === 'folder' && <div className="popover folders">
          <button className="option" onClick={() => pine.newTask(null, true)}><MessageCircle/>Chat only{!task.cwd && <Check/>}</button>
          <button className="option" onClick={() => { closeMenu(); pick() }}><FolderPlus/>Open project…</button>
          {folders.length > 0 && <div className="overline">Projects</div>}
          <div className="menu-list">{folders.map(f => <button className="option" key={f} title={f} onClick={() => pine.newTask(f, true)}>
            <Folder/><span className="truncate">{nameOf(f)}</span>{task.cwd === f && <Check/>}
          </button>)}</div>
        </div>}
      </div>
      {task.cwd && <div className="picker">
        <button className="pick" title="Task workspace" aria-expanded={menu === 'workspace'} onClick={() => toggle('workspace')}>
          {choice ? <><choice.Icon/>{choice.label}</> : 'Checking Git…'}<ChevronDown/>
        </button>
        {menu === 'workspace' && <div className="popover">
          {workspaces.map(({ mode, Icon, label, hint }) => {
            const disabled = mode === 'worktree' && !repo?.hasHead
            return <button key={mode} className="option" disabled={disabled} aria-pressed={mode === workspace}
              onClick={() => pine.newTask(task.cwd, true, mode)}>
              <Icon/><span>{label}<small>{disabled ? 'Requires a Git repository with a commit' : hint}</small></span>
              {mode === workspace && <Check/>}
            </button>
          })}
        </div>}
      </div>}
      <span className="truncate" title={!task.cwd || workspace === 'chat' ? 'Web searches and page URLs are sent to Exa.' : undefined}>
        {task.cwd ? workspaceHint(workspace, repo) : 'Web access · No local files or shell'}
      </span>
    </div>}
    {isDraft(task) && task.error && <p className="error" role="alert">{task.error}</p>}
  </div>
}
