import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { atomicReplace } from './atomicReplace.ts'
import initSqlJs from 'sql.js'
import type { BondStat, CelebrationData, DurationBucket, HourBucket, LineupStat, Match, OverviewStats, RankPoint, RatingBucket } from '@shared/types'
// 注意用相对路径：仓库的测试用 node 直接加载 .ts，不经过打包器的别名解析
import { formatRank, isMaxRank, parseRank, rankByCode, rankToScore } from '../shared/ranks.ts'

type Database = import('sql.js').Database & { close?: () => void }
type SqlRuntime = Awaited<ReturnType<typeof initSqlJs>>
const COLUMNS = ['id', 'started_at', 'ended_at', 'duration_sec', 'result', 'lineup_json', 'bonds_json', 'rank_change', 'season', 'source', 'screenshot_path', 'confidence', 'note', 'mode', 'rank_before', 'rank_after', 'rating', 'squad_hp', 'draft_id'] as const

function schema(table: string): string {
  return `CREATE TABLE ${table} (
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at INTEGER, ended_at INTEGER NOT NULL,
    duration_sec INTEGER, result TEXT NOT NULL, lineup_json TEXT, bonds_json TEXT, rank_change INTEGER,
    season TEXT NOT NULL, source TEXT NOT NULL, screenshot_path TEXT, confidence REAL, note TEXT,
    mode TEXT, rank_before TEXT, rank_after TEXT, rating TEXT, squad_hp INTEGER, draft_id TEXT
  )`
}

/** 同目录写临时文件并刷盘，原子替换失败时保留原库。 */
function atomicWrite(filePath: string, data: Uint8Array): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  const temporary = `${filePath}.${randomUUID()}.tmp`
  let descriptor: number | undefined
  try {
    descriptor = fs.openSync(temporary, 'wx')
    fs.writeFileSync(descriptor, data)
    fs.fsyncSync(descriptor)
    fs.closeSync(descriptor)
    descriptor = undefined
    atomicReplace(temporary, filePath)
  } catch (error) {
    if (descriptor !== undefined) {
      try { fs.closeSync(descriptor) } catch { /* 保留最初的写入错误。 */ }
    }
    try { fs.unlinkSync(temporary) } catch { /* 临时文件可能尚未生成。 */ }
    throw error
  }
}

/** 正式战绩的唯一读写口；草稿确认后才写这里。 */
export class Repository {
  private db!: Database
  private sql!: SqlRuntime
  private dbPath: string

  private constructor(dbPath: string) { this.dbPath = dbPath }

  /** 显式路径用于临时库测试，应用默认仍取 Electron userData。 */
  static async create(dbPath?: string): Promise<Repository> {
    const resolvedPath = dbPath ?? path.join((await import('electron')).app.getPath('userData'), 'matches.db')
    const repo = new Repository(resolvedPath)
    repo.sql = await initSqlJs()
    // 不吞读取错误，避免用空库覆盖损坏或暂时不可读的用户数据。
    repo.db = fs.existsSync(resolvedPath) ? new repo.sql.Database(fs.readFileSync(resolvedPath)) : new repo.sql.Database()
    try { repo.migrate(); return repo }
    catch (error) { repo.db.close?.(); throw error }
  }

  private rows(sql: string, params: unknown[] = [], database = this.db): Record<string, unknown>[] {
    const stmt = database.prepare(sql)
    try {
      stmt.bind(params as never[])
      const out: Record<string, unknown>[] = []
      while (stmt.step()) out.push(stmt.getAsObject())
      return out
    } finally { stmt.free() }
  }

  /** 候选库写盘成功才切换内存，失败后重试不会重复插入。 */
  private commit<T>(change: (database: Database) => T): T {
    const candidate: Database = new this.sql.Database(this.db.export())
    try {
      const result = change(candidate)
      atomicWrite(this.dbPath, candidate.export())
      const previous = this.db
      this.db = candidate
      try { previous.close?.() } catch { /* 写盘已完成，不因资源回收误报失败。 */ }
      return result
    } catch (error) {
      try { candidate.close?.() } catch { /* 保留最初的写入错误。 */ }
      throw error
    }
  }

