import type {
  AppSettings,
  ArchiveInfo,
  BondStat,
  CelebrationData,
  DraftInput,
  DurationBucket,
  HourBucket,
  LineupStat,
  Match,
  OverviewStats,
  PetApi,
  PetBubbleContent,
  PetBubbleView,
  PetRect,
  RankPoint,
  RatingBucket,
  RecordingChange,
  RecordingDraft,
  TrayMenuAction,
  TrayMenuState,
  UpdateCheckResult
} from '@shared/types'
import { normalizeSettings } from '@shared/petPreferences'
import petSpriteUrl from '../../../../promo-video/public/assets/pet.png'
import rankBadgeUrl from '../../../../assets/rank/rank-a8.png'

type Listener<T> = (payload: T) => void

export interface WebUiState {
  panelOpen: boolean
  panelMaximized: boolean
  settingsOpen: boolean
  battleReportOpen: boolean
  trayMenuOpen: boolean
  lightboxSrc: string | null
  notice: string | null
}

const listeners = {
  records: new Set<() => void>(),
  draftFocus: new Set<Listener<string>>(),
  recording: new Set<Listener<RecordingChange>>(),
  settings: new Set<Listener<AppSettings>>(),
  petVisibility: new Set<Listener<boolean>>(),
  bubbleView: new Set<Listener<PetBubbleView>>(),
  trayState: new Set<Listener<TrayMenuState>>(),
  wizardProgress: new Set<Listener<{ line: string; percent: number }>>(),
  ui: new Set<Listener<WebUiState>>()
}

let cachedSettings: AppSettings = normalizeSettings(null)
let petVisible = true
let recordingStartedAt: number | null = null
let bubbleRevision = 0
let currentBubble: PetBubbleView = { content: null, side: 'left', revision: 0 }
let uiState: WebUiState = {
  panelOpen: true,
  panelMaximized: false,
  settingsOpen: false,
  battleReportOpen: false,
  trayMenuOpen: false,
  lightboxSrc: null,
  notice: null
}

function emitUi(): void {
  const snapshot = { ...uiState }
  listeners.ui.forEach((fn) => fn(snapshot))
}

function emitTrayState(): void {
  const snapshot: TrayMenuState = {
    petHidden: !petVisible,
    quietMode: cachedSettings.quietMode,
    recording: recordingStartedAt !== null
  }
  listeners.trayState.forEach((fn) => fn(snapshot))
}

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {})
    }
  })
  const text = await res.text()
  let parsed: unknown = null
  let parseFailed = false
  if (text) {
    try {
      parsed = JSON.parse(text)
    } catch {
      parseFailed = true
      parsed = null
    }
  }
  if (!res.ok) {
    const errMsg =
      parsed && typeof parsed === 'object' && 'error' in parsed && typeof (parsed as { error?: unknown }).error === 'string'
        ? (parsed as { error: string }).error
        : `请求失败 (${res.status})`
    throw new Error(errMsg)
  }
  if (parseFailed || !text.trim()) {
    throw new Error('接口返回格式异常，请刷新页面后重试')
  }
  return parsed as T
}

async function apiArray<T>(url: string): Promise<T[]> {
  const res = await apiJson<T[]>(url)
  return Array.isArray(res) ? res : []
}

function seasonQuery(season?: string | null): string {
  return season ? `?season=${encodeURIComponent(season)}` : ''
}

function pickFile(accept?: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    if (accept) input.accept = accept
    input.style.position = 'fixed'
    input.style.left = '-9999px'
    document.body.appendChild(input)
    let settled = false
    const finish = (file: File | null) => {
      if (settled) return
      settled = true
      input.remove()
      resolve(file)
    }
    input.addEventListener('change', () => {
      finish(input.files?.[0] ?? null)
    })
    input.addEventListener('cancel', () => finish(null))
    input.click()
  })
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取文件失败'))
    reader.readAsDataURL(file)
  })
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取剪贴板图片失败'))
    reader.readAsDataURL(blob)
  })
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  setTimeout(() => {
    URL.revokeObjectURL(url)
    a.remove()
  }, 1000)
}

