import fs from 'node:fs'
import path from 'node:path'
import type { AppSettings } from '@shared/types'
import { normalizeSettings } from '../shared/petPreferences.ts'

function dataDir(): string {
  return path.resolve(process.env.DATA_DIR || 'data')
}

function file(): string {
  return path.join(dataDir(), 'config.json')
}

export function loadSettings(): AppSettings {
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(file(), 'utf8')))
  } catch {
    return normalizeSettings(null)
  }
}

export function saveSettings(s: AppSettings): void {
  const target = file()
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, JSON.stringify(s, null, 2), 'utf8')
}