  private migrate(): void {
    const columns = this.rows('PRAGMA table_info(matches)')
    if (!columns.length) {
      this.commit((database) => {
        database.run(schema('matches'))
        database.run('CREATE UNIQUE INDEX matches_draft_id ON matches(draft_id)')
      })
      return
    }
    const names = new Set(columns.map((column) => String(column.name)))
    // 基础列必须存在（bonds_json 是有默认空数组的后续新增列，老库缺它属于可迁移情况）
    const REQUIRED = COLUMNS.filter((name) => name !== 'bonds_json').slice(0, 12)
    if (REQUIRED.some((name) => !names.has(name))) throw new Error('战绩数据库结构无法识别，原文件未改动。')
    const rebuild = COLUMNS.some((name) => !names.has(name)) || columns.some((column) => ['started_at', 'duration_sec'].includes(String(column.name)) && column.notnull === 1)
    const indexed = this.rows('PRAGMA index_list(matches)').some((index) => index.name === 'matches_draft_id' && index.unique === 1)
    if (!rebuild && indexed) return
    this.commit((database) => {
      if (rebuild) {
        const sequence = this.rows("SELECT seq FROM sqlite_sequence WHERE name='matches'", [], database)[0]?.seq
        database.run(schema('matches_migrating'))
        database.run(`INSERT INTO matches_migrating (${COLUMNS.join(',')}) SELECT ${COLUMNS.map((name) => names.has(name) ? name : (name === 'bonds_json' ? "'[]'" : 'NULL')).join(',')} FROM matches`)
        database.run('DROP TABLE matches')
        database.run('ALTER TABLE matches_migrating RENAME TO matches')
        if (typeof sequence === 'number') database.run("UPDATE sqlite_sequence SET seq=MAX(seq,?) WHERE name='matches'", [sequence])
      }
      database.run('CREATE UNIQUE INDEX IF NOT EXISTS matches_draft_id ON matches(draft_id)')
    })
  }

  private static toMatch(r: Record<string, unknown>): Match {
    return {
      id: r.id as number, startedAt: (r.started_at as number) ?? null, endedAt: r.ended_at as number,
      durationSec: (r.duration_sec as number) ?? null, result: r.result as Match['result'],
      lineup: JSON.parse((r.lineup_json as string) ?? '[]'), bonds: JSON.parse((r.bonds_json as string) ?? '[]'),
      rankChange: (r.rank_change as number) ?? null,
      season: r.season as string, source: r.source as Match['source'], screenshotPath: (r.screenshot_path as string) ?? null,
      confidence: (r.confidence as number) ?? null, note: (r.note as string) ?? null,
      mode: (r.mode as Match['mode']) ?? null, rankBefore: (r.rank_before as string) ?? null,
      rankAfter: (r.rank_after as string) ?? null, rating: (r.rating as string) ?? null, squadHp: (r.squad_hp as number) ?? null
    }
  }

  /**
   * 构造「排除演示数据 + 可选赛季过滤」的 WHERE 子句。
   * 赛季隔离：面板切换赛季后，列表和所有统计都只看该赛季，
   * 否则「上赛季的胜率」会混进「本赛季」，段位走势也会跨赛季串线。
   */
  private where(season?: string | null, extra?: { clause: string; params: unknown[] }): { sql: string; params: unknown[] } {
    const parts: string[] = ["source!='demo'"]
    const params: unknown[] = []
    if (season != null && String(season).trim() !== '') {
      parts.push('season=?')
      params.push(String(season).trim())
    }
    if (extra) { parts.push(extra.clause); params.push(...extra.params) }
    return { sql: ` WHERE ${parts.join(' AND ')}`, params }
  }

