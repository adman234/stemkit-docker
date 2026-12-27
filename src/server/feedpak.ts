import type { LyricsData, NoteEvent } from '../shared/types'
import { BASS_TUNINGS, GUITAR_TUNINGS, MAX_FRET, bendMark, fingerTab, type TabNote, type Tuning } from '../renderer/src/lib/tab'

/* Turns a transcribed song into a feedpak, the song format of fee[dB]ack (once
   Slopsmith): a zip of a manifest, one JSON chart per part, the beat grid, the
   lyrics and the audio. This half only works out the JSON, so
   scripts/feedpak-test.mjs can check it; pipeline.ts gathers the notes and
   encodes the audio */

export const FEEDPAK_VERSION = '1.14.0'

export type PartId = 'guitar' | 'bass'

export interface FeedpakPart {
  id: PartId
  notes: NoteEvent[]
  // a tuning id from lib/tab.ts; anything unknown means standard
  tuning?: string
}

export interface FeedpakSong {
  title: string
  artist: string
  album?: string
  duration: number
  parts: FeedpakPart[]
  // the stems that go in beside the full mix, already named as they will be
  // written: stems/<id>.ogg
  stems: string[]
  // the beat grid, from the chord pass
  beats?: number[]
  lyrics?: LyricsData | null
  cover?: boolean
}

// the names fee[dB]ack sorts parts by: it has a path for Lead and one for Bass
const PART_NAMES: Record<PartId, string> = { guitar: 'Lead', bass: 'Bass' }
const BEATS_PER_BAR = 4
// a note shorter than this is a plain hit, with no tail drawn behind it
const MIN_SUSTAIN = 0.2
// a tail stops this long before the string is needed again
const SUSTAIN_GAP = 0.03
const SAME_ONSET = 0.001
const ANCHOR_WIDTH = 4

const ms = (seconds: number): number => Math.round(seconds * 1000) / 1000

export function partTuning(part: PartId, id?: string): Tuning {
  const all = part === 'bass' ? BASS_TUNINGS : GUITAR_TUNINGS
  return all.find((t) => t.id === id) ?? all[0]
}

/* how far each string is from standard, in semitones, lowest string first.
   Five string basses are measured from their own standard, low B */
export function tuningOffsets(part: PartId, tuning: Tuning): number[] {
  const all = part === 'bass' ? BASS_TUNINGS : GUITAR_TUNINGS
  const standard =
    all[0].strings.length === tuning.strings.length ? all[0].strings : tuning.strings.length === 5 ? [23, 28, 33, 38, 43] : tuning.strings
  return tuning.strings.map((p, i) => p - standard[i])
}

interface ChartNote {
  t?: number
  s: number
  f: number
  sus?: number
  bn?: number
}

/* one part as a chart. Notes struck together become a chord with a template,
   and the anchors say where the fretting hand is */
export function buildArrangement(part: FeedpakPart): Record<string, unknown> {
  const tuning = partTuning(part.id, part.tuning)
  const tab = fingerTab(part.notes, tuning)

  // fingerTab calls notes up to 60 ms apart one strike; grouping the same way
  // keeps the strings it gave them from colliding
  const groups: TabNote[][] = []
  for (const note of tab) {
    const last = groups[groups.length - 1]
    if (last && note.start - last[0].start <= 0.06 + SAME_ONSET && !last.some((n) => n.string === note.string)) last.push(note)
    else groups.push([note])
  }

  // when each string is next played, so a tail never runs into it
  const nextOn: number[][] = groups.map(() => [])
  const upcoming: number[] = tuning.strings.map(() => Infinity)
  for (let i = groups.length - 1; i >= 0; i--) {
    nextOn[i] = groups[i].map((n) => upcoming[n.string])
    for (const n of groups[i]) upcoming[n.string] = groups[i][0].start
  }

  const chartNote = (n: TabNote, start: number, next: number): ChartNote => {
    const out: ChartNote = { s: n.string, f: n.fret }
    const sustain = Math.min(n.end, next - SUSTAIN_GAP) - start
    if (sustain >= MIN_SUSTAIN) out.sus = ms(sustain)
    // bends are kept in thirds of a semitone
    if (bendMark(n)) out.bn = Math.round((Math.max(...(n.bend ?? [0])) / 3) * 2) / 2
    return out
  }

  const notes: ChartNote[] = []
  const chords: { t: number; id: number; notes: ChartNote[] }[] = []
  const templates: Record<string, unknown>[] = []
  const templateIds = new Map<string, number>()
  const anchors: { time: number; fret: number; width: number }[] = []

  groups.forEach((group, i) => {
    const start = group[0].start
    const charted = group.map((n, k) => chartNote(n, start, nextOn[i][k]))
    if (group.length === 1) notes.push({ t: ms(start), ...charted[0] })
    else {
      const frets = tuning.strings.map(() => -1)
      for (const n of group) frets[n.string] = n.fret
      const key = frets.join()
      let id = templateIds.get(key)
      if (id === undefined) {
        id = templates.length
        templateIds.set(key, id)
        templates.push({ name: '', displayName: '', arp: false, fingers: frets.map(() => -1), frets })
      }
      chords.push({ t: ms(start), id, notes: charted })
    }

    // the hand only moves when the notes leave the frets under it
    const held = group.map((n) => n.fret).filter((f) => f > 0)
    if (!held.length) return
    const low = Math.min(...held)
    const high = Math.max(...held)
    const width = Math.max(ANCHOR_WIDTH, high - low + 1)
    const now = anchors[anchors.length - 1]
    if (now && low >= now.fret && high < now.fret + now.width) return
    anchors.push({ time: ms(start), fret: Math.max(1, Math.min(low, MAX_FRET + 1 - width)), width })
  })

  return {
    name: PART_NAMES[part.id],
    tuning: tuningOffsets(part.id, tuning),
    capo: 0,
    notes,
    chords,
    anchors,
    handshapes: [],
    templates
  }
}

