import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { DraftInput, Match, MatchResult } from '@shared/types'
import { SEASONS } from '@shared/seasons'
import {
  inspectMatchCompleteness,
  isRankFormatValid,
  type PatrolFieldKey
} from '@shared/matchPatrol'
import { RankPicker } from './RankPicker'
import { RESULT_LABEL, errorText } from './ReviewDraft'

const RESULT_OPTIONS: MatchResult[] = ['win', 'loss', 'suspected']

const localDateTime = (time: number): string => {
  const date = new Date(time)
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

const splitTokens = (raw: string): string[] =>
  [...new Set(raw.split(/[,，、;；\n]/).map((v) => v.trim()).filter(Boolean))]

type Form = {
  result: MatchResult
  startedAt: string
  durationUnknown: boolean
  durationMin: string
  mode: string
  rankBefore: string
  rankAfter: string
  rankChange: string
  rating: string
  squadHp: string
  lineup: string
  bonds: string
  season: string
  note: string
}

const toForm = (match: Match): Form => ({
  result: match.result,
  startedAt: match.startedAt == null ? '' : localDateTime(match.startedAt),
  durationUnknown: match.durationSec == null,
  durationMin: match.durationSec == null ? '' : String(Math.round((match.durationSec / 60) * 10) / 10),
  mode: match.mode ?? '',
  rankBefore: match.rankBefore ?? '',
  rankAfter: match.rankAfter ?? '',
  rankChange: match.rankChange == null ? '' : String(match.rankChange),
  rating: match.rating ?? '',
  squadHp: match.squadHp == null ? '' : String(match.squadHp),
  lineup: match.lineup.join('、'),
  bonds: match.bonds.join('、'),
  season: match.season,
  note: match.note ?? ''
})

export interface EditFocusTarget {
  key: PatrolFieldKey | null
  nonce: number
}

/** 已保存战绩的编辑表单：原地修改，不是落子无悔。 */
export default function EditMatch({ match, focusTarget, onCancel, onSaved }: {
  match: Match
  focusTarget?: EditFocusTarget | null
  onCancel: () => void
  onSaved: (match: Match) => Promise<void> | void
}) {
  const [form, setForm] = useState<Form>(() => toForm(match))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [activeTargetKey, setActiveTargetKey] = useState<PatrolFieldKey | null>(focusTarget?.key ?? null)

  const resultRef = useRef<HTMLSelectElement>(null)
  const modeRef = useRef<HTMLSelectElement>(null)
  const durationUnknownRef = useRef<HTMLInputElement>(null)
  const durationInputRef = useRef<HTMLInputElement>(null)
  const ratingRef = useRef<HTMLInputElement>(null)
  const rankBeforeRef = useRef<HTMLSelectElement>(null)
  const rankAfterRef = useRef<HTMLSelectElement>(null)
  const hpRef = useRef<HTMLInputElement>(null)
  const lineupRef = useRef<HTMLInputElement>(null)
  const bondsRef = useRef<HTMLInputElement>(null)

  const initialMissing = useMemo(() => inspectMatchCompleteness(match), [match])
  const liveMissing = useMemo(() => {
    const parsedDuration = Number(form.durationMin)
    const durationSec = form.durationUnknown || !form.durationMin.trim() || !Number.isFinite(parsedDuration) || parsedDuration < 0
      ? null
      : Math.round(parsedDuration * 60)
    const parsedHp = Number(form.squadHp)
    const squadHp = !form.squadHp.trim() || !Number.isInteger(parsedHp) || parsedHp < 0 ? null : parsedHp
    return inspectMatchCompleteness({
      ...match,
      result: form.result,
      mode: form.mode === 'standard' || form.mode === 'overclock' ? form.mode : null,
      durationSec,
      squadHp,
      rating: form.rating.trim() || null,
      rankBefore: form.rankBefore.trim() || null,
      rankAfter: form.rankAfter.trim() || null,
      lineup: splitTokens(form.lineup),
      bonds: splitTokens(form.bonds)
    })
  }, [form, match])

  const missingKeySet = useMemo(() => new Set(liveMissing.map((item) => item.key)), [liveMissing])
  const rankBeforeInvalid = !isRankFormatValid(form.rankBefore)
  const rankAfterInvalid = !isRankFormatValid(form.rankAfter)

  const edit = <K extends keyof Form>(key: K, value: Form[K]) => setForm((previous) => ({ ...previous, [key]: value }))

  const focusField = useCallback((key: PatrolFieldKey, currentDurationUnknown = form.durationUnknown, currentRankBefore = form.rankBefore) => {
    setActiveTargetKey(key)
    let target: HTMLElement | null = null
    switch (key) {
      case 'result':
        target = resultRef.current
        break
      case 'mode':
        target = modeRef.current
        break
      case 'duration':
        target = currentDurationUnknown ? durationUnknownRef.current : durationInputRef.current
        break
      case 'hp':
        target = hpRef.current
        break
      case 'rating':
        target = ratingRef.current
        break
      case 'rankAfter':
        target = rankAfterRef.current
        break
      case 'rankFormat':
        target = !isRankFormatValid(currentRankBefore) ? rankBeforeRef.current : rankAfterRef.current
        break
      case 'lineup':
        target = lineupRef.current
        break
      case 'bonds':
        target = bondsRef.current
        break
    }
    if (!target) return
    target.scrollIntoView({ behavior: 'smooth', block: 'center' })
    target.focus({ preventScroll: true })
    if (target instanceof HTMLInputElement && (target.type === 'text' || target.type === 'number' || target.type === '')) {
      target.select()
    }
  }, [form.durationUnknown, form.rankBefore])

  useEffect(() => {
    const key = focusTarget?.key
    if (!key) return
    const raf = window.requestAnimationFrame(() => {
      focusField(key, form.durationUnknown, form.rankBefore)
    })
    return () => window.cancelAnimationFrame(raf)
    // Intentionally triggered when patrol "立即补录" opens or jumps with a new nonce
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusTarget?.nonce, focusTarget?.key])

  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (saving) return
    setError('')
    const endedAt = match.endedAt
    const startedAt = form.startedAt.trim() ? new Date(form.startedAt).getTime() : null
    const durationMin = form.durationUnknown ? null : Number(form.durationMin)
    const durationSec = durationMin === null ? null : Math.round(durationMin * 60)
    const squadHp = form.squadHp.trim() ? Number(form.squadHp) : null
    // 段位变化由用户自己填（大段间有晋级赛，血量规则算不准）
    const rankChange = form.rankChange.trim() ? Number(form.rankChange) : null
    if (form.startedAt.trim() && !Number.isFinite(startedAt)) { setError('请填写有效的开局时间，或留空。'); return }
    if (startedAt !== null && startedAt > endedAt) { setError('开局时间不能晚于入库时间。'); return }
    if (durationSec !== null && (!form.durationMin.trim() || !Number.isFinite(durationMin as number) || (durationMin as number) < 0)) { setError('时长请填写非负分钟数，或勾选「时长未知」。'); return }
    if (rankChange !== null && !Number.isInteger(rankChange)) { setError('段位变化请填写整数；未知时留空。'); return }
    if (squadHp !== null && (!Number.isInteger(squadHp) || squadHp < 0)) { setError('队伍生命请填写非负整数；未知时留空。'); return }
    const input: DraftInput = {
      endedAt, startedAt, durationSec, result: form.result,
      mode: form.mode === 'standard' || form.mode === 'overclock' ? form.mode : null,
      rankBefore: form.rankBefore.trim() || null, rankAfter: form.rankAfter.trim() || null,
      rankChange, rating: form.rating.trim() || null, squadHp,
      lineup: splitTokens(form.lineup),
      bonds: splitTokens(form.bonds),
      season: form.season.trim(), note: form.note.trim() || null
    }
    setSaving(true)
    try {
      const saved = await window.api.updateMatch(match.id, input)
      await onSaved(saved)
    } catch (reason) { setError(errorText(reason, '保存失败，修改未写入。')) }
    finally { setSaving(false) }
  }

  const fieldLabel = (text: string, isMissing: boolean, badgeText = '待补全') => (
    <span className="field-label-row">
      <span>{text}</span>
      {isMissing && <em className="field-missing-badge">{badgeText}</em>}
    </span>
  )

  const fieldCls = (base: string, isMissing: boolean, key: PatrolFieldKey) =>
    [
      base,
      isMissing ? 'is-missing' : '',
      isMissing && activeTargetKey === key ? 'is-target-missing' : ''
    ]
      .filter(Boolean)
      .join(' ')

  const rankAfterMissing = missingKeySet.has('rankAfter') || rankAfterInvalid

  return (
    <form className="edit-match" onSubmit={submit}>
      {(initialMissing.length > 0 || liveMissing.length > 0) && (
        <div className={`edit-patrol-bar${liveMissing.length === 0 ? ' is-done' : ''}`} role="region" aria-label="待补全字段定位">
          {liveMissing.length > 0 ? (
            <>
              <span className="edit-patrol-label">点按定位未填项</span>
              <div className="edit-patrol-chips">
                {liveMissing.map((item) => (
                  <button
                    key={item.key}
                    type="button"
                    className={`edit-patrol-chip${activeTargetKey === item.key ? ' on' : ''}`}
                    onClick={() => focusField(item.key)}
                  >{item.label}</button>
                ))}
              </div>
            </>
          ) : (
            <span className="edit-patrol-done">巡检缺失项已全部填好，点下方「保存修改」生效</span>
          )}
        </div>
      )}

      <fieldset className="modal-grid">
        <label className={fieldCls('', missingKeySet.has('result'), 'result')}>
          {fieldLabel('结果', missingKeySet.has('result'), '待核实')}
          <select ref={resultRef} value={form.result} onChange={(event) => edit('result', event.target.value as MatchResult)}>
            {RESULT_OPTIONS.map((option) => <option key={option} value={option}>{RESULT_LABEL[option]}</option>)}
          </select>
        </label>
        <label className={fieldCls('', missingKeySet.has('mode'), 'mode')}>
          {fieldLabel('玩法模式', missingKeySet.has('mode'))}
          <select ref={modeRef} value={form.mode} onChange={(event) => edit('mode', event.target.value)}>
            <option value="">未知</option>
            <option value="standard">标准博弈</option>
            <option value="overclock">超频博弈</option>
          </select>
        </label>
        <label className="span2">
          开局时间（可选）
          <input type="datetime-local" step="1" value={form.startedAt} onChange={(event) => edit('startedAt', event.target.value)} />
        </label>
        <label className={fieldCls('check-field', missingKeySet.has('duration') && form.durationUnknown, 'duration')}>
          <input
            ref={durationUnknownRef}
            type="checkbox"
            checked={form.durationUnknown}
            onChange={(event) => {
              const checked = event.target.checked
              edit('durationUnknown', checked)
              if (!checked) {
                window.requestAnimationFrame(() => durationInputRef.current?.focus())
              }
            }}
          />
          时长未知
        </label>
        <label className={fieldCls('', missingKeySet.has('duration'), 'duration')}>
          {fieldLabel('本局时长（分钟）', missingKeySet.has('duration'))}
          <input
            ref={durationInputRef}
            type="number"
            min="0"
            step="0.1"
            value={form.durationMin}
            disabled={form.durationUnknown}
            onChange={(event) => edit('durationMin', event.target.value)}
            placeholder="如 12.5"
          />
        </label>
        <label>段位变化<input type="number" step="1" value={form.rankChange} onChange={(event) => edit('rankChange', event.target.value)} placeholder="如 +3" /></label>
        <label className={fieldCls('', missingKeySet.has('rating'), 'rating')}>
          {fieldLabel('结算评级', missingKeySet.has('rating'))}
          <input ref={ratingRef} value={form.rating} onChange={(event) => edit('rating', event.target.value)} placeholder="未知可留空" />
        </label>
        <RankPicker
          label="结算前段位（可选）"
          value={form.rankBefore}
          onChange={(next) => edit('rankBefore', next)}
          selectRef={rankBeforeRef}
          className={fieldCls('', rankBeforeInvalid, 'rankFormat')}
          badge={rankBeforeInvalid ? <em className="field-missing-badge">格式有误</em> : undefined}
        />
        <RankPicker
          label="结算后段位"
          value={form.rankAfter}
          onChange={(next) => edit('rankAfter', next)}
          selectRef={rankAfterRef}
          className={fieldCls('', rankAfterMissing, rankAfterInvalid ? 'rankFormat' : 'rankAfter')}
          badge={rankAfterMissing ? <em className="field-missing-badge">{rankAfterInvalid ? '格式有误' : '待补全'}</em> : undefined}
        />
        <label className={fieldCls('', missingKeySet.has('hp'), 'hp')}>
          {fieldLabel('队伍生命', missingKeySet.has('hp'))}
          <input ref={hpRef} type="number" min="0" step="1" value={form.squadHp} onChange={(event) => edit('squadHp', event.target.value)} placeholder="未知可留空" />
        </label>
        <div className="span2 season-tabs-field">
          <label>赛季</label>
          <div className="season-tabs" role="group" aria-label="这条记录所属赛季">
            {SEASONS.map((season) => (
              <button
                key={season.id}
                type="button"
                className={`season-tab ${form.season === season.id ? 'on' : ''}`}
                onClick={() => edit('season', season.id)}
              >{season.label}</button>
            ))}
            {form.season && !SEASONS.some((season) => season.id === form.season) && (
              <span className="season-tab custom on" title="历史记录里的自定义赛季名">{form.season}</span>
            )}
            {/* 允许清空赛季标注 */}
            {form.season && (
              <button type="button" className="season-tab clear" onClick={() => edit('season', '')}>清除</button>
            )}
          </div>
        </div>
        <label className={fieldCls('span2', missingKeySet.has('lineup'), 'lineup')}>
          {fieldLabel('阵容（角色）', missingKeySet.has('lineup'))}
          <input ref={lineupRef} value={form.lineup} onChange={(event) => edit('lineup', event.target.value)} placeholder="多个用顿号或逗号分隔" />
        </label>
        <label className={fieldCls('span2', missingKeySet.has('bonds'), 'bonds')}>
          {fieldLabel('羁绊', missingKeySet.has('bonds'))}
          <input ref={bondsRef} value={form.bonds} onChange={(event) => edit('bonds', event.target.value)} placeholder="羁绊名称，多个用顿号分隔（数量自己补，如 减益×2）" />
        </label>
        <label className="span2">备注<textarea rows={2} value={form.note} onChange={(event) => edit('note', event.target.value)} placeholder="可记录需要补充的信息" /></label>
      </fieldset>
      {error && <div className="inline-error" role="alert">{error}</div>}
      <div className="review-footer">
        <button className="tb-btn" type="button" onClick={onCancel} disabled={saving}>取消</button>
        <button className="primary-btn" type="submit" disabled={saving}>{saving ? '正在保存…' : '保存修改'}</button>
      </div>
    </form>
  )
}
