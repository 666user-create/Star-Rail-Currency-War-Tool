import test from 'node:test'
import assert from 'node:assert/strict'
import {
  DEFAULT_MATCH_FILTERS,
  computeOverviewStats,
  filterMatches,
  hasActiveMatchFilters,
  isMatchMissingField,
  summarizeFilteredMatches
} from '../src/shared/matchFilters.ts'

function makeMatch(overrides = {}) {
  return {
    id: 1,
    startedAt: 1700000000000,
    endedAt: 1700001800000,
    durationSec: 1800,
    result: 'win',
    lineup: ['飞霄', '砂金', '知更鸟'],
    bonds: ['追击×4', '公司×2'],
    rankChange: 1,
    season: 's3',
    source: 'ocr',
    screenshotPath: null,
    confidence: 0.9,
    note: '天胡追击开局',
    mode: 'standard',
    rankBefore: 'A7-3',
    rankAfter: 'A7-4',
    rating: 'SSS',
    squadHp: 85,
    ...overrides
  }
}

const sampleMatches = [
  makeMatch({ id: 1 }),
  makeMatch({
    id: 2,
    result: 'loss',
    mode: 'overclock',
    rating: 'A',
    squadHp: 12,
    durationSec: 2700,
    lineup: ['流萤', '阮·梅', '同谐主'],
    bonds: ['击破×4'],
    note: '超频翻车局',
    rankBefore: 'A8-1',
    rankAfter: 'A8-1'
  }),
  makeMatch({
    id: 3,
    result: 'suspected',
    mode: null,
    rating: null,
    squadHp: null,
    durationSec: null,
    lineup: ['黄泉', '椒丘'],
    bonds: ['减益×4'],
    note: null,
    rankBefore: null,
    rankAfter: null
  }),
  makeMatch({
    id: 4,
    result: 'win',
    mode: 'standard',
    rating: 'S',
    squadHp: 64,
    durationSec: 2100,
    lineup: ['飞霄', '托帕'],
    bonds: ['追击×2'],
    note: '奇遇给双倍',
    rankBefore: 'A7-4',
    rankAfter: ''
  })
]

test('DEFAULT_MATCH_FILTERS returns all matches untouched', () => {
  assert.equal(hasActiveMatchFilters(DEFAULT_MATCH_FILTERS), false)
  assert.deepEqual(filterMatches(sampleMatches, DEFAULT_MATCH_FILTERS).map((m) => m.id), [1, 2, 3, 4])
})

test('filters by result, mode, and rating accurately', () => {
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, result: 'win' }).map((m) => m.id),
    [1, 4]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, mode: 'overclock' }).map((m) => m.id),
    [2]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, mode: '__none__' }).map((m) => m.id),
    [3]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, rating: '__none__' }).map((m) => m.id),
    [3]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, rating: 'SSS' }).map((m) => m.id),
    [1]
  )
})

test('filters by missing fields including partial missing rank', () => {
  assert.equal(isMatchMissingField(sampleMatches[3], 'rank'), true)
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, missing: 'hp' }).map((m) => m.id),
    [3]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, missing: 'duration' }).map((m) => m.id),
    [3]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, missing: 'rank' }).map((m) => m.id),
    [3, 4]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, missing: 'any' }).map((m) => m.id),
    [3, 4]
  )
})

test('multi-keyword search matches across lineup, bonds, note, rank, and mode labels', () => {
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, query: '飞霄 追击' }).map((m) => m.id),
    [1, 4]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, query: '飞霄 奇遇' }).map((m) => m.id),
    [4]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, query: '超频 击破' }).map((m) => m.id),
    [2]
  )
  assert.deepEqual(
    filterMatches(sampleMatches, { ...DEFAULT_MATCH_FILTERS, query: 'a8-1' }).map((m) => m.id),
    [2]
  )
})

test('combines all active filters with AND semantics and summarizes correctly', () => {
  const filtered = filterMatches(sampleMatches, {
    query: '飞霄',
    result: 'win',
    mode: 'standard',
    rating: '',
    missing: 'rank'
  })
  assert.deepEqual(filtered.map((m) => m.id), [4])

  const summary = summarizeFilteredMatches(sampleMatches)
  assert.equal(summary.total, 4)
  assert.equal(summary.wins, 2)
  assert.equal(summary.losses, 1)
  assert.equal(summary.suspected, 1)
  assert.ok(summary.winRate != null && Math.abs(summary.winRate - 2 / 3) < 1e-6)
  assert.equal(summary.avgDurationSec, (1800 + 2700 + 2100) / 3)
})

test('computeOverviewStats computes filtered overview metrics and streaks accurately', () => {
  const ordered = [
    makeMatch({ id: 10, endedAt: 1000, result: 'win', durationSec: 1800, squadHp: 80 }),
    makeMatch({ id: 11, endedAt: 2000, result: 'win', durationSec: 2400, squadHp: 60 }),
    makeMatch({ id: 12, endedAt: 3000, result: 'suspected', durationSec: 600, squadHp: null }),
    makeMatch({ id: 13, endedAt: 4000, result: 'loss', durationSec: null, squadHp: 0 })
  ]
  // Pass unsorted input to verify chronological streak calculation
  const overview = computeOverviewStats([ordered[3], ordered[1], ordered[2], ordered[0]])
  assert.equal(overview.total, 4)
  assert.equal(overview.wins, 2)
  assert.equal(overview.losses, 1)
  assert.ok(Math.abs(overview.winRate - 2 / 3) < 1e-6)
  assert.equal(overview.totalDurationSec, 4800)
  // Average duration only counts settled (win/loss) matches with known duration
  assert.equal(overview.avgDurationSec, 2100)
  assert.equal(overview.knownDurationGames, 3)
  assert.equal(overview.unknownDurationGames, 1)
  assert.equal(overview.avgSquadHp, (80 + 60 + 0) / 3)
  assert.equal(overview.knownSquadHpGames, 3)
  assert.equal(overview.bestWinStreak, 2)
  assert.equal(overview.bestLossStreak, 1)

  const empty = computeOverviewStats([])
  assert.equal(empty.total, 0)
  assert.equal(empty.winRate, 0)
  assert.equal(empty.avgDurationSec, null)
  assert.equal(empty.avgSquadHp, null)
  assert.equal(empty.bestWinStreak, 0)
  assert.equal(empty.bestLossStreak, 0)
})
