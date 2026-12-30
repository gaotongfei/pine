import { createContext, memo, useContext, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type RefObject } from 'react'
import { ChevronRight, CircleAlert, CircleCheck, LoaderCircle, MessageCircleQuestionMark, Terminal } from 'lucide-react'
import Markdown, { defaultUrlTransform } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { fileLink, isHtmlPage, webLinkUrl } from '../shared/links'
import { ASK_USER, type Line } from '../shared/protocol'
import { reason, type Task } from './usePine'
import { request } from './bridge'
import { CopyText, Diff, PineMark } from './common'
import { ShowInFinder } from './FileViewer'
import { SelectionMenu, SideChatMarks, type OpenSide, type PassageMenu } from './SideChatMarks'
import { selectedPassage } from './sideChats'

const ProjectLinks = createContext<{ id: string; cwd: string; open: (href: string) => void } | null>(null)

// Preserve local file: URLs and root-level name.ts:42 links only for our non-navigating renderer.
function linkTransform(value: string, key: string) {
  return defaultUrlTransform(value) || (key === 'href' && fileLink(value) ? value : '')
}

function MarkdownLink({ children, href }: ComponentProps<'a'>) {
  const project = useContext(ProjectLinks)
  const url = webLinkUrl(href)
  const file = project && fileLink(href, project.cwd)
  const [error, setError] = useState('')
  function open() {
    setError('')
    if (url) {
      request('openWebLink', url).catch(() => setError('Could not open the browser. Copy the link instead.'))
    } else if (project && href && file) {
      if (!isHtmlPage(file)) return project.open(href)
      request('openHtmlFile', { id: project.id, href }).catch(e => setError(reason(e)))
    }
  }
  return <span className="link" title={url ?? href}>
    {url || file ? <button role="link" onClick={open}>{children}</button> : children}
    {href && <CopyText text={href}/>}
    {project && href && file && <ShowInFinder key={href} file={{ id: project.id, href }} iconOnly/>}
    {error && <span className="error" role="alert">{error}</span>}
  </span>
}

function toolSummary(args: string) {
  try {
    const parsed = JSON.parse(args)
    return String(parsed.path ?? parsed.command ?? parsed.pattern ?? parsed.query ?? parsed.url ?? '')
  } catch { return args.split('\n')[0] }
}

const Message = memo(function Message({ line, running, nested, streaming }: {
  line: Line; running?: boolean; nested?: boolean; streaming?: boolean
}) {
  if (line.role === 'note') return <div className="note">{line.text}</div>
  if (line.role === 'tool') {
    if (line.clarification) {
      const { question, answer } = line.clarification
      return <>
        <div className="answer clarified" data-message-text={answer !== null || undefined}><MessageCircleQuestionMark/>{question}</div>
        {answer === null ? <div className="note">Skipped</div> : <Message nested line={{ role: 'user', text: answer }}/>}
      </>
    }
    const pending = line.output === undefined
    return <details className="tool">
      <summary>
        <ChevronRight/>{line.failed ? <CircleAlert className="danger"/> : pending ?
          running ? <LoaderCircle className="spin"/> : <Terminal/> : <CircleCheck className="mint"/>}
        <strong>{line.name}</strong><code className="truncate">{toolSummary(line.args)}</code>
      </summary>
      <div className="tool-body">
        <div className="overline">Input</div><pre>{line.args}</pre>
        {line.diff && <Diff text={line.diff}/>}
        {line.output && <><div className="overline">Output</div><pre>{line.output}</pre></>}
      </div>
    </details>
  }
  if (line.role === 'user') return <div className="user-message">
    <CopyText text={line.text}/>
    <div data-message-text data-chat-role={nested ? undefined : 'user'}>
      {line.images?.map((src, i) => <img key={i} src={src} alt="Attachment"/>)}{line.text}
    </div>
  </div>
  return <div className="answer">
    <PineMark size={19}/>
    <div className="markdown" data-message-text data-chat-role="assistant" data-streaming={streaming}>
      <Markdown remarkPlugins={[remarkGfm]} urlTransform={linkTransform} components={{
        // Never navigate the privileged webview or load remote tracking images.
        a: MarkdownLink,
        img: ({ alt }) => <span>{alt}</span>,
        pre: ({ children }) => <pre>{children}</pre>,
      }}>{line.text}</Markdown>
      <CopyText text={line.text}/>
    </div>
  </div>
})

type ToolLine = Extract<Line, { role: 'tool' }>

function Steps({ lines, running }: { lines: ToolLine[]; running: boolean }) {
  const [expanded, setExpanded] = useState(false)
  const failed = lines.filter(line => line.failed).length
  return <>
    <button className="steps" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
      <ChevronRight className={expanded ? 'expanded' : ''}/>
      <strong>{lines.length} {lines.length === 1 ? 'step' : 'steps'}</strong>
      {failed > 0 && <span className="danger">{failed} failed</span>}
    </button>
    {expanded && lines.map((line, i) => <Message key={i + '-' + line.callId} line={line} running={running}/>)}
  </>
}

