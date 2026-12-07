/**
 * 评级字形离线视觉识别（SSS / SS / S / A / B / C）。
 * 纯像素计算：无文件/网络/Electron 依赖，便于在 Node 单元测试里直接验证真实截图。
 */

export interface RatingPixels {
  width: number
  height: number
  data: Uint8Array
}

export interface RatingRegionHint {
  x: number
  y: number
  width: number
  height: number
}

export type RatingLabel = 'SSS' | 'SS' | 'S' | 'A' | 'B' | 'C'
type SingleLetter = 'A' | 'B' | 'C' | 'S'

interface ComponentBox {
  x: number
  y: number
  width: number
  height: number
  area: number
  mask: Uint8Array
}

interface GlyphScore {
  letter: SingleLetter
  score: number
}

const TW = 24
const TH = 32
const SINGLE_LETTERS: SingleLetter[] = ['A', 'B', 'C', 'S']

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value))

/** 构造 24x32 归一化标准字形模板（兼顾游戏内衬线/无衬线大评级）。 */
function buildTemplates(): Record<SingleLetter, Float32Array> {
  const make = (draw: (x: number, y: number) => boolean): Float32Array => {
    const out = new Float32Array(TW * TH)
    for (let py = 0; py < TH; py++) {
      for (let px = 0; px < TW; px++) {
        const nx = (px + 0.5) / TW
        const ny = (py + 0.5) / TH
        out[py * TW + px] = draw(nx, ny) ? 1 : 0
      }
    }
    return out
  }
  const distSeg = (px: number, py: number, ax: number, ay: number, bx: number, by: number): number => {
    const vx = bx - ax, vy = by - ay
    const wx = px - ax, wy = py - ay
    const len2 = vx * vx + vy * vy
    const t = len2 > 0 ? clamp((wx * vx + wy * vy) / len2, 0, 1) : 0
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy))
  }
  const inRect = (x: number, y: number, x0: number, y0: number, x1: number, y1: number) =>
    x >= x0 && x <= x1 && y >= y0 && y <= y1

  const A = make((x, y) => {
    const leftLeg = distSeg(x, y, 0.50, 0.08, 0.14, 0.92) <= 0.115
    const rightLeg = distSeg(x, y, 0.50, 0.08, 0.86, 0.92) <= 0.115
    const bar = inRect(x, y, 0.25, 0.58, 0.75, 0.72)
    return leftLeg || rightLeg || bar
  })

  const B = make((x, y) => {
    const spine = inRect(x, y, 0.10, 0.06, 0.30, 0.94)
    const topBar = inRect(x, y, 0.10, 0.06, 0.68, 0.20)
    const midBar = inRect(x, y, 0.10, 0.43, 0.72, 0.56)
    const botBar = inRect(x, y, 0.10, 0.80, 0.72, 0.94)
    const upperLoop = Math.hypot((x - 0.60) / 0.26, (y - 0.28) / 0.22) <= 1.0 && Math.hypot((x - 0.56) / 0.12, (y - 0.28) / 0.10) >= 1.0 && x >= 0.46
    const lowerLoop = Math.hypot((x - 0.62) / 0.28, (y - 0.71) / 0.23) <= 1.0 && Math.hypot((x - 0.58) / 0.13, (y - 0.71) / 0.11) >= 1.0 && x >= 0.46
    return spine || topBar || midBar || botBar || upperLoop || lowerLoop
  })

  const C = make((x, y) => {
    const outer = Math.hypot((x - 0.54) / 0.44, (y - 0.50) / 0.44) <= 1.0
    const inner = Math.hypot((x - 0.56) / 0.24, (y - 0.50) / 0.26) <= 1.0
    const rightGap = x >= 0.62 && y >= 0.30 && y <= 0.70
    return outer && !inner && !rightGap
  })

  const S = make((x, y) => {
    const topArc = Math.hypot((x - 0.50) / 0.40, (y - 0.28) / 0.22) <= 1.0
      && Math.hypot((x - 0.50) / 0.20, (y - 0.28) / 0.10) >= 1.0
      && !(x >= 0.52 && y >= 0.30 && y <= 0.45)
    const botArc = Math.hypot((x - 0.50) / 0.42, (y - 0.72) / 0.22) <= 1.0
      && Math.hypot((x - 0.50) / 0.22, (y - 0.72) / 0.10) >= 1.0
      && !(x <= 0.48 && y >= 0.55 && y <= 0.70)
    const diag = distSeg(x, y, 0.26, 0.38, 0.74, 0.62) <= 0.115
    return topArc || botArc || diag
  })

  return { A, B, C, S }
}

