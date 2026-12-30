import { useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { panelSize, type Panel } from './panelSize'

function readWidth(key: string) {
  try {
    const width = Number(localStorage.getItem(key))
    if (Number.isFinite(width) && width > 0) return width
  } catch { /* Use the responsive default if storage is unavailable. */ }
}

export function ResizablePanel({ panel, children }: { panel: Panel; children: ReactNode }) {
  const sidebar = panel === 'sidebar'
  const direction = sidebar ? 1 : -1
  const label = sidebar ? 'Session list' : panel === 'side-chat' ? 'Side chat' : 'Files and Git panel'
  const key = `pine.${panel}.width`
  const ref = useRef<HTMLElement>(null)
  const [preferred, setPreferred] = useState(() => readWidth(key))
  const [space, setSpace] = useState(() => ({ viewport: window.innerWidth, available: window.innerWidth }))
  const [drag, setDrag] = useState<{ id: number; startX: number; startWidth: number; width: number }>()

  useLayoutEffect(() => {
    const parent = ref.current!.parentElement!
    const measure = () => setSpace({ viewport: window.innerWidth, available: parent.clientWidth })
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    measure()
    return () => observer.disconnect()
  }, [])

  const size = (value?: number) => panelSize(panel, space.viewport, space.available, value)
  const { min, max, width, overlay } = size(drag?.width ?? preferred)

  function save(value?: number) {
    const next = value === undefined ? undefined : size(value).width
    setPreferred(next)
    try {
      if (next === undefined) localStorage.removeItem(key)
      else localStorage.setItem(key, String(next))
    } catch { /* Resizing still works without storage. */ }
  }

  function resize(e: PointerEvent) {
    if (drag?.id !== e.pointerId) return
    const next = drag.startWidth + direction * (e.clientX - drag.startX)
    if (e.type === 'pointerup') {
      if (next !== drag.startWidth) save(next)
      setDrag(undefined)
    } else setDrag({ ...drag, width: next })
  }

  return <aside ref={ref} id={panel} className={panel + (overlay ? ' overlay' : '')} style={{ width }}>
    {children}
    <div className="panel-divider" role="separator" tabIndex={0} aria-orientation="vertical"
      aria-label={label} aria-controls={panel} aria-valuemin={min} aria-valuemax={max} aria-valuenow={width}
      aria-valuetext={`${width} pixels`} title="Drag to resize · Double-click to reset"
      onPointerDown={e => {
        if (e.button !== 0 || !e.isPrimary) return
        e.preventDefault()
        e.currentTarget.setPointerCapture(e.pointerId)
        setDrag({ id: e.pointerId, startX: e.clientX, startWidth: width, width })
      }}
      onPointerMove={resize} onPointerUp={resize}
      onLostPointerCapture={() => setDrag(undefined)}
      onDoubleClick={() => save()}
      onKeyDown={e => {
        switch (e.key) {
          case 'ArrowLeft': save(width - direction * 16); break
          case 'ArrowRight': save(width + direction * 16); break
          case 'Home': save(min); break
          case 'End': save(max); break
          default: return
        }
        e.preventDefault()
      }}/>
  </aside>
}
