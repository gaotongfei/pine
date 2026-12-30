import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronDown, ChevronUp, Search } from 'lucide-react'
import { Close } from './common'
import { findMatches, highlightCurrent, highlightMatches, messageText, revealMatch } from './sessionSearch'
import type { Task } from './usePine'

export function FindInSession({ task, transcript, input, close }: {
  task: Task; transcript: RefObject<HTMLDivElement | null>; input: RefObject<HTMLInputElement | null>; close: () => void
}) {
  const [query, setQuery] = useState('')
  const [matches, setMatches] = useState<StaticRangeInit[]>([])
  const [index, select] = useState(0)
  const count = matches.length
  const current = matches[index]
  const firstResult = useRef(true)

  useLayoutEffect(() => {
    const previous = document.activeElement
    const field = input.current
    field?.focus()
    const chat = field?.closest('.chat')
    return () => {
      // Search focus hides overlay panels. Reveal them before restoring focus to a side chat.
      field?.blur()
      const target = previous instanceof HTMLElement && previous.isConnected ? previous : chat?.querySelector('textarea')
      target?.focus({ preventScroll: true })
    }
  }, [])

  useLayoutEffect(() => {
    const panel = transcript.current
    if (!panel) return
    const results = findMatches(messageText(panel), query)
    setMatches(results)
    select(i => i < results.length ? i : 0)
    // Keep streaming results up to date without scrolling on every token.
    if (firstResult.current && results.length) {
      revealMatch(panel, results[0])
      firstResult.current = false
    }
    return highlightMatches(results)
  }, [query, task.lines, task.partial])

  useLayoutEffect(() => {
    if (current) return highlightCurrent(current)
  }, [current])

  function move(direction: number) {
    if (!count || !transcript.current) return
    const next = (index + direction + count) % count
    select(next)
    revealMatch(transcript.current, matches[next])
    input.current?.focus()
  }

  return <div className="session-find" role="search" aria-label="Find in session"
    onMouseDown={e => { if (e.target !== input.current) e.preventDefault() }}>
    <Search/>
    <input ref={input} aria-label="Find in session" placeholder="Find in session…" spellCheck={false} value={query}
      onChange={e => { firstResult.current = true; setQuery(e.target.value); select(0) }}
      onKeyDown={e => {
        if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
          e.preventDefault()
          move(e.shiftKey ? -1 : 1)
        }
      }}/>
    <small role="status">{query && (count ? `${index + 1} of ${count}` : 'No matches')}</small>
    <button className="icon" disabled={!count} title="Previous match (⇧↵)" aria-label="Previous match" onClick={() => move(-1)}><ChevronUp/></button>
    <button className="icon" disabled={!count} title="Next match (↵)" aria-label="Next match" onClick={() => move(1)}><ChevronDown/></button>
    <Close onClick={close}/>
  </div>
}