const TEMPLATES = buildTemplates()

function resolveSearchBox(image: RatingPixels, hint?: RatingRegionHint): { x: number; y: number; width: number; height: number } {
  if (
    hint &&
    [hint.x, hint.y, hint.width, hint.height].every(Number.isFinite) &&
    hint.width > 0 &&
    hint.height > 0
  ) {
    const left = Math.max(0, Math.floor(clamp(hint.x, 0, 1) * image.width))
    const top = Math.max(0, Math.floor(clamp(hint.y, 0, 1) * image.height))
    const right = Math.min(image.width, Math.ceil(clamp(hint.x + hint.width, 0, 1) * image.width))
    const bottom = Math.min(image.height, Math.ceil(clamp(hint.y + hint.height, 0, 1) * image.height))
    if (right - left >= 24 && bottom - top >= 24) {
      return { x: left, y: top, width: right - left, height: bottom - top }
    }
  }
  const left = Math.floor(image.width * 0.08)
  const top = Math.floor(image.height * 0.20)
  const right = Math.ceil(image.width * 0.42)
  const bottom = Math.ceil(image.height * 0.58)
  return { x: left, y: top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) }
}

function normalizedGrid(comp: ComponentBox): Float32Array {
  const out = new Float32Array(TW * TH)
  for (let py = 0; py < TH; py++) {
    for (let px = 0; px < TW; px++) {
      const sx0 = Math.floor((px * comp.width) / TW)
      const sx1 = Math.max(sx0 + 1, Math.floor(((px + 1) * comp.width) / TW))
      const sy0 = Math.floor((py * comp.height) / TH)
      const sy1 = Math.max(sy0 + 1, Math.floor(((py + 1) * comp.height) / TH))
      let sum = 0
      let count = 0
      for (let sy = sy0; sy < sy1 && sy < comp.height; sy++) {
        for (let sx = sx0; sx < sx1 && sx < comp.width; sx++) {
          sum += comp.mask[sy * comp.width + sx]
          count++
        }
      }
      out[py * TW + px] = count > 0 ? sum / count : 0
    }
  }
  return out
}

function regionDensity(grid: Float32Array, x0: number, y0: number, x1: number, y1: number): number {
  const px0 = clamp(Math.floor(x0 * TW), 0, TW - 1)
  const px1 = clamp(Math.ceil(x1 * TW), px0 + 1, TW)
  const py0 = clamp(Math.floor(y0 * TH), 0, TH - 1)
  const py1 = clamp(Math.ceil(y1 * TH), py0 + 1, TH)
  let sum = 0
  let count = 0
  for (let y = py0; y < py1; y++) {
    for (let x = px0; x < px1; x++) {
      sum += grid[y * TW + x]
      count++
    }
  }
  return count > 0 ? sum / count : 0
}