  count(includeDemo = false, season?: string | null): number {
    if (includeDemo && season == null) {
      return (this.rows('SELECT COUNT(*) AS n FROM matches')[0]?.n as number) ?? 0
    }
    const w = this.where(season, includeDemo ? { clause: '1=1', params: [] } : undefined)
    return (this.rows(`SELECT COUNT(*) AS n FROM matches${w.sql}`, w.params)[0]?.n as number) ?? 0
  }

  list(limit = 500, includeDemo = false, season?: string | null): Match[] {
    const boundedLimit = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 500
    if (includeDemo && season == null) {
      return this.rows('SELECT * FROM matches ORDER BY ended_at DESC,id DESC LIMIT ?', [boundedLimit]).map(Repository.toMatch)
    }
    const w = this.where(season, includeDemo ? { clause: '1=1', params: [] } : undefined)
    return this.rows(`SELECT * FROM matches${w.sql} ORDER BY ended_at DESC,id DESC LIMIT ?`, [...w.params, boundedLimit]).map(Repository.toMatch)
  }

  /** 库里出现过的赛季（含空值归一后的默认名），供界面提示用。 */
  seasons(): string[] {
    const rows = this.rows("SELECT DISTINCT season FROM matches WHERE source!='demo' AND season IS NOT NULL AND season!='' ORDER BY season")
    return rows.map((row) => String(row.season))
  }

  byId(id: number): Match | null {
    const row = this.rows('SELECT * FROM matches WHERE id=?', [id])[0]
    return row ? Repository.toMatch(row) : null
  }

  byDraftId(id: string): Match | null {
    const row = this.rows('SELECT * FROM matches WHERE draft_id=?', [id])[0]
    return row ? Repository.toMatch(row) : null
  }

  /** 截图目录迁移后，重写指向旧目录的记录；返回更新条数。 */
  rewriteScreenshotPaths(fromDirectory: string, toDirectory: string): number {
    const rows = this.rows('SELECT id,screenshot_path FROM matches WHERE screenshot_path IS NOT NULL')
    const updates: Array<{ id: number; next: string }> = []
    for (const row of rows) {
      const current = String(row.screenshot_path)
      if (!path.isAbsolute(current)) continue
      const directory = path.dirname(current)
      if (path.resolve(directory) !== path.resolve(fromDirectory)) continue
      updates.push({ id: row.id as number, next: path.join(toDirectory, path.basename(current)) })
    }
    if (!updates.length) return 0
    this.commit((database) => {
      for (const item of updates) database.run('UPDATE matches SET screenshot_path=? WHERE id=?', [item.next, item.id])
    })
    return updates.length
  }

  insert(match: Omit<Match, 'id'>, draftId?: string): Match {
    if (draftId !== undefined) {
      if (!draftId) throw new Error('草稿标识不能为空。')
      const existing = this.byDraftId(draftId)
      if (existing) return existing
    }
    if (!Number.isFinite(match.endedAt) || (match.startedAt !== null && !Number.isFinite(match.startedAt)) ||
      (match.durationSec !== null && (!Number.isFinite(match.durationSec) || match.durationSec < 0))) throw new Error('记录时间无效。')
    return this.commit((database) => {
      database.run(`INSERT INTO matches (${COLUMNS.slice(1).join(',')}) VALUES (${COLUMNS.slice(1).map(() => '?').join(',')})`, [
        match.startedAt, match.endedAt, match.durationSec, match.result, JSON.stringify(match.lineup), JSON.stringify(match.bonds), match.rankChange,
        match.season, match.source, match.screenshotPath, match.confidence, match.note, match.mode, match.rankBefore,
        match.rankAfter, match.rating, match.squadHp, draftId ?? null
      ])
      const id = this.rows('SELECT last_insert_rowid() AS id', [], database)[0].id as number
      return { ...match, lineup: [...match.lineup], bonds: [...match.bonds], id }
    })
  }

