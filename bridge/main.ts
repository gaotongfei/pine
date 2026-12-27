import { createInterface } from 'node:readline'
import type { API, Update } from '../shared/protocol.js'

function send(value: object) {
  process.stdout.write('pine:' + JSON.stringify(value) + '\n')
}

// Keep SDK and extension logs separate from the single JSON-lines channel.
console.log = console.error
console.info = console.error
console.debug = console.error

async function main() {
  const sessions = await import('./sessions.js')
  const git = await import('./git.js')
  const handlers: { [K in keyof API]: (input: API[K][0]) => API[K][1] | Promise<API[K][1]> } = {
    list: sessions.list, catalog: sessions.catalog, projects: git.projects,
    history: ({ id, version }) => sessions.history(id, version),
    prompt: input => sessions.prompt(input, (event: Update) => send(event)),
    stop: sessions.stop, git: git.repository, patch: git.patch,
    pullRequest: git.pullRequest, openPullRequest: git.openPullRequest,
    manage: input => git.manage(input, sessions.runningFolders),
  }

  const reader = createInterface({ input: process.stdin, crlfDelay: Infinity })
  reader.on('line', async line => {
    let seq: number | undefined
    try {
      const request = JSON.parse(line)
      seq = request.seq
      const method: keyof API = request.method
      if (!Object.hasOwn(handlers, method)) throw new Error('Unknown Pine request')
      const result = await handlers[method](request.input as never)
      send({ type: 'reply', seq, result })
    } catch (e) {
      send({ type: 'reply', seq, error: e instanceof Error ? e.message : String(e) })
    }
  })
  reader.on('close', () => {
    sessions.shutdown()
    process.exit(0)
  })
}

main().catch(err => {
  send({ type: 'fatal', error: 'Could not load the Pi SDK: ' + String(err) })
  process.exitCode = 1
})
