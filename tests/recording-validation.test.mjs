import test from 'node:test'
import assert from 'node:assert/strict'
import { resolveSubmittedStartedAt, validateDraftInput } from '../src/shared/recordingValidation.ts'

const input = () => ({ result: 'suspected', lineup: [], bonds: [], rankChange: null, season: '', note: null, mode: null, rankBefore: null, rankAfter: null, rating: null, squadHp: null, endedAt: 1760000000000, durationSec: null })

test('历史截图没有开始时间与时长时保留未知，不伪造零分钟', () => {
  assert.equal(validateDraftInput(input()).durationSec, null)
  assert.equal(validateDraftInput({ ...input(), durationSec: 0 }).durationSec, 0)
  assert.equal(validateDraftInput({ ...input(), startedAt: null }).startedAt, null)
})

test('确认内容拒绝无效结果、数字、日期和结构，避免污染统计', () => {
  for (const patch of [
    { result: 'SSS' }, { durationSec: NaN }, { durationSec: -1 }, { rankChange: 1.5 },
    { endedAt: Infinity }, { endedAt: Date.now() + 172800000 },
    { startedAt: -1 }, { startedAt: 1.5 }, { startedAt: NaN }, { startedAt: 1760000000001 },
    { squadHp: -1 }, { lineup: '追击' }, { mode: 'guess' }
  ]) {
    assert.throws(() => validateDraftInput({ ...input(), ...patch }))
  }
})

test('确认时整理人工阵容与羁绊文本，保留原图未显示字段为空', () => {
  const checked = validateDraftInput({ ...input(), result: 'win', lineup: [' 追击 ', '追击', '', '燃血'], bonds: [' 狼狩×3 ', '狼狩×3'], rating: 'ss', rankBefore: '  ' })
  assert.deepEqual(checked.lineup, ['追击', '燃血'])
  assert.deepEqual(checked.bonds, ['狼狩×3'])
  assert.equal(checked.rating, 'SS')
  assert.equal(checked.rankBefore, null)
  assert.equal(checked.rankChange, null)
})

test('显式修改开局时间或留空时按原样入库，不强行用入库时间减时长反推', () => {
  const endedAt = 1760003600000
  const customStart = 1759990000000
  const withCustom = validateDraftInput({ ...input(), endedAt, startedAt: customStart, durationSec: 2700 })
  assert.equal(withCustom.startedAt, customStart)
  assert.equal(resolveSubmittedStartedAt(withCustom, null), customStart)

  const withBlankStart = validateDraftInput({ ...input(), endedAt, startedAt: null, durationSec: 2700 })
  assert.equal(withBlankStart.startedAt, null)
  assert.equal(resolveSubmittedStartedAt(withBlankStart, customStart), null)

  // 未传 startedAt 时兼容旧调用方：优先保留已有开局时间，否则按时长回推
  const legacy = validateDraftInput({ ...input(), endedAt, durationSec: 2700 })
  assert.equal(legacy.startedAt, undefined)
  assert.equal(resolveSubmittedStartedAt(legacy, customStart), customStart)
  assert.equal(resolveSubmittedStartedAt(legacy, null), endedAt - 2700 * 1000)
})
