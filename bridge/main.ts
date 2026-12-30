import { createInterface } from 'node:readline'
import type { API, Catalog, Update } from '../shared/protocol.js'
import { openWebLink } from './links.js'
import { readArchive, updateArchive } from './sessionArchive.js'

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
  const { openPullRequest } = await import('./pullRequests.js')
  const { Accounts } = await import('./accounts.js')
  const accounts = new Accounts(send, sessions.getDeviceId)
  // Exercise the real SDK and cached provider data before Rust commits a switch.
  // Hand the result to the UI once, without a second credential lookup.
  let initial: Catalog | undefined = await sessions.catalog()
  const handlers: { [K in keyof API]: (input: API[K][0]) => API[K][1] | Promise<API[K][1]> } = {
    list: sessions.list, readArchive, updateArchive, projects: git.projects,
    catalog: mode => {
      const cached = initial
      initial = undefined
      return !mode && cached ? cached : sessions.catalog(mode)
    },
    account: input => {
      if (sessions.agentsRunning()) throw new Error('Wait for running agents to finish before changing accounts.')
      initial = undefined
      return accounts.change(input)
    },
    answerLogin: input => accounts.answer(input),
    openLoginLink: input => accounts.open(input),
    cancelLogin: id => accounts.cancel(id),
    history: ({ id, version }) => sessions.history(id, version),
    openWebLink, openHtmlFile: sessions.openHtmlFile,
    previewFile: sessions.previewFile, revealFile: sessions.revealFile,
    prompt: input => sessions.prompt(input, (event: Update) => send(event)),
    answer: sessions.answer, stop: sessions.stop, git: git.repository, patch: git.patch,
    previewCommit: sessions.previewCommit, generateCommitMessage: sessions.generateCommitMessage, quickCommit: sessions.quickCommit,
    pushStatus: sessions.pushStatus, pushBranch: sessions.pushBranch,
    pullRequest: sessions.lookupPullRequest, openPullRequest,
    generatePullRequest: sessions.generatePullRequest, createPullRequest: sessions.createPullRequest,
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
  reader.on('close', async () => {
    accounts.cancel()
    await sessions.shutdown()
    process.exit(0)
  })
  send({ type: 'ready', version: initial.version })
}

main().catch(err => {
  send({ type: 'fatal', error: 'Could not load the Pi SDK: ' + String(err) })
  process.exitCode = 1
})
