import type { ImageRegion, OcrAnalysis, OcrPageKind, RecordFields, VisionRegions } from './types'

export interface OcrWord {
  text: string
  x: number
  y: number
  width: number
  height: number
}

export interface OcrLine {
  text: string
  words: OcrWord[]
}

export interface OcrDocument {
  text: string
  width: number
  height: number
  language?: string
  lines: OcrLine[]
  warnings?: string[]
  /** 同一张图的局部二次识别；坐标已映射回整图，不参与页面或胜负判断。 */
  regions?: Array<{ kind: 'header' | 'rating' | 'bonds'; variant?: string; lines: OcrLine[] }>
}

interface ParsedLine {
  text: string
  x: number | null
  y: number | null
  width: number
  height: number
}

const TRADITIONAL: Record<string, string> = {
  對: '对', 勝: '胜', 負: '负', 敗: '败', 標: '标', 準: '准', 財: '财',
  晉: '晋', 職: '职', 級: '级', 隊: '队', 陣: '阵', 羈: '羁', 絆: '绊',
  資: '资', 訊: '讯', 環: '环', 境: '境', 策: '策', 略: '略', 頻: '频',
  戰: '战', 績: '绩', 錄: '录', 頁: '页', 擴: '扩', 裝: '装', 置: '置',
  觸: '触', 發: '发', 賽: '赛', 歷: '历', 詳: '详', 詞: '词', 綴: '缀',
  敵: '敌', 繼: '继', 續: '续', 確: '确', 認: '认', 値: '值', 領: '领',
  銅: '铜', 銀: '银', 鈦: '钛', 鐵: '铁', 鋼: '钢', 鈷: '钴', 畫: '画'
}

function compact(text: string): string {
  return text.normalize('NFKC').replace(/[對勝負敗標準財晉職級隊陣羈絆資訊環境策略頻戰績錄頁擴裝置觸發賽歷詳詞綴敵繼續確認値領銅銀鈦鐵鋼鈷畫]/g,
    (char) => TRADITIONAL[char] ?? char).replace(/\s+/g, '')
}

function parseLine(line: OcrLine): ParsedLine {
  const words = Array.isArray(line.words)
    ? line.words.filter((word) => word && [word.x, word.y, word.width, word.height].every(Number.isFinite)
      && word.width > 0 && word.height > 0)
    : []
  if (words.length === 0) return { text: compact(line.text), x: null, y: null, width: 0, height: 0 }
  const x = Math.min(...words.map((word) => word.x))
  const y = Math.min(...words.map((word) => word.y))
  return {
    text: compact(line.text || words.map((word) => word.text).join(' ')), x, y,
    width: Math.max(...words.map((word) => word.x + word.width)) - x,
    height: Math.max(...words.map((word) => word.y + word.height)) - y
  }
}

function sameRow(a: ParsedLine, b: ParsedLine): boolean {
  if (a.y == null || b.y == null) return a === b
  return Math.abs(a.y + a.height / 2 - b.y - b.height / 2) <= Math.max(a.height, b.height) * 0.7
}

function rowFrom(anchor: ParsedLine, lines: ParsedLine[]): string {
  return lines.filter((line) => sameRow(anchor, line)
    && (line.x == null || anchor.x == null || line.x >= anchor.x - 2))
    .sort((a, b) => (a.x ?? 0) - (b.x ?? 0)).map((line) => line.text).join('')
}

