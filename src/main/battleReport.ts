import type { Repository } from './repository.ts'
import type {
  BondStat,
  LineupStat,
  Match,
  OverviewStats,
  RankPoint,
  RatingBucket
} from '../shared/types.ts'

export type ReportScenario =
  | 'real'
  | 'sim-slump'
  | 'sim-starter'
  | 'sim-grind'
  | 'sim-overclock'
  | 'sim-dominance'
  | 'sim-unbeaten'

export interface BattleReport {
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

interface ReportDataset {
  seasonLabel: string
  overview: OverviewStats
  lineups: LineupStat[]
  bonds: BondStat[]
  ratings: RatingBucket[]
  curve: RankPoint[]
  matches: Match[]
}

function makeSimulatedMatch(
  id: number,
  endedAt: number,
  result: 'win' | 'loss',
  mode: 'standard' | 'overclock',
  durationSec: number,
  rating: string,
  squadHp: number,
  lineup: string[],
  bonds: string[],
  rankBefore: string,
  rankAfter: string
): Match {
  return {
    id,
    startedAt: endedAt - durationSec * 1000,
    endedAt,
    durationSec,
    result,
    lineup,
    bonds,
    rankChange: result === 'win' ? 4 : -3,
    season: '模拟赛季',
    source: 'manual',
    screenshotPath: null,
    confidence: null,
    note: null,
    mode,
    rankBefore,
    rankAfter,
    rating,
    squadHp
  }
}

function buildDatasetFromMatches(
  seasonLabel: string,
  matchesDesc: Match[],
  overview: OverviewStats,
  curve: RankPoint[]
): ReportDataset {
  const lineupMap = new Map<string, { games: number; wins: number }>()
  const bondMap = new Map<string, { games: number; wins: number }>()
  const ratingMap = new Map<string, { count: number; wins: number }>()

  for (const m of matchesDesc) {
    const win = m.result === 'win' ? 1 : 0
    for (const c of new Set(m.lineup)) {
      const cur = lineupMap.get(c) ?? { games: 0, wins: 0 }
      cur.games += 1
      cur.wins += win
      lineupMap.set(c, cur)
    }
    for (const b of new Set(m.bonds)) {
      const cur = bondMap.get(b) ?? { games: 0, wins: 0 }
      cur.games += 1
      cur.wins += win
      bondMap.set(b, cur)
    }
    if (m.rating) {
      const cur = ratingMap.get(m.rating) ?? { count: 0, wins: 0 }
      cur.count += 1
      cur.wins += win
      ratingMap.set(m.rating, cur)
    }
  }

  const lineups: LineupStat[] = [...lineupMap.entries()]
    .map(([lineup, s]) => ({ lineup, games: s.games, wins: s.wins, winRate: s.wins / s.games }))
    .sort((a, b) => b.games - a.games || b.winRate - a.winRate)

  const bonds: BondStat[] = [...bondMap.entries()]
    .map(([bond, s]) => ({ bond, games: s.games, wins: s.wins, winRate: s.wins / s.games }))
    .sort((a, b) => b.games - a.games || b.winRate - a.winRate)

  const order = ['SSS', 'SS', 'S', 'A', 'B', 'C']
  const ratings: RatingBucket[] = order
    .filter((label) => ratingMap.has(label))
    .map((label) => {
      const s = ratingMap.get(label)!
      return { label, count: s.count, wins: s.wins, ratio: s.count / matchesDesc.length }
    })

  return { seasonLabel, overview, lineups, bonds, ratings, curve, matches: matchesDesc }
}

function buildSimulatedDataset(scenario: Exclude<ReportScenario, 'real'>): ReportDataset {
  const now = Date.now()
  const hour = 3_600_000

  if (scenario === 'sim-slump') {
    const matches: Match[] = []
    // 32 局：13 胜 19 负（胜率 41%），最长连败 5 局，失利局时长偏短（前期崩盘）
    const pattern: Array<'win' | 'loss'> = [
      'loss', 'loss', 'loss', 'win', 'loss', 'loss', 'win', 'loss',
      'loss', 'loss', 'loss', 'loss', 'win', 'win', 'loss', 'win',
      'loss', 'win', 'loss', 'loss', 'win', 'win', 'loss', 'win',
      'loss', 'loss', 'win', 'win', 'loss', 'win', 'loss', 'win'
    ]
    const winLineups = [
      ['千冶•刃', '不死途', '昔涟', '风堇', '花火'],
      ['千冶•刃', '不死途', '缇宝', '知更鸟', '风堇'],
      ['遐蝶', '昔涟', '风堇', '不死途', '千冶•刃']
    ]
    const winBonds = [
      ['巡海游侠', '召唤', '治疗'],
      ['巡海游侠', '梦境交织', '追击'],
      ['召唤', '治疗', '梦境交织']
    ]
    const lossLineups = [
      ['流萤', '乱破', '花火', '波提欧'],
      ['流萤', '雪衣', '花火', '大黑塔'],
      ['乱破', '瓦尔特', '星期日', '流萤']
    ]
    const lossBonds = [
      ['击破', '星核猎手', '群攻'],
      ['击破', '机心巧匠', '星核猎手'],
      ['机心巧匠', '击破', '能量']
    ]
    for (let i = 0; i < pattern.length; i++) {
      const isWin = pattern[i] === 'win'
      matches.push(
        makeSimulatedMatch(
          i + 1,
          now - i * 2 * hour,
          pattern[i],
          i % 4 === 0 ? 'overclock' : 'standard',
          isWin ? 3400 : 1850,
          isWin ? (i % 3 === 0 ? 'SS' : 'A') : 'C',
          isWin ? 64 : 0,
          isWin ? winLineups[i % winLineups.length] : lossLineups[i % lossLineups.length],
          isWin ? winBonds[i % winBonds.length] : lossBonds[i % lossBonds.length],
          'A7 翡翠3',
          'A7 翡翠1'
        )
      )
    }
    return buildDatasetFromMatches(
      '模拟场景 · 逆风连败期',
      matches,
      {
        total: 32,
        wins: 13,
        losses: 19,
        winRate: 13 / 32,
        totalDurationSec: 13 * 3400 + 19 * 1850,
        avgDurationSec: Math.round((13 * 3400 + 19 * 1850) / 32),
        bestWinStreak: 2,
        bestLossStreak: 5,
        knownDurationGames: 32,
        unknownDurationGames: 0,
        avgSquadHp: Math.round((13 * 64) / 32),
        knownSquadHpGames: 32
      },
      [
        { time: now - 64 * hour, cumulative: 6720, before: null, label: 'A7 翡翠3', result: null },
        { time: now, cumulative: 6680, before: 6692, label: 'A7 翡翠1', result: 'loss' }
      ]
    )
  }

  if (scenario === 'sim-starter') {
    const matches: Match[] = [
      makeSimulatedMatch(6, now - 1 * hour, 'win', 'standard', 2600, 'S', 74, ['千冶•刃', '昔涟', '风堇'], ['召唤', '治疗'], 'A5 黄金2', 'A5 黄金3'),
      makeSimulatedMatch(5, now - 3 * hour, 'win', 'standard', 2900, 'A', 52, ['千冶•刃', '花火', '缇宝'], ['小小巨人', '召唤'], 'A5 黄金1', 'A5 黄金2'),
      makeSimulatedMatch(4, now - 6 * hour, 'loss', 'standard', 1950, 'C', 0, ['大黑塔', '星期日'], ['开拓银轨', '能量'], 'A5 黄金2', 'A5 黄金1'),
      makeSimulatedMatch(3, now - 9 * hour, 'win', 'standard', 3050, 'S', 68, ['千冶•刃', '昔涟', '缇宝'], ['小小巨人', '召唤'], 'A5 黄金1', 'A5 黄金2'),
      makeSimulatedMatch(2, now - 12 * hour, 'loss', 'standard', 2100, 'C', 0, ['大黑塔', '花火'], ['群攻', '能量'], 'A5 黄金1', 'A5 黄金1'),
      makeSimulatedMatch(1, now - 15 * hour, 'win', 'standard', 2800, 'B', 44, ['昔涟', '风堇', '砂金'], ['追击', '治疗'], 'A4 白银3', 'A5 黄金1')
    ]
    return buildDatasetFromMatches(
      '模拟场景 · 新手起步期',
      matches,
      {
        total: 6,
        wins: 4,
        losses: 2,
        winRate: 4 / 6,
        totalDurationSec: 15400,
        avgDurationSec: Math.round(15400 / 6),
        bestWinStreak: 2,
        bestLossStreak: 1,
        knownDurationGames: 6,
        unknownDurationGames: 0,
        avgSquadHp: 40,
        knownSquadHpGames: 6
      },
      [
        { time: now - 15 * hour, cumulative: 4200, before: null, label: 'A4 白银3', result: null },
        { time: now - 1 * hour, cumulative: 4650, before: 4600, label: 'A5 黄金3', result: 'win' }
      ]
    )
  }

  if (scenario === 'sim-overclock') {
    const matches: Match[] = []
    const winLineups = [
      ['飞霄', '不死途', '知更鸟', '砂金', '托帕&账账'],
      ['飞霄', '千冶•刃', '知更鸟', '缇宝', '不死途'],
      ['不死途', '知更鸟', '砂金', '花火', '飞霄']
    ]
    const winBonds = [
      ['巡海游侠', '追击', '少女乐队'],
      ['巡海游侠', '追击', '小小巨人'],
      ['巡海游侠', '幻月游戏', '追击']
    ]
    for (let i = 0; i < 28; i++) {
      const isWin = i % 4 !== 2
      matches.push(
        makeSimulatedMatch(
          i + 1,
          now - i * hour,
          isWin ? 'win' : 'loss',
          i < 22 ? 'overclock' : 'standard',
          isWin ? 1860 : 1780,
          isWin ? (i % 2 === 0 ? 'SSS' : 'SS') : 'C',
          isWin ? 78 : 0,
          isWin ? winLineups[i % winLineups.length] : ['瓦尔特', '星期日', '大黑塔', '花火'],
          isWin ? winBonds[i % winBonds.length] : ['能量', '开拓银轨', '群攻'],
          'A7 翡翠4',
          'A8 财富造物主5'
        )
      )
    }
    return buildDatasetFromMatches(
      '模拟场景 · 超频快节奏',
      matches,
      {
        total: 28,
        wins: 21,
        losses: 7,
        winRate: 0.75,
        totalDurationSec: 21 * 1860 + 7 * 1780,
        avgDurationSec: Math.round((21 * 1860 + 7 * 1780) / 28),
        bestWinStreak: 6,
        bestLossStreak: 1,
        knownDurationGames: 28,
        unknownDurationGames: 0,
        avgSquadHp: Math.round((21 * 78) / 28),
        knownSquadHpGames: 28
      },
      [
        { time: now - 28 * hour, cumulative: 6900, before: null, label: 'A7 翡翠4', result: null },
        { time: now, cumulative: 7850, before: 7810, label: 'A8 财富造物主5', result: 'win' }
      ]
    )
  }

  if (scenario === 'sim-unbeaten') {
    const matches: Match[] = []
    const winLineups = [
      ['千冶•刃', '不死途', '缇宝', '知更鸟', '昔涟'],
      ['千冶•刃', '不死途', '风堇', '昔涟', '雪衣'],
      ['不死途', '飞霄', '知更鸟', '缇宝', '砂金']
    ]
    const winBonds = [
      ['巡海游侠', '梦境交织', '小小巨人'],
      ['巡海游侠', '召唤', '仙舟舰队'],
      ['巡海游侠', '追击', '梦境交织']
    ]
    for (let i = 0; i < 18; i++) {
      matches.push(
        makeSimulatedMatch(
          i + 1,
          now - i * 1.5 * hour,
          'win',
          'standard',
          3240,
          i < 14 ? 'SSS' : 'SS',
          i < 14 ? 96 : 82,
          winLineups[i % winLineups.length],
          winBonds[i % winBonds.length],
          'A7 翡翠2',
          'A8 财富造物主20'
        )
      )
    }
    return buildDatasetFromMatches(
      '模拟场景 · 全胜零失利',
      matches,
      {
        total: 18,
        wins: 18,
        losses: 0,
        winRate: 1,
        totalDurationSec: 18 * 3240,
        avgDurationSec: 3240,
        bestWinStreak: 18,
        bestLossStreak: 0,
        knownDurationGames: 18,
        unknownDurationGames: 0,
        avgSquadHp: 93,
        knownSquadHpGames: 18
      },
      [
        { time: now - 27 * hour, cumulative: 6750, before: null, label: 'A7 翡翠2', result: null },
        { time: now, cumulative: 8020, before: 8010, label: 'A8 财富造物主20', result: 'win' }
      ]
    )
  }

  if (scenario === 'sim-dominance') {
    const matches: Match[] = []
    // 40 局：36 胜 4 负（胜率 90%），最高 18 连胜、最多 1 连败
    const lossIdx = new Set([5, 16, 28, 36])
    const winLineups = [
      ['千冶•刃', '不死途', '缇宝', '昔涟', '花火'],
      ['千冶•刃', '不死途', '风堇', '昔涟', '知更鸟'],
      ['千冶•刃', '雪衣', '缇宝', '不死途', '花火']
    ]
    const winBonds = [
      ['巡海游侠', '梦境交织', '小小巨人'],
      ['巡海游侠', '召唤', '治疗'],
      ['巡海游侠', '仙舟舰队', '小小巨人']
    ]
    for (let i = 0; i < 40; i++) {
      const isWin = !lossIdx.has(i)
      matches.push(
        makeSimulatedMatch(
          i + 1,
          now - i * 1.4 * hour,
          isWin ? 'win' : 'loss',
          i % 5 === 0 ? 'overclock' : 'standard',
          isWin ? 3900 : 3500,
          isWin ? (i < 27 ? 'SSS' : 'SS') : 'C',
          isWin ? 88 : 0,
          isWin ? winLineups[i % winLineups.length] : ['流萤', '乱破', '花火', '波提欧'],
          isWin ? winBonds[i % winBonds.length] : ['击破', '机心巧匠', '星核猎手'],
          'A6 投资大师1',
          'A8 财富造物主20'
        )
      )
    }
    return buildDatasetFromMatches(
      '模拟场景 · 连胜统治期',
      matches,
      {
        total: 40,
        wins: 36,
        losses: 4,
        winRate: 0.9,
        totalDurationSec: 36 * 3900 + 4 * 3500,
        avgDurationSec: Math.round((36 * 3900 + 4 * 3500) / 40),
        bestWinStreak: 18,
        bestLossStreak: 1,
        knownDurationGames: 40,
        unknownDurationGames: 0,
        avgSquadHp: Math.round((36 * 88) / 40),
        knownSquadHpGames: 40
      },
      [
        { time: now - 56 * hour, cumulative: 6001, before: null, label: 'A6 投资大师1', result: null },
        { time: now, cumulative: 8020, before: 8018, label: 'A8 财富造物主20', result: 'win' }
      ]
    )
  }

  // sim-grind: 45 局 27 胜 18 负（胜率 60%），后期上限问题导致 33 分钟左右被反超
  const matches: Match[] = []
  const winLineups = [
    ['遐蝶', '昔涟', '风堇', '千冶•刃'],
    ['遐蝶', '昔涟', '缇宝', '不死途'],
    ['千冶•刃', '昔涟', '风堇', '知更鸟']
  ]
  const winBonds = [
    ['召唤', '治疗', '奇兽花园'],
    ['召唤', '梦境交织', '治疗'],
    ['巡海游侠', '召唤', '治疗']
  ]
  for (let i = 0; i < 45; i++) {
    const isWin = i % 5 < 3
    matches.push(
      makeSimulatedMatch(
        i + 1,
        now - i * 1.5 * hour,
        isWin ? 'win' : 'loss',
        i % 3 === 0 ? 'overclock' : 'standard',
        isWin ? 3300 : 3200,
        isWin ? (i % 3 === 0 ? 'SSS' : i % 2 === 0 ? 'SS' : 'S') : 'C',
        isWin ? 72 : 0,
        isWin ? winLineups[i % winLineups.length] : ['流萤', '波提欧', '克拉拉', '千冶•刃'],
        isWin ? winBonds[i % winBonds.length] : ['击破', '反击', '星核猎手'],
        'A6 投资大师2',
        'A7 翡翠4'
      )
    )
  }
  return buildDatasetFromMatches(
    '模拟场景 · 均衡上分期',
    matches,
    {
      total: 45,
      wins: 27,
      losses: 18,
      winRate: 0.6,
      totalDurationSec: 27 * 3300 + 18 * 3200,
      avgDurationSec: Math.round((27 * 3300 + 18 * 3200) / 45),
      bestWinStreak: 4,
      bestLossStreak: 2,
      knownDurationGames: 45,
      unknownDurationGames: 0,
      avgSquadHp: Math.round((27 * 72) / 45),
      knownSquadHpGames: 45
    },
    [
      { time: now - 68 * hour, cumulative: 6050, before: null, label: 'A6 投资大师2', result: null },
      { time: now, cumulative: 6940, before: 6910, label: 'A7 翡翠4', result: 'win' }
    ]
  )
}

function buildDatasetFromRepo(repo: Repository, season: string | null): ReportDataset {
  const matches = repo.list(300, false, season)
  if (!matches.length) {
    throw new Error('当前赛季还没有正式战绩记录，先录入几局或切换到上方「模拟场景」预览效果吧。')
  }
  return {
    seasonLabel: season?.trim() || '全部赛季',
    overview: repo.overview(season),
    lineups: repo.lineupStats(season),
    bonds: repo.bondStats(season),
    ratings: repo.ratingStats(season),
    curve: repo.rankCurve(season),
    matches
  }
}

interface PairInsight {
  a: string
  b: string
  games: number
  wins: number
  winRate: number
  sssRate: number
  avgHp: number | null
}

function analyzeBondPairs(matches: Match[], minGames: number): PairInsight[] {
  const map = new Map<string, { a: string; b: string; g: number; w: number; sss: number; hpSum: number; hpCnt: number }>()
  for (const m of matches) {
    if (m.result !== 'win' && m.result !== 'loss') continue
    const bs = [...new Set(m.bonds)].sort((x, y) => x.localeCompare(y, 'zh-CN'))
    const win = m.result === 'win' ? 1 : 0
    const sss = m.rating === 'SSS' ? 1 : 0
    for (let i = 0; i < bs.length; i++) {
      for (let j = i + 1; j < bs.length; j++) {
        const key = `${bs[i]}||${bs[j]}`
        const cur = map.get(key) ?? { a: bs[i], b: bs[j], g: 0, w: 0, sss: 0, hpSum: 0, hpCnt: 0 }
        cur.g += 1
        cur.w += win
        cur.sss += sss
        if (m.squadHp != null) {
          cur.hpSum += m.squadHp
          cur.hpCnt += 1
        }
        map.set(key, cur)
      }
    }
  }
  return [...map.values()]
    .filter((x) => x.g >= minGames)
    .map((x) => ({
      a: x.a,
      b: x.b,
      games: x.g,
      wins: x.w,
      winRate: x.w / x.g,
      sssRate: x.sss / x.g,
      avgHp: x.hpCnt > 0 ? x.hpSum / x.hpCnt : null
    }))
    .sort((x, y) => y.winRate - x.winRate || y.games - x.games || y.sssRate - x.sssRate)
}

interface FlexCharInsight {
  name: string
  games: number
  wins: number
  winRate: number
  distinctWinBonds: number
  topPartner: string | null
  partnerGames: number
}

function analyzeFlexChars(matches: Match[], lineups: LineupStat[], minGames: number): FlexCharInsight[] {
  const charBonds = new Map<string, Set<string>>()
  const coWin = new Map<string, Map<string, number>>()
  for (const m of matches) {
    if (m.result !== 'win') continue
    const chars = [...new Set(m.lineup)]
    for (const c of chars) {
      let bSet = charBonds.get(c)
      if (!bSet) {
        bSet = new Set()
        charBonds.set(c, bSet)
      }
      for (const b of m.bonds) bSet.add(b)

      let partners = coWin.get(c)
      if (!partners) {
        partners = new Map()
        coWin.set(c, partners)
      }
      for (const other of chars) {
        if (other !== c) partners.set(other, (partners.get(other) ?? 0) + 1)
      }
    }
  }
  return lineups
    .filter((l) => l.games >= minGames && l.wins > 0)
    .map((l) => {
      const distinctWinBonds = charBonds.get(l.lineup)?.size ?? 0
      const partners = [...(coWin.get(l.lineup)?.entries() ?? [])].sort((a, b) => b[1] - a[1])
      return {
        name: l.lineup,
        games: l.games,
        wins: l.wins,
        winRate: l.winRate,
        distinctWinBonds,
        topPartner: partners[0]?.[0] ?? null,
        partnerGames: partners[0]?.[1] ?? 0
      }
    })
    .sort((a, b) => b.winRate - a.winRate || b.distinctWinBonds - a.distinctWinBonds || b.games - a.games)
}

function buildReportFromDataset(
  dataset: ReportDataset,
  scenario: ReportScenario
): BattleReport {
  const { seasonLabel, overview, lineups, bonds, ratings, curve, matches } = dataset

  const winPct = Math.round(overview.winRate * 100)
  const hoursText = overview.knownDurationGames ? `${(overview.totalDurationSec / 3600).toFixed(1)}h` : '未知'
  const avgMinText = overview.avgDurationSec != null ? `${Math.round(overview.avgDurationSec / 60)}分钟` : '未知'
  const avgHpText = overview.avgSquadHp != null ? `${Math.round(overview.avgSquadHp)}` : '未知'
  const firstRank = curve[0]?.label ?? null
  const latestRank = curve[curve.length - 1]?.label ?? null

  const sss = ratings.find((r) => r.label === 'SSS')
  const sssCount = sss?.count ?? 0
  const sssPct = overview.total ? Math.round((sssCount / overview.total) * 100) : 0

  const isSmallSample = matches.length < 10
  const minGames = matches.length >= 20 ? 5 : Math.min(3, matches.length)
  const eligibleLineups = lineups.filter((l) => l.games >= minGames)
  const eligibleBonds = bonds.filter((b) => b.games >= minGames)

  const sortedBestLineups = [...(eligibleLineups.length ? eligibleLineups : lineups)]
    .filter((l) => l.winRate >= Math.min(0.65, Math.max(0.5, overview.winRate)))
    .sort((a, b) => b.winRate - a.winRate || b.games - a.games)
  const sortedBestBonds = [...(eligibleBonds.length ? eligibleBonds : bonds)]
    .filter((b) => b.winRate >= Math.min(0.65, Math.max(0.5, overview.winRate)))
    .sort((a, b) => b.winRate - a.winRate || b.games - a.games)

  const bestLineupsFallback = sortedBestLineups.length
    ? sortedBestLineups
    : [...lineups].sort((a, b) => b.winRate - a.winRate || b.games - a.games)
  const bestBondsFallback = sortedBestBonds.length
    ? sortedBestBonds
    : [...bonds].sort((a, b) => b.winRate - a.winRate || b.games - a.games)

  const perfectChars = bestLineupsFallback.filter((l) => l.winRate === 1).slice(0, 3)
  const topVolumeChar = lineups[0] ?? null
  const topBonds = bestBondsFallback.slice(0, 3)

  const winsList = matches.filter((m) => m.result === 'win')
  const losses = matches.filter((m) => m.result === 'loss')
  const minRiskLossCount = isSmallSample ? 1 : 2
  const maxRiskWinRate = overview.winRate >= 0.85 ? Math.min(0.85, overview.winRate - 0.05) : overview.winRate
  const riskyBonds = bonds
    .filter((b) => b.games - b.wins >= minRiskLossCount && b.winRate < maxRiskWinRate)
    .sort((a, b) => a.winRate - b.winRate || (b.games - b.wins) - (a.games - a.wins))
    .slice(0, 2)
  const riskyChars = lineups
    .filter((l) => l.games - l.wins >= minRiskLossCount && l.winRate < maxRiskWinRate)
    .sort((a, b) => a.winRate - b.winRate || (b.games - b.wins) - (a.games - a.wins))
    .slice(0, 2)

  // 共现组合 & 万金油单卡 & 胜负时长诊断
  const minPairGames = matches.length >= 25 ? 6 : Math.min(2, matches.length)
  const bondPairs = analyzeBondPairs(matches, minPairGames)
  const bestBondPair = bondPairs[0] ?? null
  const flexChars = analyzeFlexChars(matches, lineups, minGames)
  const flexVersatile = [...flexChars]
    .filter((c) => c.winRate >= Math.max(0.65, overview.winRate * 0.85))
    .sort((a, b) => b.distinctWinBonds - a.distinctWinBonds || b.winRate - a.winRate || b.games - a.games)[0] ?? null
  const bestAnchor = flexChars[0] ?? null

  const winDurs = winsList.map((m) => m.durationSec).filter((d): d is number => d != null && d > 0)
  const lossDurs = losses.map((m) => m.durationSec).filter((d): d is number => d != null && d > 0)
  const avgWinDurMin = winDurs.length ? Math.round(winDurs.reduce((a, b) => a + b, 0) / winDurs.length / 60) : null
  const avgLossDurMin = lossDurs.length ? Math.round(lossDurs.reduce((a, b) => a + b, 0) / lossDurs.length / 60) : null

  const recentSample = matches.slice(0, Math.min(10, matches.length))
  const recentWins = recentSample.filter((m) => m.result === 'win').length
  const standardMatches = matches.filter((m) => m.mode === 'standard')
  const overclockMatches = matches.filter((m) => m.mode === 'overclock')

  const rankText = firstRank && latestRank
    ? (firstRank === latestRank ? `稳居 ${latestRank}` : `从 ${firstRank} 推进至 ${latestRank}`)
    : '段位走势持续积累中'

  let tierTitle = '实战复盘战报'
  if (isSmallSample) tierTitle = '起步阶段战报'
  else if (losses.length === 0) tierTitle = '全胜不败战报'
  else if (winPct >= 85 && overview.bestWinStreak >= 10) tierTitle = '连胜统治战报'
  else if (winPct >= 65) tierTitle = '高胜率上分战报'
  else if (winPct < 48 || overview.bestLossStreak >= 4) tierTitle = '逆风止损战报'

  const title = `${seasonLabel} · ${tierTitle}`

  const streakPart = losses.length === 0
    ? `保持 ${overview.bestWinStreak} 局全胜`
    : overview.bestLossStreak <= 1
      ? `最高 ${overview.bestWinStreak} 连胜且从未连败`
      : `最高 ${overview.bestWinStreak} 连胜、最多 ${overview.bestLossStreak} 连败`

  const headline = `${overview.total} 局 ${overview.wins} 胜 ${overview.losses} 负（胜率 ${winPct}%），${streakPart}，${rankText}，近 ${recentSample.length} 局 ${recentWins} 胜。`

  const highlights: string[] = []
  highlights.push(
    sssCount > 0
      ? `评级与效率：共 ${sssCount} 局 SSS（占比 ${sssPct}%），累计 ${hoursText}、场均 ${avgMinText}，平均血量 ${avgHpText}。`
      : `对局效率：累计 ${hoursText}、场均耗时 ${avgMinText}，平均小队血量 ${avgHpText}。`
  )

  if (overclockMatches.length > 0 && standardMatches.length > 0) {
    const stdWr = Math.round((standardMatches.filter((m) => m.result === 'win').length / standardMatches.length) * 100)
    const ocWr = Math.round((overclockMatches.filter((m) => m.result === 'win').length / overclockMatches.length) * 100)
    highlights.push(`模式与手感：标准 ${standardMatches.length} 局（胜率 ${stdWr}%）vs 超频 ${overclockMatches.length} 局（胜率 ${ocWr}%），近 ${recentSample.length} 局 ${recentWins} 胜 ${recentSample.length - recentWins} 负。`)
  } else {
    highlights.push(`近期与模式：近 ${recentSample.length} 局 ${recentWins} 胜 ${recentSample.length - recentWins} 负；当前样本为标准 ${standardMatches.length} 局 / 超频 ${overclockMatches.length} 局。`)
  }

  if (perfectChars.length > 0 && winPct >= 65) {
    const names = perfectChars.map((c) => `${c.lineup}(${c.games}局)`).join('、')
    highlights.push(`核心单卡：${names} 保持 100% 胜率${topVolumeChar ? `；劳模 ${topVolumeChar.lineup} 出战 ${topVolumeChar.games} 局（胜率 ${Math.round(topVolumeChar.winRate * 100)}%）` : ''}。`)
  } else if (bestLineupsFallback.length > 0) {
    const top2 = bestLineupsFallback.slice(0, 2).map((c) => `${c.lineup}(${c.games}局/${Math.round(c.winRate * 100)}%)`).join('、')
    highlights.push(`大腿单卡：${top2}${topVolumeChar ? `；高频主力 ${topVolumeChar.lineup} 共出战 ${topVolumeChar.games} 局` : ''}。`)
  }

  if (losses.length === 0) {
    highlights.push('失利诊断：当前范围内保持零失利记录，过渡与锁血防线极度稳固。')
  } else if (riskyBonds.length > 0 || riskyChars.length > 0) {
    const bondNote = riskyBonds.map((b) => `${b.bond}(胜率${Math.round(b.winRate * 100)}%)`).join('、')
    const charNote = riskyChars.map((c) => `${c.lineup}(胜率${Math.round(c.winRate * 100)}%)`).join('、')
    highlights.push(`失利诊断：共 ${losses.length} 场失利，低胜率风险集中在 ${[bondNote, charNote].filter(Boolean).join('；')}。`)
  } else {
    highlights.push(`失利诊断：共 ${losses.length} 场失利，最长连败仅 ${overview.bestLossStreak} 局，止损调整较快。`)
  }

  // —— 有思路的「阵容与羁绊建议」：共现组合 + 核心/万金油抓牌逻辑 + 节奏对比 + 失利原因与具体转阵路线 ——
  const lineupAdvice: string[] = []

  // 1. 羁绊拼配思路（双羁绊协同胜率 & SSS 含金量）
  if (bestBondPair) {
    const pairWr = Math.round(bestBondPair.winRate * 100)
    const pairSss = Math.round(bestBondPair.sssRate * 100)
    const hpNote = bestBondPair.avgHp != null ? `、均血 ${Math.round(bestBondPair.avgHp)}` : ''
    const anchorCore = bestAnchor
      ? `，推荐用 ${bestAnchor.name}${bestAnchor.topPartner ? ` + ${bestAnchor.topPartner}` : ''} 作为核心载体`
      : ''
    lineupAdvice.push(
      `最优拼配思路：「${bestBondPair.a} + ${bestBondPair.b}」同场共 ${bestBondPair.games} 局胜率达 ${pairWr}%（SSS率 ${pairSss}%${hpNote}）${anchorCore}，双羁绊联动吃分最稳。`
    )
  } else if (topBonds.length > 0) {
    const lead = topBonds[0]
    lineupAdvice.push(
      `主攻方向：先围绕「${lead.bond}」（${lead.games}局/胜率 ${Math.round(lead.winRate * 100)}%）构筑主轴，副羁绊可补 ${topBonds.slice(1).map((b) => b.bond).join(' 或 ') || '功能性生存羁绊'} 撑强度。`
    )
  }

  // 2. 抓牌优先级与过渡骨架（区分绑定联动 vs 跨体系万金油）
  if (bestAnchor && flexVersatile && flexVersatile.name !== bestAnchor.name) {
    lineupAdvice.push(
      `抓牌节奏：核心位绑定「${bestAnchor.name}${bestAnchor.topPartner ? ` + ${bestAnchor.topPartner}` : ''}」（联手赢过 ${bestAnchor.partnerGames} 局）；前期看到「${flexVersatile.name}」可直接拿来过渡——它跨 ${flexVersatile.distinctWinBonds} 种羁绊都能赢（胜率 ${Math.round(flexVersatile.winRate * 100)}%），不卡后续转阵。`
    )
  } else if (bestAnchor) {
    lineupAdvice.push(
      `抓牌节奏：「${bestAnchor.name}」胜率 ${Math.round(bestAnchor.winRate * 100)}% 且共适配 ${bestAnchor.distinctWinBonds} 种赢局羁绊，来牌可先留${bestAnchor.topPartner ? `，中期优先凑出「${bestAnchor.name} + ${bestAnchor.topPartner}」联动` : ''}。`
    )
  }

  // 3. 失利原因拆解（前期暴毙 vs 后期缺上限） + 具体转阵去向
  if (losses.length > 0) {
    const pivotTarget = bestBondPair ? `「${bestBondPair.a} + ${bestBondPair.b}」` : `「${topBonds[0]?.bond ?? '高胜率主轴'}」`
    const riskyBond = riskyBonds[0]
    const riskyChar = riskyChars[0]
    const troubleLabel = [
      riskyBond ? `${riskyBond.bond}(${Math.round(riskyBond.winRate * 100)}%)` : '',
      riskyChar ? `${riskyChar.lineup}(${Math.round(riskyChar.winRate * 100)}%)` : ''
    ].filter(Boolean).join(' / ')

    if (avgWinDurMin != null && avgLossDurMin != null) {
      if (avgLossDurMin < avgWinDurMin * 0.78) {
        lineupAdvice.push(
          `保血与转阵：失利局平均 ${avgLossDurMin} 分钟就出局，远短于胜局的 ${avgWinDurMin} 分钟，说明前期掉血过快没撑到成型。${troubleLabel ? `走 ${troubleLabel} ` : '前中期 '}不胡时别硬 D，及时靠 ${flexVersatile?.name ?? topBonds[0]?.bond ?? '打工卡'} 锁血并转往 ${pivotTarget}。`
        )
      } else {
        lineupAdvice.push(
          `上限与转阵：失利局平均撑到 ${avgLossDurMin} 分钟（接近胜局 ${avgWinDurMin} 分钟），问题不在前期过渡而在大后期上限不足。${troubleLabel ? `继续硬玩 ${troubleLabel} 后期容易乏力，` : ''}中期血量健康时应果断往 ${pivotTarget} 切换主 C 提上限。`
        )
      }
    } else if (troubleLabel) {
      lineupAdvice.push(`转阵路线：${troubleLabel} 明显拖累均胜率，牌序不顺时尽早切回 ${pivotTarget} 止损。`)
    }
  } else if (overclockMatches.length === 0 && standardMatches.length >= 10) {
    lineupAdvice.push(
      `进阶尝试：目前 ${standardMatches.length} 局全为标准博弈且保持零失利，这套 ${bestBondPair ? `${bestBondPair.a}+${bestBondPair.b}` : topBonds[0]?.bond ?? '主力'} 体系已经足够熟练，可切几局「超频博弈」测试高压快节奏下的成型速度。`
    )
  }

  // 4. 模式效率补充（仅当标准与超频都有足够样本且胜率分化时给出针对性模式建议）
  if (overclockMatches.length >= 4 && standardMatches.length >= 4) {
    const stdWr = Math.round((standardMatches.filter((m) => m.result === 'win').length / standardMatches.length) * 100)
    const ocWr = Math.round((overclockMatches.filter((m) => m.result === 'win').length / overclockMatches.length) * 100)
    if (ocWr >= stdWr + 8) {
      lineupAdvice.push(`模式取舍：你在超频博弈胜率（${ocWr}%）明显高于标准（${stdWr}%），快节奏抢血打法更契合你当前的手感。`)
    } else if (stdWr >= ocWr + 10) {
      lineupAdvice.push(`模式取舍：标准博弈胜率（${stdWr}%）显著稳于超频（${ocWr}%），连败或冲段时优先打标准局给经济运营留足容错。`)
    }
  }

  let nextGoal: string
  if (isSmallSample) {
    nextGoal = `先打满 15 局扩大样本，优先锁定 ${topBonds[0]?.bond ?? '核心'} 体系打通上分循环。`
  } else if (winPct < 50) {
    nextGoal = `减少低胜率体系硬凑，先围绕 ${topBonds[0]?.bond ?? '高胜率羁绊'} 把胜率拉回 55% 以上。`
  } else if (losses.length === 0) {
    nextGoal = `守住不败金身，继续冲刺更高段位与 ${Math.max(85, sssPct)}% 以上 SSS 占比。`
  } else if (sssPct >= 60) {
    nextGoal = `保持核心体系手感，冲击 ${Math.min(95, sssPct + 10)}% SSS 占比并刷新 ${overview.bestWinStreak} 连胜纪录。`
  } else {
    nextGoal = `继续巩固 ${topBonds[0]?.bond ?? '主力'} 体系过渡，把总胜率稳步抬向 ${Math.min(99, winPct + 5)}%。`
  }

  let chimeraQuote: string
  if (isSmallSample) {
    chimeraQuote = `才打 ${overview.total} 局就急着来催战报，老板好认真呀，你好会上班呀~`
  } else if (losses.length === 0) {
    chimeraQuote = `连赢 ${overview.bestWinStreak} 把一把没输，就你厉害呢老板~ 下把可别太谦虚，继续给大家长长见识呀~`
  } else if (winPct < 48 || overview.bestLossStreak >= 4) {
    const culprit = riskyChars[0]?.lineup ?? riskyBonds[0]?.bond
    chimeraQuote = culprit
      ? `连败 ${overview.bestLossStreak} 把还一直给 ${culprit} 排班，老板真会安排呀~ 下把可算要翻盘了吧~`
      : `胜率 ${winPct}% 还连败 ${overview.bestLossStreak} 把，老板真拼呢~ 这手气可真是独一份呀~`
  } else if (winPct >= 85) {
    chimeraQuote = `老板好英明~ ${overview.bestWinStreak} 连胜把把顺，输掉那 ${losses.length} 把一定是故意给对面留面子的吧~`
  } else if (winPct >= 65) {
    const fav = bestBondPair ? `${bestBondPair.a}+${bestBondPair.b}` : (topBonds[0]?.bond ?? '主力体系')
    chimeraQuote = `拿 ${fav} 打出 ${winPct}% 胜率，老板真稳健呢~ 这么会上分，真是捡到宝了呀~`
  } else {
    const fav = bestBondPair ? `${bestBondPair.a}+${bestBondPair.b}` : (topBonds[0]?.bond ?? '稳分体系')
    chimeraQuote = `打了 ${overview.total} 局胜率 ${winPct}%，真拼呢老板~ 下把接着按 ${fav} 排班吧，老板发大财~`
  }

  return {
    title,
    headline,
    highlights: highlights.slice(0, 4),
    lineupAdvice: lineupAdvice.slice(0, 4),
    nextGoal,
    chimeraQuote,
    scenario,
    isSimulated: scenario !== 'real',
    engineLabel: scenario === 'real' ? '本地规则引擎（真实战绩）' : '本地规则引擎（模拟场景）',
    generatedAt: Date.now(),
    matchCount: matches.length,
    seasonLabel
  }
}

export function generateLocalBattleReport(
  repo: Repository,
  options: {
    season?: string | null
    scenario?: ReportScenario
  } = {}
): BattleReport {
  const validScenarios: ReportScenario[] = [
    'real',
    'sim-slump',
    'sim-starter',
    'sim-grind',
    'sim-overclock',
    'sim-dominance',
    'sim-unbeaten'
  ]
  const scenario: ReportScenario = options.scenario && validScenarios.includes(options.scenario)
    ? options.scenario
    : 'real'

  const dataset = scenario === 'real'
    ? buildDatasetFromRepo(repo, options.season ?? null)
    : buildSimulatedDataset(scenario)

  return buildReportFromDataset(dataset, scenario)
}