const Messages = memo(function Messages({ lines, running }: { lines: Line[]; running: boolean }) {
  const groups: (Line | ToolLine[])[] = []
  for (const line of lines) {
    const last = groups.at(-1)
    if (line.role === 'tool' && line.name === ASK_USER && running && line.output === undefined) continue
    if (line.role !== 'tool' || line.clarification) groups.push(line)
    else if (Array.isArray(last)) last.push(line)
    else groups.push([line])
  }
  return groups.map((group, i) => Array.isArray(group)
    ? <Steps key={i + '-' + group[0].callId} lines={group} running={running}/>
    : <Message key={i} line={group}/>)
})

export function Transcript({ task, openFile, openSide, activeSide, scroll: searchScroll, finding = false }: {
  task: Task; openFile: (href: string) => void; openSide?: OpenSide; activeSide?: string
  scroll?: RefObject<HTMLDivElement | null>; finding?: boolean
}) {
  const [menu, setMenu] = useState<PassageMenu>()
  const [held, hold] = useState<Pick<Task, 'lines' | 'partial'>>()
  const { lines, partial } = held ?? task
  const preview = useMemo<Line | undefined>(() => partial ? { role: 'assistant', text: partial } : undefined, [partial])
  const project = useMemo(() => task.cwd ? { id: task.id, cwd: task.cwd, open: openFile } : null, [task.id, task.cwd, openFile])
  const localScroll = useRef<HTMLDivElement>(null)
  const scroll = searchScroll ?? localScroll
  const source = useRef<HTMLElement | null>(null)
  const follow = useRef(true)
  const lastWidth = useRef(0)
  function followLatest() {
    const body = scroll.current!
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed && body.contains(selection.anchorNode)) return
    if (!finding && follow.current) body.scrollTop = body.scrollHeight
  }
  // Replacing a streaming text node clears WebKit's selection. Hold the visible excerpt
  // while it is selected; the run keeps receiving deltas and catches up on deselection.
  useLayoutEffect(() => {
    if (!partial || task.side) return
    const live = scroll.current!.querySelector('[data-streaming]')
    const changed = () => {
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && live?.contains(selection.anchorNode)) {
        hold(previous => previous ?? { lines, partial })
      } else hold(undefined)
    }
    document.addEventListener('selectionchange', changed)
    return () => document.removeEventListener('selectionchange', changed)
  }, [lines, partial, task.side])
  useLayoutEffect(followLatest, [lines, partial, task.running, task.queue, task.question?.requestId])
  useLayoutEffect(() => {
    // Both opening and closing the panel can rewrap many screens of earlier messages.
    const body = scroll.current!
    const marker = activeSide ? body.querySelector<HTMLElement>('.side-mark[aria-pressed=true]') : source.current
    source.current = activeSide ? marker : null
    if (!marker) return
    function reveal() {
      if (!marker?.isConnected) return
      const y = marker.offsetTop - body.scrollTop
      if (y < 0 || y + marker.offsetHeight > body.clientHeight) marker.scrollIntoView({ block: 'center' })
    }
    if (!activeSide) return reveal()
    const frame = requestAnimationFrame(reveal)
    return () => cancelAnimationFrame(frame)
  }, [activeSide])
  useLayoutEffect(() => {
    const body = scroll.current!
    const observer = new ResizeObserver(() => {
      lastWidth.current = body.clientWidth
      followLatest()
    })
    observer.observe(body)
    return () => observer.disconnect()
  }, [finding])
  return <div className="transcript" ref={scroll} onScroll={e => {
    const node = e.currentTarget
    // Rewrapping can fire a scroll event before the resize observer runs.
    if (node.clientWidth !== lastWidth.current) return
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
    // Don't pull someone back to a passage they've deliberately scrolled away from.
    if (activeSide) {
      const mark = node.querySelector<HTMLElement>('.side-mark[aria-pressed=true]')
      const y = mark ? mark.offsetTop - node.scrollTop : -1
      source.current = y >= 0 && y < node.clientHeight ? mark : null
    }
  }}>
    <div className="conversation" onContextMenu={e => {
      if (!openSide) return
      const passage = selectedPassage(task.id, e.currentTarget, e.target)
      if (!passage) return
      e.preventDefault()
      setMenu({ ...passage, x: e.clientX, y: e.clientY })
    }}>
      {task.loading && <div className="hint"><LoaderCircle className="spin"/>Opening session…</div>}
      <ProjectLinks value={project}>
        {lines && <Messages lines={lines} running={!!task.running}/>}
        {preview && <Message streaming line={preview}/>}
      </ProjectLinks>
      {held ? <div className="working" role="status">Clear selection to see the latest reply</div> :
        task.running && !task.question && <div className="working" role="status"><LoaderCircle className="spin"/>{partial ? 'Responding' : task.running}…</div>}
      {task.error && task.error !== (task.lines?.at(-1) as { text?: string })?.text &&
        <p className="error">{task.error}</p>}
      {openSide && !!task.sideChats?.length && <SideChatMarks chats={task.sideChats} active={activeSide} open={openSide} lines={lines} partial={partial}/>}
      {openSide && menu && <SelectionMenu menu={menu} open={openSide} close={() => setMenu(undefined)}/>}
    </div>
  </div>
}
