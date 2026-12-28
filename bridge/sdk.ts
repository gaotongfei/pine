import { readFileSync, realpathSync } from 'node:fs'
import { createRequire, findPackageJSON } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

// Rust selects one immutable SDK directory for the bridge and all its workers.
// Only direct development/test imports run without arguments.
const dir = realpathSync(process.argv[2] || resolve(import.meta.dirname, '../../node_modules/@earendil-works/pi-coding-agent'))
const npm = process.argv[3]
export const sdkArgs = [dir, npm || '']
const manifest = join(dir, 'package.json')
const pkg = JSON.parse(readFileSync(manifest, 'utf8'))
if (npm && pkg.engines?.node) {
  const semver = createRequire(import.meta.url)(join(npm, 'node_modules/semver'))
  if (!semver.satisfies(process.versions.node, pkg.engines.node)) {
    throw new Error(`Pi ${pkg.version} requires Node.js ${pkg.engines.node}. Pine includes ${process.version}. Update Pine first.`)
  }
}

// Resolve dependencies from the selected agent, including nested global npm installs.
function dependencyEntry(name: string, subpath = '.') {
  const file = findPackageJSON(`@earendil-works/${name}`, pathToFileURL(manifest))
  if (!file) throw new Error(`Pi is missing its ${name} dependency.`)
  const dependency = JSON.parse(readFileSync(file, 'utf8'))
  const entry = dependency.exports?.[subpath] ?? (subpath === '.' ? dependency.main : undefined)
  return pathToFileURL(join(dirname(file), entry?.import ?? entry)).href
}

export const pi: typeof import('@earendil-works/pi-coding-agent') =
  await import(pathToFileURL(join(dir, pkg.exports?.['.']?.import ?? pkg.main)).href)
export const ai: typeof import('@earendil-works/pi-ai/models') =
  await import(dependencyEntry('pi-ai', './models'))
export const mcp: typeof import('@earendil-works/pi-mcp') =
  await import(dependencyEntry('pi-mcp'))

if (pi.VERSION !== pkg.version || [
  pi.createAgentSession, pi.createExtensionRuntime, pi.getAgentDir, pi.ProjectTrustStore,
  pi.SettingsManager?.create, pi.SettingsManager?.inMemory, pi.SessionManager?.listAll,
  pi.SessionManager?.create, pi.SessionManager?.open, pi.AgentSession?.prototype?.prompt,
  pi.AgentSession?.prototype?.bindExtensions, pi.AgentSession?.prototype?.getActiveToolNames,
  pi.AgentSession?.prototype?.subscribe, pi.AgentSession?.prototype?.abort, pi.AgentSession?.prototype?.dispose,
  pi.ModelRuntime?.create, pi.ModelRuntime?.prototype?.refresh, pi.ModelRuntime?.prototype?.getAvailable,
  pi.ModelRuntime?.prototype?.getModel, pi.ModelRuntime?.prototype?.completeSimple,
  pi.ModelRuntime?.prototype?.getProviders, pi.ModelRuntime?.prototype?.getProviderAuthStatus,
  pi.ModelRuntime?.prototype?.login, pi.ModelRuntime?.prototype?.logout, pi.ModelRuntime?.prototype?.isUsingOAuth,
  pi.CredentialSynchronizationError, pi.SettingsManager?.prototype?.getOrCreateDeviceId,
  pi.ModelRuntime?.prototype?.dispose, ai.getSupportedThinkingLevels,
  mcp.McpClient, mcp.StreamableHttpTransport,
].some(fn => typeof fn !== 'function')) {
  throw new Error(`Pi ${pkg.version} does not provide the SDK features Pine needs.`)
}
