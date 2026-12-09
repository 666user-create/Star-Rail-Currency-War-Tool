import { isSubOverflow, parseRank } from './ranks.ts'
import type { Match } from './types'

export type PatrolFieldKey =
  | 'result'
  | 'mode'
  | 'duration'
  | 'hp'
  | 'rating'
  | 'rankAfter'
  | 'rankFormat'
  | 'lineup'
  | 'bonds'

export interface PatrolMissingField {
  key: PatrolFieldKey
  label: string
}

export interface PatrolItem {
  match: Match
  sequence: number
  missing: PatrolMissingField[]
  ignored: boolean
}

export interface PatrolSummary {
  /** All records that currently have incomplete or invalid fields (newest first) */
  all: PatrolItem[]
  /** Unignored incomplete records awaiting user completion */
  active: PatrolItem[]
  /** Ignored incomplete records */
  ignored: PatrolItem[]
}

export function isRankFormatValid(raw: string | null | undefined): boolean {
  const text = String(raw ?? '').trim()
  if (!text) return true
  const parsed = parseRank(text)
  if (!parsed) return false
  if (isSubOverflow(parsed) || parsed.sub === 0) return false
  return true
}

export function inspectMatchCompleteness(match: Match): PatrolMissingField[] {
  const missing: PatrolMissingField[] = []

  if (match.result === 'suspected') {
    missing.push({ key: 'result', label: '结果待核实' })
  }
  if (match.mode !== 'standard' && match.mode !== 'overclock') {
    missing.push({ key: 'mode', label: '模式' })
  }
  if (match.durationSec == null) {
    missing.push({ key: 'duration', label: '时长' })
  }
  if (match.squadHp == null) {
    missing.push({ key: 'hp', label: '血量' })
  }
  if (!(match.rating ?? '').trim()) {
    missing.push({ key: 'rating', label: '评级' })
  }
  if (!String(match.rankAfter ?? '').trim()) {
    missing.push({ key: 'rankAfter', label: '结算后段位' })
  }
  if (!isRankFormatValid(match.rankBefore) || !isRankFormatValid(match.rankAfter)) {
    missing.push({ key: 'rankFormat', label: '段位格式有误' })
  }
  if (!match.lineup.length) {
    missing.push({ key: 'lineup', label: '阵容' })
  }
  if (!match.bonds.length) {
    missing.push({ key: 'bonds', label: '羁绊' })
  }

  return missing
}

export function patrolMatches(matches: Match[], ignoredIds: ReadonlySet<number> = new Set()): PatrolSummary {
  const chronological = [...matches].sort((a, b) => a.endedAt - b.endedAt || a.id - b.id)
  const seqById = new Map<number, number>()
  chronological.forEach((m, index) => seqById.set(m.id, index + 1))

  const newestFirst = [...matches].sort((a, b) => b.endedAt - a.endedAt || b.id - a.id)
  const all: PatrolItem[] = []
  const active: PatrolItem[] = []
  const ignored: PatrolItem[] = []

  for (const match of newestFirst) {
    const missing = inspectMatchCompleteness(match)
    if (!missing.length) continue
    const item: PatrolItem = {
      match,
      sequence: seqById.get(match.id) ?? 0,
      missing,
      ignored: ignoredIds.has(match.id)
    }
    all.push(item)
    if (item.ignored) ignored.push(item)
    else active.push(item)
  }

  return { all, active, ignored }
}
