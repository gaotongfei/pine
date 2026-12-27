import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, CircleAlert, CircleCheck, LoaderCircle, Terminal } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import type { Line, MessageHit } from '../shared/protocol'
import type { Task } from './usePine'
import { CopyText, Diff, PineMark } from './common'

function toolSummary(args: string) {
  try {
    const parsed = JSON.parse(args)
    return String(parsed.path ?? parsed.command ?? parsed.pattern ?? '')
  } catch { return args.split('\n')[0] }
}

const Message = memo(function Message({ line, running }: { line: Line; running?: boolean }) {
  if (line.role === 'note') return <div className="note">{line.text}</div>
  if (line.role === 'tool') {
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
    <div>{line.images?.map((src, i) => <img key={i} src={src} alt="Attachment"/>)}{line.text}</div>
  </div>
  return <div className="answer">
    <PineMark size={19}/>
    <div className="markdown">
      <Markdown remarkPlugins={[remarkGfm]} components={{
        // Never navigate the privileged webview or load remote tracking images.
        a: ({ children, href }) => <span className="link" title={href}>{children}{href && <CopyText text={href}/>}</span>,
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
    {expanded && lines.map(line => <Message key={line.callId} line={line} running={running}/>)}
  </>
}

const Messages = memo(function Messages({ lines, running }: { lines: Line[]; running: boolean }) {
  const groups: (Line | ToolLine[])[] = []
  for (const line of lines) {
    const last = groups.at(-1)
    if (line.role !== 'tool') groups.push(line)
    else if (Array.isArray(last)) last.push(line)
    else groups.push([line])
  }
  return groups.map((group, i) => Array.isArray(group)
    ? <Steps key={'steps-' + group[0].callId} lines={group} running={running}/>
    : <Message key={i} line={group}/>)
})

function revealMessage(body: HTMLElement, message: HTMLElement, match: string) {
  // Center the text itself even in a long code block. Markdown can split a
  // phrase across elements, in which case fall back to the matching message.
  const nodes = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
  let range: Range | undefined
  for (let node = nodes.nextNode(); node; node = nodes.nextNode()) {
    const start = node.textContent!.indexOf(match)
    if (start < 0) continue
    range = new Range()
    range.setStart(node, start)
    range.setEnd(node, start + match.length)
    break
  }
  if (range) body.scrollTop += range.getBoundingClientRect().top - body.getBoundingClientRect().top - body.clientHeight / 2
  else message.scrollIntoView({ block: 'center' })
  if (range && CSS.highlights && typeof Highlight !== 'undefined') {
    const highlight = new Highlight(range)
    CSS.highlights.set('search-hit', highlight)
    window.setTimeout(() => {
      if (CSS.highlights.get('search-hit') === highlight) CSS.highlights.delete('search-hit')
    }, 3000)
  } else {
    message.animate([{ backgroundColor: '#90e1bb33' }, { backgroundColor: 'transparent' }], 1800)
  }
}

export function Transcript({ task }: { task: Task }) {
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const revealed = useRef<MessageHit>(undefined)
  useLayoutEffect(() => {
    const body = scroll.current!
    const hit = task.searchHit
    if (hit && hit !== revealed.current && task.lines) {
      const message = body.querySelectorAll<HTMLElement>('.conversation > :is(.user-message, .answer)')[hit.message]
      if (message) {
        revealed.current = hit
        revealMessage(body, message, hit.match)
        follow.current = body.scrollHeight - body.scrollTop - body.clientHeight < 80
        return
      }
    }
    if (follow.current) body.scrollTop = body.scrollHeight
  }, [task.lines, task.partial, task.running, task.queue, task.searchHit])
  return <div className="transcript" ref={scroll} onScroll={e => {
    const node = e.currentTarget
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
  }}>
    <div className="conversation">
      {task.loading && <div className="hint"><LoaderCircle className="spin"/>Opening session…</div>}
      {task.lines && <Messages lines={task.lines} running={!!task.running}/>}
      {task.partial && <Message line={{ role: 'assistant', text: task.partial }}/>}
      {task.running && <div className="working" role="status"><LoaderCircle className="spin"/>{task.partial ? 'Responding' : task.running}…</div>}
      {task.error && task.error !== (task.lines?.at(-1) as { text?: string })?.text &&
        <p className="error">{task.error}</p>}
    </div>
  </div>
}
