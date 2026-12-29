// Web links never accept local files or app schemes.
export function webLinkUrl(value: unknown) {
  if (typeof value !== 'string' || !/^https?:\/\/[^/]/i.test(value) || /[\\\x00-\x20\x7f]/.test(value)) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password) return url.href
  } catch { return }
}

// Accept Markdown paths with GitHub line anchors or editor-style :line[:column] suffixes.
export function fileLink(value: unknown, cwd?: string) {
  if (typeof value !== 'string' || value.length > 8192) return
  const match = /^([^:#?]+)(?:#L([1-9]\d*)(?:-L?[1-9]\d*)?|:([1-9]\d*)(?::[1-9]\d*)?)?$/i.exec(
    value.replace(/^file:\/\/(?=\/)/i, ''))
  if (!match || (match[3] && !/[./]/.test(match[1]))) return
  const line = Number(match[2] || match[3]) || undefined
  if (line && !Number.isSafeInteger(line)) return
  let path: string
  try { path = decodeURIComponent(match[1]) } catch { return }
  if (/[\\:\x00-\x1f\x7f]/.test(path) || path.includes('//') || path.split('/').includes('..') || path.endsWith('/')) return
  if (cwd && path.startsWith('/')) {
    const prefix = cwd.endsWith('/') ? cwd : cwd + '/'
    if (!path.startsWith(prefix)) return
    path = path.slice(prefix.length)
  }
  return { path, line }
}

// Explicit line references still belong in the source viewer.
export function isHtmlPage({ path, line }: { path: string; line?: number }) {
  return line === undefined && /\.html?$/i.test(path)
}
