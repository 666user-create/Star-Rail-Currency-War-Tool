import React, { useEffect, useMemo, useState } from 'react'
import type { DraftInput, MatchResult, RecordingDraft } from '@shared/types'
import { SEASONS } from '@shared/seasons'
import { RankPicker } from './RankPicker'

export const RESULT_LABEL: Record<MatchResult, string> = {
  win: '胜利', loss: '失败', suspected: '待核实'
}

export function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? `${fallback} ${error.message}` : fallback
}

export function ScreenshotPreview({ draftId, matchId, revision }: { draftId?: string; matchId?: number; revision?: string | number }) {
  const [image, setImage] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [openError, setOpenError] = useState('')
  useEffect(() => {
    let alive = true
    setLoading(true)
    setImage(null)
    setError('')
    const request = draftId ? window.api.draftScreenshot(draftId) : window.api.matchScreenshot(matchId!)
    void request.then((url) => { if (alive) setImage(url) }).catch((reason) => {
      if (alive) setError(errorText(reason, '无法读取原图。'))
    }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [draftId, matchId, revision])
  const openOriginal = async () => {
    setOpenError('')
    try {
      await (draftId ? window.api.openDraftImage(draftId) : window.api.openMatchImage(matchId!))
    } catch (reason) { setOpenError(errorText(reason, '无法打开原图。')) }
  }
  return <div className="screenshot-preview">
    <div className="screenshot-heading"><span>结算原图{image ? '（点击用看图器打开）' : ''}</span></div>
    <div className="image-frame">
      {image ? <img src={image} alt="本局保存的结算截图" title="点击用系统看图器打开原图" style={{ cursor: 'zoom-in' }} onClick={() => void openOriginal()} onError={() => { setImage(null); setError('图片无法显示，请重新截图或更换图片。') }} /> : <div className="image-empty">{loading ? '正在读取截图…' : error || (draftId ? '还没有截图。用截图工具截下结算画面后，按 Ctrl+V 粘贴，或点「换一张图」选择本地文件。' : '这条记录未保存原图。')}</div>}
      {openError && <div className="inline-error">{openError}</div>}
    </div>
  </div>
}

const localDateTime = (time: number): string => {
  const date = new Date(time)
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 19)
}

const initialForm = (draft: RecordingDraft) => ({
  result: draft.fields.result,
  startedAt: draft.startedAt == null ? '' : localDateTime(draft.startedAt),
  durationUnknown: draft.durationSec == null,
  // 时长按分钟展示输入（内部仍存秒）；有秒余数时保留小数一位，便于核对
  durationMin: draft.durationSec == null ? '' : String(Math.round((draft.durationSec / 60) * 10) / 10),
  mode: draft.fields.mode ?? '',
  rankBefore: draft.fields.rankBefore ?? '',
  rankAfter: draft.fields.rankAfter ?? '',
  rankChange: draft.fields.rankChange == null ? '' : String(draft.fields.rankChange),
  rating: draft.fields.rating ?? '',
  squadHp: draft.fields.squadHp == null ? '' : String(draft.fields.squadHp),
  lineup: draft.fields.lineup.join('、'),
  bonds: draft.fields.bonds.join('、'),
  season: draft.fields.season,
  note: draft.fields.note ?? ''
})

type DraftAction = 'close' | 'recognize' | 'replace' | 'paste'
const ACTION_LABEL: Record<DraftAction, string> = { close: '稍后确认', recognize: '重新识别', replace: '换图', paste: '粘贴截图' }

export default function ReviewDraft({ draft, onClose, onUpdate, onSaved, onDiscarded }: {
  draft: RecordingDraft
  onClose: () => void
  onUpdate: (draft: RecordingDraft) => void
  onSaved: () => Promise<void>
  onDiscarded: () => Promise<void>
}) {
  const draftVersion = JSON.stringify([draft.id, draft.fields, draft.startedAt, draft.endedAt, draft.durationSec, draft.status, draft.ocrText, draft.screenshotPath])
  const baseline = useMemo(() => initialForm(draft), [draftVersion])
  const [form, setForm] = useState(() => baseline)
  const [operation, setOperation] = useState<'save' | 'recognize' | 'replace' | 'paste' | 'discard' | null>(null)
  const [error, setError] = useState('')
  const [imageRevision, setImageRevision] = useState(0)
  const [pendingAction, setPendingAction] = useState<DraftAction | null>(null)
  const [ocrPasteText, setOcrPasteText] = useState('')
  // 无关记录刷新不覆盖正在核对的表单；重新识别完成才更新识别字段。
  useEffect(() => { setForm(baseline); setPendingAction(null) }, [baseline])
  const busy = operation !== null || draft.status !== 'review'
  const locked = busy || pendingAction !== null
  const dirty = JSON.stringify(form) !== JSON.stringify(baseline)
  const missingFields = [
    form.result === 'suspected' && '胜负', !form.mode && '模式',
    // 结算页只显示结算后的职级，所以「结算前」不算必填
    !form.rankAfter.trim() && '结算后职级',
    !form.rankChange.trim() && '职级变化', !form.rating.trim() && '评分',
    !form.squadHp.trim() && '小队生命', !form.lineup.trim() && '阵容', !form.bonds.trim() && '羁绊',
    !form.season.trim() && '赛季', form.durationUnknown && '对局时长'
  ].filter(Boolean) as string[]
  const edit = <K extends keyof typeof form>(key: K, value: typeof form[K]) => setForm((previous) => ({ ...previous, [key]: value }))

  const reviseScreenshot = async (kind: 'recognize' | 'replace' | 'paste') => {
    if (busy) return
    setError('')
    setOperation(kind)
    try {
      const next = kind === 'recognize' ? await window.api.recognizeDraft(draft.id) : kind === 'paste' ? await window.api.replaceDraftWithClipboard(draft.id) : await window.api.replaceDraftScreenshot(draft.id)
      onUpdate(next)
      setImageRevision((revision) => revision + 1)
    } catch (reason) {
      setError(errorText(reason, kind === 'recognize' ? '重新识别失败，可手动填写。' : kind === 'paste' ? '粘贴失败：剪贴板里可能没有图片，请先截图。' : '更换截图失败，请重试。'))
    } finally { setOperation(null) }
  }

  const runAction = (action: DraftAction) => {
    setPendingAction(null)
    if (action === 'close') onClose()
    else void reviseScreenshot(action)
  }
  const requestAction = (action: DraftAction) => {
    if (operation || (action !== 'close' && busy)) return
    if (dirty) { setPendingAction(action); return }
    runAction(action)
  }

  const confirm = async (event: React.FormEvent) => {
    event.preventDefault()
    if (locked) return
    setError('')
    // 导入草稿默认按确认入库时的当前时间入库；秒表计时草稿保留冻结结束时间
    // 导入草稿优先用截图左上角识别到的结束时间，未识别到才用当前时间；开始时间由用户自行填写。
  const endedAt = draft.startedAt == null ? (draft.endedAt > 0 ? draft.endedAt : Date.now()) : draft.endedAt
    const startedAt = form.startedAt.trim() ? new Date(form.startedAt).getTime() : null
    const durationMin = form.durationUnknown ? null : Number(form.durationMin)
    // 内部统一存秒；分钟输入换算成秒（允许一位小数分钟）
    const duration = durationMin === null ? null : Math.round(durationMin * 60)
    const squadHp = form.squadHp.trim() ? Number(form.squadHp) : null
    // 段位变化由用户自己填（大段间有晋级赛，血量规则算不准）
    const rankChange = form.rankChange.trim() ? Number(form.rankChange) : null
    if (form.startedAt.trim() && !Number.isFinite(startedAt)) { setError('请填写有效的开局时间，或留空。'); return }
    if (startedAt !== null && startedAt > endedAt) { setError(draft.startedAt == null ? '开局时间不能晚于当前入库时间。' : '开局时间不能晚于本局结束时间。'); return }
    if (duration !== null && (!form.durationMin.trim() || !Number.isFinite(durationMin as number) || (durationMin as number) < 0)) { setError('时长请填写非负分钟数，或勾选「时长未知」。'); return }
    if (rankChange !== null && !Number.isInteger(rankChange)) { setError('段位变化请填写整数；未知时留空。'); return }
    if (squadHp !== null && (!Number.isInteger(squadHp) || squadHp < 0)) { setError('队伍生命请填写非负整数；未知时留空。'); return }
    const input: DraftInput = {
      endedAt, startedAt, durationSec: duration, result: form.result,
      mode: form.mode === 'standard' || form.mode === 'overclock' ? form.mode : null,
      rankBefore: form.rankBefore.trim() || null, rankAfter: form.rankAfter.trim() || null,
      rankChange, rating: form.rating.trim() || null, squadHp,
      lineup: [...new Set(form.lineup.split(/[,，、;；\n]/).map((value) => value.trim()).filter(Boolean))],
      bonds: [...new Set(form.bonds.split(/[,，、;；\n]/).map((value) => value.trim()).filter(Boolean))],
      season: form.season.trim(), note: form.note.trim() || null
    }
    setOperation('save')
    try {
      await window.api.confirmDraft(draft.id, input)
      await onSaved()
    } catch (reason) { setError(errorText(reason, '保存失败，草稿仍可继续核对。')) }
    finally { setOperation(null) }
  }

  const discard = async () => {
    if (busy) return
    setOperation('discard')
    setError('')
    try { await window.api.discardDraft(draft.id); await onDiscarded() }
    catch (reason) { setError(errorText(reason, '丢弃失败，请重试。')) }
    finally { setOperation(null) }
  }

  return <div className="modal-mask review-mask">
    <section className="modal review-modal" role="dialog" aria-modal="true" aria-labelledby="review-title">
      <div className="modal-title"><div><h2 id="review-title">核对本局记录</h2><p className="muted">草稿不会计入统计，确认保存后才成为正式记录。</p></div><button className="tb-btn" type="button" disabled={!!operation || !!pendingAction} onClick={() => requestAction('close')}>稍后确认</button></div>
      <div className="review-body">
        <div className="review-original"><ScreenshotPreview key={`${draft.id}:${draft.screenshotPath}`} draftId={draft.id} revision={`${draft.status}:${imageRevision}`} />
          <div className="image-actions"><button className="tb-btn" type="button" disabled={locked} onClick={() => requestAction('paste')}>{operation === 'paste' ? '正在粘贴…' : '粘贴截图'}</button><button className="tb-btn" type="button" disabled={locked} onClick={() => requestAction('replace')}>{operation === 'replace' ? '正在选图…' : '换一张图'}</button><button className="tb-btn" type="button" disabled={locked || !draft.screenshotPath} onClick={() => requestAction('recognize')}>{operation === 'recognize' ? '识别中…' : '重新识别'}</button></div>
          <p className="field-hint">重新截图前请停留在结算界面；只截鼠标所在屏幕一帧，截图时暂时隐藏本工具，不会持续监屏。</p>
          <p className="field-hint">粘贴截图、换图或重新识别会替换未保存的字段修改；请先完成操作，再手动校正。</p>
          {draft.ocrText && <details className="ocr-text"><summary>查看识别文字</summary><pre>{draft.ocrText}</pre></details>}
          <details className="ocr-text">
            <summary>粘贴结算/记录识别文字自动解析</summary>
            <div className="ocr-paste-box">
              <textarea
                rows={4}
                value={ocrPasteText}
                onChange={(e) => setOcrPasteText(e.target.value)}
                placeholder="可将 QQ / 微信 / 系统截图识别出的文字粘贴到这里，点击下方「解析文字」自动填入结果、段位、评级与时长…"
              />
              <button
                type="button"
                className="tb-btn"
                disabled={locked || !ocrPasteText.trim()}
                onClick={() => {
                  setError('')
                  setOperation('recognize')
                  void window.api.recognizeDraftWithText(draft.id, ocrPasteText)
                    .then((next) => {
                      onUpdate(next)
                    })
                    .catch((reason) => setError(errorText(reason, '解析失败，可手动填写。')))
                    .finally(() => setOperation(null))
                }}
              >
                解析文字
              </button>
            </div>
          </details>
        </div>
        <form id="review-form" className="review-form" onSubmit={(event) => void confirm(event)}>
          <div className="review-notice">请对照原图核对自动填写的内容，识别不确定的项目可修改或留空。</div>
          <div className="review-missing" role="status">{missingFields.length ? `尚未填写（可留空）：${missingFields.join('、')}` : '主要记录字段已填写，请核对后保存。'}</div>
          {draft.status !== 'review' && <div className="inline-status" role="status">{draft.status === 'capturing' ? '正在获取截图…' : '正在识别截图…'}</div>}
          {draft.error && <div className="inline-error">{draft.error} 你仍可更换截图或手动填写。</div>}
          {draft.warnings.length > 0 && <ul className="review-warnings">{draft.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul>}
          <fieldset disabled={locked} className="review-fields">
            <label>对局结果<select value={form.result} onChange={(event) => edit('result', event.target.value as MatchResult)}>{Object.entries(RESULT_LABEL).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            <label>玩法模式<select value={form.mode} onChange={(event) => edit('mode', event.target.value)}><option value="">未知</option><option value="standard">标准博弈</option><option value="overclock">超频博弈</option></select></label>
            <label className="span2">
              开局时间（可选）
              <input type="datetime-local" step="1" value={form.startedAt} onChange={(event) => edit('startedAt', event.target.value)} />
              <span className="field-hint">默认按当前时间入库；补录离线对局时可按需填写，不填则留空。</span>
            </label>
            <div className="span2 duration-field"><label className="check-field"><input type="checkbox" checked={form.durationUnknown} onChange={(event) => edit('durationUnknown', event.target.checked)} />时长未知</label><label>本局时长（分钟）<input type="number" min="0" step="0.1" value={form.durationMin} disabled={form.durationUnknown} onChange={(event) => edit('durationMin', event.target.value)} placeholder="如 12.5；未知时不必估算" /></label><p className="field-hint">按分钟填写；导入截图通常无法还原时长，未知时长不参与总时长和平均时长统计。</p></div>
            <RankPicker label="结算前段位（可选）" value={form.rankBefore} onChange={(next) => edit('rankBefore', next)} />
            <RankPicker label="结算后段位" value={form.rankAfter} onChange={(next) => edit('rankAfter', next)} />
            <label>段位变化<input type="number" step="1" value={form.rankChange} onChange={(event) => edit('rankChange', event.target.value)} placeholder="如 +3" /></label>
            <label>结算评级<input value={form.rating} onChange={(event) => edit('rating', event.target.value)} placeholder="未知可留空" /></label>
            <label>队伍生命<input type="number" min="0" step="1" value={form.squadHp} onChange={(event) => edit('squadHp', event.target.value)} placeholder="未知可留空" /></label>
            <div className="span2 season-tabs-field">
              <label>赛季</label>
              <div className="season-tabs" role="group" aria-label="这一局所属赛季">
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
              </div>
            </div>
            <label className="span2">阵容（角色）<input value={form.lineup} onChange={(event) => edit('lineup', event.target.value)} placeholder="角色名，多个用顿号或逗号分隔" /></label>
            <label className="span2">羁绊<input value={form.bonds} onChange={(event) => edit('bonds', event.target.value)} placeholder="羁绊名称，多个用顿号或逗号分隔（数量请按原图自己补，如 减益×2）" /></label>
            <label className="span2">备注<textarea rows={2} value={form.note} onChange={(event) => edit('note', event.target.value)} placeholder="可记录需要补充核实的信息" /></label>
          </fieldset>
          {error && <div className="inline-error" role="alert">{error}</div>}
        </form>
      </div>
      {pendingAction && <div className="discard-edit-prompt" role="alert"><span>有尚未保存的手动修改。</span><button className="tb-btn" type="button" onClick={() => setPendingAction(null)}>继续核对</button><button className="tb-btn danger" type="button" onClick={() => runAction(pendingAction)}>放弃本次修改并{ACTION_LABEL[pendingAction]}</button></div>}
      <div className="review-footer"><button className="tb-btn danger" type="button" disabled={locked} onClick={() => void discard()}>{operation === 'discard' ? '正在丢弃…' : '丢弃草稿'}</button><span className="field-hint">更改在确认保存后写入；「待核实」不计胜负。</span><button className="primary-btn" type="submit" form="review-form" disabled={locked}>{operation === 'save' ? '正在保存…' : '确认并保存'}</button></div>
    </section>
  </div>
}