  /** 更新已有战绩的可编辑字段（不新增、不改 id）。截图与来源保持不变。 */
  update(id: number, match: Omit<Match, 'id' | 'screenshotPath' | 'source' | 'confidence' | 'draftId'> & { source?: Match['source'] }): Match {
    const existing = this.byId(id)
    if (!existing) throw new Error('这条战绩不存在，可能已被删除。')
    if (!Number.isFinite(match.endedAt) || (match.startedAt !== null && !Number.isFinite(match.startedAt)) ||
      (match.durationSec !== null && (!Number.isFinite(match.durationSec) || match.durationSec < 0))) throw new Error('记录时间无效。')
    return this.commit((database) => {
      database.run(`UPDATE matches SET started_at=?, ended_at=?, duration_sec=?, result=?, lineup_json=?, bonds_json=?,
        rank_change=?, season=?, note=?, mode=?, rank_before=?, rank_after=?, rating=?, squad_hp=? WHERE id=?`, [
        match.startedAt, match.endedAt, match.durationSec, match.result, JSON.stringify(match.lineup), JSON.stringify(match.bonds),
        match.rankChange, match.season, match.note, match.mode, match.rankBefore, match.rankAfter, match.rating, match.squadHp, id
      ])
      return { ...existing, ...match, lineup: [...match.lineup], bonds: [...match.bonds], id }
    })
  }

  /**
   * 删除一条战绩。
   *
   * 这是不可恢复操作，UI 侧必须二次确认。
   * 返回被删记录（用于提示「已删除第 X 局」），不存在则返回 null。
   */
  remove(id: number): Match | null {
    const existing = this.byId(id)
    if (!existing) return null
    return this.commit((database) => {
      database.run('DELETE FROM matches WHERE id=?', [id])
      return existing
    })
  }

  /**
   * 导出全部对局为 CSV 文本。
   *
   * 供「导出战绩」用：CSV 用 Excel / WPS 可直接打开。
   * 字段里可能含逗号、引号、换行，按 RFC 4180 转义。
   */
  exportCsv(): string {
    const rows = this.rows(
      "SELECT id, started_at, ended_at, duration_sec, result, lineup_json, bonds_json, rank_change, season, note, mode, rank_before, rank_after, rating, squad_hp FROM matches WHERE source!='demo' ORDER BY ended_at DESC, id DESC"
    )
    const esc = (v: unknown): string => {
      const s = v == null ? '' : String(v)
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s
    }
    const header = ['局号', '开始时间', '结束时间', '时长(分)', '结果', '结算前段位', '结算后段位', '段位变化', '评级', '阵容', '羁绊', '赛季', '模式', '备注']
    const lines = [header.map(esc).join(',')]
    for (const r of rows) {
      const lineup = this.parseJsonArray(r.lineup_json)
      const bonds = this.parseJsonArray(r.bonds_json)
      lines.push([
        r.id,
        r.started_at == null ? '' : new Date(r.started_at as number).toLocaleString('zh-CN'),
        new Date(r.ended_at as number).toLocaleString('zh-CN'),
        r.duration_sec == null ? '' : Math.round((r.duration_sec as number) / 60),
        r.result,
        r.rank_before ?? '',
        r.rank_after ?? '',
        r.rank_change ?? '',
        r.rating ?? '',
        lineup.join('·'),
        bonds.join('·'),
        r.season,
        r.mode ?? '',
        r.note ?? ''
      ].map(esc).join(','))
    }
    return '﻿' + lines.join('\r\n') // BOM 让 Excel 正确识别 UTF-8
  }

  /** 把 JSON 数组字段解析成字符串数组（兼容旧数据里的非数组） */
  private parseJsonArray(raw: unknown): string[] {
    if (!raw) return []
    try {
      const parsed = JSON.parse(String(raw))
      return Array.isArray(parsed) ? parsed.map((x) => String(x)) : []
    } catch {
      return []
    }
  }

