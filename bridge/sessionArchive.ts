import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { API } from '../shared/protocol.js'
import { archiveFile } from './paths.js'

const lock = archiveFile + '.lock'
const validId = (id: unknown) => typeof id === 'string' && id.length > 0

export async function readArchive(): Promise<string[]> {
  let raw: string
  try {
    raw = await readFile(archiveFile, 'utf8')
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw e
  }
  let ids: unknown
  try { ids = JSON.parse(raw) } catch { /* Report invalid JSON and invalid contents alike. */ }
  if (!Array.isArray(ids) || !ids.every(validId)) {
    throw new Error(`Repair or move aside ${archiveFile}. Expected a JSON array of session IDs.`)
  }
  return [...new Set(ids)]
}

// Like Git, use the exclusive lock file itself to stage the atomic replacement.
// Never steal a lock based on age: the other bridge may just be suspended.
// #TODO: Replace this lock with SQLite transactions when we move archive storage to SQLite.
// An interrupted write can leave a .lock file that blocks all builds until manually removed.
async function acquireLock() {
  await mkdir(dirname(archiveFile), { recursive: true, mode: 0o700 })
  for (let attempt = 0; ; attempt++) {
    try {
      return await open(lock, 'wx', 0o600)
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
      if (attempt >= 100) throw new Error(`Archive busy. Retry or quit all Pine instances before removing ${lock}.`)
      await delay(20)
    }
  }
}

export async function updateArchive(change: API['updateArchive'][0]) {
  const file = await acquireLock()
  try {
    const ids = new Set(await readArchive())
    if ('merge' in change) {
      if (!Array.isArray(change.merge) || !change.merge.every(validId)) throw new Error('Invalid session IDs.')
      for (const id of change.merge) ids.add(id)
    } else {
      if (!validId(change.id) || typeof change.archived !== 'boolean') throw new Error('Invalid archive change.')
      if (change.archived) ids.add(change.id)
      else ids.delete(change.id)
    }
    const result = [...ids]
    await file.writeFile(JSON.stringify(result) + '\n')
    await file.sync()
    await rename(lock, archiveFile)
    return result
  } catch (e) {
    await unlink(lock).catch(() => {})
    throw e
  } finally {
    await file.close()
  }
}
