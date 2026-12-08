import express from 'express'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createServer as createViteServer } from 'vite'
import { Repository } from './src/main/repository.ts'
import { RecordingStore } from './src/main/recordingStore.ts'
import { loadSettings, saveSettings } from './src/main/config.ts'
import { archiveDbPath, createArchive, deleteArchive, listArchives } from './src/main/archives.ts'
import { generateLocalBattleReport, type ReportScenario } from './src/main/battleReport.ts'
import { normalizeSettings } from './src/shared/petPreferences.ts'
import { defaultSeason } from './src/shared/seasons.ts'
import { resolveSubmittedStartedAt, validateDraftInput } from './src/shared/recordingValidation.ts'
import { parsePastedOcrText } from './src/shared/ocrParser.ts'
import type { AppSettings, DraftInput, Match, RecordFields, RecordingDraft } from './src/shared/types.ts'

const DATA_DIR = path.resolve(process.env.DATA_DIR || 'data')
const SCREENSHOTS_DIR = path.join(DATA_DIR, 'screenshots')
fs.mkdirSync(DATA_DIR, { recursive: true })
fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true })

let settings: AppSettings = loadSettings()
let repo: Repository = await Repository.create(archiveDbPath(settings.archiveName ?? 'main'))
const recordingStore = new RecordingStore(path.join(DATA_DIR, 'recording-state.json'))
let recordStartedAt: number | null = recordingStore.resumeRunningTimer()

function screenshotDir(): string {
  return settings.screenshotDir?.trim() || SCREENSHOTS_DIR
}

function saveDataUrlImage(dataUrl: string): string | null {
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl.trim())
  if (!match) return null
  const mime = match[1].toLowerCase()
  const ext = mime === 'image/jpeg' || mime === 'image/jpg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.png'
  const dir = screenshotDir()
  fs.mkdirSync(dir, { recursive: true })
  const filename = `shot-${Date.now()}-${randomUUID().slice(0, 8)}${ext}`
  const target = path.join(dir, filename)
  fs.writeFileSync(target, Buffer.from(match[2], 'base64'))
  return target
}

function readScreenshotDataUrl(filePath: string | null): string | null {
  if (!filePath) return null
  const resolved = path.isAbsolute(filePath) ? filePath : path.join(screenshotDir(), filePath)
  if (!fs.existsSync(resolved)) return null
  const ext = path.extname(resolved).toLowerCase()
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : 'image/png'
  return `data:${mime};base64,${fs.readFileSync(resolved).toString('base64')}`
}

function blankRecordFields(draft?: RecordingDraft): RecordFields {
  const overrides = { starts: settings.seasonStarts ?? {}, ends: settings.seasonEnds ?? {} }
  const season = draft?.startedAt != null
    ? draft.fields.season || defaultSeason(draft.startedAt, overrides)
    : (settings.recordSeason ?? '').trim() || defaultSeason(Date.now(), overrides)
  return {
    result: 'suspected',
    lineup: [],
    bonds: [],
    rankChange: null,
    season,
    note: null,
    mode: null,
    rankBefore: null,
    rankAfter: null,
    rating: null,
    squadHp: null
  }
}

function parseOptionalOcrText(text: string | undefined, draft: RecordingDraft): Partial<RecordingDraft> {
  const trimmed = (text ?? '').trim()
  if (!trimmed) {
    return {
      status: 'review',
      pageKind: 'unknown',
      ocrText: '',
      warnings: [
        'Web 版不支持调用 Windows 本地 OCR，请对照左侧原图手动核对填写，或在“粘贴识别文字”中填入文本解析。'
      ],
      error: null
    }
  }
  const analysis = parsePastedOcrText(trimmed)
  return {
    status: 'review',
    pageKind: analysis.pageKind,
    ocrText: analysis.text,
    fields: {
      ...blankRecordFields(draft),
      ...analysis.fields,
      lineup: analysis.fields.lineup?.length ? analysis.fields.lineup : draft.fields.lineup,
      bonds: analysis.fields.bonds?.length ? analysis.fields.bonds : draft.fields.bonds
    },
    warnings: analysis.warnings,
    error: null
  }
}

const app = express()
app.use(express.json({ limit: '100mb' }))
app.use('/api/restore', express.raw({ type: 'application/octet-stream', limit: '100mb' }))