async function readClipboardImageDataUrl(): Promise<string | null> {
  if (!navigator.clipboard || typeof navigator.clipboard.read !== 'function') {
    throw new Error('当前浏览器环境不支持直接读取剪贴板图片，请使用「导入截图」选择文件，或拖放图片到窗口。')
  }
  try {
    const items = await navigator.clipboard.read()
    for (const item of items) {
      const imageType = item.types.find((t) => t.startsWith('image/'))
      if (imageType) {
        const blob = await item.getType(imageType)
        return await blobToDataUrl(blob)
      }
    }
    return null
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      throw new Error('浏览器未授予剪贴板读取权限，请使用「导入截图」选择本地文件，或直接将图片拖放到面板。')
    }
    throw err
  }
}

async function renderCelebrationPng(data: CelebrationData, filename: string): Promise<string> {
  const width = 900
  const height = 1100
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('浏览器不支持画布导出')

  const bg = ctx.createRadialGradient(width / 2, 260, 40, width / 2, 320, 620)
  bg.addColorStop(0, '#1e2548')
  bg.addColorStop(0.55, '#12172f')
  bg.addColorStop(1, '#0a0e1f')
  ctx.fillStyle = bg
  ctx.fillRect(0, 0, width, height)

  ctx.strokeStyle = 'rgba(232, 196, 118, 0.55)'
  ctx.lineWidth = 2
  ctx.strokeRect(24, 24, width - 48, height - 48)
  ctx.strokeStyle = 'rgba(232, 196, 118, 0.22)'
  ctx.lineWidth = 1
  ctx.strokeRect(34, 34, width - 68, height - 68)

  ctx.textAlign = 'center'
  ctx.fillStyle = '#e8c476'
  ctx.font = 'bold 16px "Microsoft YaHei UI", sans-serif'
  ctx.fillText(data.rankLabel, width / 2, 86)

  ctx.fillStyle = '#a8acc1'
  ctx.font = '15px "Microsoft YaHei UI", sans-serif'
  ctx.fillText(`货币战争 · ${data.season}`, width / 2, 116)

  // Halo + badge
  const halo = ctx.createRadialGradient(width / 2, 270, 20, width / 2, 270, 150)
  halo.addColorStop(0, 'rgba(232, 196, 118, 0.34)')
  halo.addColorStop(1, 'rgba(232, 196, 118, 0)')
  ctx.fillStyle = halo
  ctx.beginPath()
  ctx.arc(width / 2, 270, 150, 0, Math.PI * 2)
  ctx.fill()

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image()
      el.onload = () => resolve(el)
      el.onerror = reject
      el.src = rankBadgeUrl
    })
    ctx.drawImage(img, width / 2 - 110, 160, 220, 220)
  } catch {
    // ignore missing image
  }

  ctx.fillStyle = '#fff3cf'
  ctx.font = 'bold 42px "Microsoft YaHei UI", sans-serif'
  ctx.fillText(`${data.rankLabel}  ${data.subLevel} · 满级`, width / 2, 438)

  ctx.fillStyle = '#e8c476'
  ctx.font = '600 16px "Microsoft YaHei UI", sans-serif'
  ctx.fillText('已 达 最 高 段 位', width / 2, 474)

  const d = new Date(data.achievedAt)
  const dateText = `${d.getFullYear()}.${String(d.getMonth() + 1).padStart(2, '0')}.${String(d.getDate()).padStart(2, '0')}`
  ctx.fillStyle = '#8b8fa8'
  ctx.font = '14px "Microsoft YaHei UI", sans-serif'
  ctx.fillText(`${dateText} 达成 · 历时 ${data.seasonDays} 天`, width / 2, 504)

  // Stats boxes
  const stats = [
    { label: '总对局', val: String(data.total) },
    { label: '胜率', val: `${Math.round(data.winRate * 100)}%` },
    { label: '总时长', val: `${(data.totalDurationSec / 3600).toFixed(1)}h` },
    { label: '最长连胜', val: String(data.bestWinStreak) }
  ]
  const boxW = 182
  const gap = 16
  const startX = (width - (boxW * 4 + gap * 3)) / 2
  stats.forEach((st, idx) => {
    const x = startX + idx * (boxW + gap)
    ctx.fillStyle = 'rgba(255, 255, 255, 0.04)'
    ctx.strokeStyle = 'rgba(232, 196, 118, 0.26)'
    ctx.lineWidth = 1
    ctx.fillRect(x, 542, boxW, 96)
    ctx.strokeRect(x, 542, boxW, 96)

    ctx.fillStyle = '#fff3cf'
    ctx.font = 'bold 30px Consolas, monospace'
    ctx.fillText(st.val, x + boxW / 2, 594)
    ctx.fillStyle = '#8b8fa8'
    ctx.font = '13px "Microsoft YaHei UI", sans-serif'
    ctx.fillText(st.label, x + boxW / 2, 622)
  })

  // Curve box
  const chartX = startX
  const chartY = 670
  const chartW = boxW * 4 + gap * 3
  const chartH = 260
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)'
  ctx.strokeStyle = 'rgba(232, 196, 118, 0.2)'
  ctx.fillRect(chartX, chartY, chartW, chartH)
  ctx.strokeRect(chartX, chartY, chartW, chartH)

  ctx.textAlign = 'left'
  ctx.fillStyle = '#e8c476'
  ctx.font = 'bold 14px "Microsoft YaHei UI", sans-serif'
  ctx.fillText(`段位走势（封顶前 ${Math.max(0, data.curve.length - 1)} 局）`, chartX + 20, chartY + 32)

  if (data.curve.length > 1) {
    const pts = data.curve
    const vals = pts.map((p) => p.cumulative)
    const minV = Math.min(...vals)
    const maxV = Math.max(...vals, minV + 1)
    const padX = 24
    const padTop = 52
    const padBot = 28
    const innerW = chartW - padX * 2
    const innerH = chartH - padTop - padBot
    ctx.strokeStyle = '#e8c476'
    ctx.lineWidth = 2.5
    ctx.beginPath()
    pts.forEach((p, idx) => {
      const x = chartX + padX + (idx / Math.max(1, pts.length - 1)) * innerW
      const y = chartY + padTop + (1 - (p.cumulative - minV) / (maxV - minV)) * innerH
      if (idx === 0) ctx.moveTo(x, y)
      else ctx.lineTo(x, y)
    })
    ctx.stroke()
  }

  ctx.textAlign = 'center'
  ctx.fillStyle = '#e8c476'
  ctx.font = 'bold 16px "Microsoft YaHei UI", sans-serif'
  ctx.fillText('货 币 战 争 桌 宠', width / 2, 1005)
  ctx.fillStyle = '#8b8fa8'
  ctx.font = '12px "Microsoft YaHei UI", sans-serif'
  ctx.fillText('数据仅存本地 · 非米哈游官方作品', width / 2, 1032)

  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
  if (!blob) throw new Error('生成 PNG 失败')
  triggerDownload(blob, filename)
  return filename
}

