import React, { useCallback, useEffect, useRef, useState } from 'react'
import { normalizeSettings } from '@shared/petPreferences'
import type { ArchiveInfo, PetActivity } from '@shared/types'
import { importCsvText, restoreDatabaseFromFile } from './webApi'

export default function SettingsModal({ onClose }: { onClose: () => void }) {
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [quietMode, setQuietMode] = useState(false)
  const [idleAnimations, setIdleAnimations] = useState(true)
  const [idleTalk, setIdleTalk] = useState(true)
  const [activity, setActivity] = useState<PetActivity>('normal')
  const [currentArchive, setCurrentArchive] = useState('main')
  const [archives, setArchives] = useState<ArchiveInfo[]>([])
  const [newArchiveName, setNewArchiveName] = useState('')
  const [csvText, setCsvText] = useState('')
  const [dropping, setDropping] = useState(false)
  const [status, setStatus] = useState<{ text: string; kind: '' | 'ok' | 'error' }>({ text: '正在读取设置…', kind: '' })
  const [confirmAction, setConfirmAction] = useState<
    | { type: 'switch'; name: string }
    | { type: 'delete'; name: string }
    | null
  >(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const showStatus = useCallback((text: string, kind: '' | 'ok' | 'error' = '', autoClearMs = 0) => {
    clearTimeout(timerRef.current)
    setStatus({ text, kind })
    if (autoClearMs > 0) {
      timerRef.current = setTimeout(() => setStatus({ text: '', kind: '' }), autoClearMs)
    }
  }, [])

  const loadAll = useCallback(async () => {
    try {
      const [rawSettings, rawList] = await Promise.all([window.api.getSettings(), window.api.listArchives()])
      const s = normalizeSettings(rawSettings)
      setQuietMode(s.quietMode === true)
      setIdleAnimations(s.idleAnimations !== false)
      setIdleTalk(s.idleTalk !== false)
      setActivity(['low', 'normal', 'high'].includes(s.activity) ? s.activity : 'normal')
      setCurrentArchive(s.archiveName || 'main')
      setArchives(Array.isArray(rawList) ? rawList : [])
      setLoaded(true)
      showStatus('')
    } catch {
      setArchives((prev) => (Array.isArray(prev) ? prev : []))
      showStatus('读取设置失败，请重试。', 'error')
    }
  }, [showStatus])

  useEffect(() => {
    void loadAll()
    const off = window.api.onSettingsChanged((raw) => {
      const s = normalizeSettings(raw)
      setQuietMode(s.quietMode === true)
      setIdleAnimations(s.idleAnimations !== false)
      setIdleTalk(s.idleTalk !== false)
      setActivity(['low', 'normal', 'high'].includes(s.activity) ? s.activity : 'normal')
      setCurrentArchive(s.archiveName || 'main')
    })
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      clearTimeout(timerRef.current)
      off()
      window.removeEventListener('keydown', onKey)
    }
  }, [loadAll, onClose])

  const saveSettingsForm = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!loaded || saving) return
    setSaving(true)
    showStatus('正在保存…')
    try {
      await window.api.setSettings({
        quietMode,
        idleAnimations,
        idleTalk,
        activity
      })
      showStatus('已保存 ✓', 'ok', 2200)
    } catch {
      showStatus('保存失败，请重试。', 'error')
    } finally {
      setSaving(false)
    }
  }

  const handleBackup = async () => {
    showStatus('正在导出备份…')
    try {
      const res = await window.api.backupData()
      if (res.ok) showStatus(`已下载备份 ${res.path ?? ''}`, 'ok', 3200)
      else if (!res.canceled) showStatus(res.error || '备份失败。', 'error')
    } catch {
      showStatus('备份失败。', 'error')
    }
  }

  const handleImportFile = async (file: File) => {
    const lower = file.name.toLowerCase()
    if (lower.endsWith('.csv')) {
      showStatus(`正在导入 CSV「${file.name}」…`)
      try {
        const text = await file.text()
        const res = await importCsvText(text)
        if (res.ok) {
          showStatus(`已导入 ${res.imported ?? 0} 条记录（跳过重复 ${res.skipped ?? 0} 条）`, 'ok', 4000)
          await loadAll()
        } else {
          showStatus(res.error || 'CSV 导入失败。', 'error')
        }
      } catch (err) {
        showStatus(err instanceof Error ? err.message : 'CSV 导入失败。', 'error')
      }
      return
    }

    showStatus(`正在恢复数据库「${file.name}」…`)
    try {
      const res = await restoreDatabaseFromFile(file)
      if (res.ok) {
        showStatus(`已恢复数据库（共 ${res.count ?? 0} 局），界面已刷新。`, 'ok', 4000)
        await loadAll()
      } else {
        showStatus(res.error || '恢复失败。', 'error')
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : '恢复失败。', 'error')
    }
  }

  const handleImportCsvPaste = async () => {
    if (!csvText.trim()) {
      showStatus('请先粘贴 CSV 内容。', 'error')
      return
    }
    showStatus('正在导入 CSV 战绩…')
    try {
      const res = await importCsvText(csvText)
      if (res.ok) {
        setCsvText('')
        showStatus(`已导入 ${res.imported ?? 0} 条记录（跳过重复 ${res.skipped ?? 0} 条）`, 'ok', 4000)
        await loadAll()
      } else {
        showStatus(res.error || 'CSV 导入失败。', 'error')
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : 'CSV 导入失败。', 'error')
    }
  }

  const createArchive = async () => {
    const clean = newArchiveName.trim()
    if (!clean) {
      showStatus('请输入存档名。', 'error')
      return
    }
    try {
      const res = await window.api.createArchive(clean)
      if (res.ok) {
        setNewArchiveName('')
        showStatus(`已创建存档「${res.name}」`, 'ok', 2500)
        const nextList = await window.api.listArchives()
        setArchives(Array.isArray(nextList) ? nextList : [])
      } else {
        showStatus(res.error || '创建失败。', 'error')
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : '创建失败。', 'error')
    }
  }

  const runSwitchArchive = async (name: string) => {
    setConfirmAction(null)
    showStatus('正在切换存档…')
    try {
      const res = await window.api.switchArchive(name)
      if (res.ok) {
        showStatus(`已切换到「${res.name}」`, 'ok', 2500)
        await loadAll()
      } else {
        showStatus(res.error || '切换失败。', 'error')
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : '切换失败。', 'error')
    }
  }

  const runDeleteArchive = async (name: string) => {
    setConfirmAction(null)
    try {
      const res = await window.api.deleteArchive(name)
      if (res.ok) {
        showStatus('已删除存档', 'ok', 2500)
        const nextList = await window.api.listArchives()
        setArchives(Array.isArray(nextList) ? nextList : [])
      } else {
        showStatus(res.error || '删除失败。', 'error')
      }
    } catch (err) {
      showStatus(err instanceof Error ? err.message : '删除失败。', 'error')
    }
  }

  const archiveList = Array.isArray(archives) ? archives : []

  return (
    <div className="modal-mask" onClick={onClose}>
      <div className="modal web-settings-modal" role="dialog" aria-modal="true" aria-label="桌宠设置" onClick={(e) => e.stopPropagation()}>
        <div className="modal-title">
          <span>桌宠设置</span>
          <button type="button" className="tb-btn close" aria-label="关闭设置" onClick={onClose}>✕</button>
        </div>

        <form className="web-settings-form" onSubmit={(e) => void saveSettingsForm(e)}>
          <fieldset className="web-settings-fields" disabled={!loaded || saving}>
            <div className="quiet-box">
              <label className="check-row">
                <input type="checkbox" checked={quietMode} onChange={(e) => setQuietMode(e.target.checked)} />
                安静模式
              </label>
              <div className="settings-hint indent">暂停主动动作和台词，仍回应点击和记录操作</div>
            </div>

            <div className="prefs-row">
              <label className="check-row">
                <input type="checkbox" checked={idleAnimations} disabled={quietMode} onChange={(e) => setIdleAnimations(e.target.checked)} />
                待机自动动作
              </label>
              <label className="check-row">
                <input type="checkbox" checked={idleTalk} disabled={quietMode} onChange={(e) => setIdleTalk(e.target.checked)} />
                主动说话
              </label>
            </div>

            <div className="freq-row">
              <label htmlFor="web-activity">活跃频率</label>
              <select id="web-activity" value={activity} disabled={quietMode} onChange={(e) => setActivity(e.target.value as PetActivity)}>
                <option value="low">低（90–180秒）</option>
                <option value="normal">适中（40–90秒）</option>
                <option value="high">高（20–45秒）</option>
              </select>
            </div>

            <div className="data-section">
              <div className="section-head">数据备份与恢复</div>
              <div className="row-btns">
                <button type="button" className="tb-btn" onClick={() => void handleBackup()}>下载备份 (.db)</button>
                <label className="tb-btn" style={{ display: 'inline-flex', alignItems: 'center', cursor: 'pointer' }}>
                  选择 .db / .csv 导入
                  <input
                    type="file"
                    style={{ display: 'none' }}
                    onChange={(e) => {
                      const file = e.target.files?.[0]
                      e.target.value = ''
                      if (file) void handleImportFile(file)
                    }}
                  />
                </label>
              </div>
              <div
                className={`db-dropzone ${dropping ? 'over' : ''}`}
                onDragOver={(e) => { e.preventDefault(); setDropping(true) }}
                onDragLeave={() => setDropping(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDropping(false)
                  const file = e.dataTransfer?.files?.[0]
                  if (file) void handleImportFile(file)
                }}
              >
                也可直接把电脑里的 <code>matches.db</code> 或导出的 <code>.csv</code> 文件拖放到这里导入
              </div>
              <details className="ocr-text">
                <summary>如果文件选择框受限，点此直接粘贴 CSV 战绩文本导入</summary>
                <div className="csv-import-box">
                  <textarea
                    rows={4}
                    value={csvText}
                    onChange={(e) => setCsvText(e.target.value)}
                    placeholder="在桌面端点击「导出 CSV」后，用记事本打开复制全文粘贴到这里即可导入（自动去重）…"
                  />
                  <button type="button" className="tb-btn" onClick={() => void handleImportCsvPaste()}>导入粘贴的 CSV</button>
                </div>
              </details>
              <div className="settings-hint">支持直接读取桌面端 <code>%APPDATA%\currency-war-pet\matches.db</code>（导入 .db 会覆盖当前存档，导入 .csv 为增量追加并自动去重）。</div>

              <div className="section-head" style={{ marginTop: 14 }}>存档（多账号）</div>
              <div className="archive-current">当前存档：{currentArchive}</div>
              <ul className="archive-list">
                {archiveList.map((a) => (
                  <li key={a.name} className={`archive-item ${a.name === currentArchive ? 'current' : ''}`}>
                    <span className="archive-name">{a.name}{a.name === currentArchive ? '（当前）' : ''}</span>
                    <span className="archive-meta">{a.count} 局</span>
                    {a.name !== currentArchive && (
                      <>
                        <button type="button" className="tb-btn" onClick={() => setConfirmAction({ type: 'switch', name: a.name })}>切换</button>
                        <button type="button" className="tb-btn danger" onClick={() => setConfirmAction({ type: 'delete', name: a.name })}>删除</button>
                      </>
                    )}
                  </li>
                ))}
                {!archiveList.length && <li className="settings-hint">暂无存档列表</li>}
              </ul>
              <div className="row-btns">
                <input
                  type="text"
                  value={newArchiveName}
                  onChange={(e) => setNewArchiveName(e.target.value)}
                  placeholder="新存档名（如：小号）"
                  autoComplete="off"
                />
                <button type="button" className="tb-btn" onClick={() => void createArchive()}>新建存档</button>
              </div>
              <div className="settings-hint">每个存档是一份独立的 SQLite 战绩库；切换存档会清空进行中的计时与草稿。</div>
            </div>

            <div className="desktop-note">
              <div className="section-head">桌面端专属功能说明</div>
              <div className="settings-hint">
                Web 版运行于浏览器与本地 Node 服务中：数据与截图均持久化至服务端 <code>data/</code> 目录；Windows 桌面透明穿透窗口、本地 PowerShell 自动 OCR、HYP.exe 游戏启动器唤起及 Python 3D 模型提取仅支持桌面客户端。
              </div>
            </div>
          </fieldset>

          {confirmAction && (
            <div className="discard-edit-prompt" role="alert">
              <span>
                {confirmAction.type === 'switch' && `切换到存档「${confirmAction.name}」？进行中的计时与草稿会被清空。`}
                {confirmAction.type === 'delete' && `删除存档「${confirmAction.name}」？该存档的战绩将无法恢复。`}
              </span>
              <button type="button" className="tb-btn" onClick={() => setConfirmAction(null)}>取消</button>
              <button
                type="button"
                className="tb-btn danger"
                onClick={() => {
                  if (confirmAction.type === 'switch') void runSwitchArchive(confirmAction.name)
                  else void runDeleteArchive(confirmAction.name)
                }}
              >
                确认
              </button>
            </div>
          )}

          <div className="save-row">
            <button type="submit" className="primary-btn" disabled={!loaded || saving}>保存设置</button>
            {status.text && <span className={`settings-status ${status.kind}`} role="status">{status.text}</span>}
          </div>
        </form>
      </div>
    </div>
  )
}
