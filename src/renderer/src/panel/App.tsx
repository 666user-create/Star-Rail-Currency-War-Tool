import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { BondStat, CelebrationData, DurationBucket, HourBucket, LineupStat, Match, OverviewStats, RankPoint, RatingBucket, RecordingDraft } from '@shared/types'
import ReviewDraft, { errorText, RESULT_LABEL, ScreenshotPreview } from './ReviewDraft'
import { SEASONS, defaultSeason, formatStartDate, parseStartDate, resolvedSeasons, seasonStartAt } from '@shared/seasons'
import EditMatch, { type EditFocusTarget } from './EditMatch'
import { CelebrationCard } from './CelebrationCard'
// 段位展示统一去掉 A 前缀（历史数据写法不一，混着显示会忽有忽无）
import { displayRank, isSubOverflow, maxSubLevel, parseRank } from '@shared/ranks'
import { RankRibbon } from './RankRibbon'
import BattleReportModal from './BattleReportModal'
import {
  DEFAULT_MATCH_FILTERS,
  computeOverviewStats,
  filterMatches,
  hasActiveMatchFilters,
  type MatchFilterCriteria
} from '@shared/matchFilters'
import { inspectMatchCompleteness, patrolMatches } from '@shared/matchPatrol'

const PATROL_IGNORED_KEY = 'cw-patrol-ignored-v1'