export function subscribeWebUi(listener: Listener<WebUiState>): () => void {
  listeners.ui.add(listener)
  listener({ ...uiState })
  return () => { listeners.ui.delete(listener) }
}

export function setWebUiPatch(patch: Partial<WebUiState>): void {
  uiState = { ...uiState, ...patch }
  emitUi()
}

export function getWebUiState(): WebUiState {
  return { ...uiState }
}

export async function importImageDataUrl(dataUrl: string, ocrText?: string): Promise<RecordingDraft> {
  const draft = await apiJson<RecordingDraft>('/api/drafts/import', {
    method: 'POST',
    body: JSON.stringify({ dataUrl, ocrText })
  })
  listeners.records.forEach((fn) => fn())
  listeners.draftFocus.forEach((fn) => fn(draft.id))
  return draft
}

export async function recognizeDraftWithOcrText(id: string, ocrText: string): Promise<RecordingDraft> {
  const draft = await apiJson<RecordingDraft>(`/api/drafts/${encodeURIComponent(id)}/recognize`, {
    method: 'POST',
    body: JSON.stringify({ ocrText })
  })
  listeners.records.forEach((fn) => fn())
  return draft
}

export type ReportScenario =
  | 'real'
  | 'sim-slump'
  | 'sim-starter'
  | 'sim-grind'
  | 'sim-overclock'
  | 'sim-dominance'
  | 'sim-unbeaten'