app.get('/api/health', (_req, res) => {
  res.json({ ok: true })
})

// —— Matches & Stats ——
app.get('/api/matches', (req, res) => {
  const limit = req.query.limit ? Number(req.query.limit) : 500
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.list(limit, false, season))
})

app.get('/api/matches/:id', (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) { res.status(400).json({ error: '无效的对局 ID' }); return }
  res.json(repo.byId(id))
})

app.put('/api/matches/:id', (req, res) => {
  try {
    const id = Number(req.params.id)
    const { endedAt, startedAt, durationSec, ...fields } = validateDraftInput(req.body as DraftInput)
    const existingMatch = repo.byId(id)
    const match: Match = repo.update(id, {
      ...fields,
      endedAt,
      durationSec,
      startedAt: resolveSubmittedStartedAt({ endedAt, startedAt, durationSec }, existingMatch?.startedAt ?? null)
    })
    res.json(match)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '更新失败' })
  }
})

app.delete('/api/matches/:id', (req, res) => {
  const id = Number(req.params.id)
  if (!Number.isFinite(id)) { res.status(400).json({ error: '无效的对局 ID' }); return }
  res.json(repo.remove(id))
})

app.get('/api/matches/:id/image', (req, res) => {
  const id = Number(req.params.id)
  const match = Number.isFinite(id) ? repo.byId(id) : null
  res.json({ dataUrl: readScreenshotDataUrl(match?.screenshotPath ?? null) })
})

app.get('/api/stats/seasons', (_req, res) => {
  res.json(repo.seasons())
})

app.get('/api/stats/overview', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.overview(season))
})

app.get('/api/stats/lineups', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.lineupStats(season))
})

app.get('/api/stats/bonds', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.bondStats(season))
})

app.get('/api/stats/rank-curve', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.rankCurve(season))
})

app.get('/api/stats/duration-hist', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.durationHistogram(season))
})

app.get('/api/stats/hour-hist', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.hourHistogram(season))
})

app.get('/api/stats/ratings', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.ratingStats(season))
})

app.get('/api/stats/celebration', (req, res) => {
  const season = typeof req.query.season === 'string' ? req.query.season : null
  res.json(repo.celebrationData(season))
})

app.get('/api/export/csv', (_req, res) => {
  const csv = repo.exportCsv()
  const count = repo.list(5000, false, null).length
  const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
  res.json({ ok: true, csv, count, filename: `货币战争战绩-${stamp}.csv` })
})

// —— Recording & Drafts ——
app.get('/api/recording', (_req, res) => {
  res.json({ startedAt: recordStartedAt })
})

app.post('/api/recording/start', (_req, res) => {
  recordStartedAt = recordingStore.start()
  res.json({ startedAt: recordStartedAt })
})

app.post('/api/recording/end', (_req, res) => {
  const overrides = { starts: settings.seasonStarts ?? {}, ends: settings.seasonEnds ?? {} }
  const season = (settings.recordSeason ?? '').trim() || defaultSeason(Date.now(), overrides)
  const draft = recordingStore.end(Date.now(), season)
  if (!draft) {
    res.json({ draft: null })
    return
  }
  recordStartedAt = null
  res.json({ draft })
})

app.get('/api/drafts', (_req, res) => {
  res.json(recordingStore.list().filter((draft) => !repo.byDraftId(draft.id)))
})

app.post('/api/drafts/import', (req, res) => {
  try {
    const { dataUrl, ocrText } = (req.body ?? {}) as { dataUrl?: string; ocrText?: string }
    const screenshotPath = typeof dataUrl === 'string' && dataUrl ? saveDataUrlImage(dataUrl) : null
    const draft = recordingStore.createImport()
    const baseFields = blankRecordFields(draft)
    const parsed = parseOptionalOcrText(ocrText, draft)
    const updated = recordingStore.update(draft.id, {
      screenshotPath,
      fields: { ...baseFields, ...(parsed.fields ?? {}) },
      status: 'review',
      pageKind: parsed.pageKind ?? 'unknown',
      ocrText: parsed.ocrText ?? '',
      warnings: screenshotPath
        ? parsed.warnings ?? []
        : ['手动新建的待确认草稿，请填写本局信息后确认保存。'],
      error: null
    })
    res.json(updated)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '导入失败' })
  }
})

