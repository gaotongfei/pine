import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { API, FilePreview } from '../shared/protocol'
import { request } from './bridge'
import { reason } from './usePine'

// Keep the code rows stable while a reply streams or the composer changes.
export const FileViewer = memo(function FileViewer({ file }: { file: API['previewFile'][0] }) {
  const [preview, setPreview] = useState<FilePreview>()
  const [error, setError] = useState('')
  const target = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    let stale = false
    setPreview(undefined)
    setError('')
    request('previewFile', file).then(result => {
      if (!stale) setPreview(result)
    }).catch(e => { if (!stale) setError(reason(e)) })
    return () => { stale = true }
  }, [file])
  useLayoutEffect(() => {
    target.current?.scrollIntoView({ block: 'center', inline: 'nearest' })
  }, [preview])

  if (error) return <div className="panel-body error" role="alert">{error}</div>
  if (!preview) return <div className="hint" role="status">Loading file…</div>
  const { path, line, firstLine, totalLines, lines } = preview
  return <>
    <div className="file-caption">
      <code className="truncate" title={path}>{path}</code>
      {line && <span className="mint">:{line}</span>}
    </div>
    {line && line > totalLines && <div className="hint" role="status">Line {line} is past the end of this file.</div>}
    <pre className="file-source" tabIndex={0} aria-label={path}><code>{lines.map((text, i) => {
      const number = firstLine + i
      const selected = number === line
      return <span key={number} data-line={number} ref={selected ? target : undefined}
        aria-current={selected ? 'location' : undefined}>{text}</span>
    })}</code></pre>
    <div className="file-status">Read only · {lines.length === totalLines ? `${totalLines} ${totalLines === 1 ? 'line' : 'lines'}` :
      `Lines ${firstLine}–${firstLine + lines.length - 1} of ${totalLines}`}</div>
  </>
})
