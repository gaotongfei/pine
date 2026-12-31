import type { MessageSource, Prompt, SideAnchor } from '../shared/protocol'
import type { Task } from './usePine'

export type SideSelection = NonNullable<Prompt['side']>
export type SideTask = Task & { side: SideAnchor }

// Runs are keyed independently for streaming. In history a side chat belongs only to its parent.
export function parentTasks(threads: Record<string, Task>) {
  const parents = { ...threads }
  for (const chat of Object.values(threads)) {
    if (!chat.side) continue
    delete parents[chat.id]
    const { parentId } = chat.side
    const parent = parents[parentId]
    if (!parent || parent.side || parent.cwd !== chat.cwd) continue
    parents[parentId] = { ...parent, sideChats: [...(parent.sideChats ?? []), chat as SideTask] }
  }
  return parents
}

export function matchesSource(anchor: MessageSource, source: MessageSource) {
  if (anchor.messageId && source.messageId) return anchor.messageId === source.messageId
  if (anchor.streamId) return anchor.streamId === source.streamId
  return !anchor.messageId // Legacy saved anchor: only the ordinal and passage are available.
}

export function sameSelection(a: SideAnchor, b: SideAnchor) {
  return a.parentId === b.parentId && a.message === b.message && a.role === b.role && matchesSource(a, b) &&
    a.start === b.start && a.text === b.text
}

export function selectedPassage(parentId: string, root: Element, target: EventTarget | null) {
  const selection = window.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1 || !(target instanceof Element)) return
  const range = selection.getRangeAt(0)
  const element = target.closest<HTMLElement>('[data-chat-role]')
  const role = element?.dataset.chatRole
  if (!element || (role !== 'user' && role !== 'assistant') || !root.contains(element) ||
      !element.contains(range.commonAncestorContainer)) return
  const text = range.toString()
  if (!text.trim()) return
  const before = range.cloneRange()
  before.selectNodeContents(element)
  before.setEnd(range.startContainer, range.startOffset)
  const prefix = before.toString()
  const message = [...root.querySelectorAll('[data-chat-role]')].indexOf(element)
  const { messageId, streamId } = element.dataset
  if (!messageId && !streamId) return
  const side: SideSelection = { parentId, role, message, messageId, streamId, start: prefix.length, text, prefix }
  return { side, copy: selection.toString() }
}

export function passageStart(content: string, { text, start }: SideAnchor) {
  if (content.startsWith(text, start)) return start
  // A streamed Markdown delimiter may disappear when it closes. Never guess among duplicates.
  const match = content.indexOf(text)
  if (match >= 0 && match === content.lastIndexOf(text)) return match
}

// Match rendered characters across inline formatting, links, code and multiple paragraphs.
export function passageRange(element: Element, anchor: SideAnchor) {
  const start = passageStart(element.textContent ?? '', anchor)
  if (start === undefined) return
  const { text } = anchor
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let offset = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const end = offset + (node as Text).length
    if (start >= offset && start < end) range.setStart(node, start - offset)
    if (start + text.length <= end) {
      range.setEnd(node, start + text.length - offset)
      return range
    }
    offset = end
  }
}
