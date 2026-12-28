// Invoked by build.rs with Cargo's target, not the build machine's architecture.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const version = '24.24.0'
// https://nodejs.org/dist/v24.24.0/SHASUMS256.txt — pin independently of the download.
const targets = {
  'aarch64-apple-darwin': ['arm64', 'a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14'],
  'x86_64-apple-darwin': ['x64', '584e8ea7a28ae61bd74d550c23883026b6febf7c0def35588a0ff62128875272'],
}
const target = process.argv[2]
if (!Object.hasOwn(targets, target)) throw new Error(`Unsupported Node target: ${target}`)
const [arch, checksum] = targets[target]
const name = `node-v${version}-darwin-${arch}`
const dir = fileURLToPath(new URL('../src-tauri/binaries/', import.meta.url))
mkdirSync(dir, { recursive: true })
const stage = mkdtempSync(join(dir, 'extract-'))
const archive = join(dir, `${name}.tar.gz`)
try {
  if (!existsSync(archive)) {
    const temp = join(stage, 'download')
    execFileSync('/usr/bin/curl', ['-q', '-fsS', '--retry', '2', '--max-time', '180',
      `https://nodejs.org/dist/v${version}/${name}.tar.gz`, '-o', temp])
    renameSync(temp, archive)
  }
  if (createHash('sha256').update(readFileSync(archive)).digest('hex') !== checksum) {
    rmSync(archive)
    throw new Error(`SHA-256 mismatch for ${name}; discarded archive`)
  }
  execFileSync('/usr/bin/tar', ['-xzf', archive, '-C', stage, '--strip-components', '1',
    `${name}/bin/node`, `${name}/lib/node_modules/npm`, `${name}/LICENSE`])
  renameSync(join(stage, 'bin/node'), join(dir, `pine-node-${target}`))
  // npm runs via an absolute JS entry point. Never ship shell shims on PATH.
  const npm = join(stage, 'lib/node_modules/npm')
  rmSync(join(npm, 'node_modules/.bin'), { recursive: true, force: true })
  renameSync(join(stage, 'LICENSE'), join(npm, 'NODE-LICENSE'))
  rmSync(join(dir, 'npm'), { recursive: true, force: true })
  renameSync(npm, join(dir, 'npm'))
} finally {
  rmSync(stage, { recursive: true, force: true })
}