function spatialSettlement(lines: ParsedLine[], width: number, height: number): boolean {
  if (width <= 0 || height <= 0) return false
  type Positioned = ParsedLine & { x: number; y: number }
  const positioned = lines.filter((line): line is Positioned => line.x != null && line.y != null
    && line.x >= 0 && line.y >= 0 && line.x + line.width <= width * 1.01 && line.y + line.height <= height * 1.01)
  const lineups = positioned.filter((line) => /我的[阵陈]容|MyLineup/i.test(line.text))
  const modes = positioned.filter((line) => /标准博弈|超频博弈|StandardGambit|Overclock(?:ed)?Gambit/i.test(line.text))
  const outcomes = positioned.filter((line) => /对局胜利|对局失败|对局失利|触发晋升赛|TriggerAscensionMatch|^(?:Victory|Defeat)$/i.test(line.text))
  const health = positioned.filter((line) => /小队生命[值直位]?|小队生[命合俞][值直位]?|SquadHP/i.test(line.text))
  if (lineups.length !== 1 || modes.length !== 1 || outcomes.length !== 1 || health.length !== 1 || readHp(lines) == null) return false
  const lineup = lineups[0], mode = modes[0], outcome = outcomes[0], hp = health[0]
  // 页脚漏读时，必须同时证实左侧结果区、右侧阵容区与其上方生命栏。
  if (mode.x + mode.width >= lineup.x || outcome.x + outcome.width / 2 >= lineup.x
    || outcome.y + outcome.height >= mode.y || outcome.y >= lineup.y + lineup.height
    || mode.y <= lineup.y || hp.x <= lineup.x || hp.y + hp.height >= lineup.y
    || Math.abs(outcome.x + outcome.width / 2 - mode.x - mode.width / 2) > width * 0.18) return false
  return positioned.some((line) => {
    if (line.x < lineup.x - width * 0.025) return false
    if (/羁绊(?:信息|资讯)|Bond[Il]nformation/i.test(line.text)) {
      return line.y > hp.y + hp.height && line.y + line.height < lineup.y
    }
    // 已见 OCR 会把繁体「資」识别为「負」；只在完整空间布局成立后容错这一处标签。
    if (/投资环境|投资策略|^投负策略$|[Il]nvestmentEnvironment|[Il]nvestmentStrategy/i.test(line.text)) {
      return line.y > lineup.y + lineup.height && line.y + line.height < height * 0.95
    }
    return false
  })
}

function detectPage(lines: ParsedLine[], width: number, height: number): OcrPageKind {
  const text = lines.map((line) => line.text).join('\n')
  // 战绩总览本身不能代表用户刚结束的这一局。
  if (/最新通关战绩|最新战绩|战绩总览|BattleRecords|RecentClearRecords/i.test(text)) return 'history'
  // 明确的历史标记优先于下一页或空间布局，避免历史详情被当成当前结算。
  if (/战绩详情|对局记录|MatchHistory|RecordDetails/i.test(text)
    || (/20\d{2}[.·•/年-]\d{1,2}[.·•/月-]\d{1,2}/.test(text) && /收藏|Favorite/i.test(text))) return 'history'
  const hasLineup = /我的[阵陈]容|MyLineup/i.test(text)
  // Windows OCR 会把英文大写 I 读成小写 l；只在已知界面标签中容错。
  const hasContext = /投资环境|投资策略|^投负策略$|羁绊(?:信息|资讯)|本局奇遇|主角光环|词缀列表|敌方信息|晋升等级|[Il]nvestmentEnvironment|[Il]nvestmentStrategy|Bond[Il]nformation|ProtagonistHalo|AffixList|AscensionLevel/im.test(text)
  // 「触发晋升赛」也属于明确的结算状态，不需要右侧胜负文案配合
  const hasModeAndOutcome = /标准博弈|超频博弈|StandardGambit|Overclock(?:ed)?Gambit/i.test(text)
    && /对局胜利|对局失败|对局失利|触发晋升赛|TriggerAscensionMatch|Victory|Defeat/i.test(text)
  const hasSettlementNavigation = lines.some((line) =>
    /下一页|上一页|返回货币战争|NextPage|PreviousPage|ReturntoCurrencyWars/i.test(line.text)
    && (line.y == null || height <= 0 || line.y > height * 0.6))
  if (hasSettlementNavigation && ((hasLineup && (hasContext || hasModeAndOutcome)) || (hasContext && hasModeAndOutcome))) return 'settlement'
  if (spatialSettlement(lines, width, height)) return 'settlement'
  return 'unknown'
}

