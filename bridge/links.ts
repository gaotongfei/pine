import { isUtf8 } from 'node:buffer'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { fileLink, webLinkUrl } from '../shared/links.js'
import type { FilePreview } from '../shared/protocol.js'

export async function openWebLink(input: string) {
  const url = webLinkUrl(input)
  if (!url) throw new Error('Invalid web link')
  await promisify(execFile)('/usr/bin/open', [url], { timeout: 5000 })
}

export async function readFilePreview(cwd: string, href: string): Promise<FilePreview> {
  const link = fileLink(href, cwd)
  if (!link) throw new Error('Only files inside this project can be previewed.')
  const unavailable = () => { throw new Error('Could not read this file in the current project.') }
  const root = await realpath(cwd).catch(unavailable)
  const path = await realpath(resolve(root, link.path)).catch(unavailable)
  // Check the actual target, not just the Markdown path: a symlink can leave the worktree.
  if (!path.startsWith(root + sep)) throw new Error('Only files inside this project can be previewed.')
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(unavailable)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('Only regular files can be previewed.')
    if (stat.size > 1024 * 1024) throw new Error('This file is too large to preview (1 MB limit).')
    const bytes = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== stat.size) return unavailable()
    if (bytes.includes(0) || !isUtf8(bytes)) throw new Error('Only UTF-8 text files can be previewed.')
    const lines = bytes.toString().replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
    // Limit the number of DOM rows even for small files with many short lines.
    const limit = 1000
    const start = Math.max(0, Math.min((link.line ?? 1) - 1 - limit / 2, lines.length - limit))
    return {
      path: relative(root, path), line: link.line, firstLine: start + 1,
      totalLines: lines.length, lines: lines.slice(start, start + limit),
    }
  } finally { await file.close() }
}
