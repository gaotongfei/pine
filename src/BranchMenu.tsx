import { useRef, useState } from 'react'
import { Check, ChevronDown, Folder, GitBranch } from 'lucide-react'
import type { Repository } from '../shared/protocol'
import { useCopyText } from './common'
import { reason } from './usePine'

export function BranchMenu({ repo: { branch, root }, onError }: { repo: Repository; onError: (message: string) => void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const { copied, copy } = useCopyText()
  const detached = branch === 'Detached HEAD'

  function close() {
    setOpen(false)
    trigger.current?.focus()
  }
  function choose(text: string) {
    close()
    void copy(text).catch(e => onError('Could not copy to clipboard: ' + reason(e)))
  }

  return <div className="branch-menu" onMouseDown={e => e.preventDefault()}>
    <button ref={trigger} className={'pick' + (open ? ' selected' : '')} title={copied ? 'Copied' : branch}
      aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
      {copied ? <Check className="mint"/> : <GitBranch/>}<span className="truncate">{branch}</span><ChevronDown/>
    </button>
    {open && <div className="popover" role="menu" aria-label="Branch and worktree"
      onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false) }}
      onKeyDown={e => {
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault()
          e.currentTarget.querySelector<HTMLButtonElement>('button:enabled:not(:focus)')?.focus()
        }
      }}>
      <button className="option" role="menuitem" autoFocus={!detached} disabled={detached} title={branch}
        onClick={() => choose(branch)}><GitBranch/>Copy branch name</button>
      <button className="option" role="menuitem" autoFocus={detached} title={root}
        onClick={() => choose(root)}><Folder/>Copy worktree path</button>
    </div>}
  </div>
}
