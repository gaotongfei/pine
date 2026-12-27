import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Development uses the pinned npm dependency. The small .app reuses Pi's
// managed installation rather than shipping another Node and SDK tree.
function sdkRoot() {
  const local = resolve(import.meta.dirname, '../../node_modules/@earendil-works')
  if (existsSync(join(local, 'pi-coding-agent'))) return local
  const install = join(homedir(), '.pi/agent/install')
  const version = readFileSync(join(install, 'current-version'), 'utf8').trim()
  if (!/^[0-9][\w.-]*$/.test(version)) throw new Error('Invalid Pi installation')
  return join(install, 'releases', version, 'node_modules/@earendil-works')
}

const root = sdkRoot()
export const pi: typeof import('@earendil-works/pi-coding-agent') =
  await import(pathToFileURL(join(root, 'pi-coding-agent/dist/index.js')).href)
export const ai: typeof import('@earendil-works/pi-ai/models') =
  await import(pathToFileURL(join(root, 'pi-ai/dist/models.js')).href)
export const mcp: typeof import('@earendil-works/pi-mcp') =
  await import(pathToFileURL(join(root, 'pi-mcp/dist/index.js')).href)
