import React, { useEffect, useState } from 'react'
import PanelApp from '../panel/App'
import PetOverlay from './PetOverlay'
import SettingsModal from './SettingsModal'
import BattleReportModal from './BattleReportModal'
import {
  getWebUiState,
  importCsvText,
  importImageDataUrl,
  restoreDatabaseFromFile,
  setWebUiPatch,
  subscribeWebUi,
  type WebUiState
} from './webApi'

export default function App() {
  const [ui, setUi] = useState<WebUiState>(() => getWebUiState())
  const [draggingFile, setDraggingFile] = useState(false)

  useEffect(() => {
    const off = subscribeWebUi(setUi)
    // 支持直接粘贴截图事件（iframe 内无 clipboard.read 权限时也可响应系统粘贴）
    const onPaste = (event: ClipboardEvent) => {
      const items = event.clipboardData?.items
      if (!items) return
      for (const item of items) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile()
          if (!blob) continue
          event.preventDefault()
          const reader = new FileReader()
          reader.onload = () => {
            const dataUrl = String(reader.result ?? '')
            if (dataUrl) void importImageDataUrl(dataUrl)
          }
          reader.readAsDataURL(blob)
          break
        }
      }
    }
    window.addEventListener('paste', onPaste)
    return () => {
      off()
      window.removeEventListener('paste', onPaste)
    }
  }, [])

  const onDragOver = (e: React.DragEvent) => {
    if (e.dataTransfer?.types?.includes('Files')) {
      e.preventDefault()
      setDraggingFile(true)
    }
  }

  const onDragLeave = (e: React.DragEvent) => {
    if (e.currentTarget === e.target) setDraggingFile(false)
  }

  const onDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    setDraggingFile(false)
    const file = e.dataTransfer?.files?.[0]
    if (!file) return

    const lower = file.name.toLowerCase()
    if (lower.endsWith('.db') || lower.endsWith('.sqlite') || lower.endsWith('.sqlite3')) {
      setWebUiPatch({ notice: `正在导入数据库「${file.name}」…` })
      try {
        const res = await restoreDatabaseFromFile(file)
        setWebUiPatch({
          panelOpen: true,
          notice: res.ok
            ? `已恢复数据库「${file.name}」，共 ${res.count ?? 0} 局战绩`
            : (res.error || '数据库恢复失败')
        })
      } catch (err) {
        setWebUiPatch({ notice: err instanceof Error ? err.message : '数据库恢复失败' })
      }
      return
    }

    if (lower.endsWith('.csv')) {
      setWebUiPatch({ notice: `正在导入 CSV「${file.name}」…` })
      try {
        const text = await file.text()
        const res = await importCsvText(text)
        setWebUiPatch({
          panelOpen: true,
          notice: res.ok
            ? `已导入 ${res.imported ?? 0} 条记录（跳过重复 ${res.skipped ?? 0} 条）`
            : (res.error || 'CSV 导入失败')
        })
      } catch (err) {
        setWebUiPatch({ notice: err instanceof Error ? err.message : 'CSV 导入失败' })
      }
      return
    }

    if (!file.type.startsWith('image/')) {
      setWebUiPatch({ notice: '请拖入结算截图（PNG/JPG/WebP）、matches.db 备份或导出的 .csv 文件。' })
      return
    }

    const reader = new FileReader()
    reader.onload = () => {
      const dataUrl = String(reader.result ?? '')
      if (dataUrl) {
        setWebUiPatch({ panelOpen: true })
        void importImageDataUrl(dataUrl)
      }
    }
    reader.readAsDataURL(file)
  }

  return (
    <div
      className={`web-shell ${draggingFile ? 'is-dragging' : ''}`}
      onDragOver={onDragOver}
      onDragLeave={onDragLeave}
      onDrop={(e) => void onDrop(e)}
    >
      {ui.panelOpen ? (
        <PanelApp />
      ) : (
        <div className="web-collapsed-stage">
          <div className="web-collapsed-card">
            <h2>货币战争作战记录已收起</h2>
            <p>
              {ui.notice || '小奇美拉仍在桌面待命，可点击右下角菜单或下方按钮重新打开战绩面板。'}
            </p>
            <div className="web-collapsed-actions">
              <button
                type="button"
                className="primary-btn"
                onClick={() => setWebUiPatch({ panelOpen: true, notice: null })}
              >
                打开战绩面板
              </button>
              <button
                type="button"
                className="tb-btn"
                onClick={() => {
                  window.api.petShow()
                  setWebUiPatch({ notice: null })
                }}
              >
                显示小奇美拉
              </button>
              <button
                type="button"
                className="tb-btn"
                onClick={() => window.api.settingsOpen()}
              >
                设置与存档
              </button>
            </div>
          </div>
        </div>
      )}

      <PetOverlay trayMenuOpen={ui.trayMenuOpen} panelOpen={ui.panelOpen} />

      {ui.panelOpen && ui.notice && (
        <div className="web-toast" role="status">
          <span>{ui.notice}</span>
          <button
            type="button"
            className="tb-btn close"
            aria-label="关闭提示"
            onClick={() => setWebUiPatch({ notice: null })}
          >
            ✕
          </button>
        </div>
      )}

      {ui.settingsOpen && (
        <SettingsModal onClose={() => setWebUiPatch({ settingsOpen: false })} />
      )}

      {ui.battleReportOpen && (
        <BattleReportModal onClose={() => setWebUiPatch({ battleReportOpen: false })} />
      )}

      {ui.lightboxSrc && (
        <div
          className="web-lightbox-mask"
          role="dialog"
          aria-modal="true"
          aria-label="原图预览"
          onClick={() => setWebUiPatch({ lightboxSrc: null })}
        >
          <img src={ui.lightboxSrc} alt="结算截图原图" onClick={(e) => e.stopPropagation()} />
          <button
            type="button"
            className="tb-btn"
            onClick={() => setWebUiPatch({ lightboxSrc: null })}
          >
            关闭预览
          </button>
        </div>
      )}
    </div>
  )
}