interface Rank { tier: string; level: number; label: string }

function readRanks(text: string): Rank[] {
  const ranks: Rank[] = []
  // 仅保留已核对过的游戏职级名称，不能套用其他游戏的通用段位。
  // 完整阶梯（低→高）：黑铁 → 青铜 → 翠钢 → 钴银 → 冰钛 → 紫金 → 投资大师 → 资本帝王 → 财富造物主
  const chinese = /((?:财富)?造物主|资本帝王|投资大师|紫金|冰钛|钴银|翠钢|青铜|黑铁)(\d{1,3})(?!\d)/g
  for (const match of text.matchAll(chinese)) {
    const tier = /造物主/.test(match[1]) ? '财富造物主' : match[1]
    ranks.push({ tier, level: Number(match[2]), label: `${tier}${Number(match[2])}` })
  }
  const english = /(WealthCreator|MonarchofCapital|InvestmentMaster|AmethystGold)(\d{1,3})(?!\d)/gi
  for (const match of text.matchAll(english)) {
    const key = match[1].toLowerCase()
    const tier = key === 'wealthcreator' ? '财富造物主'
      : key === 'monarchofcapital' ? '资本帝王'
        : key === 'investmentmaster' ? '投资大师' : '紫金'
    ranks.push({ tier, level: Number(match[2]), label: `${tier}${Number(match[2])}` })
  }
  return ranks
}

function uniqueRank(text: string): Rank | null {
  const ranks = readRanks(text)
  const unique = new Map(ranks.map((rank) => [rank.label, rank]))
  return unique.size === 1 ? [...unique.values()][0] : null
}

/**
 * 读小队生命值。
 *
 * OCR 常把「值」认成「直/位」，把「生命」认成「生俞/生命合」，
 * 繁体「隊」也要兼容。allowShortLabel 允许只出现「生命值」而漏掉「小队」前缀
 * （历史页/窄栏截图会这样），此时要求整行文本更严格一些，避免误抓别的数字。
 */
function readHp(lines: ParsedLine[], allowShortLabel = false): number | null {
  const anchorPattern = allowShortLabel
    ? /(?:小[队隊])?生命[值直位]?|小[队隊]生[命合俞][值直位]?|SquadHP/i
    : /小[队隊]生命[值直位]?|小[队隊]生[命合俞][值直位]?|SquadHP/i
  const anchors = lines.filter((line) => anchorPattern.test(line.text))
  if (anchors.length !== 1) return null
  const row = rowFrom(anchors[0], lines)
  const extractPattern = allowShortLabel
    ? /(?:(?:小[队隊])?生命[值直位]?|小[队隊]生[命合俞][值直位]?|SquadHP)[^\d]{0,12}(\d{1,3})(?!\d)/i
    : /(?:小[队隊]生命[值直位]?|小[队隊]生[命合俞][值直位]?|SquadHP)[^\d]{0,12}(\d{1,3})(?!\d)/i
  const match = row.match(extractPattern)
  return match ? Number(match[1]) : null
}