  /**
   * 赛季总览统计。
   *
   * cutoff：可选的时间/序号截止点，只统计「这一局及之前」的记录。
   * 满级（A8·20）之后的对局不再影响段位走势，对应地也不应计入
   * 满级卡/贺卡的「总对局、胜率、时长、连胜」——否则会出现
   * 「走势只有 16 局，卡片却写 17 局」的矛盾。
   */
  overview(season?: string | null, cutoff?: { endedAt: number; id: number }): OverviewStats {
    const w = this.where(
      season,
      cutoff
        ? { clause: '(ended_at < ? OR (ended_at = ? AND id <= ?))', params: [cutoff.endedAt, cutoff.endedAt, cutoff.id] }
        : undefined
    )
    const r = this.rows(`SELECT COUNT(*) AS total,
      SUM(CASE WHEN result='win' THEN 1 ELSE 0 END) AS wins,
      SUM(CASE WHEN result='loss' THEN 1 ELSE 0 END) AS losses,
      COALESCE(SUM(duration_sec),0) AS totalDur,
      COALESCE(SUM(CASE WHEN result IN ('win','loss') AND duration_sec IS NOT NULL THEN duration_sec END),0) AS validDur,
      SUM(CASE WHEN result IN ('win','loss') AND duration_sec IS NOT NULL THEN 1 ELSE 0 END) AS validN,
      SUM(CASE WHEN duration_sec IS NOT NULL THEN 1 ELSE 0 END) AS knownDurationGames,
      SUM(CASE WHEN duration_sec IS NULL THEN 1 ELSE 0 END) AS unknownDurationGames,
      SUM(CASE WHEN squad_hp IS NOT NULL THEN squad_hp END) AS hpSum,
      SUM(CASE WHEN squad_hp IS NOT NULL THEN 1 ELSE 0 END) AS hpN
      FROM matches${w.sql}`, w.params)[0]
    const sequence = this.rows(`SELECT result FROM matches${w.sql} ORDER BY ended_at ASC,id ASC`, w.params)
    let win = 0, loss = 0, bestWin = 0, bestLoss = 0
    for (const row of sequence) {
      if (row.result === 'win') { win++; loss = 0; bestWin = Math.max(bestWin, win) }
      else if (row.result === 'loss') { loss++; win = 0; bestLoss = Math.max(bestLoss, loss) }
      else { win = 0; loss = 0 } // 中断或待核实局不能证明两侧胜负是连续的。
    }
    const wins = (r.wins as number) ?? 0, losses = (r.losses as number) ?? 0
    return {
      total: (r.total as number) ?? 0, wins, losses,
      winRate: wins + losses > 0 ? wins / (wins + losses) : 0, totalDurationSec: (r.totalDur as number) ?? 0,
      avgDurationSec: (r.validN as number) > 0 ? (r.validDur as number) / (r.validN as number) : null,
      bestWinStreak: bestWin, bestLossStreak: bestLoss,
      knownDurationGames: (r.knownDurationGames as number) ?? 0,
      unknownDurationGames: (r.unknownDurationGames as number) ?? 0,
      avgSquadHp: (r.hpN as number) > 0 ? (r.hpSum as number) / (r.hpN as number) : null,
      knownSquadHpGames: (r.hpN as number) ?? 0
    }
  }

  /** 羁绊统计：与阵容分开计数。 */
  bondStats(season?: string | null): BondStat[] {
    const totals = new Map<string, BondStat>()
    const w = this.where(season, { clause: "result IN ('win','loss')", params: [] })
    for (const row of this.rows(`SELECT bonds_json,result FROM matches${w.sql}`, w.params)) {
      const bonds: string[] = JSON.parse((row.bonds_json as string) ?? '[]')
      for (const name of new Set(bonds)) {
        const stat = totals.get(name) ?? { bond: name, games: 0, wins: 0, winRate: 0 }
        stat.games += 1
        if (row.result === 'win') stat.wins += 1
        totals.set(name, stat)
      }
    }
    return [...totals.values()].map((stat) => ({ ...stat, winRate: stat.games > 0 ? stat.wins / stat.games : 0 }))
      .sort((a, b) => b.games - a.games)
  }