/* The chord pass finds beats but not bar lines, so bars are counted in fours
   from the first beat, as the text tab does. The first beat of a bar carries
   its number and the rest carry -1 */
export function buildTimeline(beats: number[]): Record<string, unknown> {
  return {
    version: 1,
    beats: beats.map((time, i) => ({ time: ms(time), measure: i % BEATS_PER_BAR === 0 ? i / BEATS_PER_BAR + 1 : -1 })),
    sections: []
  }
}

/* the timed words, with a + on the last word of a line. A line that was never
   timed has no place on the highway and is left out */
export function buildLyrics(lyrics: LyricsData): { t: number; d: number; w: string }[] {
  const out: { t: number; d: number; w: string }[] = []
  for (const line of lyrics.lines) {
    const words = line.words.length
      ? line.words
      : line.start !== undefined && line.end !== undefined && line.text.trim()
        ? [{ start: line.start, end: line.end, text: line.text.trim() }]
        : []
    words.forEach((w, i) =>
      out.push({ t: ms(w.start), d: ms(Math.max(0.05, w.end - w.start)), w: w.text + (i === words.length - 1 ? '+' : '') })
    )
  }
  return out.sort((a, b) => a.t - b.t)
}

/* every text file of the pack, by its path inside it */
export function buildFeedpak(song: FeedpakSong): Record<string, string> {
  const files: Record<string, string> = {}
  const arrangements: Record<string, unknown>[] = []
  for (const part of song.parts) {
    const chart = buildArrangement(part)
    if (!(chart.notes as unknown[]).length && !(chart.chords as unknown[]).length) continue
    const file = `arrangements/${part.id}.json`
    files[file] = JSON.stringify(chart)
    arrangements.push({ id: part.id, name: chart.name, file, tuning: chart.tuning, capo: 0, type: part.id })
  }
  if (!arrangements.length) throw new Error('There are no guitar or bass notes to put in the file')

  const manifest: Record<string, unknown> = {
    feedpak_version: FEEDPAK_VERSION,
    title: song.title,
    artist: song.artist,
    ...(song.album ? { album: song.album } : {}),
    duration: ms(song.duration),
    arrangements,
    // the whole song is always there. With the stems beside it, it starts
    // switched off, or everything would play twice
    stems: [
      { id: 'full', file: 'stems/full.ogg', codec: 'vorbis', default: song.stems.length === 0 },
      ...song.stems.map((id) => ({ id, file: `stems/${id}.ogg`, codec: 'vorbis', default: true }))
    ]
  }
  if (song.beats?.length) {
    files['song_timeline.json'] = JSON.stringify(buildTimeline(song.beats))
    manifest.song_timeline = 'song_timeline.json'
  }
  const words = song.lyrics ? buildLyrics(song.lyrics) : []
  if (words.length) {
    files['lyrics.json'] = JSON.stringify(words)
    manifest.lyrics = 'lyrics.json'
    manifest.lyrics_source = song.lyrics?.transcribed ? 'transcribed' : 'user'
  }
  if (song.cover) manifest.cover = 'cover.jpg'
  // JSON is YAML too, which saves carrying a YAML writer for one file
  files['manifest.yaml'] = JSON.stringify(manifest, null, 2)
  return files
}