app.post('/api/drafts/:id/replace', (req, res) => {
  try {
    const id = req.params.id
    const draft = recordingStore.get(id)
    if (!draft) { res.status(404).json({ error: '草稿不存在' }); return }
    const { dataUrl, ocrText } = (req.body ?? {}) as { dataUrl?: string; ocrText?: string }
    const screenshotPath = typeof dataUrl === 'string' && dataUrl ? saveDataUrlImage(dataUrl) : draft.screenshotPath
    const parsed = parseOptionalOcrText(ocrText, draft)
    const updated = recordingStore.update(id, {
      screenshotPath,
      fields: { ...blankRecordFields(draft), ...(parsed.fields ?? {}) },
      status: 'review',
      pageKind: parsed.pageKind ?? 'unknown',
      ocrText: parsed.ocrText ?? '',
      warnings: parsed.warnings ?? [],
      error: null
    })
    res.json(updated)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '更新截图失败' })
  }
})

app.post('/api/drafts/:id/recognize', (req, res) => {
  try {
    const id = req.params.id
    const draft = recordingStore.get(id)
    if (!draft) { res.status(404).json({ error: '草稿不存在' }); return }
    const { ocrText } = (req.body ?? {}) as { ocrText?: string }
    const parsed = parseOptionalOcrText(ocrText, draft)
    const updated = recordingStore.update(id, {
      ...parsed,
      fields: ocrText?.trim() ? { ...blankRecordFields(draft), ...(parsed.fields ?? {}) } : draft.fields
    })
    res.json(updated)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '识别失败' })
  }
})

app.post('/api/drafts/:id/confirm', (req, res) => {
  try {
    const id = req.params.id
    const existing = repo.byDraftId(id)
    if (existing) {
      recordingStore.remove(id)
      res.json(existing)
      return
    }
    const draft = recordingStore.get(id)
    if (!draft) { res.status(404).json({ error: '这份草稿已处理，请刷新记录列表' }); return }
    const { endedAt, startedAt, durationSec, ...fields } = validateDraftInput(req.body as DraftInput)
    const match = repo.insert(
      {
        ...fields,
        endedAt,
        durationSec,
        startedAt: resolveSubmittedStartedAt({ endedAt, startedAt, durationSec }, draft.startedAt),
        screenshotPath: draft.screenshotPath,
        source: draft.ocrText.trim() ? 'ocr' : 'manual',
        confidence: null
      },
      id
    )
    recordingStore.remove(id)
    res.json(match)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '保存失败' })
  }
})

app.delete('/api/drafts/:id', (req, res) => {
  recordingStore.remove(req.params.id)
  res.json({ ok: true })
})

app.get('/api/drafts/:id/image', (req, res) => {
  const draft = recordingStore.get(req.params.id)
  res.json({ dataUrl: readScreenshotDataUrl(draft?.screenshotPath ?? null) })
})

// —— Settings ——
app.get('/api/settings', (_req, res) => {
  res.json(settings)
})

app.patch('/api/settings', (req, res) => {
  const next = normalizeSettings({ ...settings, ...(req.body ?? {}) })
  saveSettings(next)
  settings = next
  res.json(settings)
})

// —— Archives & Backup ——
app.get('/api/archives', async (_req, res) => {
  try {
    res.json(await listArchives())
  } catch (error) {
    res.status(500).json({ error: error instanceof Error ? error.message : '读取存档列表失败' })
  }
})

app.post('/api/archives', async (req, res) => {
  try {
    const created = await createArchive(String(req.body?.name ?? ''))
    res.json({ ok: true, name: created })
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : '创建存档失败' })
  }
})

app.post('/api/archives/switch', async (req, res) => {
  try {
    const clean = String(req.body?.name ?? '').trim()
    if (!clean) throw new Error('存档名不能为空')
    try { repo.close() } catch { /* ignore */ }
    repo = await Repository.create(archiveDbPath(clean))
    recordingStore.clearAll()
    recordStartedAt = null
    settings = normalizeSettings({ ...settings, archiveName: clean })
    saveSettings(settings)
    res.json({ ok: true, name: clean })
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : '切换存档失败' })
  }
})