  lineupStats(season?: string | null): LineupStat[] {
    const totals = new Map<string, LineupStat>()
    const w = this.where(season, { clause: "result IN ('win','loss')", params: [] })
    for (const row of this.rows(`SELECT lineup_json,result FROM matches${w.sql}`, w.params)) {
      const lineup: string[] = JSON.parse((row.lineup_json as string) ?? '[]')
      for (const name of new Set(lineup)) {
        const stat = totals.get(name) ?? { lineup: name, games: 0, wins: 0, winRate: 0 }
        stat.games++
        if (row.result === 'win') stat.wins++
        stat.winRate = stat.wins / stat.games
        totals.set(name, stat)
      }
    }
    return [...totals.values()].sort((a, b) => b.games - a.games)
  }

  /**
   * 段位走势。
   *
   * 用**玩家实际填写的结算后段位**（rank_after）绘制，不再按血量推导。
   * 原因：大段之间有晋级赛，血量决定的「+1/+2/+3」只在小段内生效，
   * 跨大段时还要打晋级赛，用血量累加会算错（实测踩过：
   * 手填 A6投资大师1 → A6投资大师4，但血量推导说 +3+3=+6）。
   *
   * 把「A6 投资大师7」这类文本压成可排序数值（大段序号×10+小段），
   * 直接反映玩家真实所在位置。没填段位的记录跳过，不猜。
   */
  rankCurve(season?: string | null): RankPoint[] {
    const target = season != null && String(season).trim() !== ''
      ? String(season).trim()
      : this.rows("SELECT season FROM matches WHERE source!='demo' AND rank_after IS NOT NULL AND TRIM(rank_after)!='' AND TRIM(season) NOT IN ('','未标注') ORDER BY ended_at DESC,id DESC LIMIT 1")[0]?.season
    if (typeof target !== 'string') return []
    const rows = this.rows(
      "SELECT ended_at, rank_after, rank_before, result FROM matches WHERE source!='demo' AND season=? ORDER BY ended_at ASC,id ASC",
      [target]
    )
    const points: RankPoint[] = []
    /*
     * 曲线起点：第一条记录的「结算前段位」。
     *
     * 每局只填了结算后段位，所以第一条记录的 rank_after 已经是打完这局之后的段位，
     * 用它当起点会丢掉「开局时的段位 → 第一局结束」这一跳（实测少了紫金1→投资大师1）。
     * 把 rank_before 补成一个起点，低段位才会计入走势。
     *
     * 但要校验合理性：只有「起点段位 < 第一局结算后段位」才补。
     * 历史数据里存在 rank_before 填错的情况（比结算后还高，如 财富造物主19 → A5 紫金1），
     * 那种直接跳过，否则曲线会先掉下来再爬，完全错乱。
     */
    const firstBefore = String(rows[0]?.rank_before ?? '').trim()
    const firstAfter = String(rows[0]?.rank_after ?? '').trim()
    if (firstBefore) {
      const startScore = rankToScore(firstBefore)
      const firstScore = firstAfter ? rankToScore(firstAfter) : null
      const reasonable = startScore !== null && (firstScore === null || startScore < firstScore)
      if (reasonable) {
        points.push({
          // 起点放在第一局开始前（用结束时间减一毫秒，保证排序在前）
          time: (rows[0].ended_at as number) - 1,
          cumulative: startScore as number,
          // 起点没有「上一局」，本身也不代表一局
          before: null,
          label: firstBefore,
          result: null
        })
      }
    }
    for (const row of rows) {
      // 优先用结算后段位；结算后没填但填了结算前的，用结算前的位置（至少能标出所在段）
      const raw = String(row.rank_after ?? '').trim() || String(row.rank_before ?? '').trim()
      if (!raw) continue
      const score = rankToScore(raw)
      if (score === null) continue
      const r = String(row.result ?? '').trim()
      const result: RankPoint['result'] = r === 'win' || r === 'loss' ? r : null
      /*
       * before：这一局自己填的「结算前段位」。
       * 算「本把涨了几小段」要用它，不能用上一局的结算后段位 ——
       * 玩家会补录/修正段位，两者可能不一致，用上一局算会得出错误涨幅。
       */
      const beforeScore = rankToScore(String(row.rank_before ?? '').trim())
      points.push({
        time: row.ended_at as number,
        cumulative: score,
        before: beforeScore,
        label: raw,
        result
      })
      /*
       * 到达 A8-20（满级）后停止记录：
       * 满级之上没有更高段位可涨，继续往曲线上加点只会得到一条无意义的水平尾巴。
       * 包含这一局本身（这是值得纪念的终点），之后的对局不再计入走势。
       */
      const parsed = parseRank(raw)
      if (parsed && isMaxRank(parsed)) break
    }
    return points
  }