export interface WebBattleReport {
  title: string
  headline: string
  highlights: string[]
  lineupAdvice: string[]
  nextGoal: string
  chimeraQuote: string
  scenario: ReportScenario
  isSimulated: boolean
  engineLabel: string
  generatedAt: number
  matchCount: number
  seasonLabel: string
}

export function requestBattleReport(options: {
  season?: string | null
  scenario?: ReportScenario
}): Promise<WebBattleReport> {
  return apiJson<WebBattleReport>('/api/report', {
    method: 'POST',
    body: JSON.stringify(options)
  })
}

export function openBattleReportModal(): void {
  setWebUiPatch({ battleReportOpen: true, trayMenuOpen: false })
}

export async function restoreDatabaseFromFile(file: File): Promise<{ ok: boolean; count?: number; error?: string }> {
  const bytes = await file.arrayBuffer()
  const res = await fetch('/api/restore', {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: bytes
  })
  const parsed = (await res.json()) as { ok: boolean; count?: number; error?: string }
  if (!res.ok || !parsed.ok) {
    return { ok: false, error: parsed.error || `恢复失败 (${res.status})` }
  }
  recordingStartedAt = null
  listeners.recording.forEach((fn) => fn({ startedAt: null, match: null }))
  listeners.records.forEach((fn) => fn())
  emitTrayState()
  return parsed
}

export async function importCsvText(csv: string): Promise<{ ok: boolean; imported?: number; skipped?: number; error?: string }> {
  const res = await apiJson<{ ok: boolean; imported?: number; skipped?: number; error?: string }>('/api/import/csv', {
    method: 'POST',
    body: JSON.stringify({ csv })
  })
  if (res.ok) {
    listeners.records.forEach((fn) => fn())
  }
  return res
}