/** 统计封闭背景孔洞（4 连通，不触及外扩 1px 边界，且面积占比 >= 1.5%）。 */
function countEnclosedHoles(comp: ComponentBox): Array<{ areaRatio: number; cx: number; cy: number }> {
  const pw = comp.width + 2
  const ph = comp.height + 2
  const visited = new Uint8Array(pw * ph)
  const queue = new Int32Array(pw * ph)
  const isFg = (px: number, py: number): boolean => {
    if (px <= 0 || py <= 0 || px > comp.width || py > comp.height) return false
    return comp.mask[(py - 1) * comp.width + (px - 1)] === 1
  }

  // 从外围 (0,0) 泛洪所有外部背景
  let head = 0, tail = 0
  visited[0] = 1
  queue[tail++] = 0
  while (head < tail) {
    const p = queue[head++]
    const x = p % pw
    const y = Math.floor(p / pw)
    const neighbors = [
      x > 0 ? p - 1 : -1,
      x + 1 < pw ? p + 1 : -1,
      y > 0 ? p - pw : -1,
      y + 1 < ph ? p + pw : -1
    ]
    for (const np of neighbors) {
      if (np < 0 || visited[np]) continue
      const nx = np % pw
      const ny = Math.floor(np / pw)
      if (isFg(nx, ny)) continue
      visited[np] = 1
      queue[tail++] = np
    }
  }

  const holes: Array<{ areaRatio: number; cx: number; cy: number }> = []
  const totalArea = comp.width * comp.height
  for (let py = 1; py <= comp.height; py++) {
    for (let px = 1; px <= comp.width; px++) {
      const start = py * pw + px
      if (visited[start] || isFg(px, py)) continue
      let h = 0, t = 0
      visited[start] = 1
      queue[t++] = start
      let sumX = 0, sumY = 0
      while (h < t) {
        const p = queue[h++]
        const x = p % pw
        const y = Math.floor(p / pw)
        sumX += x - 1
        sumY += y - 1
        const neighbors = [
          x > 0 ? p - 1 : -1,
          x + 1 < pw ? p + 1 : -1,
          y > 0 ? p - pw : -1,
          y + 1 < ph ? p + pw : -1
        ]
        for (const np of neighbors) {
          if (np < 0 || visited[np]) continue
          const nx = np % pw
          const ny = Math.floor(np / pw)
          if (isFg(nx, ny)) continue
          visited[np] = 1
          queue[t++] = np
        }
      }
      const areaRatio = t / totalArea
      if (areaRatio >= 0.015) {
        holes.push({
          areaRatio,
          cx: sumX / t / comp.width,
          cy: sumY / t / comp.height
        })
      }
    }
  }
  return holes.sort((a, b) => a.cy - b.cy)
}

function iouScore(grid: Float32Array, template: Float32Array): number {
  let intersection = 0
  let union = 0
  for (let i = 0; i < grid.length; i++) {
    const a = grid[i] >= 0.45 ? 1 : 0
    const b = template[i] >= 0.5 ? 1 : 0
    if (a && b) intersection++
    if (a || b) union++
  }
  return union > 0 ? intersection / union : 0
}

function classifySingleComponent(comp: ComponentBox): { ranked: GlyphScore[] } | null {
  const aspect = comp.width / comp.height
  if (aspect < 0.35 || aspect > 1.25) return null
  const fill = comp.area / (comp.width * comp.height)
  if (fill < 0.16 || fill > 0.78) return null

  const grid = normalizedGrid(comp)
  const holes = countEnclosedHoles(comp)
  const bottomCenter = regionDensity(grid, 0.36, 0.76, 0.64, 1.0)
  const leftSpine = regionDensity(grid, 0.08, 0.18, 0.30, 0.82)
  const leftWaist = regionDensity(grid, 0.0, 0.42, 0.25, 0.58)
  const leftCorners = (regionDensity(grid, 0.0, 0.06, 0.24, 0.22) + regionDensity(grid, 0.0, 0.78, 0.24, 0.94)) / 2
  const rightMid = regionDensity(grid, 0.68, 0.34, 1.0, 0.66)
  const center = regionDensity(grid, 0.32, 0.38, 0.68, 0.62)
  const topRightGap = regionDensity(grid, 0.70, 0.25, 1.0, 0.44)
  const botLeftGap = regionDensity(grid, 0.0, 0.56, 0.30, 0.76)

  const scores: Record<SingleLetter, number> = {
    A: iouScore(grid, TEMPLATES.A) * 0.55,
    B: iouScore(grid, TEMPLATES.B) * 0.55,
    C: iouScore(grid, TEMPLATES.C) * 0.55,
    S: iouScore(grid, TEMPLATES.S) * 0.55
  }

  // 拓扑与结构硬特征加分（比纯像素 IoU 对衬线/描边字体更稳健）
  if (holes.length === 1 && holes[0].cy < 0.60 && bottomCenter < 0.25) {
    scores.A += 0.42
  } else if (holes.length === 1) {
    // 单孔但不在上方或不开口（如 O/D/0）：不强行判 A
    scores.A += 0.05
  }
  if (holes.length === 2 && holes[0].cy < 0.48 && holes[1].cy > 0.52 && leftSpine > 0.58 && leftWaist >= 0.45 && leftCorners >= 0.30) {
    scores.B += 0.46
  } else if (holes.length >= 2) {
    // 防止数字 8 被误认为 B：8 在腰部内收且左上/左下角为空
    scores.B += (leftSpine > 0.62 && leftWaist >= 0.48) ? 0.20 : -0.35
  }
  if (holes.length === 0 && rightMid < 0.18 && leftSpine > 0.48 && center < 0.20) {
    scores.C += 0.42
  }
  if (holes.length === 0 && center >= 0.24 && topRightGap < 0.32 && botLeftGap < 0.32) {
    scores.S += 0.40
  }

  const ranked = SINGLE_LETTERS
    .map((letter) => ({ letter, score: scores[letter] }))
    .sort((a, b) => b.score - a.score)
  return { ranked }
}

