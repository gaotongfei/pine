import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FolderOpen } from 'lucide-react'
import type { FilePreview, FileRequest } from '../shared/protocol'
import { request } from './bridge'
import { reason } from './usePine'

export function ShowInFinder({ file, iconOnly }: { file: FileRequest; iconOnly?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function reveal() {
    setBusy(true)
    setError('')
    try { await request('revealFile', file) }
    catch (e) { setError(reason(e)) }
    finally { setBusy(false) }
  }
  return <>
    <button className={iconOnly ? 'icon' : 'btn'} title="Show in Finder" aria-label="Show in Finder"
      disabled={busy} onClick={reveal}><FolderOpen/>{!iconOnly && 'Show in Finder'}</button>
    {error && <span className="error" role="alert">{error}</span>}
  </>
}

// Keep the code rows stable while a reply streams or the composer changes.
export const FileViewer = memo(function FileViewer({ file }: { file: FileRequest }) {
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
  const caption = <div className="file-caption">
    <code className="truncate" title={preview.path}>{preview.path}</code>
    {'line' in preview && preview.line && <span className="mint">:{preview.line}</span>}
  </div>
  if ('unavailable' in preview) return <>
    {caption}
    <div className="file-unavailable">
      <span role="status">{preview.unavailable}</span>
      <ShowInFinder file={file}/>
    </div>
  </>
  const { path, line, firstLine, totalLines, lines } = preview
  return <>
    {caption}
    {line && line > totalLines && <div className="hint" role="status">Line {line} is past the end of this file.</div>}
    <pre className="file-source" tabIndex={0} aria-label={path}><code>{lines.map((text, i) => {
      const number = firstLine + i
      const selected = number === line
      return <span key={number} data-line={number} ref={selected ? target : undefined}
        aria-current={selected ? 'location' : undefined}>{text}</span>
    })}</code></pre>
    <div className="file-status">
      <span>Read only · {lines.length === totalLines ? `${totalLines} ${totalLines === 1 ? 'line' : 'lines'}` :
        `Lines ${firstLine}–${firstLine + lines.length - 1} of ${totalLines}`}</span>
      <ShowInFinder file={file}/>
    </div>
  </>
})