function visionRegions(document: OcrDocument, lines: ParsedLine[]): VisionRegions | undefined {
  if (document.width <= 0 || document.height <= 0) return undefined
  const lineup = lines.find((line) => /我的[阵陈]容|MyLineup/i.test(line.text))
  const bonds = lines.find((line) => /羁绊(?:信息|资讯)|本局奇遇|Bond[Il]nformation/i.test(line.text))
  const investment = lines.find((line) => /投资环境|投资策略|^投负策略$|主角光环|[Il]nvestmentEnvironment|[Il]nvestmentStrategy|ProtagonistHalo/i.test(line.text))
  const hp = lines.find((line) => /小队生命[值直位]?|小队生[命合俞][值直位]?|SquadHP/i.test(line.text))
  // 评级区域要用「对局胜利/失败」和「标准/超频博弈」两个锚点夹出来
  const outcome = lines.find((line) => /对局胜利|对局失败|对局失利|触发晋升赛|TriggerAscensionMatch|^(?:Victory|Defeat)$/i.test(line.text)
    && (line.x == null || lineup?.x == null || line.x + line.width / 2 < lineup.x))
  const mode = lines.find((line) => /标准博弈|超频博弈|StandardGambit|Overclock(?:ed)?Gambit/i.test(line.text)
    && (line.x == null || lineup?.x == null || line.x < lineup.x))
  /*
   * 识别区域右边界。
   *
   * 历史坑：原来只按「小队生命值」文字推算（hp.x + hp.width + hp.height * 0.7），
   * 实测只会到画面 78%~79% 附近，而阵容满 8-9 人时会排到 83%+。
   * 结果最右边的头像被裁掉：id=535/536/542 三把阵容 9-10 人，
   * 最右的「不死途」没被识别，却出现了「巡海游侠」羁绊，
   * 而巡海游侠只能由不死途开 → 数据自相矛盾。
   *
   * 现在取「hp 推算值」和「画面 92%」的较大者，保证整排头像都在区域内。
   */
  const hpRight = hp?.x != null ? hp.x + hp.width + hp.height * 0.7 : 0
  const right = Math.min(document.width, Math.max(hpRight, document.width * 0.92))
  const region = (x: number, y: number, r: number, b: number): ImageRegion | undefined => {
    const left = Math.max(0, x), top = Math.max(0, y)
    const endX = Math.min(document.width, r), endY = Math.min(document.height, b)
    if (endX <= left || endY <= top) return undefined
    return { x: left / document.width, y: top / document.height, width: (endX - left) / document.width, height: (endY - top) / document.height }
  }
  const vision: VisionRegions = {}
  if (lineup?.x != null && lineup.y != null && investment?.y != null) {
    /*
     * 阵容区域下边界。
     *
     * 历史坑：原来直接用「投资环境」文字位置（investment.y）当底边，
     * 实测这个区域高度只够一排头像。阵容满 10 人时游戏会折成两排显示，
     * 第二排（通常是「试用」角色）落在区域外，识别结果就少 1~3 人。
     * 例：id=92 库内 11 人，旧区域只认出 9 个，漏了丹恒•饮月/丹恒•腾荒。
     *
     * 现在把底边推到至少「阵容标题下方 35% 屏高」，
     * 覆盖两排头像（实测两排底部到画面 65% 左右，投资环境标题在 74%）。
     * 仍然要求「投资环境」存在 —— 它是判断这块区域是结算布局的关键锚点。
     */
    const top = lineup.y + lineup.height + document.height * 0.008
    const byInvestment = investment.y - document.height * 0.008
    const byRows = lineup.y + document.height * 0.35
    const bottom = Math.min(document.height, Math.max(byInvestment, byRows))
    vision.lineup = region(lineup.x - document.width * 0.005, top, right, bottom)
  }
  if (bonds?.x != null && bonds.y != null && lineup?.y != null) {
    vision.bonds = region(bonds.x - document.width * 0.005, bonds.y + bonds.height + document.height * 0.006,
      right, lineup.y - document.height * 0.008)
  }
  /*
   * 评级区域（像素级评级识别的兜底搜索范围）。
   *
   * 评级文字在结算界面左栏、位于「对局胜利/失败」下方、「标准/超频博弈」上方。
   * OCR 认不出 SSS/SS/S 这类大字形时，用这块区域再做一次像素模板比对。
   * 缺少锚点时干脆不给区域，让识别器自己在整张图上找，避免框错。
   */
  if (lineup?.x != null || (outcome?.y != null && mode?.y != null)) {
    const ratingLeft = mode?.x != null ? mode.x : outcome?.x != null ? outcome.x - document.width * 0.07 : document.width * 0.10
    const ratingRight = lineup?.x != null ? lineup.x - document.width * 0.01 : document.width * 0.40
    const ratingTop = outcome?.y != null ? outcome.y + outcome.height + document.height * 0.005 : document.height * 0.20
    const ratingBottom = mode?.y != null ? mode.y - document.height * 0.02 : document.height * 0.56
    const ratingBox = region(ratingLeft, ratingTop, ratingRight, ratingBottom)
    if (ratingBox) vision.rating = ratingBox
  }
  // 羁绊数量不做识别（已移除），不再收集数字词区域。
  return Object.values(vision).some(Boolean) ? vision : undefined
}

