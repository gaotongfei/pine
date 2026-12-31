import { existsSync, realpathSync } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import { pi } from './sdk.js'

function inside(root: string, path: string) {
  const rel = relative(root, path)
  return rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}

// Pi's cwd resolves relative names; it isn't an access boundary. Pass only the checked
// absolute target to the SDK, including for grep/find's search root and ls's default path.
export function projectFileTools(cwd: string): ToolDefinition[] {
  const root = realpathSync(cwd)
  async function target(input: string) {
    const path = input.startsWith('file://') ? fileURLToPath(input)
      : input === '~' || input.startsWith('~/') ? resolve(homedir(), input.slice(2)) : resolve(root, input)
    if (!inside(root, path) && !inside(cwd, path)) throw new Error('Only paths inside this project are allowed.')
    const actual = await realpath(path)
    if (!inside(root, actual)) throw new Error('Only paths inside this project are allowed.')
    const stat = await lstat(actual)
    if (!stat.isFile() && !stat.isDirectory()) throw new Error('Only regular files and directories are allowed.')
    return actual
  }

  const tools: Omit<ToolDefinition, 'renderCall' | 'renderResult'>[] = [
    pi.createReadToolDefinition(root), pi.createGrepToolDefinition(root), pi.createFindToolDefinition(root),
    // Never follow a directory's child symlinks just to label entries in a listing.
    pi.createLsToolDefinition(root, { operations: { exists: existsSync, stat: lstat, readdir } }),
  ]
  return tools.map(tool => ({
    ...tool,
    async execute(id, args: { path?: string }, signal, update, ctx) {
      const path = await target(args.path ?? '.')
      return tool.execute(id, { ...args, path }, signal, update, ctx)
    },
  }))
}
