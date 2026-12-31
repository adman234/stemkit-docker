import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const aside = await import(new URL('../src/server/aside.ts', import.meta.url).href)

const root = mkdtempSync(join(tmpdir(), 'stemkit-aside-'))
after(() => rmSync(root, { recursive: true, force: true }))

const song = (id, text) => {
  mkdirSync(join(root, id, 'stems'), { recursive: true })
  writeFileSync(join(root, id, 'stems', 'vocals.flac'), text)
}
const read = (id) => readFileSync(join(root, id, 'stems', 'vocals.flac'), 'utf8')

test('a failed split gives the older one back', () => {
  song('one', 'old')
  aside.setAside(root, 'one')
  assert.equal(existsSync(join(root, 'one')), false)
  assert.deepEqual(aside.listAside(root), ['one'])
  song('one', 'half')
  assert.equal(aside.restoreAside(root, 'one'), true)
  assert.equal(read('one'), 'old')
  assert.deepEqual(aside.listAside(root), [])
})

test('a finished split replaces the older one', () => {
  song('two', 'old')
  aside.setAside(root, 'two')
  song('two', 'new')
  aside.dropAside(root, 'two')
  assert.equal(aside.restoreAside(root, 'two'), false)
  assert.equal(read('two'), 'new')
})

test('a first split has nothing to set aside', () => {
  aside.setAside(root, 'three')
  assert.deepEqual(aside.listAside(root), [])
  assert.deepEqual(aside.listAside(join(root, 'missing')), [])
})
