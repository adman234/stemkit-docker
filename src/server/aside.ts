import { existsSync, readdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'

/* The older split of a song, kept while a new one is made. It sits beside the
   song folders under a name no song id can have */
const PREFIX = '.previous-'

const asideDir = (root: string, id: string): string => join(root, PREFIX + id)

export function setAside(root: string, id: string): void {
  if (!existsSync(join(root, id))) return
  rmSync(asideDir(root, id), { recursive: true, force: true })
  renameSync(join(root, id), asideDir(root, id))
}

/* puts the older split back in place of whatever the new one left behind */
export function restoreAside(root: string, id: string): boolean {
  if (!existsSync(asideDir(root, id))) return false
  rmSync(join(root, id), { recursive: true, force: true })
  renameSync(asideDir(root, id), join(root, id))
  return true
}

export function dropAside(root: string, id: string): void {
  rmSync(asideDir(root, id), { recursive: true, force: true })
}

export function listAside(root: string): string[] {
  if (!existsSync(root)) return []
  return readdirSync(root)
    .filter((name) => name.startsWith(PREFIX))
    .map((name) => name.slice(PREFIX.length))
}
