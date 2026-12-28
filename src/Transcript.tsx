import { memo, useLayoutEffect, useRef, useState } from 'react'
import { ChevronRight, CircleAlert, CircleCheck, LoaderCircle, MessageCircleQuestionMark, Terminal } from 'lucide-react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { ASK_USER, type Line } from '../shared/protocol'
import type { Task } from './usePine'
import { CopyText, Diff, PineMark } from './common'

function toolSummary(args: string) {
  try {
    const parsed = JSON.parse(args)
    return String(parsed.path ?? parsed.command ?? parsed.pattern ?? parsed.query ?? parsed.url ?? '')
  } catch { return args.split('\n')[0] }
}

const Message = memo(function Message({ line, running }: { line: Line; running?: boolean }) {
  if (line.role === 'note') return <div className="note">{line.text}</div>
  if (line.role === 'tool') {
    if (line.clarification) {
      const { question, answer } = line.clarification
      return <>
        <div className="answer clarified"><MessageCircleQuestionMark/>{question}</div>
        {answer === null ? <div className="note">Skipped</div> : <Message line={{ role: 'user', text: answer }}/>}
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

export function Transcript({ task }: { task: Task }) {
  const scroll = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    const body = scroll.current!
    if (follow.current) body.scrollTop = body.scrollHeight
  }, [task.lines, task.partial, task.running, task.queue, task.question?.requestId])
  return <div className="transcript" ref={scroll} onScroll={e => {
    const node = e.currentTarget
    follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 80
  }}>
    <div className="conversation">
      {task.loading && <div className="hint"><LoaderCircle className="spin"/>Opening session…</div>}
      {task.lines && <Messages lines={task.lines} running={!!task.running}/>}
      {task.partial && <Message line={{ role: 'assistant', text: task.partial }}/>}
      {task.running && !task.question && <div className="working" role="status"><LoaderCircle className="spin"/>{task.partial ? 'Responding' : task.running}…</div>}
      {task.error && task.error !== (task.lines?.at(-1) as { text?: string })?.text &&
        <p className="error">{task.error}</p>}
    </div>
  </div>
}
