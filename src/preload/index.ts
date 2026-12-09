import { contextBridge, ipcRenderer } from 'electron'
import type { AppSettings, BattleReportScenario, DraftInput, PetApi, PetBubbleView, RecordingChange } from '../shared/types'

const api: PetApi = {
  listMatches: (limit?: number, season?: string | null) => ipcRenderer.invoke('record:list', limit, season),
  getMatch: (id: number) => ipcRenderer.invoke('record:get', id),
  /** 删除一条战绩；返回被删记录（不存在返回 null） */
  removeMatch: (id: number) => ipcRenderer.invoke('record:remove', id),
  seasons: () => ipcRenderer.invoke('stats:seasons'),
  overview: (season?: string | null) => ipcRenderer.invoke('stats:overview', season),
  lineupStats: (season?: string | null) => ipcRenderer.invoke('stats:lineups', season),
  bondStats: (season?: string | null) => ipcRenderer.invoke('stats:bonds', season),
  rankCurve: (season?: string | null) => ipcRenderer.invoke('stats:rankCurve', season),
  durationHistogram: (season?: string | null) => ipcRenderer.invoke('stats:durationHist', season),
  hourHistogram: (season?: string | null) => ipcRenderer.invoke('stats:hourHist', season),
  ratingStats: (season?: string | null) => ipcRenderer.invoke('stats:ratings', season),
  celebrationData: (season?: string | null) => ipcRenderer.invoke('stats:celebration', season),
  /** 用隐藏窗口渲染贺图并导出 PNG；dataJson 为 CelebrationData 的 JSON，返回保存路径（取消返回 null） */
  saveCelebrationCapture: (dataJson: string, suggestedName: string) =>
    ipcRenderer.invoke('celebration:capture', dataJson, suggestedName),
  isRecording: () => ipcRenderer.invoke('record:isRecording'),
  recordStart: () => ipcRenderer.invoke('record:start'),
  recordEnd: () => ipcRenderer.invoke('record:end'),
  listDrafts: () => ipcRenderer.invoke('draft:list'),
  importScreenshot: () => ipcRenderer.invoke('draft:import'),
  importClipboardImage: () => ipcRenderer.invoke('draft:paste'),
  canPasteImage: () => ipcRenderer.invoke('draft:can-paste'),
  recognizeDraft: (id: string) => ipcRenderer.invoke('draft:recognize', id),
  recognizeDraftWithText: (id: string, ocrText: string) => ipcRenderer.invoke('draft:recognize-text', id, ocrText),
  replaceDraftScreenshot: (id: string) => ipcRenderer.invoke('draft:replace', id),
  replaceDraftWithClipboard: (id: string) => ipcRenderer.invoke('draft:replace-paste', id),
  captureDraft: (id: string) => ipcRenderer.invoke('draft:capture', id),
  confirmDraft: (id: string, input: DraftInput) => ipcRenderer.invoke('draft:confirm', id, input),
  updateMatch: (id: number, input: DraftInput) => ipcRenderer.invoke('record:update', id, input),
  discardDraft: (id: string) => ipcRenderer.invoke('draft:discard', id),
  draftScreenshot: (id: string) => ipcRenderer.invoke('draft:image', id),
  matchScreenshot: (id: number) => ipcRenderer.invoke('record:image', id),
  openDraftImage: (id: string) => ipcRenderer.invoke('draft:open-image', id),
  openMatchImage: (id: number) => ipcRenderer.invoke('record:open-image', id),
  onRecordsChanged: (listener) => {
    const handler = (): void => listener()
    ipcRenderer.on('records:changed', handler)
    return () => ipcRenderer.removeListener('records:changed', handler)
  },
  onDraftFocus: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, id: string): void => listener(id)
    ipcRenderer.on('draft:focus', handler)
    return () => ipcRenderer.removeListener('draft:focus', handler)
  },
  onRecordingChange: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, change: RecordingChange): void => listener(change)
    ipcRenderer.on('record:changed', handler)
    return () => ipcRenderer.removeListener('record:changed', handler)
  },
  launchGame: () => ipcRenderer.invoke('game:launch'),
  exportCsv: () => ipcRenderer.invoke('record:exportCsv'),
  backupData: () => ipcRenderer.invoke('data:backup'),
  restoreData: () => ipcRenderer.invoke('data:restore'),
  listArchives: () => ipcRenderer.invoke('data:archives'),
  createArchive: (name: string) => ipcRenderer.invoke('data:archive-create', name),
  switchArchive: (name: string) => ipcRenderer.invoke('data:archive-switch', name),
  deleteArchive: (name: string) => ipcRenderer.invoke('data:archive-delete', name),
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: Partial<AppSettings>) => ipcRenderer.invoke('settings:set', patch),
  pickScreenshotDir: () => ipcRenderer.invoke('settings:pick-screenshot-dir'),
  currentScreenshotDir: () => ipcRenderer.invoke('settings:screenshot-dir'),
  onSettingsChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, settings: AppSettings): void => listener(settings)
    ipcRenderer.on('settings:changed', handler)
    return () => ipcRenderer.removeListener('settings:changed', handler)
  },
  petVisibility: () => ipcRenderer.invoke('pet:visibility'),
  onPetVisibility: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, visible: boolean): void => listener(visible)
    ipcRenderer.on('pet:visibility', handler)
    return () => ipcRenderer.removeListener('pet:visibility', handler)
  },
  onPetRecover: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, info: { reason: string }): void => listener(info)
    ipcRenderer.on('pet:recover', handler)
    return () => ipcRenderer.removeListener('pet:recover', handler)
  },
  petHide: () => ipcRenderer.send('pet:hide'),
  petShow: () => ipcRenderer.send('pet:show'),
  sprite: () => ipcRenderer.invoke('pet:sprite'),
  officialModel: () => ipcRenderer.invoke('pet:officialModel'),
  panelToggle: () => ipcRenderer.send('panel:toggle'),
  /** 面板窗口控制：无边框窗口需要自定义最小化/最大化按钮 */
  panelMinimize: () => ipcRenderer.send('panel:minimize'),
  panelToggleMaximize: () => ipcRenderer.invoke('panel:toggle-maximize') as Promise<boolean>,
  panelIsMaximized: () => ipcRenderer.invoke('panel:is-maximized') as Promise<boolean>,
  petShape: (rects) => ipcRenderer.send('pet:shape', rects),
  petBubble: (content) => ipcRenderer.send('pet:bubble', content),
  bubbleView: () => ipcRenderer.invoke('bubble:view'),
  onBubbleView: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, view: PetBubbleView): void => listener(view)
    ipcRenderer.on('bubble:view', handler)
    return () => ipcRenderer.removeListener('bubble:view', handler)
  },
  bubbleMeasure: (height, revision) => ipcRenderer.send('bubble:measure', height, revision),
  petMenu: (open) => ipcRenderer.send('pet:menu', open),
  timerShape: (rect, startedAt) => ipcRenderer.send('timer:shape', rect, startedAt),
  settingsOpen: () => ipcRenderer.send('settings:open'),
  petDrag: (action) => ipcRenderer.send('pet:drag', action),
  quit: () => ipcRenderer.send('app:quit'),
  // 版本检查
  checkUpdate: () => ipcRenderer.invoke('app:checkUpdate'),
  openDownloadPage: () => ipcRenderer.invoke('app:openDownload'),
  // 首次设置向导
  detectGamePath: () => ipcRenderer.invoke('wizard:detect-game'),
  pickGamePath: () => ipcRenderer.invoke('wizard:pick-game'),
  runExtraction: (gamePath) => ipcRenderer.invoke('wizard:extract', gamePath),
  onWizardProgress: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: { line: string; percent: number }): void => listener(payload)
    ipcRenderer.on('wizard:progress', handler)
    return () => ipcRenderer.removeListener('wizard:progress', handler)
  },
  completeWizard: (config) => ipcRenderer.invoke('wizard:complete', config),
  // 自定义托盘菜单
  trayMenuState: () => ipcRenderer.invoke('tray:state'),
  onTrayMenuState: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: import('@shared/types').TrayMenuState): void => listener(state)
    ipcRenderer.on('tray:state', handler)
    return () => ipcRenderer.removeListener('tray:state', handler)
  },
  trayMenuAction: (action) => ipcRenderer.send('tray:action', action),
  trayMenuClose: () => ipcRenderer.send('tray:action', 'close'),
  generateBattleReport: (options?: { season?: string | null; scenario?: BattleReportScenario }) =>
    ipcRenderer.invoke('report:generate', options)
}

contextBridge.exposeInMainWorld('api', api)
