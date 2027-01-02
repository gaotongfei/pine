import { Check, Copy, X } from 'lucide-react'
import { useEffect, useRef, useState, type ReactNode } from 'react'

export function PineMark({ size = 24 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 64 64" fill="currentColor" aria-hidden>
    <path fillRule="evenodd" d="
      M27.5 4Q32-2 36.5 4Q43 12.5 51.5 21.5C55 25.2 52.5 29.4 47.5 28.25L42 27
      Q48 35 58 44.5C61.6 47.9 59.5 52 55 52H33L18 61C16 62.2 14 61 14 58.75V52H9
      C4.5 52 2.4 47.9 6 44.5Q16 35 22 27L16.5 28.25C11.5 29.4 9 25.2 12.5 21.5Q21 12.5 27.5 4Z
      M21 35.75a3.75 3.75 0 0 1 7.5 0v5a3.75 3.75 0 0 1-7.5 0Z
      M35.5 35.75a3.75 3.75 0 0 1 7.5 0v5a3.75 3.75 0 0 1-7.5 0Z"/>
  </svg>
}

export function Shortcut({ children }: { children: ReactNode }) {
  return <kbd>{children}</kbd>
}

export function Dialog({ label, close, children }: { label: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={label} onCancel={e => { e.preventDefault(); close() }} onMouseDown={e => {
    if (e.target === e.currentTarget) close()
  }}><div className="dialog-body">{children}</div></dialog>
}

export function Close({ onClick }: { onClick: () => void }) {
  return <button title="Close" aria-label="Close" className="icon" onClick={onClick}><X/></button>
}

export function useCopyText() {
  const [copied, setCopied] = useState(false)
  const timer = useRef<number>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  async function copy(text: string) {
    setCopied(false)
    await navigator.clipboard.writeText(text)
    window.clearTimeout(timer.current)
    setCopied(true)
    timer.current = window.setTimeout(() => setCopied(false), 1400)
  }
  return { copied, copy }
}

export function CopyText({ text }: { text: string }) {
  const { copied, copy } = useCopyText()
  return <button className="icon copy" title={copied ? 'Copied' : 'Copy'} onClick={() => copy(text)}>
    {copied ? <Check/> : <Copy/>}
  </button>
}

export function Diff({ text }: { text: string }) {
  return <pre className="diff">{text.split('\n').map((line, i) =>
    <span key={i} className={line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : line.startsWith('@@') ? 'hunk' : ''}>{line}{'\n'}</span>
  )}</pre>
}
