// Checks the feedpak export: strings and frets, chords, sustains, bends,
// tunings, the beat grid, the lyrics and the manifest.
// Run with: npm run web:test
import { build } from 'esbuild'
import { mkdtempSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath, pathToFileURL } from 'url'

const outfile = join(mkdtempSync(join(tmpdir(), 'stemkit-')), 'feedpak.mjs')
await build({
  entryPoints: [fileURLToPath(new URL('../src/server/feedpak.ts', import.meta.url))],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  logLevel: 'error'
})
const { buildArrangement, buildFeedpak, buildLyrics, buildTimeline, partTuning, tuningOffsets } = await import(
  pathToFileURL(outfile).href
)

const checks = []
const same = (label, got, want) => {
  const pass = JSON.stringify(got) === JSON.stringify(want)
  checks.push([pass ? label : `${label}\n      got  ${JSON.stringify(got)}\n      want ${JSON.stringify(want)}`, pass])
}
const note = (start, end, pitch, bend) => ({ start, end, pitch, velocity: 96, ...(bend ? { bend } : {}) })

// tunings are offsets from standard, lowest string first
same('drop D lowers only the bottom string', tuningOffsets('guitar', partTuning('guitar', 'drop-d')), [-2, 0, 0, 0, 0, 0])
same('a four string bass has four strings', tuningOffsets('bass', partTuning('bass')), [0, 0, 0, 0])
same('a five string bass is standard with a low B', tuningOffsets('bass', partTuning('bass', 'five-string')), [0, 0, 0, 0, 0])
same('an unknown tuning means standard', partTuning('guitar', 'nonsense').id, 'standard')

// single notes
{
  const a = buildArrangement({ id: 'bass', notes: [note(1, 1.1, 28), note(2, 3, 31)] })
  same('open low E and third fret, the long one with a tail', a.notes, [{ t: 1, s: 0, f: 0 }, { t: 2, s: 0, f: 3, sus: 1 }])
  same('an open string does not move the hand', a.anchors, [{ time: 2, fret: 3, width: 4 }])
  same('named so the app files it under bass', a.name, 'Bass')
}
{
  const a = buildArrangement({ id: 'bass', notes: [note(0, 5, 28), note(1, 1.1, 28)] })
  same('a tail stops before its string is played again', a.notes[0].sus, 0.97)
}
{
  const a = buildArrangement({ id: 'guitar', notes: [note(0, 1, 62, [0, 3, 6, 6])] })
  same('a bend of six thirds is a whole step', a.notes[0].bn, 2)
}

// chords
{
  const e = [40, 47, 52, 56, 59, 64]
  const a = buildArrangement({ id: 'guitar', notes: [...e.map((p) => note(0, 1, p)), ...e.map((p) => note(2.01, 3, p))] })
  same('six notes at once are one chord, not six notes', [a.notes.length, a.chords.length], [0, 2])
  same('the same shape twice shares one template', [a.templates.length, a.chords.map((c) => c.id)], [1, [0, 0]])
  same('an open E chord is fretted as one', a.templates[0].frets, [0, 2, 2, 1, 0, 0])
  same('every string of it is used once', a.chords[0].notes.map((n) => n.s).sort(), [0, 1, 2, 3, 4, 5])
}

// every anchor holds the notes under it, over a busy part
{
  const notes = [...Array(400)].map((_, i) => note(i * 0.2, i * 0.2 + 0.18, 40 + ((i * 7) % 40)))
  const a = buildArrangement({ id: 'guitar', notes })
  const all = a.notes.filter((n) => n.f > 0)
  const held = all.every((n) => {
    const at = a.anchors.filter((x) => x.time <= n.t).pop()
    return at && n.f >= at.fret && n.f < at.fret + at.width
  })
  checks.push(['every fretted note is inside the hand position', all.length > 300 && held])
}

// beats and lyrics
same(
  'the first beat of each bar carries its number',
  buildTimeline([0.5, 1, 1.5, 2, 2.5]).beats.map((b) => b.measure),
  [1, -1, -1, -1, 2]
)
same(
  'the last word of a line is marked, and untimed lines are left out',
  buildLyrics({
    lines: [
      { text: 'hey you', start: 1, end: 2, words: [{ start: 1, end: 1.4, text: 'hey' }, { start: 1.5, end: 2, text: 'you' }] },
      { text: 'whole line', start: 3, end: 4, words: [] },
      { text: 'no idea when', words: [] }
    ]
  }),
  [{ t: 1, d: 0.4, w: 'hey' }, { t: 1.5, d: 0.5, w: 'you+' }, { t: 3, d: 1, w: 'whole line+' }]
)

// the manifest
{
  const song = { title: 'T: "x"', artist: 'A', duration: 10, parts: [{ id: 'bass', notes: [note(0, 1, 28)] }], stems: ['bass', 'drums'], beats: [0, 1] }
  const files = buildFeedpak(song)
  const m = JSON.parse(files['manifest.yaml'])
  same('only the parts with notes are listed', m.arrangements.map((a) => a.file), ['arrangements/bass.json'])
  same('the full mix is off when the stems play', m.stems.map((s) => [s.id, s.default]), [['full', false], ['bass', true], ['drums', true]])
  same('and on when it is alone', JSON.parse(buildFeedpak({ ...song, stems: [] })['manifest.yaml']).stems.map((s) => s.default), [true])
  same('no lyrics, no lyrics file', [m.lyrics, files['lyrics.json']], [undefined, undefined])
  let refused = false
  try {
    buildFeedpak({ ...song, parts: [{ id: 'guitar', notes: [] }] })
  } catch {
    refused = true
  }
  checks.push(['a song without notes is refused', refused])
}

let ok = true
for (const [label, pass] of checks) {
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}`)
  if (!pass) ok = false
}
process.exit(ok ? 0 : 1)