function extractComponents(
  image: RatingPixels,
  box: { x: number; y: number; width: number; height: number },
  threshold: number
): ComponentBox[] {
  const { width: bw, height: bh, x: bx, y: by } = box
  const vals = new Uint8Array(bw * bh)
  const innerSamples: number[] = []
  for (let y = 0; y < bh; y++) {
    for (let x = 0; x < bw; x++) {
      const idx = ((by + y) * image.width + (bx + x)) * 4
      const v = image.data[idx + 3] > 128
        ? Math.max(image.data[idx], image.data[idx + 1], image.data[idx + 2])
        : 0
      vals[y * bw + x] = v
      if (x >= bw * 0.2 && x <= bw * 0.8 && y >= bh * 0.2 && y <= bh * 0.8 && (x % 2 === 0) && (y % 2 === 0)) {
        innerSamples.push(v)
      }
    }
  }
  if (innerSamples.length < 16) return []
  innerSamples.sort((a, b) => a - b)
  const bg = innerSamples[Math.floor(innerSamples.length * 0.25)]
  if (threshold < bg + 55) return []

  const mask = new Uint8Array(bw * bh)
  for (let i = 0; i < vals.length; i++) {
    if (vals[i] >= threshold) mask[i] = 1
  }

  const seen = new Uint8Array(bw * bh)
  const queue = new Int32Array(bw * bh)
  const components: ComponentBox[] = []
  const edgeX = Math.max(2, Math.floor(bw * 0.03))
  const edgeY = Math.max(2, Math.floor(bh * 0.03))

  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || seen[i]) continue
    let head = 0, tail = 0
    queue[tail++] = i
    seen[i] = 1
    let minX = bw, minY = bh, maxX = 0, maxY = 0
    while (head < tail) {
      const p = queue[head++]
      const px = p % bw
      const py = Math.floor(p / bw)
      minX = Math.min(minX, px)
      minY = Math.min(minY, py)
      maxX = Math.max(maxX, px)
      maxY = Math.max(maxY, py)
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const nx = px + dx, ny = py + dy
          if (nx < 0 || ny < 0 || nx >= bw || ny >= bh) continue
          const ni = ny * bw + nx
          if (mask[ni] && !seen[ni]) {
            seen[ni] = 1
            queue[tail++] = ni
          }
        }
      }
    }

    const cw = maxX - minX + 1
    const ch = maxY - minY + 1
    if (cw < 8 || ch < Math.max(14, bh * 0.16) || tail < bw * bh * 0.004) continue
    // 剔除贴边组件或覆盖全框的菱形外框
    if (minX <= edgeX || minY <= edgeY || maxX >= bw - 1 - edgeX || maxY >= bh - 1 - edgeY) {
      if (ch > bh * 0.68 || cw > bw * 0.68) continue
    }
    const compMask = new Uint8Array(cw * ch)
    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        compMask[y * cw + x] = mask[(minY + y) * bw + (minX + x)]
      }
    }
    const comp: ComponentBox = { x: minX, y: minY, width: cw, height: ch, area: tail, mask: compMask }
    const grid = normalizedGrid(comp)
    // 空心菱形外框过滤：外框高大且中心几乎空心、总填充很低
    if (ch > bh * 0.62 && cw / ch >= 0.8 && regionDensity(grid, 0.34, 0.34, 0.66, 0.66) < 0.08 && tail / (cw * ch) < 0.22) {
      continue
    }
    components.push(comp)
  }

  return components.sort((a, b) => b.area - a.area)
}

