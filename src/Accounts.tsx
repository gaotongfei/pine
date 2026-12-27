import { ExternalLink, LoaderCircle, Search, UserRound } from 'lucide-react'
import { useRef, useState } from 'react'
import type { AccountChange, AccountProvider, LoginUpdate } from '../shared/protocol'
import { request } from './bridge'
import { Close, CopyText, Dialog } from './common'
import { reason, type Pine } from './usePine'

export function Accounts({ pine, connect }: { pine: Pine; connect: () => void }) {
  const { runtime, catalog } = pine
  const [removing, setRemoving] = useState<AccountProvider>()
  const [error, setError] = useState('')
  const running = pine.sessions.some(t => t.running)
  const busy = running || !!runtime.changing || !!runtime.login
  if (!catalog || runtime.fatal) return null

  async function disconnect(provider: string) {
    setError('')
    try {
      await runtime.changeAccount({ id: crypto.randomUUID(), provider, method: 'disconnect' })
      setRemoving(undefined)
    } catch (e) { setError(reason(e)) }
  }

  return <section className="accounts">
    <div className="row"><UserRound/><strong>AI Accounts</strong>
      <button className="btn push" disabled={busy} onClick={connect}>Connect account</button>
    </div>
    {catalog.providers.filter(p => p.status).map(p => <div className="row" key={p.id}>
      <span className="truncate">{p.name}</span><small>{p.status}</small>
      {p.stored && <button className="btn push" disabled={busy} onClick={() => setRemoving(p)}>Disconnect</button>}
    </div>)}
    {removing ? <>
      <p>Remove the saved {removing.name} credential from both Pine and the Pi CLI? This won’t cancel your subscription.</p>
      <div className="row">
        <button className="btn push" disabled={!!runtime.login} onClick={() => setRemoving(undefined)}>Cancel</button>
        <button className="btn danger" disabled={busy} onClick={() => disconnect(removing.id)}>Remove credential</button>
      </div>
    </> : <p>{running ? 'Wait for running agents to finish before changing accounts.' : 'Pine and the Pi CLI share saved credentials. Keys from your environment or Pi configuration are managed there.'}</p>}
    {error && <div className="error" role="alert">{error}</div>}
  </section>
}

function LoginStep({ login, onError }: { login: LoginUpdate; onError: (message: string) => void }) {
  const { id, prompt, browser, info, progress } = login
  function open(index: number) {
    onError('')
    request('openLoginLink', { id, index }).catch(e => onError(reason(e)))
  }
  function answer(step: number, value: string) {
    onError('')
    request('answerLogin', { id, step, value }).catch(e => onError(reason(e)))
  }
  return <div className="login-step">
    {info && <p>{info.message} {info.links.map(l =>
      <button key={l.index} className="mint" onClick={() => open(l.index)}>{l.label}<ExternalLink/></button>)}</p>}
    {browser && <>
      {browser.code ? <>
        <p>Enter this code in your browser to finish signing in:</p>
        <div className="row"><code>{browser.code}</code><CopyText text={browser.code}/></div>
      </> : !prompt && <p>{browser.instructions || 'Finish signing in using your browser.'}</p>}
      <button className="btn" onClick={() => open(browser.index)}>Open {browser.label}<ExternalLink/></button>
    </>}
    {prompt && !progress && (prompt.type === 'select' ? <>
      <p>{prompt.message}</p>
      {prompt.options.map(o => <button key={o.id} className="option" onClick={() => answer(prompt.step, o.id)}>
        <span>{o.label}{o.description && <small>{o.description}</small>}</span>
      </button>)}
    </> : <form key={prompt.step} autoComplete="off" onSubmit={e => {
      e.preventDefault()
      const input = e.currentTarget.querySelector('input')!
      answer(prompt.step, input.value)
      input.value = ''
    }}>
      <label htmlFor="login-answer">{prompt.message}</label>
      <div className="row">
        <input id="login-answer" autoFocus required={prompt.type !== 'text'} placeholder={prompt.placeholder}
          type={prompt.type === 'text' ? 'text' : 'password'} autoComplete="off" autoCorrect="off" spellCheck={false}/>
        <button className="btn solid">Continue</button>
      </div>
    </form>)}
    {(!prompt || progress) && <p role="status" className="row"><LoaderCircle className="spin"/>{progress || (browser ? 'Waiting for sign-in…' : 'Connecting…')}</p>}
  </div>
}

export function ConnectAccount({ pine, close }: { pine: Pine; close: () => void }) {
  const { login, changeAccount } = pine.runtime
  const [filter, setFilter] = useState('')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const pending = useRef<string | null>(null)
  const providers = (pine.catalog?.providers ?? []).filter(p => !p.stored && (p.oauth || p.apiKey)
    && [p.id, p.name, p.oauth, p.apiKey].join(' ').toLowerCase().includes(filter.trim().toLowerCase()))
    .sort((a, b) => Number(!!b.oauth) - Number(!!a.oauth) || a.name.localeCompare(b.name))

  async function start(p: AccountProvider, method: AccountChange['method']) {
    if (pending.current) return
    const id = crypto.randomUUID()
    pending.current = id
    setName(p.name)
    setError('')
    try {
      const changed = await changeAccount({ id, provider: p.id, method })
      if (changed && pending.current === id) close()
    } catch (e) { setError(reason(e)) }
    finally { pending.current = null }
  }
  function dismiss() {
    if (pending.current) void request('cancelLogin', pending.current).catch(() => {})
    pending.current = null
    close()
  }

  return <Dialog label="Connect an AI account" close={dismiss}>
    <div className="dialog-heading">{login ? name : 'Connect an AI account'}<Close onClick={dismiss}/></div>
    {login ? <LoginStep login={login} onError={setError}/> : <>
      <div className="search-input"><Search/><input autoFocus placeholder="Find a provider or subscription…"
        value={filter} onChange={e => setFilter(e.target.value)}/></div>
      <div className="search-results providers">
        {providers.map(p => <div className="row" role="group" aria-label={p.name} key={p.id}>
          <span className="truncate">{p.name}{p.oauth && p.oauth !== p.name && <small>{p.oauth}</small>}</span>
          <span className="push"/>
          {p.oauth && <button className="btn" onClick={() => start(p, 'oauth')}>Sign in</button>}
          {p.apiKey && <button className="btn" title={p.apiKey} onClick={() => start(p, 'api_key')}>API key</button>}
        </div>)}
        {!providers.length && <div className="hint">No matching providers. Manage saved accounts in Settings.</div>}
      </div>
    </>}
    {error && <div className="hint error" role="alert">{error}</div>}
    <div className="dialog-foot">Pi saves credentials for both Pine and the Pi CLI.
      {login && <button className="btn push" onClick={dismiss}>Cancel</button>}
    </div>
  </Dialog>
}
