import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { after, test } from 'node:test'
import { Worker } from 'node:worker_threads'

const previous = process.cwd()
const root = mkdtempSync(join(tmpdir(), 'pine-search-'))
process.chdir(root)
process.env.HOME = root
process.env.PI_CODING_AGENT_DIR = join(root, 'agent')
delete process.env.PI_CODING_AGENT_SESSION_DIR
mkdirSync(process.env.PI_CODING_AGENT_DIR)
after(() => {
  process.chdir(previous)
  rmSync(root, { recursive: true, force: true })
})

const { pi } = await import('../bridge-dist/bridge/sdk.js')
const { list, search } = await import('../bridge-dist/bridge/sessions.js')
const index = join(root, 'search.db')
function session(...messages) {
  const cli = pi.SessionManager.create(root)
  for (const content of messages) cli.appendMessage({ role: 'user', content, timestamp: Date.now() })
  return cli
}
const ids = async query => (await search(query)).map(hit => hit.id)

test('ranks exact phrases first, then BM25, with one best message per session', async () => {
  const exact = session('How do you set up the Redis cache layer?', 'Cache in Redis')
  const dense = session('Cache using Redis')
  const long = session('Cache ' + 'other details '.repeat(100) + 'Redis')
  session('Redis', 'Cache')
  await list()
  assert.ok(!existsSync(index))
  const hits = await search('redis CACHE')
  assert.deepEqual(hits.map(h => h.id), [exact.getSessionId(), dense.getSessionId(), long.getSessionId()])
  assert.equal(hits[0].message, 0)
  assert.equal(hits[0].match, 'Redis cache')
  assert.equal(hits[1].match, 'Cache')
  assert.deepEqual(await ids('"Redis cache"'), [exact.getSessionId()])
  assert.deepEqual(await ids('layer "redis cache"'), [exact.getSessionId()])
  assert.deepEqual(await ids('"Cache Redis"'), [])
  assert.deepEqual(await ids('cache OR redis'), [])
})

test('breaks relevance ties by the most recent message', async () => {
  const older = session(), newer = session()
  const content = 'same-score-marker'
  older.appendMessage({ role: 'user', content, timestamp: 1000 })
  newer.appendMessage({ role: 'user', content, timestamp: 2000 })
  await list()
  assert.deepEqual(await ids(content), [newer.getSessionId(), older.getSessionId()])
  older.appendMessage({ role: 'user', content, timestamp: 3000 })
  const hits = await search(content)
  assert.equal(hits[0].id, older.getSessionId())
  assert.equal(hits[0].message, 1)
})

test('handles partial identifiers, literal punctuation, short terms and Unicode', async () => {
  const task = session('Go UI: 调整中文设置 🐿️ /search_v2.ts a"quoted %_')
  session('Python backend with /search_v2.ts and nothing else')
  await list()
  for (const q of ['UI search_v2', 'v2.ts go', '调整中', '中文', '设置 UI', '🐿', '%_', 'a"quoted', '调整中文设置']) {
    assert.deepEqual(await ids(q), [task.getSessionId()], q)
  }
  assert.deepEqual(await ids('""'), [])
  assert.deepEqual(await ids('" OR * () :'), [])
})

test('persists across workers, rewrites only changed sessions and purges missing files', async () => {
  const stable = session('search-persistent-marker')
  const changed = session('search-retired-marker')
  session('no-longer-in-library')
  await list()
  const query = 'search-persistent-marker'
  assert.deepEqual(await ids(query), [stable.getSessionId()])
  assert.equal(statSync(index).mode & 0o077, 0)
  const db = new DatabaseSync(index)
  try {
    db.exec(`CREATE TABLE writes (id TEXT);
      CREATE TRIGGER record_write AFTER INSERT ON sessions BEGIN INSERT INTO writes VALUES(new.id); END;`)
    const writes = () => db.prepare('SELECT id FROM writes').all().map(row => row.id)
    const files = new Map([stable, changed].map(s => [s.getSessionId(), s.getSessionFile()]))
    const worker = new Worker(new URL('../bridge-dist/bridge/search-worker.js', import.meta.url))
    try {
      worker.postMessage({ query, files })
      const [hits] = await once(worker, 'message')
      assert.equal(hits[0].id, stable.getSessionId())
      assert.deepEqual(writes(), [])
      // Other sessions still exist on disk but aren't in this library snapshot.
      assert.equal(db.prepare('SELECT count(*) AS n FROM sessions').get().n, 2)
      changed.appendMessage({ role: 'user', content: 'search-new-marker', timestamp: Date.now() })
      worker.postMessage({ query: 'search-new-marker', files })
      const [fresh] = await once(worker, 'message')
      assert.equal(fresh[0].message, 1)
      assert.deepEqual(writes(), [changed.getSessionId()])
      rmSync(changed.getSessionFile())
      worker.postMessage({ query: 'search-retired-marker', files })
      assert.deepEqual(await once(worker, 'message'), [[]])
      assert.equal(db.prepare('SELECT count(*) AS n FROM messages').get().n, 1)
      assert.deepEqual(db.prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?').all('"retired"'), [])
    } finally {
      await worker.terminate()
    }
  } finally {
    db.close()
  }
})

test('rebuilds a missing or damaged cache without touching original Pi sessions', async () => {
  const task = session('recoverable-text-marker')
  const source = readFileSync(task.getSessionFile())
  await list()
  const verify = async () => {
    assert.deepEqual(await ids('recoverable-text-marker'), [task.getSessionId()])
    assert.deepEqual(readFileSync(task.getSessionFile()), source)
  }
  await verify()
  rmSync(index)
  await verify()
  writeFileSync(index, 'damaged cache, not a valid SQLite file')
  await verify()
})
