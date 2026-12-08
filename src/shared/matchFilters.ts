import type { Match, MatchResult, OverviewStats } from './types'

export type ModeFilterValue = '' | 'standard' | 'overclock' | '__none__'
export type MissingFieldFilterValue = '' | 'any' | 'hp' | 'duration' | 'rating' | 'rank' | 'mode'

export interface MatchFilterCriteria {
  query: string
  result: '' | MatchResult
  mode: ModeFilterValue
  rating: string
  missing: MissingFieldFilterValue
}

export interface FilteredMatchSummary {
  total: number
  wins: number
  losses: number
  suspected: number
  winRate: number | null
  avgDurationSec: number | null
}

export const DEFAULT_MATCH_FILTERS: MatchFilterCriteria = {
  query: '',
  result: '',
  mode: '',
  rating: '',
  missing: ''
}

export function hasActiveMatchFilters(criteria: MatchFilterCriteria): boolean {
  return Boolean(
    criteria.query.trim() ||
    criteria.result ||
    criteria.mode ||
    criteria.rating ||
    criteria.missing
  )
}

export function isRankMissing(match: Pick<Match, 'rankBefore' | 'rankAfter'>): boolean {
  return !String(match.rankBefore ?? '').trim() || !String(match.rankAfter ?? '').trim()
}

export function isMatchMissingField(match: Match, field: Exclude<MissingFieldFilterValue, ''>): boolean {
  switch (field) {
    case 'hp':
      return match.squadHp == null
    case 'duration':
      return match.durationSec == null
    case 'rating':
      return (match.rating ?? '').trim() === ''
    case 'rank':
      return isRankMissing(match)
    case 'mode':
      return match.mode == null
    case 'any':
      return (
        match.squadHp == null ||
        match.durationSec == null ||
        (match.rating ?? '').trim() === '' ||
        isRankMissing(match) ||
        match.mode == null
      )
  }
}

function modeText(mode: Match['mode']): string {
  if (mode === 'standard') return '标准博弈'
  if (mode === 'overclock') return '超频博弈'
  return ''
}

function resultText(result: MatchResult): string {
  if (result === 'win') return '胜利'
  if (result === 'loss') return '失败'
  return '待核实'
}

export function matchesFilter(match: Match, criteria: MatchFilterCriteria): boolean {
  if (criteria.result && match.result !== criteria.result) return false

  if (criteria.mode === '__none__') {
    if (match.mode != null) return false
  } else if (criteria.mode && match.mode !== criteria.mode) {
    return false
  }

  const rating = (match.rating ?? '').trim()
  if (criteria.rating === '__none__') {
    if (rating !== '') return false
  } else if (criteria.rating && rating !== criteria.rating) {
    return false
  }

  if (criteria.missing && !isMatchMissingField(match, criteria.missing)) {
    return false
  }

  const query = criteria.query.trim().toLowerCase()
  if (query) {
    const tokens = query.split(/\s+/).filter(Boolean)
    const haystack = [
      ...match.lineup,
      ...match.bonds,
      match.note ?? '',
      rating,
      match.rankBefore ?? '',
      match.rankAfter ?? '',
      modeText(match.mode),
      resultText(match.result)
    ]
      .join(' ')
      .toLowerCase()

    for (const token of tokens) {
      if (!haystack.includes(token)) return false
    }
  }

  return true
}

export function filterMatches(matches: Match[], criteria: MatchFilterCriteria): Match[] {
  if (!hasActiveMatchFilters(criteria)) return matches
  return matches.filter((match) => matchesFilter(match, criteria))
}

export function summarizeFilteredMatches(matches: Match[]): FilteredMatchSummary {
  let wins = 0
  let losses = 0
  let suspected = 0
  let durSum = 0
  let durCount = 0

  for (const match of matches) {
    if (match.result === 'win') wins++
    else if (match.result === 'loss') losses++
    else suspected++

    if (match.durationSec != null && Number.isFinite(match.durationSec)) {
      durSum += match.durationSec
      durCount++
    }
  }

  const settled = wins + losses
  return {
    total: matches.length,
    wins,
    losses,
    suspected,
    winRate: settled > 0 ? wins / settled : null,
    avgDurationSec: durCount > 0 ? durSum / durCount : null
  }
}

export function computeOverviewStats(matches: Match[]): OverviewStats {
  let wins = 0
  let losses = 0
  let totalDurationSec = 0
  let validDurationSum = 0
  let validDurationCount = 0
  let knownDurationGames = 0
  let squadHpSum = 0
  let knownSquadHpGames = 0

  for (const match of matches) {
    if (match.result === 'win') wins++
    else if (match.result === 'loss') losses++

    if (match.durationSec != null && Number.isFinite(match.durationSec)) {
      totalDurationSec += match.durationSec
      knownDurationGames++
      if (match.result === 'win' || match.result === 'loss') {
        validDurationSum += match.durationSec
        validDurationCount++
      }
    }

    if (match.squadHp != null && Number.isFinite(match.squadHp)) {
      squadHpSum += match.squadHp
      knownSquadHpGames++
    }
  }

  const chronological = [...matches].sort((a, b) => a.endedAt - b.endedAt || a.id - b.id)
  let winStreak = 0
  let lossStreak = 0
  let bestWinStreak = 0
  let bestLossStreak = 0
  for (const match of chronological) {
    if (match.result === 'win') {
      winStreak++
      lossStreak = 0
      bestWinStreak = Math.max(bestWinStreak, winStreak)
    } else if (match.result === 'loss') {
      lossStreak++
      winStreak = 0
      bestLossStreak = Math.max(bestLossStreak, lossStreak)
    } else {
      winStreak = 0
      lossStreak = 0
    }
  }

  const total = matches.length
  return {
    total,
    wins,
    losses,
    winRate: wins + losses > 0 ? wins / (wins + losses) : 0,
    totalDurationSec,
    avgDurationSec: validDurationCount > 0 ? validDurationSum / validDurationCount : null,
    bestWinStreak,
    bestLossStreak,
    knownDurationGames,
    unknownDurationGames: total - knownDurationGames,
    avgSquadHp: knownSquadHpGames > 0 ? squadHpSum / knownSquadHpGames : null,
    knownSquadHpGames
  }
}
