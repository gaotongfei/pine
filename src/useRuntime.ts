import { useEffect, useRef, useState } from 'react'
import type { AccountChange, Catalog, LoginUpdate, Update } from '../shared/protocol'
import { checkPi, connect, request, type RuntimeAction, type RuntimeStatus } from './bridge'

const reason = (e: unknown) => e instanceof Error ? e.message : String(e)
const hour = 3_600_000

export function useRuntime(update: (event: Update) => void, history: () => Promise<void>) {
  const [status, setStatus] = useState<RuntimeStatus>()
  const [changing, setChanging] = useState<RuntimeAction | null>('start')
  const [fatal, setFatal] = useState('')
  const [message, setMessage] = useState('')
  const [automatic, setAutomatic] = useState(localStorage.checkPi !== 'off')
  const [latest, setLatest] = useState<{ version: string; newer: boolean; current: string | null }>()
  const [checking, setChecking] = useState(false)
  const [catalog, setCatalog] = useState<Catalog>()
  const [refreshing, setRefreshing] = useState(false)
  const refreshingRef = useRef<symbol | null>(null)
  const [login, setLogin] = useState<LoginUpdate>()
  const current = status?.version ?? null
  const available = latest?.current === current ? latest : undefined

  async function check(manual = false) {
    if (manual) setMessage('')
    setChecking(true)
    try {
      const [version, newer] = await checkPi(current)
      setLatest({ version, newer, current })
    } catch (e) {
      if (manual) setMessage(reason(e))
    } finally { setChecking(false) }
  }

  async function models(mode: 'background' | 'refresh' | null) {
    // A fresh account snapshot supersedes any refresh started with the old credentials.
    if (mode && refreshingRef.current) return
    const token = Symbol()
    refreshingRef.current = token
    setRefreshing(true)
    try {
      const result = await request('catalog', mode)
      if (refreshingRef.current !== token) return
      setCatalog(result)
      if (mode === 'refresh') setMessage(result.warning ?? '')
    } catch (e) {
      if (mode !== 'background' && refreshingRef.current === token) setMessage(reason(e))
    } finally {
      if (refreshingRef.current === token) {
        refreshingRef.current = null
        setRefreshing(false)
      }
    }
  }

  async function changeAccount(input: AccountChange) {
    setLogin({ type: 'login', id: input.id })
    try {
      const changed = await request('account', input)
      if (changed) {
        await models(null)
        if (input.method !== 'disconnect') void models('background')
      }
      return changed
    } finally { setLogin(undefined) }
  }

  async function change(action: RuntimeAction) {
    setChanging(action)
    setMessage('')
    try {
      const next = await connect(action, action === 'install' ? available?.version : undefined, event => {
        if (event.type === 'login') setLogin(current => current?.id === event.id ? event : current)
        else update(event)
      }, setFatal)
      setFatal('')
      setCatalog(undefined)
      setMessage(next.notice ?? '')
      if (next.version) await models(null)
      setStatus(next)
      if (next.version) await history()
    } catch (e) {
      if (action === 'start') setFatal(reason(e))
      else setMessage(reason(e))
    } finally { setChanging(null) }
  }

  useEffect(() => { void change('start') }, [])
  useEffect(() => {
    if (!automatic || !status) return
    void check()
    const timer = window.setInterval(() => void check(), 24 * hour)
    return () => window.clearInterval(timer)
  }, [automatic, status])
  useEffect(() => {
    if (!status?.version || fatal) return
    const background = () => void models('background')
    background()
    const timer = window.setInterval(background, 4 * hour)
    window.addEventListener('online', background)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('online', background)
    }
  }, [status, fatal])

  return {
    status, changing, fatal, message, change, checking, check: () => check(true), automatic,
    latest: available,
    catalog, refreshing, refreshModels: () => models('refresh'), login, changeAccount,
    toggleChecks() {
      localStorage.checkPi = automatic ? 'off' : 'on'
      setAutomatic(!automatic)
    },
  }
}
