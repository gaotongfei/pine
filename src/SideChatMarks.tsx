import { useEffect, useEffectEvent, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Copy, LoaderCircle, MessageCircle, MessageCircleQuestionMark } from 'lucide-react'
import { Shortcut } from './common'
import { matchesSource, passageRange, type SideSelection, type SideTask } from './sideChats'
import type { Task } from './usePine'

export type PassageMenu = { side: SideSelection; copy: string; x: number; y: number }
export type OpenSide = (target: SideSelection | string) => void

export function SelectionMenu({ menu, open, close }: { menu: PassageMenu; open: OpenSide; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current!
    el.style.left = Math.min(menu.x, window.innerWidth - el.offsetWidth - 6) + 'px'
    el.style.top = Math.min(menu.y, window.innerHeight - el.offsetHeight - 6) + 'px'
  }, [menu])
  useEffect(() => {
    const outside = (e: Event) => { if (!ref.current?.contains(e.target as Node)) close() }
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault()
        const buttons = [...ref.current!.querySelectorAll('button')]
        const current = buttons.indexOf(document.activeElement as HTMLButtonElement)
        buttons[current === -1 ? (e.key === 'ArrowDown' ? 0 : 1) : 1 - current].focus()
      }
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('wheel', outside)
    document.addEventListener('keydown', key)
    window.addEventListener('blur', close)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('wheel', outside)
      document.removeEventListener('keydown', key)
      window.removeEventListener('blur', close)
      window.removeEventListener('resize', close)
    }
  }, [close])
  return createPortal(<div className="popover passage-menu" role="menu" ref={ref} onMouseDown={e => e.preventDefault()}>
    <button className="option" role="menuitem" onClick={() => {
      void navigator.clipboard.writeText(menu.copy)
      close()
    }}><Copy/>Copy<Shortcut>⌘ C</Shortcut></button>
    <button className="option" role="menuitem" onClick={() => {
      window.getSelection()?.removeAllRanges()
      close()
      open(menu.side)
    }}><MessageCircle/>Ask in side chat</button>
  </div>, document.body)
}

export function SideChatMarks({ chats, active, open, lines, partial }: Pick<Task, 'lines' | 'partial'> & {
  chats: SideTask[]; active?: string; open: OpenSide
}) {
  const marks = useRef<HTMLDivElement>(null)
  const openSaved = useEffectEvent((id: string) => open(id))
  // Anchors are immutable. Editing drafts or streaming in a side chat doesn't change the ranges.
  const ids = chats.map(chat => chat.id).join(' ')
  useLayoutEffect(() => {
    const layer = marks.current!
    const root = layer.parentElement!
    const messages = root.querySelectorAll<HTMLElement>('[data-chat-role]')
    const items = chats.flatMap((chat, i) => {
      const anchor = chat.side
      const message = messages[anchor.message]
      const button = layer.children[i] as HTMLElement
      const visible = message?.dataset.chatRole === anchor.role && matchesSource(anchor, message.dataset)
      button.style.display = visible ? '' : 'none'
      if (!visible) return []
      return [{ id: chat.id, range: passageRange(message, anchor), message, button }]
    })
    // CSS highlights don't modify React's Markdown DOM or affect selection offsets.
    if (CSS.highlights) {
      const saved = new Highlight()
      const current = new Highlight()
      for (const { id, range } of items) if (range) (id === active ? current : saved).add(range)
      CSS.highlights.set('side-saved', saved)
      CSS.highlights.set('side-current', current)
    }
    function position() {
      const top = root.getBoundingClientRect().top
      const positions = items.map(({ range, message, button }) => ({
        button, y: (range?.getClientRects()[0]?.top ?? message?.getBoundingClientRect().top ?? top) - top,
      }))
      let next = 0
      for (const { button, y } of positions.sort((a, b) => a.y - b.y)) {
        const at = Math.max(next, y - 3)
        button.style.top = at + 'px'
        next = at + 23
      }
    }
    const click = (e: MouseEvent) => {
      if (!window.getSelection()?.isCollapsed || (e.target as Element).closest('button, summary')) return
      const match = items.find(({ range }) => range && [...range.getClientRects()].some(rect =>
        e.clientX >= rect.left && e.clientX <= rect.right && e.clientY >= rect.top && e.clientY <= rect.bottom))
      if (match) openSaved(match.id)
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(root)
    root.addEventListener('click', click)
    return () => {
      observer.disconnect()
      root.removeEventListener('click', click)
      CSS.highlights?.delete('side-saved')
      CSS.highlights?.delete('side-current')
    }
  }, [ids, active, lines, partial])
  return <div ref={marks} className="side-marks">
    {chats.map(chat => <button key={chat.id} className={'side-mark' + (chat.unread ? ' unread-reply' : '')}
      aria-pressed={chat.id === active} title={'Open side chat: ' + chat.side.text} onClick={() => open(chat.id)}>
      {chat.question ? <MessageCircleQuestionMark/> : chat.running ? <LoaderCircle className="spin"/> : <MessageCircle/>}
    </button>)}
  </div>
}
