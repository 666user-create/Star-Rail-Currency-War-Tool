import { useId } from 'react'
import type { RankPoint } from '@shared/types'
import { displayRank, rankValue, subLevelGain } from '@shared/ranks'

/**
 * 段位走势：每局色带（GitHub 贡献条思路）。
 *
 * 一局一根竖条，条的颜色 = 该局结束时的段位；
 * 升大段 = 颜色跳变 + 「↑升A7」+ 该把涨的小段数；
 * 顶部数字 = 每把涨了几小段（跨大段也能算，见 subLevelGain）；
 * 负局 = 斜纹红底；首次满级 = 金色虚线圆环。
 *
 * 两种布局：
 * - 默认（面板内）：单行 + 横向滚动。交互场景可以滚，条永远不变窄。
 * - wrap（贺卡导出）：固定列数换行成多行。静态 PNG 不能滚，
 *   单行会被裁掉，必须换行让所有局都出现在图里，卡片高度相应变高。
 */
export const RIBBON_BAND_COLORS = [
  '#55555f', '#7a6a4a', '#4a7a5f', '#5f7a8a', '#8a7a7a',
  '#7a6fc0', '#4f7fd0', '#d08a4a', '#e8c476'
]

const RIBBON_BAND_TOPS = [
  '#70707c', '#988560', '#639b7b', '#7a9ab0', '#a99797',
  '#968be0', '#6a9af0', '#eca664', '#f6dc96'
]

const RIBBON_BAND_BOTTOMS = [
  '#3e3e46', '#584b32', '#355844', '#445a68', '#685959',
  '#564c94', '#365a9e', '#9e622d', '#b79246'
]

