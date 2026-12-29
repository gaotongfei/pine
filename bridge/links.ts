import { isUtf8 } from 'node:buffer'
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { relative, resolve, sep } from 'node:path'
import { promisify } from 'node:util'
import { fileLink, isHtmlPage, webLinkUrl } from '../shared/links.js'
import type { FilePreview } from '../shared/protocol.js'

async function openExternal(...args: string[]) {
  await promisify(execFile)('/usr/bin/open', args, { timeout: 5000 })
}

export async function openWebLink(input: string) {
  const url = webLinkUrl(input)
  if (!url) throw new Error('Invalid web link')
  await openExternal(url)
}

const unavailable = () => { throw new Error('Could not read this file in the current project.') }

async function projectFile(cwd: string, href: string) {
  const link = fileLink(href, cwd)
  if (!link) throw new Error('Only files inside this project can be opened.')
  const root = await realpath(cwd).catch(unavailable)
  const path = await realpath(resolve(root, link.path)).catch(unavailable)
  // Check the actual target, not just the Markdown path: a symlink can leave the worktree.
  if (!path.startsWith(root + sep)) throw new Error('Only files inside this project can be opened.')
  return { root, path, link }
}

async function externalFile(cwd: string, href: string) {
  const file = await projectFile(cwd, href)
  if (!(await lstat(file.path).catch(unavailable)).isFile()) throw new Error('Only regular files inside this project can be opened.')
  return file
}

export async function revealProjectFile(cwd: string, href: string, launch = openExternal) {
  const { path } = await externalFile(cwd, href)
  await launch('-R', path).catch(() => { throw new Error('Could not show this file in Finder.') })
}

export async function openProjectHtml(cwd: string, href: string, launch = openExternal) {
  const { path, link } = await externalFile(cwd, href)
  // An HTML-named symlink must not launch another file type through macOS.
  if (!isHtmlPage(link) || !isHtmlPage({ path })) {
    throw new Error('Only regular HTML files can be opened externally.')
  }
  await launch(path).catch(() => { throw new Error('Could not open this HTML file.') })
}

export async function readFilePreview(cwd: string, href: string): Promise<FilePreview> {
  const { root, path, link } = await projectFile(cwd, href)
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(unavailable)
  try {
    const stat = await file.stat()
    if (!stat.isFile()) throw new Error('Only regular files can be previewed.')
    const name = relative(root, path)
    if (stat.size > 1024 * 1024) return { path: name, unavailable: 'This file is too large to preview (1 MB limit).' }
    const bytes = Buffer.alloc(stat.size)
    const { bytesRead } = await file.read(bytes)
    if (bytesRead !== stat.size) return unavailable()
    if (bytes.includes(0) || !isUtf8(bytes)) return { path: name, unavailable: 'Pine can only preview UTF-8 text files.' }
    const lines = bytes.toString().replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
    // Limit the number of DOM rows even for small files with many short lines.
    const limit = 1000
    const start = Math.max(0, Math.min((link.line ?? 1) - 1 - limit / 2, lines.length - limit))
    return {
      path: name, line: link.line, firstLine: start + 1,
      totalLines: lines.length, lines: lines.slice(start, start + limit),
    }
  } finally { await file.close() }
}
