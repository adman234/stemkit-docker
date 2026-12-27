// Checks that the web build ships the pitch shifter's worklet as the library
// wrote it: minified, it stops on a variable that no longer exists.
// Run with: npm run web:test
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { build } from 'vite'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const outDir = mkdtempSync(join(tmpdir(), 'stemkit-'))
const checks = []
try {
  await build({ configFile: join(root, 'vite.web.config.mts'), logLevel: 'error', build: { outDir, emptyOutDir: true } })
  const assets = readdirSync(join(outDir, 'assets'))
  const worklet = assets.find((f) => /^SignalsmithStretch.*\.mjs$/.test(f))
  checks.push(['the worklet is a file of its own', !!worklet])
  if (worklet) {
    const shipped = readFileSync(join(outDir, 'assets', worklet), 'utf8')
    const library = join(dirname(createRequire(import.meta.url).resolve('signalsmith-stretch')), 'SignalsmithStretch.mjs')
    checks.push(['it is the library file, unchanged', shipped === readFileSync(library, 'utf8')])
    checks.push([
      'the page loads that file',
      assets.some((f) => f.endsWith('.js') && readFileSync(join(outDir, 'assets', f), 'utf8').includes(worklet))
    ])
  }
} finally {
  rmSync(outDir, { recursive: true, force: true })
}

let ok = true
for (const [label, pass] of checks) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}`)
  if (!pass) ok = false
}
process.exit(ok ? 0 : 1)
