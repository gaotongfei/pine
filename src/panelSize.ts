export type Panel = 'sidebar' | 'git-panel' | 'side-chat'

export function panelSize(panel: Panel, windowWidth: number, available: number, preferred?: number) {
  const sideChat = panel === 'side-chat'
  const compact = sideChat ? available < 750 : windowWidth <= 1100
  const sidebar = panel === 'sidebar'
  const initial = sideChat ? 410 : sidebar ? (compact ? 227 : 254) : (compact ? 355 : 340)
  const min = sideChat ? 350 : sidebar ? 200 : 260
  // Leave room for the chat, or just a strip of it when a right panel overlays it.
  const limit = sidebar ? Math.min(480, Math.floor(windowWidth * .4)) : available - (compact ? 48 : 400)
  const max = Math.max(min, limit)
  const width = Math.min(max, Math.max(min, Math.round(preferred ?? initial)))
  return { min, max, width, overlay: !sidebar && compact }
}
