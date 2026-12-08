import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectMatchCompleteness, isRankFormatValid, patrolMatches } from '../src/shared/matchPatrol.ts'

function completeMatch(overrides = {}) {
  return {
    id: 1,
    startedAt: 1700000000000,
    endedAt: 1700001800000,
    durationSec: 1800,
    result: 'win',
    lineup: ['飞霄', '砂金'],
    bonds: ['追击×4'],
    rankChange: 1,
    season: '入画奇航',
    source: 'ocr',
    screenshotPath: null,
    confidence: 0.95,
    note: null,
    mode: 'standard',
    rankBefore: null,
    rankAfter: 'A7 资本帝王4',
    rating: 'SSS',
    squadHp: 85,
    ...overrides
  }
}

test('complete match passes patrol even when optional rankBefore is omitted', () => {
  assert.deepEqual(inspectMatchCompleteness(completeMatch()), [])
  const summary = patrolMatches([completeMatch()])
  assert.equal(summary.all.length, 0)
  assert.equal(summary.active.length, 0)
  assert.equal(summary.ignored.length, 0)
})

test('detects all missing required/patrolled fields clearly', () => {
  const incomplete = completeMatch({
    id: 2,
    result: 'suspected',
    mode: null,
    durationSec: null,
    squadHp: null,
    rating: '',
    rankBefore: 'A7 资本帝王4',
    rankAfter: '',
    lineup: [],
    bonds: []
  })
  const labels = inspectMatchCompleteness(incomplete).map((f) => f.label)
  assert.deepEqual(labels, [
    '结果待核实',
    '模式',
    '时长',
    '血量',
    '评级',
    '结算后段位',
    '阵容',
    '羁绊'
  ])
})

test('flags invalid or overflow rank format in patrol', () => {
  const badRank = completeMatch({
    id: 3,
    rankBefore: 'A8 财富造物主25',
    rankAfter: 'A8 财富造物主'
  })
  const keys = inspectMatchCompleteness(badRank).map((f) => f.key)
  assert.ok(keys.includes('rankFormat'))
  assert.equal(isRankFormatValid(''), true)
  assert.equal(isRankFormatValid('A7 资本帝王4'), true)
  assert.equal(isRankFormatValid('A8 财富造物主25'), false)
  assert.equal(isRankFormatValid('A8 财富造物主'), false)
})

test('patrolMatches computes chronological sequence numbers, sorts newest first, and splits ignored matches', () => {
  const oldestIncomplete = completeMatch({ id: 10, endedAt: 1000, squadHp: null })
  const middleComplete = completeMatch({ id: 11, endedAt: 2000 })
  const newestIncomplete = completeMatch({ id: 12, endedAt: 3000, durationSec: null, rating: null })

  const summary = patrolMatches([middleComplete, newestIncomplete, oldestIncomplete], new Set([10]))
  assert.equal(summary.all.length, 2)
  assert.equal(summary.active.length, 1)
  assert.equal(summary.ignored.length, 1)

  assert.equal(summary.active[0].match.id, 12)
  assert.equal(summary.active[0].sequence, 3)
  assert.deepEqual(summary.active[0].missing.map((m) => m.label), ['时长', '评级'])

  assert.equal(summary.ignored[0].match.id, 10)
  assert.equal(summary.ignored[0].sequence, 1)
})
