// Search the rendered words, not Markdown syntax, link targets or tool output.
export function* messageText(transcript: HTMLElement) {
  for (const message of transcript.querySelectorAll('[data-message-text]')) {
    const walker = document.createTreeWalker(message, NodeFilter.SHOW_TEXT)
    const nodes: Text[] = []
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest('.error')) nodes.push(node as Text)
    }
    yield nodes
  }
}

export function findMatches(messages: Iterable<Text[]>, query: string) {
  const matches: StaticRangeInit[] = []
  if (!query) return matches
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  for (const nodes of messages) {
    // Inline formatting can split one phrase across multiple text nodes.
    const text = nodes.map(node => node.data).join('')
    let part = 0, base = 0
    function point(at: number) {
      while (at >= base + nodes[part].data.length) base += nodes[part++].data.length
      return { node: nodes[part], offset: at - base }
    }
    for (const match of text.matchAll(pattern)) {
      const start = point(match.index)
      const end = point(match.index + match[0].length - 1)
      matches.push({ startContainer: start.node, startOffset: start.offset, endContainer: end.node, endOffset: end.offset + 1 })
    }
  }
  return matches
}

export function highlightMatches(matches: StaticRangeInit[]) {
  if (!CSS.highlights || !matches.length) return
  const highlight = new Highlight()
  for (const match of matches) highlight.add(new StaticRange(match))
  CSS.highlights.set('session-match', highlight)
  return () => { CSS.highlights.delete('session-match') }
}

function rangeOf(match: StaticRangeInit) {
  const range = new Range()
  range.setStart(match.startContainer, match.startOffset)
  range.setEnd(match.endContainer, match.endOffset)
  return range
}

export function highlightCurrent(match: StaticRangeInit) {
  const range = rangeOf(match)
  if (CSS.highlights) {
    CSS.highlights.set('session-current', new Highlight(range))
    return () => { CSS.highlights.delete('session-current') }
  }
  // Native selection steals keystrokes from the field on older WebKit.
  const parent = range.startContainer.parentElement!.closest('pre, table, .transcript')!
  let clear = drawMarkers(parent, range)
  const observer = new ResizeObserver(() => {
    clear()
    clear = drawMarkers(parent, range)
  })
  observer.observe(parent)
  // Content above the match can grow without resizing the scroll panel.
  const conversation = parent.querySelector('.conversation')
  if (conversation) observer.observe(conversation)
  return () => {
    observer.disconnect()
    clear()
  }
}

function drawMarkers(parent: Element, range: Range) {
  const bounds = parent.getBoundingClientRect()
  const markers = Array.from(range.getClientRects(), rect => {
    const marker = document.createElement('span')
    marker.className = 'find-marker'
    marker.style.left = rect.left - bounds.left + parent.scrollLeft + 'px'
    marker.style.top = rect.top - bounds.top + parent.scrollTop + 'px'
    marker.style.width = rect.width + 'px'
    marker.style.height = rect.height + 'px'
    parent.append(marker)
    return marker
  })
  return () => markers.forEach(marker => marker.remove())
}

export function revealMatch(transcript: HTMLElement, match: StaticRangeInit) {
  const range = rangeOf(match)
  const rect = range.getBoundingClientRect()
  const panel = transcript.getBoundingClientRect()
  transcript.scrollTop += rect.top + rect.height / 2 - panel.top - panel.height / 2
  const block = range.startContainer.parentElement?.closest('pre, table')
  if (block && block.scrollWidth > block.clientWidth) {
    const bounds = block.getBoundingClientRect()
    if (rect.left < bounds.left || rect.right > bounds.right) {
      block.scrollLeft += rect.left - bounds.left - bounds.width / 2 + rect.width / 2
    }
  }
}
