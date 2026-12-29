import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { openProjectHtml, readFilePreview, revealProjectFile } from '../bridge-dist/bridge/links.js'
import { fileLink, isHtmlPage, webLinkUrl } from '../bridge-dist/shared/links.js'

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

test('HTML mockups open from the project without loading their source into the preview', async t => {
  const cwd = fixture(t)
  mkdirSync(join(cwd, 'dist'))
  const opened = []
  const launch = async path => { opened.push(path) }
  for (const href of ['dist/index.html', 'dist/projects.html', 'dist/My%20page.HTM']) {
    const path = join(cwd, decodeURIComponent(href))
    writeFileSync(path, '<script>/*' + 'x'.repeat(1024 * 1024) + '*/</script>')
    assert.ok(isHtmlPage(fileLink(href, cwd)))
    await openProjectHtml(cwd, href, launch)
    assert.equal(opened.at(-1), realpathSync(path))
  }
  assert.equal(opened.length, 3)
  for (const href of ['dist/index.html#L2', 'dist/projects.html:1:3', 'AGENT_PROMPT.md']) {
    assert.equal(isHtmlPage(fileLink(href, cwd)), false)
  }
})

test('only regular HTML pages inside the project can reach the external opener', async t => {
  const cwd = fixture(t)
  const outside = join(cwd, '..', 'outside.html')
  writeFileSync(outside, '<p>outside</p>')
  symlinkSync(outside, join(cwd, 'escape.html'))
  writeFileSync(join(cwd, 'other.command'), 'not HTML')
  symlinkSync('other.command', join(cwd, 'disguise.html'))
  mkdirSync(join(cwd, 'folder.html'))
  writeFileSync(join(cwd, 'page.html'), '<p>page</p>')
  const launch = t.mock.fn(async () => {})
  for (const href of [outside, '../outside.html', 'escape.html', 'other.command', 'disguise.html', 'folder.html',
    'page.html#L1', 'missing.html', 'https://example.org/page.html', 'file://server/page.html']) {
    await assert.rejects(openProjectHtml(cwd, href, launch), /inside this project|Could not read|regular HTML/)
  }
  assert.equal(launch.mock.callCount(), 0)
})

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

test('previews and Finder reject symlink escapes, directories and missing files', async t => {
  const cwd = fixture(t)
  const outside = join(cwd, '..', 'outside')
  writeFileSync(outside, 'outside the project')
  symlinkSync(outside, join(cwd, 'escape'))
  symlinkSync('..', join(cwd, 'parent'))
  mkdirSync(join(cwd, 'folder'))
  const launch = t.mock.fn(async () => {})
  for (const action of [readFilePreview, revealProjectFile]) {
    for (const href of [outside, 'escape', 'parent/outside', '../outside']) {
      await assert.rejects(action(cwd, href, launch), /inside this project/)
    }
    await assert.rejects(action(cwd, 'folder', launch), /regular files/)
    await assert.rejects(action(cwd, 'missing', launch), /Could not read/)
  }
  assert.equal(launch.mock.callCount(), 0)
})

test('unsupported previews return only a path and reason', async t => {
  const cwd = fixture(t)
  mkdirSync(join(cwd, 'my files'))
  for (const [name, bytes, message] of [
    ['binary', Buffer.from([0, 1, 2]), /UTF-8/],
    ['invalid', Buffer.from([255]), /UTF-8/],
    ['large', Buffer.alloc(1024 * 1024 + 1), /too large/],
  ]) {
    const path = `my files/${name}`
    const href = `my%20files/${name}#L2`
    writeFileSync(join(cwd, path), bytes)
    const preview = await readFilePreview(cwd, href)
    assert.match(preview.unavailable, message)
    assert.deepEqual(preview, { path, unavailable: preview.unavailable })
  }
})

test('Finder selects source, HTML and binary files without launching them', async t => {
  const cwd = fixture(t)
  mkdirSync(join(cwd, 'my files'))
  for (const [name, contents] of [['source.ts', 'text'], ['index.html', '<p>page</p>'], ['binary', Buffer.from([0, 1])]]) {
    const path = join(cwd, 'my files', name)
    writeFileSync(path, contents)
    const href = `my%20files/${name}` + (name === 'source.ts' ? '#L2' : '')
    const launch = t.mock.fn(async () => {})
    await revealProjectFile(cwd, href, launch)
    assert.deepEqual(launch.mock.calls.map(c => c.arguments), [['-R', realpathSync(path)]])
  }
})
