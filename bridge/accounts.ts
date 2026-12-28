import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { AuthInteraction } from '@earendil-works/pi-ai'
import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import type { AccountChange, AccountProvider, API, LoginUpdate } from '../shared/protocol.js'
import { pi } from './sdk.js'

export function accountProviders(runtime: ModelRuntime): AccountProvider[] {
  return runtime.getProviders().map(({ id, name, auth }) => {
    const { configured, source } = runtime.getProviderAuthStatus(id)
    const stored = source === 'stored'
    const status = stored ? !configured ? 'Needs attention' : runtime.isUsingOAuth(id) ? 'Signed in' : 'Saved key'
      : !configured ? undefined : source === 'environment' ? 'Environment' : 'Pi configuration'
    return {
      id, name, status, stored,
      oauth: auth.oauth?.loginLabel ?? auth.oauth?.name,
      apiKey: auth.apiKey?.login ? auth.apiKey.name : undefined,
    }
  }).filter(p => p.status || p.oauth || p.apiKey)
}

interface Login {
  state: LoginUpdate
  controller: AbortController
  urls: string[]
  resolve?: (value: string) => void
}

// One interactive request stays pending until Pi finishes, including credential writes.
// This also prevents a runtime switch from retiring a browser callback listener.
export class Accounts {
  private current?: Login

  constructor(private send: (event: LoginUpdate) => void, private getDeviceId: () => string,
    private openBrowser: (url: string) => Promise<unknown> = url => promisify(execFile)('/usr/bin/open', [url], { timeout: 5000 })) {}

  async change({ id, provider, method }: AccountChange) {
    if (this.current) throw new Error('Finish the current sign-in first.')
    const login: Login = { state: { type: 'login', id }, controller: new AbortController(), urls: [] }
    this.current = login
    const { signal } = login.controller
    let runtime: ModelRuntime | undefined
    try {
      runtime = await pi.ModelRuntime.create({ signal })
      if (signal.aborted) return false
      const entry = accountProviders(runtime).find(p => p.id === provider)
      if (!entry || entry.stored !== (method === 'disconnect')) {
        throw new Error('Account details changed. Refresh models in Settings and try again.')
      }
      try {
        if (method === 'disconnect') await runtime.logout(provider, { signal })
        else await runtime.login(provider, method, this.interaction(login), { getDeviceId: this.getDeviceId, agentName: 'Pine' })
      } catch (e) {
        // Pi may have saved the credential before its local availability check failed.
        if (e instanceof pi.CredentialSynchronizationError) return true
        if (signal.aborted) return false
        // SDK errors can include tokens, pasted input or provider response bodies.
        if (method === 'disconnect') throw new Error('Could not remove the saved credential. Check Pi’s account settings.')
        if (e instanceof Error && /port .*in use/i.test(e.message)) throw new Error('The sign-in port is busy. Close other pending logins and retry.')
        throw new Error('Could not connect. Check your connection and sign-in details, then try again.')
      }
      return true
    } finally {
      this.current = undefined
      login.controller.abort()
      await runtime?.dispose()
    }
  }

  cancel(id = this.current?.state.id) {
    if (this.current?.state.id === id) this.current?.controller.abort()
  }

  answer({ id, step, value }: API['answerLogin'][0]) {
    const login = this.current
    const prompt = login?.state.prompt
    if (!login?.resolve || login.state.id !== id || !prompt || prompt.step !== step) throw new Error('This sign-in step has expired.')
    const input = value.trim()
    if (prompt.type === 'select' && !prompt.options.some(o => o.id === input)) throw new Error('Choose a sign-in method.')
    if (!input && prompt.type !== 'text') throw new Error('Enter a value to continue.')
    // Pi interprets !commands and $variables in stored keys. This field accepts literal keys only.
    if (prompt.type === 'secret' && /^!|\$\{?[a-z_]/i.test(input)) throw new Error('Paste the key itself, not a command or variable.')
    login.resolve(input)
    login.resolve = undefined
  }

  async open({ id, index }: API['openLoginLink'][0]) {
    const login = this.current
    const url = login?.state.id === id && Number.isInteger(index) && login.urls[index]
    if (!url) throw new Error('This sign-in link has expired.')
    try { await this.openBrowser(url) }
    catch { throw new Error('Could not open your default browser. Check your browser settings and retry.') }
  }

  private interaction(login: Login): AuthInteraction {
    const { state, controller, urls } = login
    const { signal } = controller
    let step = 0
    const update = (changes: Partial<LoginUpdate>) => {
      if (signal.aborted) return
      Object.assign(state, changes)
      this.send({ ...state })
    }
    // Only open HTTPS links supplied by this SDK interaction. The UI gets a label and index.
    function link(raw: string, label?: string) {
      const url = new URL(raw)
      if (url.protocol !== 'https:' || url.username || url.password) throw new Error('Invalid sign-in link')
      return { label: label || url.host, index: urls.push(url.href) - 1 }
    }
    return {
      signal,
      prompt: async ({ signal: local, ...prompt }) => {
        const pending = local ? AbortSignal.any([signal, local]) : signal
        pending.throwIfAborted()
        let abort: () => void
        try {
          return await new Promise<string>((resolve, reject) => {
            abort = () => reject(pending.reason)
            pending.addEventListener('abort', abort, { once: true })
            login.resolve = resolve
            update({ prompt: { ...prompt, step: ++step }, progress: undefined })
          })
        } finally {
          pending.removeEventListener('abort', abort!)
          login.resolve = undefined
          update({ prompt: undefined })
        }
      },
      notify: event => {
        if (signal.aborted) return
        if (event.type === 'auth_url') {
          const browser = { ...link(event.url), instructions: event.instructions }
          update({ browser, progress: undefined })
          // Leave a retry button even if Launch Services fails to open the first time.
          void this.open({ id: state.id, index: browser.index }).catch(() => {})
        } else if (event.type === 'device_code') {
          const target = event.verificationUriComplete ?? event.verificationUri
          update({ browser: { ...link(target), code: event.userCode }, progress: undefined })
        } else if (event.type === 'info') {
          update({ info: { message: event.message, links: event.links?.map(l => link(l.url, l.label)) ?? [] } })
        } else if (event.type === 'progress') update({ progress: event.message, browser: undefined })
      },
    }
  }
}