  /**
   * 汇总满级贺图需要的全部数据。
   *
   * 「满级」判定：该赛季里存在一条 rank_after 解析出来是 A8 且小段位 >= 20 的记录。
   * 取**第一次**达到满级的时间和那条记录的段位作为贺图展示值。
   * 不满足满级条件时返回 null，调用方据此不显示贺图入口。
   */
  celebrationData(season?: string | null): CelebrationData | null {
    const overrides = { starts: {}, ends: {} }
    const target = season != null && String(season).trim() !== ''
      ? String(season).trim()
      : this.rows("SELECT season FROM matches WHERE source!='demo' AND rank_after IS NOT NULL AND TRIM(season) NOT IN ('','未标注') ORDER BY ended_at DESC,id DESC LIMIT 1")[0]?.season
    if (typeof target !== 'string') return null

    const rows = this.rows(
      "SELECT id, ended_at, rank_after FROM matches WHERE source!='demo' AND season=? ORDER BY ended_at ASC,id ASC",
      [target]
    )
    if (!rows.length) return null

    // 找第一次达到 A8 满级的那条记录（连 id 一起记下，作为统计截止点）
    let firstMax: { id: number; at: number; raw: string } | null = null
    for (const row of rows) {
      const raw = String(row.rank_after ?? '').trim()
      if (!raw) continue
      const value = parseRank(raw)
      if (value && isMaxRank(value)) {
        firstMax = { id: row.id as number, at: row.ended_at as number, raw }
        break
      }
    }
    if (!firstMax) return null

    const finalValue = parseRank(firstMax.raw)
    if (!finalValue) return null
    const rank = rankByCode(finalValue.code)

    /*
     * 达到满级后「所有统计都停止」：
     * 满级之后的对局不再计入总对局/胜率/时长/连胜 ——
     * 和段位走势的截断保持一致（走势也只画到满级那一局）。
     */
    const overview = this.overview(target, { endedAt: firstMax.at, id: firstMax.id })
    const curve = this.rankCurve(target)
    const first = rows[0]?.ended_at as number
    const seasonDays = Math.max(1, Math.ceil((firstMax.at - first) / 86_400_000))

    return {
      season: target,
      finalRank: formatRank(finalValue),
      rankCode: finalValue.code,
      rankLabel: rank?.label ?? finalValue.code,
      subLevel: finalValue.sub,
      achievedAt: firstMax.at,
      total: overview.total,
      wins: overview.wins,
      losses: overview.losses,
      winRate: overview.winRate,
      totalDurationSec: overview.totalDurationSec,
      bestWinStreak: overview.bestWinStreak,
      avgSquadHp: overview.avgSquadHp,
      curve,
      seasonDays
    }
  }

