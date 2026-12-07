import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Repository } from '../src/main/repository.ts'
import { generateLocalBattleReport } from '../src/main/battleReport.ts'

async function emptyRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cw-report-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return Repository.create(path.join(dir, 'matches.db'))
}

test('simulated scenarios generate structured local reports without DB data', async (t) => {
  const repo = await emptyRepo(t)
  const scenarios = ['sim-slump', 'sim-starter', 'sim-grind', 'sim-overclock', 'sim-dominance', 'sim-unbeaten']

  for (const scenario of scenarios) {
    const report = generateLocalBattleReport(repo, { scenario })
    assert.equal(report.isSimulated, true)
    assert.equal(report.scenario, scenario)
    assert.ok(report.title.length > 0)
    assert.ok(report.headline.length > 0)
    assert.ok(report.highlights.length >= 3)
    assert.ok(report.lineupAdvice.length >= 2)
    assert.ok(report.nextGoal.length > 0)
    assert.ok(report.chimeraQuote.length > 0)
    assert.match(report.chimeraQuote, /老板/)
    assert.doesNotMatch(report.chimeraQuote, /[（()）]/)
  }
})

test('real mode throws friendly error on empty repo and generates accurate report when populated', async (t) => {
  const repo = await emptyRepo(t)
  assert.throws(() => generateLocalBattleReport(repo, { scenario: 'real' }), /还没有正式战绩/)

  repo.insert({
    startedAt: 1000,
    endedAt: 1801000,
    durationSec: 1800,
    result: 'win',
    lineup: ['千冶•刃', '不死途'],
    bonds: ['巡海游侠'],
    rankChange: 5,
    season: '入画奇航',
    source: 'manual',
    screenshotPath: null,
    confidence: null,
    note: null,
    mode: 'standard',
    rankBefore: 'A7 翡翠1',
    rankAfter: 'A7 翡翠2',
    rating: 'SSS',
    squadHp: 100
  })

  const report = generateLocalBattleReport(repo, { scenario: 'real', season: '入画奇航' })
  assert.equal(report.isSimulated, false)
  assert.equal(report.matchCount, 1)
  assert.equal(report.seasonLabel, '入画奇航')
  assert.match(report.headline, /100%/)
})
