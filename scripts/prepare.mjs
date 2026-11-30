import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const require = createRequire(import.meta.url)
if (!existsSync(join(root, 'lib', 'index.js'))) {
  try {
    require.resolve('tsdown/package.json')
  } catch {
    console.error('prepare: neither lib/index.js nor tsdown is available')
    process.exit(1)
  }
} else {
  try {
    require.resolve('tsdown/package.json')
  } catch {
    process.exit(0)
  }
}
const bin = join(dirname(require.resolve('tsdown/package.json')), 'dist/run.mjs')
const result = spawnSync(process.execPath, [bin, '--config', 'tsdown.config.ts'], { cwd: root, stdio: 'inherit' })
process.exit(result.status ?? 1)