/**
 * 从截图文字中识别左上角的对局时间，作为结束时间。
 *
 * 实际截图左上角的日期格式（经 OCR 实测）为「2026 ． 1 2 · 1 1」：
 * - 分隔符是全角点「．」和中点「·」，不是半角横线
 * - 数字间有空格（「1 2」表示 12），匹配前先压缩
 * - 只显示日期、不含时间，时间部分可选
 *
 * 兼容「2026-12-09 22:30」「2026/12/09」「2026．12·11」「12月11日」「12-09 22:30」等格式；
 * 无年份时按当前年份补全；只识别到日期时时间取 00:00。优先取坐标靠上的行。
 */
function readEndedAt(lines: ParsedLine[], now: number): number | null {
  // 分隔符：半角/全角的横线、斜线、点、中点，以及中文「年」「月」
  const sep = '[-/.．·年月]'
  // 日期 + 时间：2026-12-09 22:30
  const fullRe = new RegExp(`(20\\d{2})\\s*${sep}\\s*(\\d{1,2})\\s*${sep}\\s*(\\d{1,2})日?\\s*${sep}?\\s*(\\d{1,2}):(\\d{2})`)
  // 仅日期：2026-12-09
  const dateRe = new RegExp(`(20\\d{2})\\s*${sep}\\s*(\\d{1,2})\\s*${sep}\\s*(\\d{1,2})(?!\\d)`)
  // 无年份短格式（月 分隔 日，可选时间）
  const shortRe = new RegExp(`(?<!\\d)(1[0-2]|0?[1-9])\\s*${sep}\\s*(3[01]|[12]\\d|0?[1-9])(?:日)?(?:\\s*${sep}?\\s*(\\d{1,2}):(\\d{2}))?`)
  const nowYear = new Date(now).getFullYear()
  const positioned = lines.filter((line) => line.y != null).sort((a, b) => (a.y ?? 0) - (b.y ?? 0))
  const ordered = positioned.length > 0 ? positioned : lines

  for (const line of ordered) {
    // OCR 把「12」读成「1 2」，先压缩数字间空格再匹配
    const collapsed = line.text.replace(/(\d)\s+(\d)/g, '$1$2')

    // 日期 + 时间
    const full = fullRe.exec(collapsed)
    if (full) {
      const date = new Date(Number(full[1]), Number(full[2]) - 1, Number(full[3]), Number(full[4]), Number(full[5]))
      if (!Number.isNaN(date.getTime())) return date.getTime()
    }

    // 仅日期（含年份）
    const dateOnly = dateRe.exec(collapsed)
    if (dateOnly) {
      const month = Number(dateOnly[2])
      const day = Number(dateOnly[3])
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const date = new Date(Number(dateOnly[1]), month - 1, day, 0, 0, 0)
        if (!Number.isNaN(date.getTime())) return date.getTime()
      }
    }

    // 无年份短格式
    const short = shortRe.exec(collapsed)
    if (short) {
      const month = Number(short[1])
      const day = Number(short[2])
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        const hour = short[3] ? Number(short[3]) : 0
        const minute = short[4] ? Number(short[4]) : 0
        const date = new Date(nowYear, month - 1, day, hour, minute, 0)
        if (!Number.isNaN(date.getTime())) return date.getTime()
      }
    }
  }
  return null
}

