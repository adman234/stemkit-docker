import { spawn } from 'child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import type { ChordData, LyricsData, NoteData } from '../shared/types'
import { NOTE_MODELS } from '../shared/engines'
import { loadSongs, sanitizeName, stemFile, stemsFor, wavDuration } from '../main/library'
import { getStatus, userDataDir } from './env'
import { holdScratch } from './exports'
import { buildFeedpak, type FeedpakPart, type PartId } from './feedpak'
import { cleanTitle } from './lyrics'
import { chordsPath, lyricsPath, notesPath, songAudio } from './pipeline'
import type { ZipEntry } from './zip'

/* Gathers what a song has on disk into a feedpak (see feedpak.ts for the
   format): the notes, the beats, the lyrics, and the audio as Ogg Vorbis,
   which is what fee[dB]ack plays. The files sit in a scratch folder until the
   zip has been sent */

export class NothingToExport extends Error {}

function readJson<T>(file: string): T | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as T
  } catch {
    return null
  }
}

/* the best transcription of a stem: NOTE_MODELS lists the better one first */
function bestNotes(videoId: string, stem: string): NoteData | null {
  for (const model of NOTE_MODELS) {
    const data = readJson<NoteData>(notesPath(videoId, stem, model.id))
    if (data?.notes?.length) return data
  }
  return null
}

function encode(ffmpeg: string, inputs: string[], out: string): Promise<void> {
  const args = ['-y', '-v', 'error', ...inputs.flatMap((f) => ['-i', f])]
  if (inputs.length > 1) args.push('-filter_complex', `amix=inputs=${inputs.length}:normalize=0`)
  else args.push('-map', '0:a:0')
  args.push('-vn', '-map_metadata', '-1', '-ac', '2', '-ar', '44100', '-c:a', 'libvorbis', '-q:a', '5', out)
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, args)
    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString()).slice(-400)
    })
    child.on('error', reject)
    child.on('close', (code) =>
      code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}: ${stderr.trim().slice(-200)}`))
    )
  })
}

export async function exportFeedpak(
  videoId: string,
  tunings: Partial<Record<PartId, string>>
): Promise<{ name: string; entries: ZipEntry[]; release: () => void }> {
  const song = loadSongs().find((s) => s.videoId === videoId)
  if (!song) throw new NothingToExport('That song is not in the library')

  // on a four stem split the guitar is inside "other"
  const stems = stemsFor(song).filter((s) => stemFile(videoId, s) !== null)
  const guitar = bestNotes(videoId, stems.includes('guitar') ? 'guitar' : 'other')
  const bass = bestNotes(videoId, 'bass')
  const parts: FeedpakPart[] = []
  if (guitar) parts.push({ id: 'guitar', notes: guitar.notes, tuning: tunings.guitar })
  if (bass) parts.push({ id: 'bass', notes: bass.notes, tuning: tunings.bass })
  if (!parts.length) throw new NothingToExport('Transcribe the guitar or the bass first')

  const ffmpeg = getStatus().ffmpeg.path
  if (!ffmpeg) throw new Error('ffmpeg is missing from the container')

  const guess = cleanTitle(song.title)
  const title = song.track || guess.track
  const artist = (song.track && song.artist) || guess.artist || song.artist || 'Unknown artist'
  const cover = join(userDataDir(), 'thumbs', `${videoId}.jpg`)
  const hasCover = existsSync(cover)
  const files = buildFeedpak({
    title,
    artist,
    album: song.album,
    duration: (guitar ?? bass)?.duration || song.duration || wavDuration(stemFile(videoId, stems[0]) ?? '') || 0,
    parts,
    stems,
    beats: readJson<ChordData>(chordsPath(videoId))?.beats,
    lyrics: readJson<LyricsData>(lyricsPath(videoId)),
    cover: hasCover
  })

  const { dir, release } = holdScratch()
  try {
    const entries: ZipEntry[] = []
    const add = (name: string): string => {
      const path = join(dir, name)
      mkdirSync(dirname(path), { recursive: true })
      entries.push({ name, path })
      return path
    }
    for (const [name, text] of Object.entries(files)) writeFileSync(add(name), text)
    if (hasCover) copyFileSync(cover, add('cover.jpg'))
    const jobs: [string[], string][] = [[songAudio(videoId), add('stems/full.ogg')]]
    for (const stem of stems) jobs.push([[stemFile(videoId, stem) as string], add(`stems/${stem}.ogg`)])
    // each encode keeps one core busy, so a few at a time
    const worker = async (): Promise<void> => {
      for (let job = jobs.shift(); job; job = jobs.shift()) await encode(ffmpeg, job[0], job[1])
    }
    const done = await Promise.allSettled([worker(), worker(), worker()])
    const failed = done.find((r): r is PromiseRejectedResult => r.status === 'rejected')
    if (failed) throw failed.reason
    return { name: `${sanitizeName(`${artist} - ${title}`) || videoId}.feedpak`, entries, release }
  } catch (err) {
    release()
    throw err
  }
}