app.delete('/api/archives/:name', (req, res) => {
  try {
    deleteArchive(req.params.name, settings.archiveName)
    res.json({ ok: true })
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : '删除存档失败' })
  }
})

app.get('/api/backup', (_req, res) => {
  try {
    const dbPath = repo.getDbPath()
    if (!fs.existsSync(dbPath)) {
      res.status(404).json({ ok: false, error: '当前数据库尚未生成' })
      return
    }
    const base64 = fs.readFileSync(dbPath).toString('base64')
    const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
    res.json({ ok: true, filename: `货币战争备份-${stamp}.db`, dataBase64: base64 })
  } catch (error) {
    res.status(500).json({ ok: false, error: error instanceof Error ? error.message : '备份失败' })
  }
})

function parseCsvRows(csvText: string): string[][] {
  const clean = csvText.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let inQuotes = false
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i]
    if (inQuotes) {
      if (ch === '"') {
        if (clean[i + 1] === '"') {
          field += '"'
          i++
        } else {
          inQuotes = false
        }
      } else {
        field += ch
      }
    } else if (ch === '"') {
      inQuotes = true
    } else if (ch === ',') {
      row.push(field)
      field = ''
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && clean[i + 1] === '\n') i++
      row.push(field)
      field = ''
      if (row.some((c) => c.trim() !== '')) rows.push(row)
      row = []
    } else {
      field += ch
    }
  }
  row.push(field)
  if (row.some((c) => c.trim() !== '')) rows.push(row)
  return rows
}

app.post('/api/restore', async (req, res) => {
  try {
    let bytes: Buffer
    if (Buffer.isBuffer(req.body)) {
      bytes = req.body
    } else {
      const base64 = String(req.body?.dataBase64 ?? '')
      if (!base64) throw new Error('未选择备份文件')
      bytes = Buffer.from(base64, 'base64')
    }
    if (bytes.length < 16 || bytes.subarray(0, 15).toString('ascii') !== 'SQLite format 3') {
      throw new Error('所选文件不是有效的 SQLite (.db) 数据库文件')
    }
    const dbPath = repo.getDbPath()
    const tempPath = `${dbPath}.restore.tmp`
    try {
      fs.writeFileSync(tempPath, bytes)
      const testRepo = await Repository.create(tempPath)
      testRepo.close()
      repo.close()
      fs.renameSync(tempPath, dbPath)
      repo = await Repository.create(dbPath)
      recordingStore.clearAll()
      recordStartedAt = null
      res.json({ ok: true, count: repo.count(false, null) })
    } catch (err) {
      if (fs.existsSync(tempPath)) {
        try { fs.unlinkSync(tempPath) } catch { /* ignore cleanup error */ }
      }
      throw err
    }
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : '恢复失败，请检查是否为有效 .db 备份' })
  }
})

