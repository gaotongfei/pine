import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { readFilePreview } from '../bridge-dist/bridge/links.js'
import { fileLink, webLinkUrl } from '../bridge-dist/shared/links.js'

test('web links preserve queries, fragments and local development ports', () => {
  assert.equal(webLinkUrl('HTTPS://Example.org/guide?q=a%20b&lang=en#start'), 'https://example.org/guide?q=a%20b&lang=en#start')
  assert.equal(webLinkUrl('http://localhost:5173/preview'), 'http://localhost:5173/preview')
})

test('non-web, malformed and credential-bearing links cannot be opened', () => {
  for (const value of [
    null, ['https://example.org'], '', '/tmp/file', '#section', '//example.org', 'file:///etc/hosts',
    'javascript:alert(1)', 'data:text/html,test', 'mailto:user@example.org', 'vscode://file/tmp/test',
    'https:example.org', 'https:///example.org', 'https://', 'http://bad host', 'https://example.org:99999',
    'https://example.org\n.test', 'https://example.org\\path', 'https://user@example.org', 'https://:pass@example.org',
  ]) assert.equal(webLinkUrl(value), undefined, String(value))
})

test('file links accept Markdown line anchors, absolute local URLs and editor positions', () => {
  const cwd = '/work/tree'
  for (const href of ['src/main.ts#L42', 'src/main.ts#L42-L50', 'src/main.ts:42:7', '/work/tree/src/main.ts:42', 'file:///work/tree/src/main.ts#L42']) {
    assert.deepEqual(fileLink(href, cwd), { path: 'src/main.ts', line: 42 })
  }
  assert.deepEqual(fileLink('my%20file.ts:9', cwd), { path: 'my file.ts', line: 9 })
  for (const href of [
    null, '', '#L2', 'file://server/work/tree/a', '//share/path', 'https://example.org', 'javascript:42',
    'mailto:a@example.org', '../outside', '%2e%2e%2foutside', '/work/tree2/file', '/etc/hosts',
    'file:///work/tree//etc/hosts', 'src%00/a', 'a%ZZ', 'file.ts#L0', 'src/main.ts#L9007199254740993',
  ]) assert.equal(fileLink(href, cwd), undefined, String(href))
})

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'pine-links-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const cwd = join(root, 'task dir')
  mkdirSync(cwd)
  return cwd
}

test('the preview preserves line numbers and bounds the window around the target', async t => {
  const cwd = fixture(t)
  const path = join(cwd, 'test file.ts')
  writeFileSync(path, Array.from({ length: 3000 }, (_, i) => `line ${i + 1}\r\n`).join(''))
  const preview = await readFilePreview(cwd, pathToFileURL(path).href + '#L2000')
  assert.equal(preview.path, 'test file.ts')
  assert.equal(preview.line, 2000)
  assert.equal(preview.totalLines, 3000)
  assert.equal(preview.lines[preview.line - preview.firstLine], 'line 2000')
  assert.equal(preview.lines.length, 1000)
  assert.equal((await readFilePreview(cwd, './test%20file.ts')).lines[0], 'line 1')
  assert.equal((await readFilePreview(cwd, 'test%20file.ts:4000')).lines.at(-1), 'line 3000')
})

test('file previews reject symlink escapes, directories, binary data and large files', async t => {
  const cwd = fixture(t)
  const outside = join(cwd, '..', 'outside')
  writeFileSync(outside, 'outside the project')
  symlinkSync(outside, join(cwd, 'escape'))
  symlinkSync('..', join(cwd, 'parent'))
  mkdirSync(join(cwd, 'folder'))
  writeFileSync(join(cwd, 'binary'), Buffer.from([0, 1, 2]))
  writeFileSync(join(cwd, 'invalid'), Buffer.from([255]))
  writeFileSync(join(cwd, 'large'), Buffer.alloc(1024 * 1024 + 1))
  for (const href of [outside, 'escape', 'parent/outside', '../outside']) {
    await assert.rejects(readFilePreview(cwd, href), /inside this project/)
  }
  await assert.rejects(readFilePreview(cwd, 'folder'), /regular files/)
  await assert.rejects(readFilePreview(cwd, 'missing'), /Could not read/)
  await assert.rejects(readFilePreview(cwd, 'binary'), /UTF-8/)
  await assert.rejects(readFilePreview(cwd, 'invalid'), /UTF-8/)
  await assert.rejects(readFilePreview(cwd, 'large'), /too large/)
})
