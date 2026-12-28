import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'
import { run } from '@tauri-apps/cli'
import config from '../src-tauri/tauri.conf.json' with { type: 'json' }

export function isLocalApp([command, ...args], ci) {
  if (ci) return false
  if (command === 'dev') return true
  if (command !== 'build') return false

  // DMGs also build an .app. Only label known app-only builds, never custom configs.
  const { values, positionals } = parseArgs({ args, strict: false, options: {
    target: { type: 'string', short: 't' },
    bundles: { type: 'string', short: 'b', multiple: true },
    config: { type: 'string', short: 'c' },
  } })
  const targets = values.bundles ?? config.bundle.targets
  return !values.ci && !values.config && !values['no-bundle'] && !positionals.length &&
    targets.length === 1 && targets[0] === 'app'
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  const branch = isLocalApp(args, process.env.CI)
    ? spawnSync('git', ['branch', '--show-current'], { encoding: 'utf8' }).stdout?.trim() : ''
  process.env.VITE_PINE_BUILD_BRANCH = branch || ''
  if (branch) {
    // CFBundleName controls the macOS app menu without renaming Pine.app.
    const bundleName = `${config.productName} — ${branch}`
    args.splice(1, 0, '--config', JSON.stringify({ bundle: { macOS: { bundleName } } }))
  }
  await run(args)
}