function loadIgnoredPatrolKeys(): string[] {
  try {
    const raw = window.localStorage.getItem(PATROL_IGNORED_KEY)
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

function saveIgnoredPatrolKeys(keys: string[]): void {
  try {
    window.localStorage.setItem(PATROL_IGNORED_KEY, JSON.stringify(keys))
  } catch {
    // 忽略存储空间受限
  }
}

/**
 * 段位数据体检：列出不符合官方档数表的记录。
 *
 * 检查两类问题：
 * 1. 小段位超出该大段档数（例如 A8 只有 20 档却填了 50）
 * 2. 没填小段位（sub=0）—— 涨幅会算不出来，显示「—」
 *
 * 每行可点击跳到该局详情去改。没有问题时整块不渲染，不占版面。
 */
function RankHealth({ matches, onOpen }: { matches: Match[]; onOpen: (match: Match) => void }): React.JSX.Element | null {
  const issues: Array<{ match: Match; field: string; raw: string; reason: string }> = []
  for (const m of matches) {
    const fields: Array<[string, string | null]> = [['结算前段位', m.rankBefore], ['结算后段位', m.rankAfter]]
    for (const [field, raw] of fields) {
      const text = String(raw ?? '').trim()
      if (!text) continue
      const value = parseRank(text)
      if (!value) { issues.push({ match: m, field, raw: text, reason: '无法识别' }); continue }
      // 统一用 isSubOverflow，避免这里和 ranks.ts 各判一遍
      if (isSubOverflow(value)) {
        const cap = maxSubLevel(value.code)
        issues.push({ match: m, field, raw: text, reason: value.code + ' 最多 ' + cap + ' 档' })
      } else if (value.sub === 0) {
        issues.push({ match: m, field, raw: text, reason: '没填小段位' })
      }
    }
  }
  if (!issues.length) return null

  const shown = issues.slice(0, 6)
  return (
    <div className="rank-health">
      <div className="rank-health-head">
        <b>段位数据体检</b>
        <span>{issues.length} 处需要确认（小段位超出该档档数或没填）</span>
      </div>
      <div className="rank-health-list">
        {shown.map((item, i) => (
          <button key={i} type="button" className="rank-health-row" onClick={() => onOpen(item.match)}>
            <span className="rank-health-date">{fmtTime(item.match.endedAt)}</span>
            <span className="rank-health-field">{item.field}</span>
            <span className="rank-health-raw">{item.raw}</span>
            <span className="rank-health-reason">{item.reason}</span>
          </button>
        ))}
        {issues.length > shown.length && <span className="rank-health-more">还有 {issues.length - shown.length} 处…</span>}
      </div>
    </div>
  )
}

// 复用贺图的官方 A8 徽章素材
import rankBadgeUrl from '../../../../assets/rank/rank-a8.png'

/** 评级筛选/分布用的固定顺序（从高到低） */
const RATING_ORDER = ['SSS', 'SS', 'S', 'A', 'B', 'C']

function fmtDur(sec: number | null): string {
  if (sec == null) return '未知'
  const m = Math.round(sec / 60)
  if (m < 60) return `${m}分`
  return `${Math.floor(m / 60)}时${m % 60}分`
}

function fmtTime(ms: number): string {
  const d = new Date(ms)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/**
 * 详情里展示段位 + 本档进度：如「资本帝王9（9/9）」「财富造物主3（3/20）」。
 *
 * 各档档数不同（A0-2=3 / A3=5 / A4=7 / A5-7=9 / A8=20），
 * 只写「资本帝王9」看不出这是该档最后一档，补上分母才直观。
 */
function rankWithProgress(raw: string | null | undefined): string {
  const text = displayRank(raw) || '未知'
  const value = raw ? parseRank(raw) : null
  if (!value || value.sub <= 0) return text
  const cap = maxSubLevel(value.code)
  return Number.isFinite(cap) ? `${text}（${value.sub}/${cap}）` : text
}

/* ————— 迷你图表（纯 SVG） ————— */

/**
 * 评级分布：横向条形图。
 *
 * 只统计填了评级的对局 —— 分母是「有评级的局数」，不是总对局数。
 * 没填评级的局若计入分母会把各档比例稀释，看起来像自己评级很差。
 *
 * 固定列出常见档位（SSS/SS/S/A/B/C），没有数据的档位也保留一行空条，
 * 这样一眼能看出"我从来没拿过 B"，而不是让档位悄悄消失。
 */
function RatingBars({ stats }: { stats: RatingBucket[] }): React.JSX.Element {
  if (!stats.length) return <div className="chart-empty">还没有填写过评级的对局~</div>

  const total = stats.reduce((sum, item) => sum + item.count, 0)
  const max = Math.max(...stats.map((item) => item.count), 1)
  const byLabel = new Map(stats.map((item) => [item.label, item]))

  // 固定档位顺序（游戏内只有这六档，无 D 档）；数据里出现的额外档位追加在后面
  const ORDER = ['SSS', 'SS', 'S', 'A', 'B', 'C']
  const extra = stats.map((item) => item.label).filter((label) => !ORDER.includes(label))
  const labels = [...ORDER, ...extra]

  const toneOf = (label: string): { bar: string; text: string; glow: string } => {
    if (label === 'SSS') return { bar: 'linear-gradient(90deg, rgba(232,196,118,.42), #fff3cf)', text: '#fff3cf', glow: '0 0 12px rgba(255,243,207,.16)' }
    if (label === 'SS') return { bar: 'linear-gradient(90deg, rgba(232,196,118,.34), #ffe9a8)', text: '#ffe9a8', glow: 'none' }
    if (label === 'S') return { bar: 'linear-gradient(90deg, rgba(232,196,118,.26), #f0d69c)', text: '#f0d69c', glow: 'none' }
    if (label === 'A') return { bar: 'linear-gradient(90deg, rgba(120,152,210,.28), #9fb4d8)', text: '#9fb4d8', glow: 'none' }
    if (label === 'B') return { bar: 'linear-gradient(90deg, rgba(138,147,166,.26), #96a0b5)', text: '#96a0b5', glow: 'none' }
    return { bar: 'linear-gradient(90deg, rgba(145,112,126,.28), #a18893)', text: '#a18893', glow: 'none' }
  }

  const sssCount = byLabel.get('SSS')?.count ?? 0
  const ssPlusCount = sssCount + (byLabel.get('SS')?.count ?? 0)
  const sPlusCount = ssPlusCount + (byLabel.get('S')?.count ?? 0)
  const ssPlusPct = total > 0 ? Math.round((ssPlusCount / total) * 100) : 0
  const sPlusPct = total > 0 ? Math.round((sPlusCount / total) * 100) : 0
  const totalWins = stats.reduce((sum, item) => sum + item.wins, 0)
  const overallWr = total > 0 ? Math.round((totalWins / total) * 100) : 0

  return (
    <div className="chart-panel">
      <div className="chart-head">
        <span className="chart-caption">评级分布 · 共 {total} 局有评级</span>
        <span className="chart-meta">已评级胜率 <b>{overallWr}%</b></span>
      </div>
      <div className="hbars hbars-rating">
        {labels.map((label) => {
          const item = byLabel.get(label)
          const count = item?.count ?? 0
          const wins = item?.wins ?? 0
          const ratio = item?.ratio ?? 0
          const tone = toneOf(label)
          const isEmpty = count === 0
          const pct = Math.round(ratio * 100)
          const wrPct = count > 0 ? Math.round((wins / count) * 100) : 0
          return (
            <div
              key={label}
              className={`hbar-row hbar-row-rating${isEmpty ? ' hbar-row-empty' : ''}`}
              title={isEmpty ? `${label}：0 局` : `${label}：${count} 局（占比 ${pct}% · ${wins} 胜 ${count - wins} 负 · 胜率 ${wrPct}%）`}
            >
              <span className="hbar-label hbar-label-tier" style={{ color: isEmpty ? undefined : tone.text }}>{label}</span>
              <div className="hbar-track">
                {!isEmpty && (
                  <div
                    className="hbar-fill"
                    style={{
                      width: `${Math.max(4, (count / max) * 100)}%`,
                      background: tone.bar,
                      boxShadow: tone.glow
                    }}
                  />
                )}
              </div>
              <div className="hbar-stats">
                {isEmpty ? (
                  <span className="hbar-empty-val">—</span>
                ) : (
                  <>
                    <span className="hbar-main">{count}局</span>
                    <span className="hbar-pct">{pct}%</span>
                    <span className={`hbar-wr${wrPct >= 80 ? ' is-win' : wrPct < 50 ? ' is-loss' : ''}`}>{wrPct}%胜</span>
                  </>
                )}
              </div>
            </div>
          )
        })}
      </div>
      <div className="chart-foot">
        高评率 (SS+SSS) <b>{ssPlusPct}%</b>
        <span> · S及以上 </span><b>{sPlusPct}%</b>
        <span> · 斩获 SSS </span><b>{sssCount}局</b>
      </div>
    </div>
  )
}

function WinrateBars({ stats, kind }: { stats: LineupStat[]; kind: 'lineup' | 'bond' }): React.JSX.Element {
  const [sortBy, setSortBy] = useState<'games' | 'winrate'>('games')
  if (!stats.length) return <div className="chart-empty">还没有对局数据~</div>

  const kindLabel = kind === 'lineup' ? '角色' : '羁绊'
  const hasMin3 = stats.some((s) => s.games >= 3)
  const pool = sortBy === 'winrate' && hasMin3 ? stats.filter((s) => s.games >= 3) : stats

  const sorted = [...pool].sort((a, b) =>
    sortBy === 'games'
      ? b.games - a.games || b.winRate - a.winRate
      : b.winRate - a.winRate || b.games - a.games
  )
  const top = sorted.slice(0, 8)
  const maxGames = Math.max(1, ...top.map((s) => s.games))

  const mostPlayed = [...stats].sort((a, b) => b.games - a.games || b.winRate - a.winRate)[0]
  const wrPool = hasMin3 ? stats.filter((s) => s.games >= 3) : stats
  const bestWr = [...wrPool].sort((a, b) => b.winRate - a.winRate || b.games - a.games)[0]

  return (
    <div className="chart-panel">
      <div className="chart-head">
        <span className="chart-caption">
          {sortBy === 'games'
            ? `最常出场 ${kindLabel} Top ${top.length}（共 ${stats.length} 个）`
            : `胜率领先 ${kindLabel} Top ${top.length}${hasMin3 ? '（≥3局）' : ''}`}
        </span>
        <div className="chart-switch" role="group" aria-label="排序方式">
          <button
            type="button"
            className={sortBy === 'games' ? 'on' : ''}
            onClick={() => setSortBy('games')}
          >按场次</button>
          <button
            type="button"
            className={sortBy === 'winrate' ? 'on' : ''}
            onClick={() => setSortBy('winrate')}
          >按胜率</button>
        </div>
      </div>

      <div className="hbars hbars-perf">
        {top.map((s) => {
          const losses = Math.max(0, s.games - s.wins)
          const winPct = Math.round(s.winRate * 100)
          const barPct = sortBy === 'games'
            ? Math.max(8, Math.round((s.games / maxGames) * 100))
            : Math.max(8, winPct)

          return (
            <div
              key={s.lineup}
              className="hbar-row hbar-row-perf"
              title={`${s.lineup}：共 ${s.games} 局（${s.wins} 胜 ${losses} 负 · 胜率 ${winPct}%）`}
            >
              <span className="hbar-label hbar-label-name" title={s.lineup}>{s.lineup}</span>
              <div className="hbar-track">
                {sortBy === 'games' ? (
                  <div className="hbar-stack" style={{ width: `${barPct}%` }}>
                    {s.wins > 0 && <div className="hbar-seg-win" style={{ flex: s.wins }} />}
                    {losses > 0 && <div className="hbar-seg-loss" style={{ flex: losses }} />}
                  </div>
                ) : (
                  <div
                    className={`hbar-fill${winPct >= 75 ? ' is-high' : winPct < 50 ? ' is-low' : ''}`}
                    style={{ width: `${barPct}%` }}
                  />
                )}
              </div>
              <div className="hbar-stats">
                <span className={`hbar-wr${winPct >= 75 ? ' is-win' : winPct < 50 ? ' is-loss' : ''}`}>{winPct}%</span>
                <span className="hbar-games">{s.games}局</span>
              </div>
            </div>
          )
        })}
      </div>

      <div className="chart-foot">
        共 <b>{stats.length}</b> 个{kindLabel}
        {mostPlayed && (
          <>
            <span> · 最常用 </span><b>{mostPlayed.lineup}</b>
            <span>（{mostPlayed.games}局{bestWr?.lineup === mostPlayed.lineup ? ` · ${Math.round(mostPlayed.winRate * 100)}%胜` : ''}）</span>
          </>
        )}
        {bestWr && bestWr.lineup !== mostPlayed?.lineup && (
          <>
            <span> · 最高胜率 </span><b>{bestWr.lineup}</b><span>（{Math.round(bestWr.winRate * 100)}%）</span>
          </>
        )}
        {sortBy === 'games' && (
          <span className="chart-foot-legend">
            <span><i className="dur-dot dur-dot-win" />胜</span>
            <span><i className="dur-dot dur-dot-loss" />负</span>
          </span>
        )}
      </div>
    </div>
  )
}

/**
 * 日历热力图：按天统计对局数，布局同 GitHub 贡献图。
 */
function CalendarHeatmap({ matches }: { matches: Match[] }): React.JSX.Element {
  /** 选中某天后显示当天对局 */
  const [pickedDay, setPickedDay] = React.useState<string | null>(null)
  /** 热力图分页：数据超过一屏时按 18 周/页 切分 */
  const [page, setPage] = React.useState(0)

  if (!matches.length) return <div className="chart-empty">还没有对局记录~</div>

  /** 按本地日期聚合成 Map<'YYYY-MM-DD', Match[]> */
  const byDay = new Map<string, Match[]>()
  for (const m of matches) {
    if (!m.endedAt) continue
    const d = new Date(m.endedAt)
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
    const list = byDay.get(key) ?? []
    list.push(m)
    byDay.set(key, list)
  }
  if (!byDay.size) return <div className="chart-empty">还没有对局记录~</div>

  const times = matches.filter((m) => m.endedAt).map((m) => m.endedAt as number)
  const first = new Date(Math.min(...times))
  first.setHours(0, 0, 0, 0)
  const today = new Date()
  today.setHours(0, 0, 0, 0)

  const MIN_WEEKS = 8
  const start = new Date(first)
  start.setDate(start.getDate() - start.getDay())
  const end = new Date(start)
  end.setDate(end.getDate() + MIN_WEEKS * 7 - 1)

  const thisWeekEnd = new Date(today)
  thisWeekEnd.setDate(thisWeekEnd.getDate() + (6 - thisWeekEnd.getDay()))
  if (end < thisWeekEnd) end.setTime(thisWeekEnd.getTime())

  const days: Array<{ date: Date; key: string; count: number; wins: number; week: number; weekday: number; future: boolean }> = []
  const cursor = new Date(start)
  let week = 0
  while (cursor <= end) {
    const weekday = cursor.getDay()
    const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`
    const dayMatches = byDay.get(key) ?? []
    days.push({
      date: new Date(cursor),
      key,
      count: dayMatches.length,
      wins: dayMatches.filter((m) => m.result === 'win').length,
      week,
      weekday,
      future: cursor > today
    })
    if (weekday === 6) week++
    cursor.setDate(cursor.getDate() + 1)
  }

  const TARGET_W = 470
  const baseCell = Math.floor((TARGET_W - 24 + 4) / Math.max(1, Math.ceil(days.length / 7)) - 4)
  const CELL = Math.max(16, Math.min(25, baseCell))
  const GAP = 4
  const LEFT = 24
  const TOP = 20
  const WEEKS_PER_PAGE = 18
  const totalWeeks = Math.ceil(days.length / 7)
  const pageCount = Math.max(1, Math.ceil(totalWeeks / WEEKS_PER_PAGE))
  const safePage = Math.min(page, pageCount - 1)
  const firstWeek = safePage * WEEKS_PER_PAGE
  const lastWeek = Math.min(totalWeeks, firstWeek + WEEKS_PER_PAGE) - 1
  const visibleDays = days.filter((d) => d.week >= firstWeek && d.week <= lastWeek)
  const pageWeeks = lastWeek - firstWeek + 1
  const W = LEFT + pageWeeks * (CELL + GAP) - GAP + 2
  const H = TOP + 7 * (CELL + GAP) - GAP + 2

  const colorOf = (count: number): string => {
    if (count === 0) return 'rgba(255,255,255,.045)'
    if (count <= 2) return 'rgba(232,196,118,.38)'
    if (count <= 4) return 'rgba(232,196,118,.64)'
    if (count <= 7) return 'rgba(244,217,148,.86)'
    return '#fff3cf'
  }

  const monthLabels: Array<{ label: string; x: number }> = []
  let lastMonth = -1
  for (const d of days) {
    if (d.weekday === 0 && d.date.getMonth() !== lastMonth) {
      lastMonth = d.date.getMonth()
      monthLabels.push({ label: `${lastMonth + 1}月`, x: LEFT + d.week * (CELL + GAP) })
    }
  }

  const maxDay = Math.max(...days.map((d) => d.count))
  const activeDays = days.filter((d) => d.count > 0).length
  const totalMatchesDated = days.reduce((s, d) => s + d.count, 0)
  const avgPerActive = activeDays > 0 ? (totalMatchesDated / activeDays).toFixed(1) : '0'

  // 最长连续活跃天数
  let maxDayStreak = 0
  let curDayStreak = 0
  for (const d of days) {
    if (d.future) continue
    if (d.count > 0) {
      curDayStreak++
      if (curDayStreak > maxDayStreak) maxDayStreak = curDayStreak
    } else {
      curDayStreak = 0
    }
  }

  const picked = pickedDay ? byDay.get(pickedDay) ?? [] : []
  const pickedDate = pickedDay ? pickedDay.split('-').map(Number) : null
  const pickedWins = picked.filter((m) => m.result === 'win').length
  const pickedLosses = picked.filter((m) => m.result === 'loss').length

  return (
    <div className="heatmap-wrap">
      <div className="chart-head heatmap-head">
        <span className="chart-caption">近 {totalWeeks} 周出勤 · 活跃 <b>{activeDays}</b> 天</span>
        <div className="heatmap-head-right">
          <div className="heatmap-legend">
            <span>少</span>
            {[0, 2, 4, 7, 9].map((n) => (
              <i key={n} style={{ background: colorOf(n) }} />
            ))}
            <span>多</span>
          </div>
          {pageCount > 1 && (
            <div className="heatmap-pager-inline">
              <button
                type="button"
                disabled={safePage <= 0}
                aria-label="上一页"
                onClick={() => setPage((v) => Math.max(0, v - 1))}
              >‹</button>
              <span>{safePage + 1}/{pageCount}</span>
              <button
                type="button"
                disabled={safePage >= pageCount - 1}
                aria-label="下一页"
                onClick={() => setPage((v) => Math.min(pageCount - 1, v + 1))}
              >›</button>
            </div>
          )}
        </div>
      </div>

      <div className="heatmap-scroll">
        <svg
          width={W}
          height={H}
          viewBox={`0 0 ${W} ${H}`}
          className="heatmap-svg"
          preserveAspectRatio="xMidYMid meet"
        >
          {[{ i: 1, t: '一' }, { i: 3, t: '三' }, { i: 5, t: '五' }].map(({ i, t }) => (
            <text
              key={t}
              x={LEFT - 7}
              y={TOP + i * (CELL + GAP) + CELL / 2}
              dominantBaseline="central"
              className="heatmap-weekday"
              textAnchor="end"
            >{t}</text>
          ))}

          {monthLabels
            .filter((m) => {
              const wk = Math.round((m.x - LEFT) / (CELL + GAP))
              return wk >= firstWeek && wk <= lastWeek
            })
            .map((m) => (
              <text key={m.label + m.x} x={m.x - firstWeek * (CELL + GAP)} y={TOP - 7} className="heatmap-month">{m.label}</text>
            ))}

          {visibleDays.map((d) => {
            const isPicked = pickedDay === d.key
            const isActive = !d.future && d.count > 0
            return (
              <rect
                key={d.key}
                x={LEFT + (d.week - firstWeek) * (CELL + GAP) + 1}
                y={TOP + d.weekday * (CELL + GAP) + 1}
                width={CELL}
                height={CELL}
                rx={4}
                className={isActive ? 'heatmap-cell is-active' : 'heatmap-cell'}
                fill={d.future ? 'rgba(255, 255, 255, .018)' : colorOf(d.count)}
                stroke={isPicked ? '#fff3cf' : d.future ? 'none' : d.count > 0 ? 'rgba(232,196,118,.28)' : 'rgba(255,255,255,.04)'}
                strokeWidth={isPicked ? 1.8 : 1}
                style={{ cursor: isActive ? 'pointer' : 'default' }}
                onClick={() => { if (!d.future && d.count > 0) setPickedDay((prev) => (prev === d.key ? null : d.key)) }}
              >
                <title>{d.future ? '' : `${d.date.getMonth() + 1}月${d.date.getDate()}日：${d.count} 局${d.count > 0 ? `（${d.wins}胜${d.count - d.wins}负）` : ''}`}</title>
              </rect>
            )
          })}
        </svg>
      </div>

      {pickedDay && pickedDate && (
        <div className="heatmap-detail">
          <div className="heatmap-detail-head">
            <b>{pickedDate[1]}月{pickedDate[2]}日</b>
            <span>{picked.length} 局（{pickedWins}胜{pickedLosses}负）</span>
            <button type="button" className="heatmap-detail-close" aria-label="关闭" onClick={() => setPickedDay(null)}>✕</button>
          </div>
          <div className="heatmap-detail-list">
            {picked.length === 0 && <span className="muted">这天没有对局</span>}
            {picked.map((m) => {
              const t = new Date(m.endedAt as number)
              const hh = String(t.getHours()).padStart(2, '0')
              const mm = String(t.getMinutes()).padStart(2, '0')
              const isWin = m.result === 'win'
              const isLoss = m.result === 'loss'
              return (
                <div key={m.id} className="heatmap-game-row">
                  <span className="heatmap-game-time">{hh}:{mm}</span>
                  <span className={`heatmap-game-result ${isWin ? 'win' : isLoss ? 'loss' : ''}`}>
                    {isWin ? '胜' : isLoss ? '负' : '?'}
                  </span>
                  <span className="heatmap-game-rank">{displayRank(m.rankBefore) || displayRank(m.rankAfter) || '—'}</span>
                  <span className="heatmap-game-rating">{m.rating || '—'}</span>
                </div>
              )
            })}
          </div>
        </div>
      )}

      <div className="chart-foot">
        共 <b>{totalMatchesDated}</b> 局
        <span> · 单日最高 </span><b>{maxDay}局</b>
        <span> · 活跃日均 </span><b>{avgPerActive}局</b>
        <span> · 最长连打 </span><b>{maxDayStreak}天</b>
      </div>
    </div>
  )
}

/**
 * 活跃时段：24 小时极坐标玫瑰图（带中空枢纽与悬停明细）。
 */
function HourClock({ buckets, matches }: { buckets: HourBucket[]; matches: Match[] }): React.JSX.Element {
  const [hoveredHour, setHoveredHour] = useState<number | null>(null)
  const byHour = new Map(buckets.map((b) => [b.hour, b.count]))
  const counts = buckets.map((b) => b.count)
  const max = Math.max(1, ...counts)
  const total = counts.reduce((sum, n) => sum + n, 0)

  if (total === 0) return <div className="chart-empty">暂无可统计的对局时段~</div>

  const hourResults = new Map<number, { wins: number; losses: number }>()
  for (const m of matches) {
    if (m.startedAt == null) continue
    const h = new Date(m.startedAt).getHours()
    const entry = hourResults.get(h) ?? { wins: 0, losses: 0 }
    if (m.result === 'win') entry.wins++
    else if (m.result === 'loss') entry.losses++
    hourResults.set(h, entry)
  }

  const SIZE = 316
  const cx = SIZE / 2
  const cy = SIZE / 2
  const R_INNER = 30
  const R_OUTER = 128
  const R_SPAN = R_OUTER - R_INNER
  const R_GRID = [0.25, 0.5, 0.75, 1].map((t) => R_INNER + R_SPAN * t)

  const angleOf = (hour: number): number => (hour / 24) * Math.PI * 2 - Math.PI / 2

  /** 环形扇区（从 R_INNER 向外延展） */
  const sectorPath = (hour: number, ratio: number): string => {
    const half = (Math.PI * 2 / 24) * 0.42
    const a0 = angleOf(hour) - half
    const a1 = angleOf(hour) + half
    const rOut = ratio <= 0 ? R_INNER + 6 : R_INNER + Math.max(10, R_SPAN * ratio)
    const pt = (radius: number, a: number): string =>
      `${(cx + radius * Math.cos(a)).toFixed(2)},${(cy + radius * Math.sin(a)).toFixed(2)}`
    return [
      `M${pt(R_INNER, a0)}`,
      `L${pt(rOut, a0)}`,
      `A${rOut.toFixed(2)},${rOut.toFixed(2)} 0 0 1 ${pt(rOut, a1)}`,
      `L${pt(R_INNER, a1)}`,
      `A${R_INNER.toFixed(2)},${R_INNER.toFixed(2)} 0 0 0 ${pt(R_INNER, a0)}`,
      'Z'
    ].join(' ')
  }

  const colorOf = (count: number): string => {
    if (count === 0) return 'rgba(255,255,255,.055)'
    const t = count / max
    if (t <= 0.25) return 'rgba(120, 114, 210, .60)'
    if (t <= 0.5) return 'rgba(196, 132, 168, .72)'
    if (t <= 0.75) return 'rgba(232, 174, 116, .84)'
    return 'rgba(244, 217, 148, .96)'
  }

  const peakHour = buckets.reduce((best, b) => (b.count > (byHour.get(best) ?? 0) ? b.hour : best), 0)
  const peakRes = hourResults.get(peakHour)
  const peakGames = peakRes ? peakRes.wins + peakRes.losses : 0
  const peakWr = peakGames > 0 ? Math.round((peakRes!.wins / peakGames) * 100) : null

  const activeHour = hoveredHour ?? peakHour
  const activeCount = byHour.get(activeHour) ?? 0
  const activeRes = hourResults.get(activeHour)
  const activeGames = activeRes ? activeRes.wins + activeRes.losses : 0
  const activeWr = activeGames > 0 ? Math.round((activeRes!.wins / activeGames) * 100) : null

  const dayCount = Array.from({ length: 12 }, (_, i) => byHour.get(i + 6) ?? 0).reduce((s, n) => s + n, 0)
  const nightCount = total - dayCount

  return (
    <div className="rose-wrap">
      <div className="chart-head rose-head">
        <span className="chart-caption">24 小时活跃分布 · 按开局时刻统计</span>
        <span className="chart-meta">
          {hoveredHour != null
            ? `${activeHour}时：${activeCount}局${activeWr != null ? `（胜率 ${activeWr}%）` : ''}`
            : peakWr != null
              ? `峰值时段胜率 ${peakWr}%（${peakHour}时）`
              : `峰值 ${peakHour} 时`}
        </span>
      </div>

      <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} className="rose-svg">
        {R_GRID.map((r) => (
          <circle key={r} cx={cx} cy={cy} r={r} fill="none" stroke="rgba(255,255,255,.065)" strokeWidth="1" />
        ))}
        {Array.from({ length: 24 }, (_, h) => {
          const a = angleOf(h)
          return (
            <line
              key={h}
              x1={cx + R_INNER * Math.cos(a)}
              y1={cy + R_INNER * Math.sin(a)}
              x2={cx + R_OUTER * Math.cos(a)}
              y2={cy + R_OUTER * Math.sin(a)}
              stroke="rgba(255,255,255,.045)"
              strokeWidth="1"
            />
          )
        })}

        {Array.from({ length: 24 }, (_, hour) => {
          const count = byHour.get(hour) ?? 0
          const isPeak = count > 0 && hour === peakHour
          const isHovered = hour === hoveredHour
          const res = hourResults.get(hour)
          const tipDetail = res && res.wins + res.losses > 0
            ? `（${res.wins}胜${res.losses}负 · ${Math.round((res.wins / (res.wins + res.losses)) * 100)}%）`
            : ''
          return (
            <path
              key={hour}
              d={sectorPath(hour, count / max)}
              fill={colorOf(count)}
              stroke={isHovered || isPeak ? '#fff3cf' : '#151b33'}
              strokeWidth={isHovered ? 1.8 : isPeak ? 1.4 : 1}
              opacity={hoveredHour != null && !isHovered && count > 0 ? 0.58 : 1}
              style={{ cursor: count > 0 ? 'pointer' : 'default', transition: 'opacity .15s' }}
              onMouseEnter={() => { if (count > 0) setHoveredHour(hour) }}
              onMouseLeave={() => setHoveredHour(null)}
            >
              <title>{`${hour} 时：${count} 局${tipDetail}`}</title>
            </path>
          )
        })}

        {/* 中心枢纽读数 */}
        <circle cx={cx} cy={cy} r={R_INNER - 2} fill="#151b33" stroke="rgba(232,196,118,.32)" strokeWidth="1.2" />
        <text x={cx} y={cy - 4} textAnchor="middle" dominantBaseline="central" className="rose-center-num">
          {activeHour}时
        </text>
        <text x={cx} y={cy + 13} textAnchor="middle" dominantBaseline="central" className="rose-center-label">
          {activeCount}局
        </text>

        {[0, 3, 6, 9, 12, 15, 18, 21].map((hour) => {
          const a = angleOf(hour)
          const r = R_OUTER + 18
          return (
            <text
              key={hour}
              x={cx + r * Math.cos(a)}
              y={cy + r * Math.sin(a)}
              textAnchor="middle"
              dominantBaseline="middle"
              className={`rose-tick${hour === activeHour ? ' is-active' : ''}`}
            >{hour}时</text>
          )
        })}
      </svg>

      <div className="chart-foot">
        共 <b>{total}</b> 局
        <span> · 最活跃 </span><b>{peakHour}时</b><span>（{byHour.get(peakHour) ?? 0}局）</span>
        <span> · 日间(6-18时) </span><b>{dayCount}局</b>
        <span> · 夜间 </span><b>{nightCount}局</b>
      </div>
    </div>
  )
}

function DurationChart({ buckets, matches }: { buckets: DurationBucket[]; matches: Match[] }): React.JSX.Element {
  const total = buckets.reduce((sum, b) => sum + b.count, 0)
  if (total === 0) return <div className="chart-empty">暂无可统计的对局时长记录~</div>

  const max = Math.max(1, ...buckets.map((b) => b.count))
  const peak = buckets.reduce((best, b) => (b.count > best.count ? b : best), buckets[0])

  const minBestSample = total >= 20 ? 3 : total >= 5 ? 2 : 1
  const wrCandidates = buckets.filter((b) => b.count >= minBestSample && typeof b.wins === 'number')
  const bestWr = wrCandidates.length
    ? wrCandidates.reduce((best, b) => {
        const bWr = (b.wins ?? 0) / b.count
        const bestVal = (best.wins ?? 0) / best.count
        return bWr > bestVal || (bWr === bestVal && b.count > best.count) ? b : best
      })
    : null

  const winDurs = matches
    .filter((m) => m.result === 'win' && m.durationSec != null && m.durationSec > 0)
    .map((m) => m.durationSec as number)
  const lossDurs = matches
    .filter((m) => m.result === 'loss' && m.durationSec != null && m.durationSec > 0)
    .map((m) => m.durationSec as number)
  const avgWinMin = winDurs.length ? Math.round(winDurs.reduce((s, d) => s + d, 0) / winDurs.length / 60) : null
  const avgLossMin = lossDurs.length ? Math.round(lossDurs.reduce((s, d) => s + d, 0) / lossDurs.length / 60) : null

  return (
    <div className="dur-wrap">
      <div className="dur-head">
        <span className="dur-caption">横轴：对局时长（分钟）</span>
        <div className="dur-legend">
          <span><i className="dur-dot dur-dot-win" />胜局</span>
          <span><i className="dur-dot dur-dot-loss" />负局</span>
        </div>
      </div>

      <div className="dur-bars">
        {buckets.map((b) => {
          const isEmpty = b.count === 0
          const hasSplit = typeof b.wins === 'number' || typeof b.losses === 'number'
          const wins = b.wins ?? 0
          const losses = b.losses ?? Math.max(0, b.count - wins)
          const winPct = !isEmpty && hasSplit ? Math.round((wins / b.count) * 100) : null
          const barHeightPct = isEmpty ? 0 : Math.max(8, Math.round((b.count / max) * 82))
          const tooltip = hasSplit
            ? `${b.label} 分钟：共 ${b.count} 局（${wins} 胜 ${losses} 负${winPct != null ? ` · 胜率 ${winPct}%` : ''}）`
            : `${b.label} 分钟：${b.count} 局`

          return (
            <div key={b.label} className={`dur-col${isEmpty ? ' dur-col-empty' : ''}`} title={tooltip}>
              <div className="dur-slot">
                <span className="dur-val">{isEmpty ? '0' : `${b.count}局`}</span>
                {!isEmpty ? (
                  <div className="dur-stack" style={{ height: `${barHeightPct}%` }}>
                    {hasSplit ? (
                      <>
                        {losses > 0 && <div className="dur-seg dur-seg-loss" style={{ flex: losses }} />}
                        {wins > 0 && <div className="dur-seg dur-seg-win" style={{ flex: wins }} />}
                      </>
                    ) : (
                      <div className="dur-seg dur-seg-gold" style={{ flex: 1 }} />
                    )}
                  </div>
                ) : (
                  <div className="dur-zero" />
                )}
              </div>
              <span className="dur-label">{b.label}</span>
              <span
                className={`dur-wr${winPct != null && winPct >= 60 ? ' is-high' : winPct != null && winPct < 45 ? ' is-low' : ''}`}
              >
                {winPct != null ? `${winPct}%胜` : '—'}
              </span>
            </div>
          )
        })}
      </div>

      <div className="dur-foot">
        共 <b>{total}</b> 局
        <span> · 最集中 </span><b>{peak.label}分</b><span>（{peak.count}局）</span>
        {bestWr && (
          <>
            <span> · 胜率最高 </span><b>{bestWr.label}分</b>
            <span>（{Math.round(((bestWr.wins ?? 0) / bestWr.count) * 100)}%）</span>
          </>
        )}
        {avgWinMin != null && avgLossMin != null && (
          <span> · 胜均 {avgWinMin}分 / 负均 {avgLossMin}分</span>
        )}
      </div>
    </div>
  )
}

/* ————— 主面板 ————— */

export default function App() {
  const [overview, setOverview] = useState<OverviewStats>()
  const [matches, setMatches] = useState<Match[]>([])
  const [lineups, setLineups] = useState<LineupStat[]>([])
  const [bonds, setBonds] = useState<BondStat[]>([])
  const [rank, setRank] = useState<RankPoint[]>([])
  /** 满级贺图数据；null 表示本赛季还没到 A8 满级 */
  const [celebration, setCelebration] = useState<CelebrationData | null>(null)
  /** 是否正在展示贺图 */
  const [showCelebration, setShowCelebration] = useState(false)
  /** 是否打开战报生成弹窗 */
  const [showBattleReport, setShowBattleReport] = useState(false)
  const [durations, setDurations] = useState<DurationBucket[]>([])
  const [hours, setHours] = useState<HourBucket[]>([])
  /** 评级分布（只含有评级的对局） */
  const [ratings, setRatings] = useState<RatingBucket[]>([])
  const [tab, setTab] = useState<'lineup' | 'bond' | 'rank' | 'duration' | 'hour' | 'rating' | 'calendar'>('lineup')
  /** 面板是否处于最大化（无边框窗口靠自定义按钮切换，需要跟踪状态改图标） */
  const [maximized, setMaximized] = useState(false)
  const [detail, setDetail] = useState<Match | null>(null)
  const [editing, setEditing] = useState(false)
  /** 删除中：防止重复点击 */
  const [deleting, setDeleting] = useState(false)
  /** 导出中：防止重复点击 */
  const [exporting, setExporting] = useState(false)
  const [currentSeason, setCurrentSeason] = useState<string>(() => defaultSeason())
  // 用户填写的赛季时间（覆盖代码内置值）
  const [seasonStarts, setSeasonStarts] = useState<Record<string, number>>({})
  const [seasonEnds, setSeasonEnds] = useState<Record<string, number>>({})
  // 待补开始时间的赛季：点该赛季时若还没登记开始日期，就地让用户填
  const [seasonDatePrompt, setSeasonDatePrompt] = useState<{ seasonId: string; label: string; value: string } | null>(null)
  const [drafts, setDrafts] = useState<RecordingDraft[]>([])
  const [selectedDraftId, setSelectedDraftId] = useState<string | null>(null)
  /** 记录列表的多维筛选条件 */
  const [filters, setFilters] = useState<MatchFilterCriteria>(DEFAULT_MATCH_FILTERS)
  const [archiveName, setArchiveName] = useState<string>('main')
  const [ignoredPatrolKeys, setIgnoredPatrolKeys] = useState<string[]>(() => loadIgnoredPatrolKeys())
  const [patrolIndex, setPatrolIndex] = useState<number>(0)
  const [patrolFocusTarget, setPatrolFocusTarget] = useState<EditFocusTarget | null>(null)
  const [importing, setImporting] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const reloadVersion = useRef(0)

  const reload = useCallback(async () => {
    const version = ++reloadVersion.current
    try {
      // 先确定当前赛季，再按赛季拉数据 —— 否则会把所有赛季的记录和统计混在一起。
      // 赛季：优先用设置里保存的；为空则用按时间推测的当前赛季，并写回设置，
      // 保证秒表结束时读到的是面板上正在显示的这一季。
      let season: string
      let nextArchive = 'main'
      let starts: Record<string, number> = {}
      let ends: Record<string, number> = {}
      try {
        const s = await window.api.getSettings()
        nextArchive = (s.archiveName ?? '').trim() || 'main'
        starts = s.seasonStarts ?? {}
        ends = s.seasonEnds ?? {}
        season = (s.recordSeason ?? '').trim() || defaultSeason(Date.now(), { starts, ends })
        if (!s.recordSeason) void window.api.setSettings({ recordSeason: season }).catch(() => {})
      } catch {
        season = defaultSeason(Date.now())
      }
      if (version !== reloadVersion.current) return
      setArchiveName(nextArchive)
      setSeasonStarts(starts)
      setSeasonEnds(ends)
      setCurrentSeason(season)

      const [nextOverview, nextMatches, nextLineups, nextBonds, nextRank, nextDurations, nextHours, nextDrafts, nextCelebration, nextRatings] = await Promise.all([
        window.api.overview(season), window.api.listMatches(300, season), window.api.lineupStats(season),
        window.api.bondStats(season), window.api.rankCurve(season),
        window.api.durationHistogram(season), window.api.hourHistogram(season), window.api.listDrafts(),
        window.api.celebrationData(season).catch(() => null),
        window.api.ratingStats(season).catch(() => [])
      ])
      if (version !== reloadVersion.current) return
      setOverview(nextOverview)
      setMatches(nextMatches.filter((match) => match.source !== 'demo'))
      setLineups(nextLineups)
      setBonds(nextBonds)
      setRank(nextRank)
      setDurations(nextDurations)
      setHours(nextHours)
      setDrafts(nextDrafts)
      setCelebration(nextCelebration)
      setRatings(nextRatings)
      setError('')
    } catch (reason) {
      if (version === reloadVersion.current) setError(errorText(reason, '读取记录失败，请重试。'))
    } finally { if (version === reloadVersion.current) setLoading(false) }
  }, [])
  useEffect(() => {
    const unsubscribe = window.api.onRecordsChanged(() => { void reload() })
    // 结束计时后主进程会打开面板并指定草稿：自动选中，直接进入导入/粘贴
    const unsubscribeFocus = window.api.onDraftFocus((id) => {
      void reload().then(() => setSelectedDraftId(id))
    })
    const focus = () => { void reload() }
    window.addEventListener('focus', focus)
    void reload()
    return () => { unsubscribe(); unsubscribeFocus(); window.removeEventListener('focus', focus) }
  }, [reload])

  const updateDraft = (draft: RecordingDraft) => setDrafts((current) => [draft, ...current.filter((item) => item.id !== draft.id)])
  /**
   * 切换赛季。
   * 规则：只要该赛季的开赛时间已到（现在 >= startAt），就直接切换；
   * 只有确实还没开赛的赛季才弹说明，避免像 4.7 开服后仍然点不进去。
   */
  const switchSeason = async (season: string) => {
    const startAt = seasonStartAt(season, { starts: seasonStarts, ends: seasonEnds })
    const notStarted = startAt != null && Date.now() < startAt
    if (notStarted) {
      const label = SEASONS.find((item) => item.id === season)?.label ?? season
      setSeasonDatePrompt({ seasonId: season, label, value: '' })
      return
    }
    setSeasonDatePrompt(null)
    setCurrentSeason(season)
    try { await window.api.setSettings({ recordSeason: season }) } catch { /* 设置写失败不影响当前会话内切换 */ }
    // 赛季隔离：切换后必须按新赛季重新拉列表和统计，否则仍显示上一季的数据
    setLoading(true)
    void reload()
  }
  const importScreenshot = async () => {
    if (importing) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      const draft = await window.api.importScreenshot()
      if (draft) { updateDraft(draft); setSelectedDraftId(draft.id) }
    } catch (reason) { setError(errorText(reason, '导入截图失败，请重试。')) }
    finally { setImporting(false) }
  }
  // 剪贴板粘贴导入：Win+Shift+S 截好结算图 → 面板 Ctrl+V / 点"粘贴截图"直达草稿
  /**
   * 删除一条战绩。
   *
   * 不可恢复，所以带二次确认；确认文案带上具体时间和结果，
   * 避免用户在列表里点错了才发现删的是另一局。
   */
  /**
   * 某局在本赛季里的「第几局」（从 1 开始，按结束时间正序）。
   *
   * 不能用数据库自增 id：删过记录后 id 会留空洞（55,56,57…90,91…），
   * 用户看到"第 55 局"会以为自己打了 55 把。这里按时间重新编号，
   * 删掉中间某局后，后面的序号会自动往前补。
   */
  const sequenceOf = (match: Match): number => {
    const ordered = [...matches].sort((a, b) => a.endedAt - b.endedAt || a.id - b.id)
    const index = ordered.findIndex((m) => m.id === match.id)
    return index < 0 ? 0 : index + 1
  }

  const removeMatch = async (match: Match): Promise<void> => {
    if (deleting) return
    const when = new Date(match.endedAt).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const res = match.result === 'win' ? '胜利' : match.result === 'loss' ? '失败' : '待核实'
    if (!window.confirm(`确定删除这一局吗？\n\n${when} · ${res}\n\n删除后无法恢复，相关统计和走势图都会更新。`)) return
    setDeleting(true)
    setError('')
    try {
      await window.api.removeMatch(match.id)
      setDetail(null)
      setEditing(false)
      setNotice('已删除该局，统计已更新。')
      await reload()
    } catch (reason) {
      setError(errorText(reason, '删除失败，请重试。'))
    } finally {
      setDeleting(false)
    }
  }

  /** 导出全部战绩为 CSV（弹系统保存框） */
  const exportCsv = async (): Promise<void> => {
    if (exporting) return
    setExporting(true)
    setError('')
    try {
      const res = await window.api.exportCsv()
      if (res.ok) setNotice(`已导出 ${res.count ?? 0} 局到 ${res.path ?? '指定位置'}。`)
      else if (!res.canceled) setError(res.error ?? '导出失败。')
    } catch (reason) {
      setError(errorText(reason, '导出失败。'))
    } finally {
      setExporting(false)
    }
  }

  const pasteClipboard = async () => {
    if (importing) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      const draft = await window.api.importClipboardImage()
      if (draft) { updateDraft(draft); setSelectedDraftId(draft.id); setNotice('已从剪贴板导入截图，请核对后确认。') }
      else setError('剪贴板里没有图片。请先用截图工具（如 Win+Shift+S）截好结算画面。')
    } catch (reason) { setError(errorText(reason, '粘贴导入失败，请重试。')) }
    finally { setImporting(false) }
  }
  useEffect(() => {
    // 同步初始最大化状态，并监听窗口尺寸变化（最大化/还原都会触发）
    void window.api.panelIsMaximized().then(setMaximized).catch(() => undefined)
    const sync = (): void => { void window.api.panelIsMaximized().then(setMaximized).catch(() => undefined) }
    window.addEventListener('resize', sync)
    return () => window.removeEventListener('resize', sync)
  }, [])

  /** 切换最大化，并同步按钮图标 */
  const toggleMaximize = async (): Promise<void> => {
    try {
      setMaximized(await window.api.panelToggleMaximize())
    } catch {
      // 忽略切换失败
    }
  }

  useEffect(() => {
    const onPaste = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'v') {
        if (event.target instanceof HTMLElement && ['INPUT', 'TEXTAREA'].includes(event.target.tagName)) return
        event.preventDefault()
        void pasteClipboard()
      }
    }
    window.addEventListener('keydown', onPaste)
    return () => window.removeEventListener('keydown', onPaste)
  }, [])

  const selectedDraft = drafts.find((draft) => draft.id === selectedDraftId)

  const archivePrefix = `${archiveName}:`
  const ignoredIds = new Set(
    ignoredPatrolKeys
      .filter((key) => key.startsWith(archivePrefix))
      .map((key) => Number(key.slice(archivePrefix.length)))
      .filter((id) => Number.isFinite(id))
  )
  const patrol = patrolMatches(matches, ignoredIds)
  const safePatrolIdx = patrol.active.length ? Math.min(patrolIndex, patrol.active.length - 1) : 0
  const currentPatrol = patrol.active[safePatrolIdx] ?? null
  const activePatrolMap = new Map(patrol.active.map((item) => [item.match.id, item]))

  const ignorePatrolMatch = (matchId: number) => {
    const key = `${archivePrefix}${matchId}`
    if (ignoredPatrolKeys.includes(key)) return
    const next = [...ignoredPatrolKeys, key]
    setIgnoredPatrolKeys(next)
    saveIgnoredPatrolKeys(next)
  }

  const restoreIgnoredPatrol = () => {
    const next = ignoredPatrolKeys.filter((key) => !key.startsWith(archivePrefix))
    setIgnoredPatrolKeys(next)
    saveIgnoredPatrolKeys(next)
    setPatrolIndex(0)
  }

  const filtersActive = hasActiveMatchFilters(filters)
  const filteredMatches = filterMatches(matches, filters)
  const filteredOverview = filtersActive ? computeOverviewStats(filteredMatches) : null
  const activeOverview = filteredOverview ?? overview
  const formatWinRate = (stats?: OverviewStats | null): string =>
    stats && stats.wins + stats.losses > 0 ? `${Math.round(stats.winRate * 100)}%` : '—'
  const formatHours = (stats?: OverviewStats | null): string =>
    stats?.knownDurationGames ? (stats.totalDurationSec / 3600).toFixed(1) : '—'
  const formatAvgMin = (stats?: OverviewStats | null): string | number =>
    stats?.avgDurationSec != null ? Math.round(stats.avgDurationSec / 60) : '—'
  const formatAvgHp = (stats?: OverviewStats | null): string | number =>
    stats?.avgSquadHp != null ? Math.round(stats.avgSquadHp) : '—'

  const clearAllFilters = () => {
    setFilters(DEFAULT_MATCH_FILTERS)
  }

  return (
    <div className="panel-root">
      {/* 标题栏（可拖动窗口） */}
      <div className="titlebar">
        <div className="title">
          {/* 统一图标：金色圆角方框 + 中心菱形 */}
          <svg className="title-logo" viewBox="0 0 100 100" role="img" aria-label="货币战争桌宠">
            <rect x="8" y="8" width="84" height="84" rx="22" fill="none" stroke="currentColor" strokeWidth="8" />
            <path d="M50 28 L66 50 L50 72 L34 50 Z" fill="currentColor" />
          </svg>
          货币战争作战记录
          <span className="season-chip">本地记录</span>
        </div>
        {/* 赛季切换：顶部按钮，不用在表单里手填；未登记开始日期的赛季点了就地补填 */}
        <div className="season-switch-wrap">
          <div className="season-switch" role="group" aria-label="当前赛季">
            <span className="season-switch-label">赛季</span>
            {resolvedSeasons({ starts: seasonStarts, ends: seasonEnds }).map((season) => (
              <button
                key={season.id}
                type="button"
                className={`season-btn ${currentSeason === season.id ? 'on' : ''} ${seasonDatePrompt?.seasonId === season.id ? 'editing' : ''}`}
                title={season.startAt
                  ? `${new Date(season.startAt).toLocaleDateString()} 起${season.endAt ? ` · ${new Date(season.endAt).toLocaleDateString()} 结束` : ' · 进行中'}`
                  : '还没确认开赛时间'}
                onClick={() => void switchSeason(season.id)}
              >{season.label}</button>
            ))}
          </div>
          {/* 紧贴按钮下方出现：填该赛季开始日期（官方公布时间），不必改代码 */}
          {seasonDatePrompt && (
            <div className="season-inline-prompt" role="dialog" aria-label="赛季还没开赛">
              <div className="season-inline-head">
                <span>「{seasonDatePrompt.label}」还没开赛</span>
                <button type="button" className="season-inline-close" aria-label="关闭" onClick={() => { setSeasonDatePrompt(null); setError('') }}>✕</button>
              </div>
              <div className="season-inline-when">
                <span className="season-inline-date">{formatStartDate(seasonStartAt(seasonDatePrompt.seasonId, { starts: seasonStarts, ends: seasonEnds }))}</span>
                <span className="season-inline-after">开服，开服后点上方按钮即可切换</span>
              </div>
              <label className="season-inline-edit">
                实际开服日期
                <input
                  type="date"
                  value={seasonDatePrompt.value || formatStartDate(seasonStartAt(seasonDatePrompt.seasonId, { starts: seasonStarts, ends: seasonEnds }))}
                  onChange={(event) => {
                    const value = event.target.value
                    setSeasonDatePrompt((prev) => (prev ? { ...prev, value } : prev))
                    const parsed = parseStartDate(value)
                    if (parsed == null) return
                    void (async () => {
                      setSeasonStarts((prev) => ({ ...prev, [seasonDatePrompt.seasonId]: parsed }))
                      try { await window.api.setSettings({ seasonStarts: { [seasonDatePrompt.seasonId]: parsed } }) } catch { /* 忽略 */ }
                    })()
                  }}
                />
              </label>
              {error && <div className="inline-error" role="alert">{error}</div>}
            </div>
          )}
        </div>
        <div className="title-actions">
          <button className="tb-btn" title="基于本地战绩生成复盘战报或预览模拟场景" onClick={() => setShowBattleReport(true)}>战报生成</button>
          <button className="tb-btn" title="重新读取记录与统计" onClick={() => void reload()}>刷新</button>
          <button className="tb-btn" title="桌宠设置、存档与备份" onClick={() => window.api.settingsOpen()}>设置</button>
          {/* 无边框窗口需要自定义窗口按钮；用 SVG 而非字符，避免字体差异和"看起来像汉字"的问题 */}
          <button className="tb-btn win-btn" title="最小化" aria-label="最小化" onClick={() => window.api.panelMinimize()}>
            <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
              <line x1="2" y1="6" x2="10" y2="6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
            </svg>
          </button>
          <button className="tb-btn win-btn" title={maximized ? '还原' : '最大化'} aria-label={maximized ? '还原' : '最大化'} onClick={() => void toggleMaximize()}>
            {maximized ? (
              <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                <rect x="2.6" y="2.6" width="6.8" height="6.8" fill="none" stroke="currentColor" strokeWidth="1.2" />
                <path d="M4.4 2.6 V0.9 H10.3 V6.8 H8.6" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
              </svg>
            ) : (
              <svg viewBox="0 0 12 12" width="11" height="11" aria-hidden="true">
                <rect x="2.2" y="2.2" width="7.6" height="7.6" fill="none" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            )}
          </button>
          <button className="tb-btn close" aria-label="收起面板" title="收起面板" onClick={() => window.api.panelToggle()}>✕</button>
        </div>
      </div>

      <p className="capture-hint">自助添加：<b>优先截「对局记录」页面</b>（文字清晰、字段全），用 Win+Shift+S 截图后回到面板 Ctrl+V（或点「粘贴截图」）即进入核对。</p>
      <p className="capture-hint">即时结算画面经常有遮挡、容易识别不全，不建议作为截图来源。</p>
      <p className="capture-hint">Ctrl+Shift+F8 开始/结束计时（若快捷键未被占用）。结束后截图会进入待确认草稿。</p>

      {/* 总览统计（筛选时同步计算筛选范围数据，并保留全季基准对照） */}
      <div className={`tiles${filtersActive ? ' is-filtered' : ''}`} aria-label={filtersActive ? '当前筛选总览统计' : '总览统计'}>
        <div className="tile">
          <div className="tile-num">{activeOverview?.total ?? '—'}</div>
          <div className="tile-label">总局数</div>
          {filtersActive && overview && <div className="tile-base">全季 {overview.total}</div>}
        </div>
        <div className="tile">
          <div className="tile-num gold">{formatWinRate(activeOverview)}</div>
          <div className="tile-label">胜率</div>
          {filtersActive && overview && <div className="tile-base">全季 {formatWinRate(overview)}</div>}
        </div>
        <div className="tile">
          <div className="tile-num">{formatHours(activeOverview)}</div>
          <div className="tile-label">总时长(小时)</div>
          {filtersActive && overview && <div className="tile-base">全季 {formatHours(overview)}</div>}
        </div>
        <div className="tile">
          <div className="tile-num">{formatAvgMin(activeOverview)}</div>
          <div className="tile-label">平均时长(分钟)</div>
          {filtersActive && overview && <div className="tile-base">全季 {formatAvgMin(overview)}</div>}
        </div>
        <div className="tile">
          <div className="tile-num">{formatAvgHp(activeOverview)}</div>
          <div className="tile-label">平均血量</div>
          {filtersActive && overview && <div className="tile-base">全季 {formatAvgHp(overview)}</div>}
        </div>
        <div className="tile">
          <div className="tile-num win">{activeOverview?.bestWinStreak ?? '—'}</div>
          <div className="tile-label">最长连胜</div>
          {filtersActive && overview && <div className="tile-base">全季 {overview.bestWinStreak}</div>}
        </div>
        <div className="tile">
          <div className="tile-num loss">{activeOverview?.bestLossStreak ?? '—'}</div>
          <div className="tile-label">最长连败</div>
          {filtersActive && overview && <div className="tile-base">全季 {overview.bestLossStreak}</div>}
        </div>
      </div>
      {error && <div className="inline-error panel-message" role="alert">{error}</div>}
      {notice && <div className="inline-success panel-message" role="status">{notice}</div>}

      <section className="draft-card" aria-label="待确认草稿">
        <div className="draft-heading">
          <strong>待确认草稿 <span className="draft-count">{drafts.length}</span></strong>
          <span className="muted">先核对，再计入统计</span>
          {/* 导入/粘贴直接产出草稿，放在这里比标题栏更顺手 */}
          <div className="draft-actions">
            <button className="primary-btn" disabled={importing} onClick={() => void importScreenshot()}>{importing ? '正在导入…' : '导入截图'}</button>
            <button className="primary-btn ghost" disabled={importing} title="从剪贴板粘贴截图（Ctrl+V）" onClick={() => void pasteClipboard()}>粘贴截图</button>
          </div>
        </div>
        {drafts.length ? <div className="draft-list">{drafts.map((draft) => <button className="draft-item" key={draft.id} onClick={() => setSelectedDraftId(draft.id)}><span>{fmtTime(draft.endedAt)}</span><span className="draft-status">{draft.status === 'capturing' ? '正在截图' : draft.status === 'recognizing' ? '正在识别' : draft.error ? '需手动核对' : '待核对'}</span><span className="muted">{draft.fields.result === 'suspected' ? '结果待核实' : RESULT_LABEL[draft.fields.result]} · {fmtDur(draft.durationSec)}</span></button>)}</div> : <p className="draft-empty">{loading ? '正在读取草稿…' : '暂无草稿。导入一张结算截图，或在结算界面结束本局计时。'}</p>}
      </section>

      <div className="main-grid">
        {/* 对局列表 */}
        <div className="card list-card">
          <div className="list-head">
            <div className="list-head-title">
              <span className="card-title">正式记录</span>
              <span className="list-head-meta" role={filtersActive ? 'status' : undefined}>
                {filtersActive ? (
                  <>匹配 <b>{filteredMatches.length}</b>/{matches.length} 局 · 上方已同步</>
                ) : (
                  '点行查看详情 · 绿色数字为队伍生命'
                )}
              </span>
            </div>
            <div className="list-head-actions">
              {patrol.ignored.length > 0 && (
                <button
                  type="button"
                  className="filter-reset"
                  title="恢复已忽略记录的字段巡检"
                  onClick={restoreIgnoredPatrol}
                >恢复巡检({patrol.ignored.length})</button>
              )}
              {filtersActive && (
                <button
                  type="button"
                  className="filter-reset"
                  onClick={clearAllFilters}
                >重置</button>
              )}
              <button type="button" className="tb-btn tb-btn-sm" disabled={exporting || !matches.length} onClick={() => void exportCsv()}>
                {exporting ? '正在导出…' : '导出 CSV'}
              </button>
            </div>
          </div>

          <div className="list-toolbar">
            <div className="list-toolbar-main">
              <div className="search-box">
                <svg className="search-icon" viewBox="0 0 16 16" width="13" height="13" aria-hidden="true">
                  <circle cx="7" cy="7" r="4.8" fill="none" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M10.8 10.8 L14 14" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
                </svg>
                <input
                  id="match-search"
                  type="search"
                  className="search-input"
                  aria-label="搜索对局"
                  placeholder="搜角色 / 羁绊 / 备注 / 段位"
                  value={filters.query}
                  onChange={(e) => setFilters((prev) => ({ ...prev, query: e.target.value }))}
                />
                {filters.query && (
                  <button
                    type="button"
                    className="search-clear"
                    aria-label="清空搜索词"
                    title="清空搜索词"
                    onClick={() => setFilters((prev) => ({ ...prev, query: '' }))}
                  >✕</button>
                )}
              </div>
              <div className="filter-seg" role="group" aria-label="按胜负筛选">
                {([
                  ['', '全部'],
                  ['win', '胜'],
                  ['loss', '负']
                ] as const).map(([val, label]) => (
                  <button
                    key={val || 'all'}
                    type="button"
                    className={filters.result === val ? 'on' : ''}
                    onClick={() => setFilters((prev) => ({ ...prev, result: val }))}
                  >{label}</button>
                ))}
              </div>
            </div>

            <div className="list-toolbar-sub">
              <div className="filter-seg" role="group" aria-label="按模式筛选">
                {([
                  ['', '全模式'],
                  ['standard', '标准'],
                  ['overclock', '超频']
                ] as const).map(([val, label]) => (
                  <button
                    key={val || 'all-mode'}
                    type="button"
                    className={filters.mode === val ? 'on' : ''}
                    onClick={() => setFilters((prev) => ({ ...prev, mode: val }))}
                  >{label}</button>
                ))}
              </div>
              <select
                id="rating-filter"
                aria-label="按评级筛选"
                className={`filter-select${filters.rating ? ' active' : ''}`}
                value={filters.rating}
                onChange={(e) => setFilters((prev) => ({ ...prev, rating: e.target.value }))}
              >
                <option value="">全部评级</option>
                {RATING_ORDER.map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </div>
          </div>

          {currentPatrol && (
            <div className="patrol-bar" role="region" aria-label="记录巡检">
              <div className="patrol-top">
                <div className="patrol-title">
                  <span className="patrol-dot" aria-hidden="true" />
                  <strong>记录巡检</strong>
                  <span className="patrol-count">
                    还有 <b>{patrol.active.length}</b> 局未填全{patrol.active.length > 1 ? `（${safePatrolIdx + 1}/${patrol.active.length}）` : ''}
                  </span>
                </div>
                <div className="patrol-actions">
                  <button
                    type="button"
                    className="patrol-btn primary"
                    onClick={() => {
                      setDetail(currentPatrol.match)
                      setEditing(true)
                      setPatrolFocusTarget({ key: currentPatrol.missing[0]?.key ?? null, nonce: Date.now() })
                    }}
                  >立即补录</button>
                  {patrol.active.length > 1 && (
                    <button
                      type="button"
                      className="patrol-btn"
                      onClick={() => setPatrolIndex((idx) => (idx + 1) % patrol.active.length)}
                    >下一条</button>
                  )}
                  <button
                    type="button"
                    className="patrol-btn muted"
                    title="暂不对这一局继续提示"
                    onClick={() => ignorePatrolMatch(currentPatrol.match.id)}
                  >忽略此局</button>
                </div>
              </div>
              <div className="patrol-detail">
                第 <b>{currentPatrol.sequence}</b> 局 · {fmtTime(currentPatrol.match.startedAt ?? currentPatrol.match.endedAt)} · 缺：
                <span className="patrol-missing">{currentPatrol.missing.map((f) => f.label).join('、')}</span>
              </div>
            </div>
          )}

          <div className="match-list">
            {filteredMatches.map((m) => {
              const patrolItem = activePatrolMap.get(m.id)
              const missingLabels = patrolItem?.missing.map((f) => f.label).join('、')
              return (
                <button
                  type="button"
                  key={m.id}
                  className={`match-row r-${m.result}`}
                  title={`${m.mode === 'overclock' ? '超频博弈' : m.mode === 'standard' ? '标准博弈' : '未知模式'}${m.rating ? ` · ${m.rating}级` : ''}${missingLabels ? ` · 缺：${missingLabels}` : ''}`}
                  onClick={() => { setDetail(m); setEditing(false); setPatrolFocusTarget(null) }}
                >
                  <span className="m-time">{fmtTime(m.startedAt ?? m.endedAt)}</span>
                  <span className={`m-badge b-${m.result}`}>{RESULT_LABEL[m.result]}</span>
                  <span className="m-dur">{fmtDur(m.durationSec)}</span>
                  {/* 队伍生命：评级可以靠筛选找，血量只能进详情看，所以列表里优先展示血量 */}
                  {m.squadHp != null
                    ? <span className="m-hp">{m.squadHp}</span>
                    : <span className="m-hp m-hp-none">—</span>}
                  <span className="m-lineup">{[...m.lineup, ...m.bonds].join('·') || '阵容未填写'}</span>
                  <span className="m-tags">
                    {m.mode === 'overclock' && <span className="m-mode-oc">超频</span>}
                    {patrolItem && <span className="m-patrol-tag">缺{patrolItem.missing.length}项</span>}
                  </span>
                </button>
              )
            })}
            {!matches.length && <div className="list-empty"><strong>{loading ? '正在读取记录…' : '还没有正式记录'}</strong><p>结算截图先存为草稿，核对后确认保存。</p>{!loading && <button className="tb-btn" disabled={importing} onClick={() => void importScreenshot()}>导入第一张截图</button>}</div>}
            {matches.length > 0 && !filteredMatches.length && (
              <div className="list-empty">
                <strong>没有符合当前筛选的对局</strong>
                <p>试着调整搜索关键词，或放宽胜负、模式和评级条件。</p>
                <button type="button" className="tb-btn" onClick={clearAllFilters}>清空筛选</button>
              </div>
            )}
          </div>
        </div>

        {/* 分析页签 */}
        <div className="card analysis-card">
          <div className="tabs">
            <button className={tab === 'lineup' ? 'on' : ''} onClick={() => setTab('lineup')}>阵容</button>
            <button className={tab === 'bond' ? 'on' : ''} onClick={() => setTab('bond')}>羁绊</button>
            <button className={tab === 'rank' ? 'on' : ''} onClick={() => setTab('rank')}>段位走势</button>
            <button className={tab === 'duration' ? 'on' : ''} onClick={() => setTab('duration')}>时长分布</button>
            <button className={tab === 'hour' ? 'on' : ''} onClick={() => setTab('hour')}>活跃时段</button>
            <button className={tab === 'rating' ? 'on' : ''} onClick={() => setTab('rating')}>评级分布</button>
            <button className={tab === 'calendar' ? 'on' : ''} onClick={() => setTab('calendar')}>日历热力图</button>
          </div>
          <div className="tab-body">
            {tab === 'lineup' && <WinrateBars stats={lineups} kind="lineup" />}
            {tab === 'bond' && <WinrateBars stats={bonds.map((b) => ({ lineup: b.bond, games: b.games, wins: b.wins, winRate: b.winRate }))} kind="bond" />}
            {tab === 'rank' && (
              <div className="rank-tab">
                <RankHealth matches={matches} onOpen={(m) => { setDetail(m); setEditing(false) }} />
                <div className="rank-tab-main">
              {celebration ? (
                /*
                 * 已满级（A8 财富造物主 20 段）：紧凑横排徽章与数据 + 完整封顶前走势，
                 * 无需滚到底就能一眼看全并打开满段战绩贺卡。
                 */
                <div className="rank-max-panel">
                  <div className="rank-max-banner">
                    <div className="rank-max-hero">
                      <div className="rank-max-rays">
                        {Array.from({ length: 12 }, (_, i) => (
                          <span key={i} style={{ transform: `rotate(${(180 / 12) * i}deg)`, opacity: i % 2 ? 0.36 : 0.14 }} />
                        ))}
                      </div>
                      <div className="rank-max-halo" />
                      <img className="rank-max-badge-img" src={rankBadgeUrl} alt="" />
                    </div>

                    <div className="rank-max-info">
                      <div className="rank-max-title">{celebration.rankLabel} {celebration.subLevel}</div>
                      <div className="rank-max-sub">已达最高段位 · 段位已封顶</div>
                    </div>

                    <button type="button" className="rank-max-entry" onClick={() => setShowCelebration(true)}>
                      满段贺卡
                    </button>
                  </div>

                  <div className="rank-max-stats">
                    <div className="rank-max-stat"><b>{celebration.total}</b><span>封顶前对局</span></div>
                    <div className="rank-max-stat"><b>{Math.round(celebration.winRate * 100)}%</b><span>胜率</span></div>
                    <div className="rank-max-stat"><b>{Math.round(celebration.totalDurationSec / 3600)}h</b><span>总时长</span></div>
                    <div className="rank-max-stat"><b>{celebration.bestWinStreak}</b><span>最长连胜</span></div>
                    <div className="rank-max-stat"><b>{celebration.seasonDays}</b><span>历时(天)</span></div>
                  </div>

                  <div className="rank-max-curve">
                    <div className="rank-max-curve-head">
                      <span>封顶前走势</span>
                      <em>{Math.max(0, celebration.curve.length - 1)} 局 · 每把涨幅</em>
                    </div>
                    <RankRibbon points={celebration.curve} compact />
                  </div>
                </div>
              ) : (
                <RankRibbon points={rank} />
              )}
                </div>
              </div>
            )}
            {tab === 'duration' && <DurationChart buckets={durations} matches={matches} />}
            {tab === 'hour' && <HourClock buckets={hours} matches={matches} />}
            {tab === 'rating' && <RatingBars stats={ratings} />}
            {tab === 'calendar' && <CalendarHeatmap matches={matches} />}
          </div>
        </div>
      </div>

      <div className="footer">
        © 米哈游版权所有 · 本工具为非官方同人作品，与 miHoYo / HoYoverse 无关联 · 数据仅存本地
      </div>

      {/* 单局详情 */}
      {detail && (
        <div className="modal-mask" onClick={() => { setDetail(null); setEditing(false); setPatrolFocusTarget(null) }}>
          <div className="modal detail-modal" role="dialog" aria-modal="true" aria-label="对局详情" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">
              第 {sequenceOf(detail)} 局 · {fmtTime(detail.endedAt)}
              <div className="title-actions">
                <button className="tb-btn" onClick={() => { setEditing(true); setPatrolFocusTarget(null) }} disabled={editing}>修改</button>
                <button className="tb-btn danger" onClick={() => void removeMatch(detail)} disabled={editing || deleting}>删除</button>
                <button className="tb-btn close" onClick={() => { setDetail(null); setEditing(false); setPatrolFocusTarget(null) }}>✕</button>
              </div>
            </div>
            {editing ? (
              <div className="detail-body is-editing">
                <EditMatch match={detail} focusTarget={patrolFocusTarget} onCancel={() => { setEditing(false); setPatrolFocusTarget(null) }} onSaved={async (saved) => {
                  setEditing(false)
                  setPatrolFocusTarget(null)
                  setDetail(saved)
                  const remainingMissing = inspectMatchCompleteness(saved)
                  const wasLastActive = patrol.active.length === 1 && patrol.active[0].match.id === saved.id && remainingMissing.length === 0
                  setNotice(wasLastActive ? '修改已保存，巡检记录已全部补全。' : remainingMissing.length === 0 ? '修改已保存，该局字段已补全。' : '修改已保存。')
                  await reload()
                }} />
                <ScreenshotPreview key={detail.id} matchId={detail.id} />
              </div>
            ) : (
            <div className="detail-body"><div className="modal-grid">
              <div><label>结果</label><span className={`b-${detail.result}`}>{RESULT_LABEL[detail.result]}</span></div>
              <div><label>时长</label>{fmtDur(detail.durationSec)}</div>
              <div><label>开局时间</label>{detail.startedAt != null ? fmtTime(detail.startedAt) : '未记录'}</div>
              <div><label>入库 / 结束时间</label>{fmtTime(detail.endedAt)}</div>
              <div><label>段位变化</label>{detail.rankChange ?? '—'}</div>
              <div><label>玩法模式</label>{detail.mode === 'standard' ? '标准博弈' : detail.mode === 'overclock' ? '超频博弈' : '未知'}</div>
              <div><label>结算前段位</label>{rankWithProgress(detail.rankBefore)}</div>
              <div><label>结算后段位</label>{rankWithProgress(detail.rankAfter)}</div>
              <div><label>结算评级</label>{detail.rating || '未知'}</div>
              <div><label>队伍生命</label>{detail.squadHp ?? '未知'}</div>
              <div><label>赛季</label>{detail.season || '未标注'}</div>
              <div><label>数据来源</label>{detail.source === 'ocr' ? '截图识别后人工确认' : '手动确认'}</div>
              <div className="span2"><label>阵容</label>{detail.lineup.join(' · ') || '—'}</div>
              <div className="span2"><label>羁绊</label>{detail.bonds.join(' · ') || '—'}</div>
              <div className="span2"><label>备注</label>{detail.note ?? '—'}</div>
            </div><ScreenshotPreview key={detail.id} matchId={detail.id} /></div>
            )}
          </div>
        </div>
      )}
      {selectedDraft && <ReviewDraft key={selectedDraft.id} draft={selectedDraft} onClose={() => setSelectedDraftId(null)} onUpdate={updateDraft} onSaved={async () => { setSelectedDraftId(null); setNotice('已确认保存，本局已计入正式记录。'); await reload() }} onDiscarded={async () => { setSelectedDraftId(null); setNotice('草稿已丢弃，未计入统计。'); await reload() }} />}
      {showCelebration && celebration && <CelebrationCard data={celebration} onClose={() => setShowCelebration(false)} />}
      {showBattleReport && <BattleReportModal onClose={() => setShowBattleReport(false)} />}
    </div>
  )
}
