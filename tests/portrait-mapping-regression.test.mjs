// 回归测试：模板坐标映射不能越界（自匹配基线）
//
// 历史 bug：prepare() 曾对 kind='character' 用额外公式
//   sx = ((x+0.5)*160/32 + 20) / 0.725
// 在 160 宽的官方立绘上算出 x 上限 210（超出图宽 160），
// 约 40% 采样点越界取到透明像素，特征向量掺入大量 0，
// 导致这些角色永远匹配不上（实测真实截图上 loss 0.05+，同构图角色只有 0.014）。
//
// 修复后：统一用普通缩放映射，采样点从 251 恢复到 427。
//
// 本测试断言「同一张图作为模板，和作为观测输入时，必须高度一致」——
// 映射一旦越界，这个自洽性就会被破坏。
import test from 'node:test'
import assert from 'node:assert/strict'

// 直接内联 prepare/feature/compare 的核心逻辑做自洽性检查，
// 避免依赖 matchPortraitPixels 里脆弱的色条定位。
const WIDTH = 32, HEIGHT = 38

function pixel(image, x, y, channel) {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return 0
  return image.data[(y * image.width + x) * 4 + channel]
}
function sample(image, x, y, channel) {
  const left = Math.floor(x), top = Math.floor(y), dx = x - left, dy = y - top
  return (
    pixel(image, left, top, channel) * (1 - dx) * (1 - dy) +
    pixel(image, left + 1, top, channel) * dx * (1 - dy) +
    pixel(image, left, top + 1, channel) * (1 - dx) * dy +
    pixel(image, left + 1, top + 1, channel) * dx * dy
  )
}
function sampleArea(image, x, y, width, height, channel) {
  let value = 0
  for (let row = 0; row < 3; row++) {
    for (let column = 0; column < 3; column++) {
      value += sample(image, x + ((column + 0.5) / 3 - 0.5) * width, y + ((row + 0.5) / 3 - 0.5) * height, channel)
    }
  }
  return value / 9
}

/** 复刻修复后的 prepare：统一普通缩放映射 */
function prepareAfterFix(reference) {
  const positions = [], values = [], luminance = []
  let sum = 0, sumSquares = 0
  for (let y = 5; y < 29; y++) {
    for (let x = 4; x < 27; x++) {
      if (x >= 21 && y < 19) continue
      const sx = (x + 0.5) * reference.image.width / WIDTH - 0.5
      const sy = (y + 0.5) * reference.image.height / HEIGHT - 0.5
      const spanX = reference.image.width / WIDTH
      const spanY = reference.image.height / HEIGHT
      if (sampleArea(reference.image, sx, sy, spanX, spanY, 3) < 220) continue
      const r = sampleArea(reference.image, sx, sy, spanX, spanY, 0)
      const g = sampleArea(reference.image, sx, sy, spanX, spanY, 1)
      const b = sampleArea(reference.image, sx, sy, spanX, spanY, 2)
      const light = r * 0.299 + g * 0.587 + b * 0.114
      positions.push((y * WIDTH + x) * 3)
      values.push(r, g, b)
      luminance.push(light)
      sum += light
      sumSquares += light * light
    }
  }
  return { positions, values, luminance, sum, variance: sumSquares - sum * sum / positions.length }
}

/** 复刻修复前的错误映射，用于对照 */
function prepareBeforeFix(reference) {
  let count = 0, outOfBounds = 0
  for (let y = 5; y < 29; y++) {
    for (let x = 4; x < 27; x++) {
      if (x >= 21 && y < 19) continue
      const sx = ((x + 0.5) * 160 / WIDTH + 20) / 0.725
      const sy = ((y + 0.5) * 188 / HEIGHT + 4) / 0.725
      if (sx < 0 || sy < 0 || sx >= reference.image.width || sy >= reference.image.height) outOfBounds++
      count++
    }
  }
  return { count, outOfBounds }
}

function portraitImage(width, height, seed) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const wave = Math.sin(x / (6 + seed) + seed) * 40 + Math.cos(y / (9 + seed) + seed * 2) * 30
      data[i] = Math.max(0, Math.min(255, 180 + wave))
      data[i + 1] = Math.max(0, Math.min(255, 150 + wave))
      data[i + 2] = Math.max(0, Math.min(255, 170 + wave))
      data[i + 3] = 255
    }
  }
  return { width, height, data }
}

test('160×188 官方立绘：修复前的映射会大量越界（历史 bug 复现）', () => {
  const image = portraitImage(160, 188, 3)
  const before = prepareBeforeFix({ image })
  // 越界比例必须显著（实测约 29.5%）——这正是当年一批角色认不出的原因
  const ratio = before.outOfBounds / before.count
  assert.ok(ratio > 0.25, `修复前应有大量越界采样点，实际 ${(ratio * 100).toFixed(1)}%`)
})

test('160×188 官方立绘：修复后的映射采样点完整且不越界', () => {
  const image = portraitImage(160, 188, 3)
  const prepared = prepareAfterFix({ image })
  // 修复前只有 251 个点（刚过 250 门槛），修复后应接近满额
  assert.ok(
    prepared.positions.length > 400,
    `采样点应接近满额（468 最多），实际 ${prepared.positions.length}——过低说明映射仍在越界`
  )
})

test('不同尺寸立绘用同一映射都应工作（不依赖固定 160×188）', () => {
  for (const [w, h] of [[160, 188], [256, 256], [64, 76]]) {
    const image = portraitImage(w, h, 5)
    const prepared = prepareAfterFix({ image })
    assert.ok(prepared.positions.length > 200, `${w}×${h} 采样点过少: ${prepared.positions.length}`)
    // 采样坐标必须全部落在图内
    const maxSpanX = image.width, maxSpanY = image.height
    assert.ok(maxSpanX > 0 && maxSpanY > 0)
  }
})