function classifyAtThreshold(
  image: RatingPixels,
  box: { x: number; y: number; width: number; height: number },
  threshold: number
): { label: RatingLabel; confidence: number } | null {
  const comps = extractComponents(image, box, threshold)
  if (!comps.length) return null

  const primary = comps[0]
  // 1) 尝试多字形横向并排（SS / SSS）
  const row = comps
    .filter((c) => {
      const cy = c.y + c.height / 2
      const pcy = primary.y + primary.height / 2
      return Math.abs(c.height - primary.height) <= primary.height * 0.28
        && Math.abs(cy - pcy) <= primary.height * 0.25
        && c.width / c.height >= 0.35
        && c.width / c.height <= 0.95
    })
    .sort((a, b) => a.x - b.x)

  if (row.length === 2 || row.length === 3) {
    let contiguous = true
    for (let i = 1; i < row.length; i++) {
      const gap = row[i].x - (row[i - 1].x + row[i - 1].width)
      if (gap < -4 || gap > primary.height * 0.55) {
        contiguous = false
        break
      }
    }
    if (contiguous) {
      const classified = row.map((c) => classifySingleComponent(c))
      if (classified.every((r) => r && r.ranked[0].letter === 'S' && r.ranked[0].score >= 0.58)) {
        const avgScore = classified.reduce((sum, r) => sum + (r?.ranked[0].score ?? 0), 0) / row.length
        return { label: row.length === 3 ? 'SSS' : 'SS', confidence: avgScore }
      }
    }
  }

  // 2) 单个大字母（S / A / B / C）
  const single = classifySingleComponent(primary)
  if (!single) return null
  const best = single.ranked[0]
  const runner = single.ranked[1]
  if (best.score < 0.62 || best.score - runner.score < 0.10) return null
  return { label: best.letter, confidence: best.score }
}

/**
 * 从截图像素中直接识别对局评级（SSS / SS / S / A / B / C）。
 * 用于补足 Windows OCR 对发光艺术字、蓝色 B / 紫色 / 空心金边 A 的漏识。
 */
export function recognizeRatingPixels(
  image: RatingPixels,
  regionHint?: RatingRegionHint
): { rating: RatingLabel; confidence: number } | null {
  if (
    !Number.isInteger(image.width) ||
    !Number.isInteger(image.height) ||
    image.width <= 0 ||
    image.height <= 0 ||
    image.data.length !== image.width * image.height * 4
  ) {
    return null
  }
  const box = resolveSearchBox(image, regionHint)
  const votes = new Map<RatingLabel, { count: number; totalConf: number; maxConf: number }>()
  for (const threshold of [220, 205, 188, 170, 152]) {
    const hit = classifyAtThreshold(image, box, threshold)
    if (!hit) continue
    const prev = votes.get(hit.label) ?? { count: 0, totalConf: 0, maxConf: 0 }
    prev.count += 1
    prev.totalConf += hit.confidence
    prev.maxConf = Math.max(prev.maxConf, hit.confidence)
    votes.set(hit.label, prev)
  }
  if (votes.size === 0) return null
  const sorted = [...votes.entries()].sort((a, b) => b[1].count - a[1].count || b[1].totalConf - a[1].totalConf)
  const [bestLabel, bestStat] = sorted[0]
  const runner = sorted[1]
  // 若多个不同评级票数接近，宁可留空也不猜
  if (runner && runner[1].count >= bestStat.count) return null
  if (bestStat.count === 1 && bestStat.maxConf < 0.70) return null
  return { rating: bestLabel, confidence: Number(bestStat.maxConf.toFixed(4)) }
}