export function RankRibbon({
  points,
  compact = false,
  wrap = false
}: {
  points: RankPoint[]
  compact?: boolean
  /** 贺卡导出用：换行成多行，不依赖滚动 */
  wrap?: boolean
}): React.JSX.Element {
  const rawUid = useId()
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, '')

  if (points.length < 2) return <div className="chart-empty">数据还不够画曲线~</div>

  // 第一个点是「结算前起点」，不算一局
  const start = points[0]
  const games = points.slice(1)

  const bandOf = (score: number): number => Math.max(0, Math.min(8, Math.floor(score / 1000)))
  const isMax = (score: number): boolean => score >= 8020

  const CELL_W = wrap ? (compact ? 52 : 58) : (compact ? 44 : 56)
  const BAR_H = wrap ? (compact ? 124 : 176) : (compact ? 88 : 168)
  const TOP = wrap ? (compact ? 38 : 40) : (compact ? 38 : 42)
  const GAP_X = compact && !wrap ? 7 : 8
  const LABEL_H = wrap ? 32 : 28

  const prevOf = (i: number): number => {
    const own = games[i].before
    if (typeof own === 'number' && own > 0 && own <= games[i].cumulative) return own
    return i === 0 ? start.cumulative : games[i - 1].cumulative
  }
  const crossOf = (i: number): boolean => bandOf(games[i].cumulative) > bandOf(prevOf(i))

  /** 分数 → RankValue（用于按官方档数表算涨幅） */
  const asRank = (score: number) => rankValue('A' + bandOf(score), score % 1000)

  const gainOf = (i: number): number | null => subLevelGain(asRank(prevOf(i)), asRank(games[i].cumulative))

  const gainText = (i: number): string => {
    const g = gainOf(i)
    if (g === null) return '—'
    return g > 0 ? '+' + g : '±0'
  }

  const bandsPresent = [...new Set([bandOf(start.cumulative), ...games.map((g) => bandOf(g.cumulative))])].sort((a, b) => a - b)
  const showAllNums = games.length <= 40

  const gradId = (band: number) => `${uid}-band-${band}`
  const lossPatternId = `${uid}-loss-hatch`

  const renderDefs = (): React.JSX.Element => (
    <defs>
      {RIBBON_BAND_TOPS.map((top, b) => (
        <linearGradient key={b} id={gradId(b)} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={top} />
          <stop offset="100%" stopColor={RIBBON_BAND_BOTTOMS[b]} />
        </linearGradient>
      ))}
      <pattern id={lossPatternId} width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="8" height="8" fill="rgba(186, 56, 56, 0.52)" />
        <line x1="0" y1="0" x2="0" y2="8" stroke="rgba(255, 224, 224, 0.28)" strokeWidth="2.2" />
      </pattern>
    </defs>
  )

  /** 一根条（含标注）。x/y 是条左上角 */
  const renderBar = (
    key: string,
    x: number,
    y: number,
    opts: {
      band: number
      gainLabel: string
      isLoss: boolean
      cross: boolean
      maxed: boolean
      isStart?: boolean
      startText?: string
      num?: number
      title: string
      width?: number
    }
  ): React.JSX.Element => {
    const w = opts.width ?? CELL_W
    const cx = x + w / 2
    const color = RIBBON_BAND_COLORS[opts.band]
    const topHighlight = RIBBON_BAND_TOPS[opts.band]
    return (
      <g key={key} className="rb-bar">
        <rect
          x={x}
          y={y}
          width={w}
          height={BAR_H}
          rx={5}
          fill={`url(#${gradId(opts.band)})`}
          opacity={opts.isStart ? 0.36 : 1}
        />
        {!opts.isStart && !opts.isLoss && (
          <line
            x1={x + 4}
            y1={y + 1}
            x2={x + w - 4}
            y2={y + 1}
            stroke={topHighlight}
            strokeWidth={1.5}
            strokeOpacity={0.7}
            strokeLinecap="round"
          />
        )}
        {opts.isStart && (
          <rect
            x={x + 0.75} y={y + 0.75} width={w - 1.5} height={BAR_H - 1.5} rx={5}
            fill="none" stroke={color} strokeWidth={1.5} strokeDasharray="5 4"
          />
        )}
        {opts.isLoss && (
          <rect x={x} y={y} width={w} height={BAR_H} rx={5} fill={`url(#${lossPatternId})`} stroke="rgba(224,114,114,0.65)" strokeWidth={1} />
        )}
        {opts.maxed && (
          <rect x={x + 3.5} y={y + 6} width={w - 7} height={BAR_H - 12} rx={4} fill="none" stroke="#fff3cf" strokeWidth={1.8} strokeDasharray="5 4" />
        )}
        {/* 顶部标注 */}
        {opts.isStart ? (
          <text x={cx} y={y - 7} textAnchor="middle" className="rb-start-rank">{opts.startText}</text>
        ) : opts.cross ? (
          <g>
            <text x={cx} y={y - 21} textAnchor="middle" className="rb-flag">{'↑升A' + opts.band}</text>
            <text x={cx} y={y - 5} textAnchor="middle" className="rb-gain-cross">{opts.gainLabel}</text>
          </g>
        ) : opts.isLoss ? (
          <text x={cx} y={y - 6} textAnchor="middle" className="rb-loss">败{opts.gainLabel}</text>
        ) : (
          <text x={cx} y={y - 6} textAnchor="middle" className="rb-gain">{opts.gainLabel}</text>
        )}
        {/* 底部标注 */}
        {opts.isStart ? (
          <text x={cx} y={y + BAR_H + 16} textAnchor="middle" className="rb-start">起点</text>
        ) : opts.maxed ? (
          <text x={cx} y={y + BAR_H + 16} textAnchor="middle" className="rb-max">满级</text>
        ) : showAllNums || (opts.num !== undefined && opts.num % 5 === 0) ? (
          <text x={cx} y={y + BAR_H + 16} textAnchor="middle" className="rb-num">{opts.num}</text>
        ) : null}
        <title>{opts.title}</title>
      </g>
    )
  }

  // ── wrap 模式：固定列数换行（贺卡导出，静态图不能滚） ──
  if (wrap) {
    const PER_ROW = compact ? 12 : 10
    const cells: Array<{ kind: 'start' } | { kind: 'game'; index: number }> = [
      { kind: 'start' },
      ...games.map((_, i) => ({ kind: 'game' as const, index: i }))
    ]
    const rowCount = Math.ceil(cells.length / PER_ROW)
    const SVGPAD = 6
    const ROW_H = TOP + BAR_H + LABEL_H
    const W = SVGPAD * 2 + PER_ROW * (CELL_W + GAP_X) - GAP_X
    const H = SVGPAD * 2 + rowCount * ROW_H

    return (
      <div className="rank-ribbon rank-ribbon-wrapped">
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="rank-ribbon-svg">
          {renderDefs()}
          {cells.map((cell, i) => {
            const row = Math.floor(i / PER_ROW)
            const col = i % PER_ROW
            const x = SVGPAD + col * (CELL_W + GAP_X)
            const y = SVGPAD + row * ROW_H + TOP
            if (cell.kind === 'start') {
              return renderBar('start', x, y, {
                band: bandOf(start.cumulative),
                gainLabel: '',
                isLoss: false,
                cross: false,
                maxed: false,
                isStart: true,
                startText: displayRank(start.label),
                title: '起点 ' + displayRank(start.label)
              })
            }
            const idx = cell.index
            const g = games[idx]
            const gainLabel = gainText(idx)
            const isLoss = g.result === 'loss'
            return renderBar('g' + idx, x, y, {
              band: bandOf(g.cumulative),
              gainLabel,
              isLoss,
              cross: crossOf(idx),
              maxed: isMax(g.cumulative) && !isMax(prevOf(idx)),
              num: idx + 1,
              title: displayRank(g.label) + ' · 第 ' + (idx + 1) + ' 局' + (gainLabel !== '±0' && gainLabel !== '—' ? ' · ' + gainLabel : '') + (isLoss ? ' · 败' : '')
            })
          })}
        </svg>
      </div>
    )
  }

  // ── 默认模式：单行 + 横向滚动（面板内交互） ──
  const PAD_X = 8
  const W = PAD_X * 2 + (games.length + 1) * (CELL_W + GAP_X) - GAP_X
  const H = TOP + BAR_H + LABEL_H

  return (
    <div className={`rank-ribbon${compact ? ' is-compact' : ''}`}>
      {!compact && (
        <div className="rank-ribbon-head">
          <span className="rank-ribbon-title">段位走势 · 共 {games.length} 局</span>
          <span className="rank-ribbon-hint">颜色 = 结束段位 · ↑升Ax = 跨大段 · 数字 = 每把涨幅</span>
        </div>
      )}
      <div className="rank-ribbon-legend">
        {bandsPresent.map((b) => (
          <span key={b} className="rank-ribbon-legend-item">
            <i style={{ background: RIBBON_BAND_COLORS[b] }} />
            {'A' + b}
          </span>
        ))}
        <span className="rank-ribbon-legend-item"><i className="loss" />败局</span>
        <span className="rank-ribbon-legend-item"><i className="max" />满级</span>
        {games.length > 9 && <span className="rank-ribbon-hint-scroll">← 横向滚动查看全部 →</span>}
      </div>
      <div className="rank-ribbon-scroll">
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} className="rank-ribbon-svg">
          {renderDefs()}
          {renderBar('start', PAD_X, TOP, {
            band: bandOf(start.cumulative),
            gainLabel: '',
            isLoss: false,
            cross: false,
            maxed: false,
            isStart: true,
            startText: displayRank(start.label),
            title: '起点 ' + displayRank(start.label)
          })}
          {games.map((g, i) => {
            const x = PAD_X + (i + 1) * (CELL_W + GAP_X)
            const gainLabel = gainText(i)
            const isLoss = g.result === 'loss'
            return renderBar('g' + i, x, TOP, {
              band: bandOf(g.cumulative),
              gainLabel,
              isLoss,
              cross: crossOf(i),
              maxed: isMax(g.cumulative) && !isMax(prevOf(i)),
              num: i + 1,
              title: displayRank(g.label) + ' · 第 ' + (i + 1) + ' 局' + (gainLabel !== '±0' && gainLabel !== '—' ? ' · ' + gainLabel : '') + (isLoss ? ' · 败' : '')
            })
          })}
        </svg>
      </div>
    </div>
  )
}

