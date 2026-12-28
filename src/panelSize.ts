export type Panel = 'sidebar' | 'git-panel'

export function panelSize(panel: Panel, windowWidth: number, available: number, preferred?: number) {
  const compact = windowWidth <= 1100
  const sidebar = panel === 'sidebar'
  const initial = sidebar ? (compact ? 227 : 254) : (compact ? 355 : 340)
  const min = sidebar ? 200 : 260
  // Leave room for the chat, or just a strip of it when the Git panel overlays it.
  const limit = sidebar ? Math.min(480, Math.floor(windowWidth * .4)) : available - (compact ? 48 : 400)
  const max = Math.max(min, limit)
  const width = Math.min(max, Math.max(min, Math.round(preferred ?? initial)))
  return { min, max, width, overlay: !sidebar && compact }
}
