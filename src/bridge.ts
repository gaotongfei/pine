import { Channel, invoke } from '@tauri-apps/api/core'
import { isPermissionGranted, requestPermission, sendNotification } from '@tauri-apps/plugin-notification'
import type { API, LoginUpdate, Update } from '../shared/protocol'

let sequence = 0
let disconnected: Error | undefined
const requests = new Map<number, { resolve: (value: never) => void; reject: (e: Error) => void }>()
type Message = Update | LoginUpdate | { type: 'fatal'; error: string } | { type: 'reply'; seq: number; error?: string; result: never }

export type RuntimeAction = 'start' | 'install' | 'rollback'
export interface RuntimeStatus {
  source: 'existing' | 'managed' | 'development' | null
  version: string | null
  rollback: string | null
  notice: string | null
}

export const checkPi = (current: string | null) => invoke<[string, boolean]>('check_pi', { current })

export async function connect(action: RuntimeAction, expected: string | undefined,
  update: (event: Update | LoginUpdate) => void, fatal: (message: string) => void) {
  const events = new Channel<string>()
  events.onmessage = raw => {
    const message: Message = JSON.parse(raw)
    if (message.type === 'fatal') {
      if (disconnected) return
      disconnected = new Error(message.error)
      fatal(message.error)
      for (const req of requests.values()) req.reject(disconnected)
      requests.clear()
    } else if (message.type === 'reply') {
      const req = requests.get(message.seq)
      requests.delete(message.seq)
      if (message.error) req?.reject(new Error(message.error))
      else req?.resolve(message.result)
    } else {
      update(message)
    }
  }
  const status = await invoke<RuntimeStatus>('change_runtime', { action, expected, events })
  if (status.version) disconnected = undefined
  return status
}

export function request<K extends keyof API>(method: K, input: API[K][0]): Promise<API[K][1]> {
  return new Promise((resolve, reject) => {
    if (disconnected) return reject(disconnected)
    const seq = ++sequence
    requests.set(seq, { resolve, reject })
    invoke('send_bridge', { message: JSON.stringify({ seq, method, input }) }).catch(error => {
      requests.delete(seq)
      reject(new Error(String(error)))
    })
  })
}

export async function allowNotifications() {
  return await isPermissionGranted() || (await requestPermission()) === 'granted'
}

export async function notify(title: string, body: string) {
  if (localStorage.notifications !== 'off' && await allowNotifications()) {
    sendNotification({ title, body })
  }
}