/**
 * 只从可解释的文字和同行区域生成候选，不用评级、生命值或图标数字猜胜负。
 * Windows OCR 没有提供可校准的置信度，因此不制造“百分之多少正确”的数值。
 */
export function parseOcrResult(document: OcrDocument): OcrAnalysis {
  const rawText = document.text || document.lines.map((line) => line.text).join('\n')
  const inputLines = document.lines.length > 0 ? document.lines
    : rawText.split(/[\r\n]+/).map((text) => ({ text, words: [] }))
  const lines = inputLines.map(parseLine).filter((line) => line.text.length > 0)
  const pageKind = detectPage(lines, document.width, document.height)
  const fields: Partial<RecordFields> = {}
  const warnings = [...(document.warnings ?? [])]
  const endedAt = readEndedAt(lines, Date.now())

  if (pageKind === 'unknown') {
    warnings.push('未识别为货币战争结算或战绩页，胜负和职级请手动填写。')
    return { text: rawText, pageKind, fields, warnings, endedAt }
  }
  // 赛季按画面里出现的完整标题判定，不做日期/版本推断
  if (lines.some((line) => line.text.includes('零和博弈'))) fields.season = '零和博弈'
  else if (lines.some((line) => line.text.includes('入画奇航'))) fields.season = '入画奇航'

  const modeLines = lines.filter((line) => /标准博弈|超频博弈|StandardGambit|Overclock(?:ed)?Gambit/i.test(line.text))
  const modes = new Set(modeLines.map((line) => /超频博弈|Overclock(?:ed)?Gambit/i.test(line.text) ? 'overclock' : 'standard'))
  if (modes.size === 1) fields.mode = [...modes][0] as 'standard' | 'overclock'
  else if (modes.size > 1) warnings.push('画面出现多种模式，未自动选择模式。')

  let before: Rank | null = null
  if (modeLines.length === 1) {
    before = uniqueRank(rowFrom(modeLines[0], lines))
    if (before) fields.rankBefore = before.label
  }

  const regions = (document.regions ?? []).map((entry) => ({ ...entry, parsed: entry.lines.map(parseLine) }))
  /*
   * 生命值多来源投票。
   *
   * 历史坑：整页识别常把「小队生命值 63」旁边的心形图标黏成数字（读成 863），
   * 而分区识别（header-neutral）没有图标干扰、读得更准。旧逻辑「结果不一致就留空」
   * 会把本来能读对的局次也丢掉。
   *
   * 现在：值一致直接采用；不一致时优先信「neutral 变体」且至少出现 2 次的那个，
   * 否则仍留空并提示人工核对 —— 宁可空着，也不写错血量。
   */
  const hpCandidates: Array<{ value: number; neutral: boolean }> = []
  const fullHp = readHp(lines, false)
  if (fullHp != null) hpCandidates.push({ value: fullHp, neutral: false })
  for (const entry of regions.filter((item) => item.kind === 'header')) {
    const val = readHp(entry.parsed, true)
    if (val != null) hpCandidates.push({ value: val, neutral: entry.variant === 'header-neutral' })
  }
  const plausibleHp = hpCandidates.filter((item) => item.value >= 0 && item.value <= 200)
  const activeHp = plausibleHp.length > 0 ? plausibleHp : hpCandidates
  const uniqueHp = new Set(activeHp.map((item) => item.value))
  if (uniqueHp.size === 1) {
    fields.squadHp = activeHp[0].value
  } else if (uniqueHp.size > 1) {
    const neutralHit = activeHp.find((item) => item.neutral)
    const counts = new Map<number, number>()
    for (const item of activeHp) counts.set(item.value, (counts.get(item.value) ?? 0) + 1)
    if (neutralHit && (counts.get(neutralHit.value) ?? 0) >= 2) fields.squadHp = neutralHit.value
    else warnings.push('生命值的多次识别结果不一致，已留空，请按原图核对。')
  }

  const lineupHeading = lines.find((line) => /我的阵容|MyLineup/i.test(line.text))
  const outcomeLines = lines.filter((line) => {
    if (!/对局胜利|对局失败|对局失利|^(?:Victory|Defeat)$/i.test(line.text)) return false
    if (line.y == null || line.x == null || lineupHeading?.y == null || lineupHeading.x == null) return true
    // 胜负标题应在阵容区左侧、其标题附近或上方；聊天/页脚等区域的同名文字不采信。
    return line.y < lineupHeading.y + lineupHeading.height * 2
      && line.x + line.width / 2 < lineupHeading.x
      && (modeLines.length !== 1 || modeLines[0].y == null || line.y < modeLines[0].y)
  })
  const outcomes = new Set(outcomeLines.map((line) => /对局胜利|^Victory$/i.test(line.text) ? 'win' : 'loss'))
  // 历史页即使有“对局胜利”也只作为回看材料，不替当前记录自动决定胜负。
  if (pageKind === 'settlement' && outcomes.size === 1) fields.result = [...outcomes][0] as 'win' | 'loss'
  else if (pageKind === 'history') warnings.push('这是历史战绩画面，请核对对应场次并手动选择胜负；不推断职级变化。')
  else warnings.push(outcomes.size > 1 ? '画面出现互相冲突的胜负文字，请手动选择。' : '未读到明确胜负；SSS、SS 等评级不作为胜负依据。')

  // 只有明确的职级变更标签，才将右上方职级解释为“赛后职级”。
  if (pageKind === 'settlement') {
    const candidates: Array<{ rank: Rank; label: string }> = []
    const readChange = (source: ParsedLine[], header: boolean): void => {
      const changeLines = source.filter((line) => !/晋升等级|AscensionLevel/i.test(line.text)
        && (header ? /晋升|提升|下降|降低|职级不变|职级保持|新职级|Rank(?:Up|Down)|Promotedto/i
          : /职级(?:晋升|提升|下降|降低|不变|保持)|新职级|Rank(?:Up|Down)|Promotedto/i).test(line.text))
      if (changeLines.length !== 1) return
      const rank = uniqueRank(rowFrom(changeLines[0], source).split(/小队生命值|SquadHP/i)[0])
      if (rank) candidates.push({ rank, label: changeLines[0].text })
    }
    readChange(lines, false)
    for (const region of regions.filter((entry) => entry.kind === 'header')) readChange(region.parsed, true)
    if (new Set(candidates.map((entry) => entry.rank.label)).size === 1) {
      const after = candidates[0].rank
      if (after) {
        fields.rankAfter = after.label
        if (before && before.tier === after.tier) {
          const delta = after.level - before.level
          const label = candidates.map((entry) => entry.label).join(' ')
          const conflicts = (delta < 0 && /晋升|提升|RankUp|Promotedto/i.test(label))
            || (delta > 0 && /下降|降低|RankDown/i.test(label))
            || (delta !== 0 && /不变|保持/.test(label))
          if (conflicts) warnings.push('职级数字与晋升或下降提示不一致，未自动计算变化，请按原图核对。')
          else fields.rankChange = delta
        }
        else if (before) warnings.push('前后职级跨越不同阶位，无法直接换算段位变化，请人工核对。')
      }
    } else if (candidates.length > 1) warnings.push('赛后职级的多次识别结果不一致，未自动计算变化。')
  }

  // 大评级需要位于胜负标题下方、模式上方；孤立字母或头像旁数字不参与推断。
  if (outcomeLines.length === 1 && modeLines.length === 1) {
    const outcome = outcomeLines[0]
    const mode = modeLines[0]
    if (outcome.y != null && mode.y != null && mode.y > outcome.y) {
      const ratingLines = lines.filter((line) => /^(?:SSS|SS|S|A|B|C)$/.test(line.text)
        && line.y != null && line.y > outcome.y! + outcome.height && line.y < mode.y!
        && line.x != null && outcome.x != null
        && Math.abs(line.x + line.width / 2 - outcome.x - outcome.width / 2) < Math.max(document.width * 0.12, outcome.width))
      if (ratingLines.length === 1) fields.rating = ratingLines[0].text
    }
  }

  const ratingTitles = lines.filter((line) => /对局胜利|对局失败|对局失利|触发晋升赛|TriggerAscensionMatch|^(?:Victory|Defeat)$/i.test(line.text))
  const ratings = new Set<string>(fields.rating ? [fields.rating] : [])
  // 左栏右边界：有阵容标题时以它为界，否则退化为屏宽 45%，避免无锚点时整块评级被丢弃
  const leftBoundX = lineupHeading?.x ?? (document.width > 0 ? document.width * 0.45 : null)
  for (const region of regions.filter((entry) => entry.kind === 'rating')) {
    for (const line of region.parsed) {
      if (!/^(?:SSS|SS|S|A|B|C)$/i.test(line.text) || line.x == null || line.y == null || leftBoundX == null) continue
      if (line.x + line.width / 2 >= leftBoundX || line.y > document.height * 0.75) continue
      const ratingY = line.y
      // 有「胜负/晋升」标题时，评级必须落在标题下方；标题漏读时只按屏幕纵向区间兜底
      if (ratingTitles.length > 0) {
        if (!ratingTitles.some((title) => title.y != null && ratingY > title.y + title.height)) continue
      } else if (ratingY < document.height * 0.16 || ratingY > document.height * 0.65) {
        continue
      }
      ratings.add(line.text.toUpperCase())
    }
  }
  if (ratings.size === 1) fields.rating = [...ratings][0]
  else if (ratings.size > 1) {
    delete fields.rating
    warnings.push('评分的多次识别结果不一致，已留空，请按原图核对。')
  }

  warnings.push('角色头像和羁绊图标尚未识别，请按原图手动补充阵容。')

  /*
   * 识别质量兜底：即时结算界面的截图经常识别不全
   * （动画/特效遮挡、半透明面板、字体描边），一旦关键字段大面积缺失，
   * 与其让用户在一堆空字段里手工补，不如直接提示换「对局记录」页截图重来。
   *
   * 触发条件：认识的文字行太少，或者关键字段缺 2 个以上。
   */
  if (pageKind === 'settlement') {
    const keyFields = [fields.result, fields.rankAfter ?? fields.rankBefore, fields.mode, fields.rating]
    const missing = keyFields.filter((v) => v == null).length
    if (lines.length < 6 || missing >= 2) {
      warnings.unshift(
        '这张截图识别得很不完整（即时结算画面经常有遮挡）。建议改成「对局记录」页面的截图再导入，那里文字更清晰、字段更全。'
      )
    }
  }

  const extraText = regions.filter((entry) => entry.parsed.length > 0)
    .map((entry) => `[局部识别·${entry.kind === 'rating' ? '评分' : entry.kind === 'header' ? '职级与生命' : '羁绊数字'}]\n${entry.lines.map((line) => line.text).join('\n')}`)
  return { text: [rawText, ...extraText].join('\n'), pageKind, fields, warnings, vision: visionRegions(document, lines), endedAt }
}

/** 解析手动粘贴的结算/对局记录识别文字，供桌面端与 Web 端共用。 */
export function parsePastedOcrText(text: string): OcrAnalysis {
  const trimmed = text.trim()
  const lines = trimmed ? trimmed.split(/\r?\n/).map((line) => ({ text: line, words: [] })) : []
  return parseOcrResult({ text: trimmed, width: 1920, height: 1080, lines })
}
