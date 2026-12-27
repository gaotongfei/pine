import { on } from 'node:events'
import { closeSync, openSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { parentPort } from 'node:worker_threads'
import { conversationLine, fileVersion } from './session-file.js'
import { findHits } from './search-query.js'

// Tauri launches the bridge in Pine's app data directory, not a project.
const indexPath = join(process.cwd(), 'search.db')
type Request = { query: string; files: Map<string, string> }

function initialize(db: DatabaseSync) {
  if (db.prepare('PRAGMA user_version').get()!.user_version === 1) return
  // This is a disposable projection. A schema change never migrates Pi files.
  db.exec(`
    DROP TABLE IF EXISTS messages_fts;
    DROP TABLE IF EXISTS messages;
    DROP TABLE IF EXISTS sessions;
    CREATE TABLE sessions (id TEXT PRIMARY KEY, version TEXT NOT NULL);
    CREATE TABLE messages (
      rowid INTEGER PRIMARY KEY,
      session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      message INTEGER NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, timestamp INTEGER NOT NULL,
      UNIQUE(session, message)
    );
    CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', tokenize='trigram');
    INSERT INTO messages_fts(messages_fts, rank) VALUES('secure-delete', 1);
    CREATE TRIGGER index_message AFTER INSERT ON messages BEGIN
      INSERT INTO messages_fts(rowid, text) VALUES(new.rowid, new.text);
    END;
    CREATE TRIGGER unindex_message AFTER DELETE ON messages BEGIN
      INSERT INTO messages_fts(messages_fts, rowid, text) VALUES('delete', old.rowid, old.text);
    END;
    PRAGMA user_version = 1;
  `)
}

function readMessages(pi: typeof import('./sdk.js').pi, id: string, path: string) {
  // listAll flattens unrelated messages and abandoned branches. Use the same
  // branch and visible message positions as history(), without writing to Pi.
  const entries = pi.parseSessionEntries(readFileSync(path, 'utf8'))
  const session = pi.SessionManager.inMemory(undefined, undefined, entries)
  if (session.getSessionId() !== id) return
  const messages = []
  for (const entry of session.getBranch()) {
    if (entry.type !== 'message') continue
    const line = conversationLine(entry.message)
    if (line) messages.push({ ...line, timestamp: entry.message.timestamp ?? Date.parse(entry.timestamp) })
  }
  return messages
}

async function sync(db: DatabaseSync, files: Request['files']) {
  const versions = new Map(db.prepare('SELECT id, version FROM sessions').all().map(row => [String(row.id), row.version]))
  const remove = db.prepare('DELETE FROM sessions WHERE id = ?')
  const insert = db.prepare('INSERT INTO sessions VALUES (?, ?)')
  const append = db.prepare('INSERT INTO messages(session, message, role, text, timestamp) VALUES (?, ?, ?, ?, ?)')
  for (const id of versions.keys()) {
    if (!files.has(id)) remove.run(id)
  }
  let sdk: typeof import('./sdk.js') | undefined
  for (const [id, path] of files) {
    // Stamp before reading so a concurrent append is picked up next time.
    let version
    try { version = fileVersion(path) } catch { remove.run(id); continue }
    if (versions.get(id) === version) continue
    remove.run(id)
    // Reopening an up-to-date index doesn't need to load the Pi SDK at all.
    sdk ??= await import('./sdk.js')
    let messages
    try { messages = readMessages(sdk.pi, id, path) } catch { continue }
    if (!messages) continue
    insert.run(id, version)
    messages.forEach(({ role, text, timestamp }, position) => {
      if (text) append.run(id, position, role, text.replace(/\s+/g, ' '), Number.isFinite(timestamp) ? timestamp : 0)
    })
  }
}

async function search({ query, files }: Request) {
  // Create the file owner-only before SQLite opens it. Keep no handle between
  // requests, so removing the index is sufficient to rebuild it on demand.
  closeSync(openSync(indexPath, 'a', 0o600))
  const db = new DatabaseSync(indexPath)
  try {
    db.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON; BEGIN IMMEDIATE')
    initialize(db)
    await sync(db, files)
    const hits = findHits(db, query)
    db.exec('COMMIT')
    return hits
  } finally {
    db.close() // Also rolls back an interrupted update.
  }
}

// Drain requests in order, including while the SDK is loading on a cold index.
for await (const [request] of on(parentPort!, 'message')) {
  try {
    parentPort!.postMessage(await search(request))
  } catch (error) {
    // Retry once for SQLITE_CORRUPT / SQLITE_NOTADB, never for lock or I/O errors.
    const code = (error as { errcode: number }).errcode & 0xff
    if (code !== 11 && code !== 26) throw error
    rmSync(indexPath, { force: true })
    parentPort!.postMessage(await search(request))
  }
}