export function createWebApi(): PetApi {
  return {
    listMatches: (limit, season) => {
      const params = new URLSearchParams()
      if (limit != null) params.set('limit', String(limit))
      if (season) params.set('season', season)
      const q = params.toString()
      return apiArray<Match>(`/api/matches${q ? `?${q}` : ''}`)
    },
    getMatch: (id) => apiJson<Match | null>(`/api/matches/${id}`),
    removeMatch: async (id) => {
      const deleted = await apiJson<Match | null>(`/api/matches/${id}`, { method: 'DELETE' })
      listeners.records.forEach((fn) => fn())
      return deleted
    },
    seasons: () => apiArray<string>('/api/stats/seasons'),
    overview: (season) => apiJson<OverviewStats>(`/api/stats/overview${seasonQuery(season)}`),
    lineupStats: (season) => apiArray<LineupStat>(`/api/stats/lineups${seasonQuery(season)}`),
    bondStats: (season) => apiArray<BondStat>(`/api/stats/bonds${seasonQuery(season)}`),
    rankCurve: (season) => apiArray<RankPoint>(`/api/stats/rank-curve${seasonQuery(season)}`),
    durationHistogram: (season) => apiArray<DurationBucket>(`/api/stats/duration-hist${seasonQuery(season)}`),
    hourHistogram: (season) => apiArray<HourBucket>(`/api/stats/hour-hist${seasonQuery(season)}`),
    ratingStats: (season) => apiArray<RatingBucket>(`/api/stats/ratings${seasonQuery(season)}`),
    celebrationData: (season) => apiJson<CelebrationData | null>(`/api/stats/celebration${seasonQuery(season)}`),
    saveCelebrationCapture: (dataJson, suggestedName) => {
      const data = JSON.parse(dataJson) as CelebrationData
      return renderCelebrationPng(data, suggestedName)
    },

    isRecording: async () => {
      const res = await apiJson<{ startedAt: number | null }>('/api/recording')
      recordingStartedAt = res.startedAt
      emitTrayState()
      return res.startedAt
    },
    recordStart: async () => {
      const res = await apiJson<{ startedAt: number }>('/api/recording/start', { method: 'POST' })
      recordingStartedAt = res.startedAt
      listeners.recording.forEach((fn) => fn({ startedAt: recordingStartedAt, match: null }))
      emitTrayState()
      return res.startedAt
    },
    recordEnd: async () => {
      const res = await apiJson<{ draft: RecordingDraft | null }>('/api/recording/end', { method: 'POST' })
      recordingStartedAt = null
      listeners.recording.forEach((fn) => fn({ startedAt: null, match: null }))
      listeners.records.forEach((fn) => fn())
      if (res.draft) {
        setWebUiPatch({ panelOpen: true })
        listeners.draftFocus.forEach((fn) => fn(res.draft!.id))
      }
      emitTrayState()
      return res.draft
    },
    listDrafts: () => apiArray<RecordingDraft>('/api/drafts'),
    importScreenshot: async () => {
      const file = await pickFile('image/png,image/jpeg,image/webp')
      if (!file) return null
      const dataUrl = await fileToDataUrl(file)
      return importImageDataUrl(dataUrl)
    },
    importClipboardImage: async () => {
      const dataUrl = await readClipboardImageDataUrl()
      if (!dataUrl) return null
      return importImageDataUrl(dataUrl)
    },
    canPasteImage: async () => true,
    recognizeDraft: (id) =>
      apiJson<RecordingDraft>(`/api/drafts/${encodeURIComponent(id)}/recognize`, {
        method: 'POST',
        body: JSON.stringify({})
      }),
    replaceDraftScreenshot: async (id) => {
      const file = await pickFile('image/png,image/jpeg,image/webp')
      if (!file) throw new Error('已取消选择图片')
      const dataUrl = await fileToDataUrl(file)
      const draft = await apiJson<RecordingDraft>(`/api/drafts/${encodeURIComponent(id)}/replace`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl })
      })
      listeners.records.forEach((fn) => fn())
      return draft
    },
    replaceDraftWithClipboard: async (id) => {
      const dataUrl = await readClipboardImageDataUrl()
      if (!dataUrl) throw new Error('剪贴板里没有图片。请先截图，或使用「换一张图」上传文件。')
      const draft = await apiJson<RecordingDraft>(`/api/drafts/${encodeURIComponent(id)}/replace`, {
        method: 'POST',
        body: JSON.stringify({ dataUrl })
      })
      listeners.records.forEach((fn) => fn())
      return draft
    },
    captureDraft: (id) =>
      apiJson<RecordingDraft>(`/api/drafts/${encodeURIComponent(id)}/recognize`, {
        method: 'POST',
        body: JSON.stringify({})
      }),
    confirmDraft: async (id, input: DraftInput) => {
      const match = await apiJson<Match>(`/api/drafts/${encodeURIComponent(id)}/confirm`, {
        method: 'POST',
        body: JSON.stringify(input)
      })
      listeners.records.forEach((fn) => fn())
      listeners.recording.forEach((fn) => fn({ startedAt: recordingStartedAt, match }))
      return match
    },
    updateMatch: async (id, input: DraftInput) => {
      const match = await apiJson<Match>(`/api/matches/${id}`, {
        method: 'PUT',
        body: JSON.stringify(input)
      })
      listeners.records.forEach((fn) => fn())
      return match
    },
    discardDraft: async (id) => {
      await apiJson<{ ok: boolean }>(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' })
      listeners.records.forEach((fn) => fn())
    },
    draftScreenshot: async (id) => {
      const res = await apiJson<{ dataUrl: string | null }>(`/api/drafts/${encodeURIComponent(id)}/image`)
      return res.dataUrl
    },
    matchScreenshot: async (id) => {
      const res = await apiJson<{ dataUrl: string | null }>(`/api/matches/${id}/image`)
      return res.dataUrl
    },
    openDraftImage: async (id) => {
      const res = await apiJson<{ dataUrl: string | null }>(`/api/drafts/${encodeURIComponent(id)}/image`)
      if (!res.dataUrl) return false
      setWebUiPatch({ lightboxSrc: res.dataUrl })
      return true
    },
    openMatchImage: async (id) => {
      const res = await apiJson<{ dataUrl: string | null }>(`/api/matches/${id}/image`)
      if (!res.dataUrl) return false
      setWebUiPatch({ lightboxSrc: res.dataUrl })
      return true
    },

    onRecordsChanged: (listener) => {
      listeners.records.add(listener)
      return () => { listeners.records.delete(listener) }
    },
    onDraftFocus: (listener) => {
      listeners.draftFocus.add(listener)
      return () => { listeners.draftFocus.delete(listener) }
    },
    onRecordingChange: (listener) => {
      listeners.recording.add(listener)
      return () => { listeners.recording.delete(listener) }
    },

    launchGame: async () => 'noLauncher',
    exportCsv: async () => {
      const res = await apiJson<{ ok: boolean; csv: string; count: number; filename: string }>('/api/export/csv')
      const blob = new Blob(['\uFEFF' + res.csv], { type: 'text/csv;charset=utf-8' })
      triggerDownload(blob, res.filename)
      return { ok: true, path: res.filename, count: res.count }
    },
    backupData: async () => {
      const res = await apiJson<{ ok: boolean; filename?: string; dataBase64?: string; error?: string }>('/api/backup')
      if (!res.ok || !res.dataBase64 || !res.filename) {
        return { ok: false, error: res.error || '备份失败' }
      }
      const raw = atob(res.dataBase64)
      const bytes = new Uint8Array(raw.length)
      for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
      triggerDownload(new Blob([bytes], { type: 'application/octet-stream' }), res.filename)
      return { ok: true, path: res.filename }
    },
    restoreData: async () => {
      const file = await pickFile()
      if (!file) return { ok: false, canceled: true }
      return restoreDatabaseFromFile(file)
    },
    listArchives: () => apiArray<ArchiveInfo>('/api/archives'),
    createArchive: (name) =>
      apiJson<{ ok: boolean; name?: string; error?: string }>('/api/archives', {
        method: 'POST',
        body: JSON.stringify({ name })
      }),
    switchArchive: async (name) => {
      const res = await apiJson<{ ok: boolean; name?: string; error?: string }>('/api/archives/switch', {
        method: 'POST',
        body: JSON.stringify({ name })
      })
      if (res.ok) {
        recordingStartedAt = null
        const latest = await apiJson<AppSettings>('/api/settings')
        cachedSettings = normalizeSettings(latest)
        listeners.settings.forEach((fn) => fn(cachedSettings))
        listeners.recording.forEach((fn) => fn({ startedAt: null, match: null }))
        listeners.records.forEach((fn) => fn())
        emitTrayState()
      }
      return res
    },
    deleteArchive: (name) =>
      apiJson<{ ok: boolean; error?: string }>(`/api/archives/${encodeURIComponent(name)}`, {
        method: 'DELETE'
      }),

    getSettings: async () => {
      const s = await apiJson<AppSettings>('/api/settings')
      cachedSettings = normalizeSettings(s)
      emitTrayState()
      return cachedSettings
    },
    setSettings: async (patch) => {
      const s = await apiJson<AppSettings>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify(patch)
      })
      cachedSettings = normalizeSettings(s)
      listeners.settings.forEach((fn) => fn(cachedSettings))
      emitTrayState()
      return cachedSettings
    },
    pickScreenshotDir: async () => null,
    currentScreenshotDir: async () => '服务端 data/screenshots（Web 模式默认）',
    onSettingsChanged: (listener) => {
      listeners.settings.add(listener)
      return () => { listeners.settings.delete(listener) }
    },

    petVisibility: async () => petVisible,
    onPetVisibility: (listener) => {
      listeners.petVisibility.add(listener)
      return () => { listeners.petVisibility.delete(listener) }
    },
    petHide: () => {
      petVisible = false
      listeners.petVisibility.forEach((fn) => fn(false))
      emitTrayState()
    },
    petShow: () => {
      petVisible = true
      listeners.petVisibility.forEach((fn) => fn(true))
      emitTrayState()
    },
    sprite: async () => petSpriteUrl,
    officialModel: async () => null,

    panelToggle: () => {
      setWebUiPatch({ panelOpen: !uiState.panelOpen })
    },
    panelMinimize: () => {
      setWebUiPatch({ panelOpen: false })
    },
    panelToggleMaximize: async () => {
      const next = !uiState.panelMaximized
      setWebUiPatch({ panelMaximized: next })
      return next
    },
    panelIsMaximized: async () => uiState.panelMaximized,

    petShape: (_rects: PetRect[]) => { /* Electron-only transparent window region */ },
    petBubble: (content: PetBubbleContent | null) => {
      bubbleRevision += 1
      currentBubble = { content, side: 'left', revision: bubbleRevision }
      listeners.bubbleView.forEach((fn) => fn(currentBubble))
    },
    bubbleView: async () => currentBubble,
    onBubbleView: (listener) => {
      listeners.bubbleView.add(listener)
      return () => { listeners.bubbleView.delete(listener) }
    },
    bubbleMeasure: () => { /* Web bubble auto-sizes with CSS */ },
    petMenu: () => { /* No Electron window shape change needed */ },
    timerShape: () => { /* Web timer lives in overlay DOM */ },
    settingsOpen: () => {
      setWebUiPatch({ settingsOpen: true, trayMenuOpen: false })
    },
    petDrag: () => { /* Pointer drag handled directly in PetOverlay */ },
    quit: () => {
      petVisible = false
      listeners.petVisibility.forEach((fn) => fn(false))
      emitTrayState()
      setWebUiPatch({
        panelOpen: false,
        trayMenuOpen: false,
        notice: 'Web 端已收起界面，点击右下角小奇美拉图标可随时重新唤醒。'
      })
    },
    checkUpdate: async (): Promise<UpdateCheckResult> => ({
      hasUpdate: false,
      latest: '1.3.0',
      current: '1.3.0',
      downloadPage: ''
    }),
    openDownloadPage: async () => { /* Not used in Web */ },

    detectGamePath: async () => ({ path: null, message: 'Web 版不访问本地游戏安装目录。' }),
    pickGamePath: async () => null,
    runExtraction: async () => { /* Desktop-only Python extractor */ },
    onWizardProgress: (listener) => {
      listeners.wizardProgress.add(listener)
      return () => { listeners.wizardProgress.delete(listener) }
    },
    completeWizard: async () => { /* Desktop-only wizard */ },

    trayMenuState: async () => ({
      petHidden: !petVisible,
      quietMode: cachedSettings.quietMode,
      recording: recordingStartedAt !== null
    }),
    onTrayMenuState: (listener) => {
      listeners.trayState.add(listener)
      return () => { listeners.trayState.delete(listener) }
    },
    trayMenuAction: (action: TrayMenuAction) => {
      setWebUiPatch({ trayMenuOpen: false })
      if (action === 'toggle-pet') {
        petVisible = !petVisible
        listeners.petVisibility.forEach((fn) => fn(petVisible))
        emitTrayState()
      } else if (action === 'toggle-quiet') {
        void apiJson<AppSettings>('/api/settings', {
          method: 'PATCH',
          body: JSON.stringify({ quietMode: !cachedSettings.quietMode })
        }).then((s) => {
          cachedSettings = normalizeSettings(s)
          listeners.settings.forEach((fn) => fn(cachedSettings))
          emitTrayState()
        })
      } else if (action === 'open-panel') {
        setWebUiPatch({ panelOpen: true })
      } else if (action === 'open-settings') {
        setWebUiPatch({ settingsOpen: true })
      } else if (action === 'quit') {
        petVisible = false
        listeners.petVisibility.forEach((fn) => fn(false))
        emitTrayState()
        setWebUiPatch({
          panelOpen: false,
          notice: 'Web 端已收起界面，点击右下角小奇美拉图标可随时重新唤醒。'
        })
      }
    },
    trayMenuClose: () => {
      setWebUiPatch({ trayMenuOpen: false })
    }
  }
}