  /**
   * 评级分布：只统计「有评级」的对局。
   *
   * 评级是结算界面给的综合评价（SSS/SS/S/A/B/C…），不是每局都会填，
   * 所以分母只算填了评级的局，不能把没填的当 0 计入，
   * 否则各档比例会被稀释、看起来像"评级很差"。
   *
   * 排序按评级从高到低（SSS → SS → S → A → B → C），未知档位排末尾按名称排。
   */
  ratingStats(season?: string | null): RatingBucket[] {
    const w = this.where(season, {
      // 评级只有 SSS/SS/S/A/B/C 六档（游戏内无 D 档）。
      // 历史数据里可能残留误识别出来的 D，这里一并排除，避免图表出现幽灵档位。
      clause: "result IN ('win','loss') AND rating IS NOT NULL AND TRIM(rating)!='' AND UPPER(TRIM(rating)) IN ('SSS','SS','S','A','B','C')",
      params: []
    })
    const rows = this.rows(
      `SELECT UPPER(TRIM(rating)) AS r, COUNT(*) AS n, SUM(CASE WHEN result='win' THEN 1 ELSE 0 END) AS w FROM matches${w.sql} GROUP BY UPPER(TRIM(rating))`,
      w.params
    )
    if (!rows.length) return []
    const total = rows.reduce((sum, row) => sum + (row.n as number), 0)
    const order = ['SSS', 'SS', 'S', 'A', 'B', 'C']
    const rankOf = (label: string): number => {
      const index = order.indexOf(label)
      return index < 0 ? order.length : index
    }
    return rows
      .map((row) => ({
        label: String(row.r),
        count: row.n as number,
        wins: (row.w as number) ?? 0,
        ratio: total > 0 ? (row.n as number) / total : 0
      }))
      .sort((a, b) => rankOf(a.label) - rankOf(b.label) || b.count - a.count)
  }

  durationHistogram(season?: string | null): DurationBucket[] {
    // 50 分钟以下（超频、速通与前期出局）归为一档，50+ 按 10 分钟细分，兼顾排版宽松度
    const buckets: DurationBucket[] = [
      { label: '<50', count: 0, wins: 0, losses: 0 },
      { label: '50-60', count: 0, wins: 0, losses: 0 },
      { label: '60-70', count: 0, wins: 0, losses: 0 },
      { label: '70-80', count: 0, wins: 0, losses: 0 },
      { label: '80-90', count: 0, wins: 0, losses: 0 },
      { label: '>90', count: 0, wins: 0, losses: 0 }
    ]
    const w = this.where(season, { clause: "result IN ('win','loss') AND duration_sec IS NOT NULL", params: [] })
    for (const row of this.rows(`SELECT duration_sec AS d, result FROM matches${w.sql}`, w.params)) {
      const minutes = (row.d as number) / 60
      const index =
        minutes < 50 ? 0 :
        minutes < 60 ? 1 :
        minutes < 70 ? 2 :
        minutes < 80 ? 3 :
        minutes < 90 ? 4 : 5
      const bucket = buckets[index]
      bucket.count++
      if (row.result === 'win') bucket.wins = (bucket.wins ?? 0) + 1
      else if (row.result === 'loss') bucket.losses = (bucket.losses ?? 0) + 1
    }
    return buckets
  }

  hourHistogram(season?: string | null): HourBucket[] {
    const buckets = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }))
    const w = this.where(season, { clause: 'started_at IS NOT NULL', params: [] })
    for (const row of this.rows(`SELECT started_at AS t FROM matches${w.sql}`, w.params)) buckets[new Date(row.t as number).getHours()].count++
    return buckets
  }

  /** 当前数据库文件路径（备份/恢复、存档切换用） */
  getDbPath(): string { return this.dbPath }

  close(): void { this.db.close?.() }
}