app.post('/api/import/csv', (req, res) => {
  try {
    const csvText = String(req.body?.csv ?? '')
    if (!csvText.trim()) throw new Error('CSV 内容为空')
    const rows = parseCsvRows(csvText)
    if (rows.length < 2) throw new Error('CSV 至少需要包含表头和一条对局记录')

    const header = rows[0].map((h) => h.trim())
    const colIndex = (name: string, fallback: number): number => {
      const idx = header.indexOf(name)
      return idx >= 0 ? idx : fallback
    }
    const iStart = colIndex('开始时间', 1)
    const iEnd = colIndex('结束时间', 2)
    const iDur = colIndex('时长(分)', 3)
    const iRes = colIndex('结果', 4)
    const iBefore = colIndex('结算前段位', 5)
    const iAfter = colIndex('结算后段位', 6)
    const iChange = colIndex('段位变化', 7)
    const iRating = colIndex('评级', 8)
    const iLineup = colIndex('阵容', 9)
    const iBonds = colIndex('羁绊', 10)
    const iSeason = colIndex('赛季', 11)
    const iMode = colIndex('模式', 12)
    const iNote = colIndex('备注', 13)

    const existing = repo.list(5000, false, null)
    const existingKeys = new Set(existing.map((m) => `${m.endedAt}|${m.result}|${m.season}`))
    let imported = 0
    let skipped = 0

    for (let r = 1; r < rows.length; r++) {
      const cols = rows[r]
      const endMs = Date.parse(String(cols[iEnd] ?? '').trim())
      const endedAt = Number.isFinite(endMs) ? endMs : Date.now()
      const startMs = Date.parse(String(cols[iStart] ?? '').trim())
      const durMin = Number(String(cols[iDur] ?? '').trim())
      const durationSec = Number.isFinite(durMin) && String(cols[iDur] ?? '').trim() !== ''
        ? Math.max(0, Math.round(durMin * 60))
        : (Number.isFinite(startMs) && startMs <= endedAt ? Math.round((endedAt - startMs) / 1000) : null)
      const startedAt = Number.isFinite(startMs)
        ? startMs
        : (durationSec != null ? endedAt - durationSec * 1000 : null)
      const rawRes = String(cols[iRes] ?? '').trim()
      const result: Match['result'] = rawRes === 'win' || rawRes === '胜利' ? 'win' : rawRes === 'loss' || rawRes === '失败' ? 'loss' : 'suspected'
      const season = String(cols[iSeason] ?? '').trim() || defaultSeason(endedAt)
      const key = `${endedAt}|${result}|${season}`
      if (existingKeys.has(key)) {
        skipped++
        continue
      }
      const rawChange = String(cols[iChange] ?? '').trim()
      const rankChange = rawChange !== '' && Number.isInteger(Number(rawChange)) ? Number(rawChange) : null
      const rawMode = String(cols[iMode] ?? '').trim()
      const mode: Match['mode'] = rawMode === 'standard' || rawMode === '标准博弈' ? 'standard' : rawMode === 'overclock' || rawMode === '超频博弈' ? 'overclock' : null
      const lineup = String(cols[iLineup] ?? '').split(/[·、,，;；]/).map((s) => s.trim()).filter(Boolean)
      const bonds = String(cols[iBonds] ?? '').split(/[·、,，;；]/).map((s) => s.trim()).filter(Boolean)
      repo.insert({
        startedAt,
        endedAt,
        durationSec,
        result,
        lineup,
        bonds,
        rankChange,
        season,
        source: 'manual',
        screenshotPath: null,
        confidence: null,
        note: String(cols[iNote] ?? '').trim() || null,
        mode,
        rankBefore: String(cols[iBefore] ?? '').trim() || null,
        rankAfter: String(cols[iAfter] ?? '').trim() || null,
        rating: String(cols[iRating] ?? '').trim() || null,
        squadHp: null
      })
      existingKeys.add(key)
      imported++
    }
    res.json({ ok: true, imported, skipped })
  } catch (error) {
    res.status(400).json({ ok: false, error: error instanceof Error ? error.message : 'CSV 导入失败' })
  }
})

// —— Local Battle Report ——
app.post('/api/report', (req, res) => {
  try {
    const body = (req.body ?? {}) as {
      season?: string | null
      scenario?: ReportScenario
    }
    const report = generateLocalBattleReport(repo, {
      season: typeof body.season === 'string' && body.season.trim() ? body.season.trim() : null,
      scenario: body.scenario
    })
    res.json(report)
  } catch (error) {
    res.status(400).json({ error: error instanceof Error ? error.message : '生成战报失败' })
  }
})

app.use('/api', (_req, res) => {
  res.status(404).json({ error: 'API 路由不存在' })
})

// —— Vite Dev / Static Prod ——
const isProd = process.env.NODE_ENV === 'production'
if (isProd) {
  const distDir = path.resolve('dist')
  app.use(express.static(distDir))
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distDir, 'index.html'))
  })
} else {
  const vite = await createViteServer({
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: 'spa'
  })
  app.get('/@vite/client', async (_req, res, next) => {
    try {
      const result = await vite.transformRequest('/@vite/client')
      if (!result) {
        next()
        return
      }
      const patched = result.code.replace(
        'transport.connect(createHMRHandler(handleMessage));',
        '/* HMR disabled */'
      )
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8')
      res.send(patched)
    } catch {
      next()
    }
  })
  app.use(vite.middlewares)
}

const PORT = Number(process.env.PORT) || 3000
app.listen(PORT, '0.0.0.0', () => {
  console.log(`Currency War Pet Web server listening on http://0.0.0.0:${PORT}`)
})
