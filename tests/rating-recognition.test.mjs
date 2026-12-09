import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import zlib from 'node:zlib'
import { recognizeRatingPixels } from '../src/main/ratingRecognition.ts'

function readPngRgba(file) {
  const buf = fs.readFileSync(file)
  let pos = 8, w = 0, h = 0, colorType = 0
  const idats = []
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos)
    const type = buf.toString('ascii', pos + 4, pos + 8)
    const data = buf.subarray(pos + 8, pos + 8 + len)
    if (type === 'IHDR') {
      w = data.readUInt32BE(0)
      h = data.readUInt32BE(4)
      colorType = data[9]
    } else if (type === 'IDAT') {
      idats.push(data)
    } else if (type === 'IEND') {
      break
    }
    pos += 12 + len
  }
  const raw = zlib.inflateSync(Buffer.concat(idats))
  const bpp = colorType === 6 ? 4 : 3
  const stride = w * bpp
  const px = Buffer.alloc(w * h * bpp)
  const paeth = (a, b, c) => {
    const p = a + b - c
    const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
    return pa <= pb && pa <= pc ? a : pb <= pc ? b : c
  }
  for (let y = 0; y < h; y++) {
    const filter = raw[y * (stride + 1)]
    const rowIn = y * (stride + 1) + 1
    const rowOut = y * stride
    for (let i = 0; i < stride; i++) {
      const x = raw[rowIn + i]
      const a = i >= bpp ? px[rowOut + i - bpp] : 0
      const b = y > 0 ? px[rowOut - stride + i] : 0
      const c = (y > 0 && i >= bpp) ? px[rowOut - stride + i - bpp] : 0
      px[rowOut + i] = (filter === 1 ? x + a : filter === 2 ? x + b : filter === 3 ? x + ((a + b) >> 1) : filter === 4 ? x + paeth(a, b, c) : x) & 255
    }
  }
  const rgba = new Uint8Array(w * h * 4)
  for (let i = 0, j = 0; i < px.length; i += bpp, j += 4) {
    rgba[j] = px[i]
    rgba[j + 1] = px[i + 1]
    rgba[j + 2] = px[i + 2]
    rgba[j + 3] = bpp === 4 ? px[i + 3] : 255
  }
  return { width: w, height: h, data: rgba }
}

function makeCanvas(width = 600, height = 400, bg = [40, 35, 28]) {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = bg[0]
    data[i * 4 + 1] = bg[1]
    data[i * 4 + 2] = bg[2]
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}

function paint(canvas, x0, y0, w, h, rgb, predicate) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (!predicate(x / w, y / h)) continue
      const px = Math.round(x0 + x), py = Math.round(y0 + y)
      if (px < 0 || py < 0 || px >= canvas.width || py >= canvas.height) continue
      const idx = (py * canvas.width + px) * 4
      canvas.data[idx] = rgb[0]
      canvas.data[idx + 1] = rgb[1]
      canvas.data[idx + 2] = rgb[2]
      canvas.data[idx + 3] = 255
    }
  }
}

const distSeg = (x, y, ax, ay, bx, by) => {
  const vx = bx - ax, vy = by - ay
  const len2 = vx * vx + vy * vy
  const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / len2)) : 0
  return Math.hypot(x - (ax + t * vx), y - (ay + t * vy))
}

const drawS = (x, y) => {
  const top = Math.hypot((x - 0.50) / 0.40, (y - 0.28) / 0.22) <= 1 && Math.hypot((x - 0.50) / 0.20, (y - 0.28) / 0.10) >= 1 && !(x >= 0.52 && y >= 0.30 && y <= 0.45)
  const bot = Math.hypot((x - 0.50) / 0.42, (y - 0.72) / 0.22) <= 1 && Math.hypot((x - 0.50) / 0.22, (y - 0.72) / 0.10) >= 1 && !(x <= 0.48 && y >= 0.55 && y <= 0.70)
  const mid = distSeg(x, y, 0.26, 0.38, 0.74, 0.62) <= 0.115
  return top || bot || mid
}

const drawA = (x, y) => distSeg(x, y, 0.50, 0.08, 0.14, 0.92) <= 0.11 || distSeg(x, y, 0.50, 0.08, 0.86, 0.92) <= 0.11 || (x >= 0.26 && x <= 0.74 && y >= 0.58 && y <= 0.72)

const drawB = (x, y) => (x >= 0.10 && x <= 0.30 && y >= 0.06 && y <= 0.94)
  || (x >= 0.10 && x <= 0.68 && y >= 0.06 && y <= 0.20)
  || (x >= 0.10 && x <= 0.72 && y >= 0.43 && y <= 0.56)
  || (x >= 0.10 && x <= 0.72 && y >= 0.80 && y <= 0.94)
  || (Math.hypot((x - 0.60) / 0.26, (y - 0.28) / 0.22) <= 1 && Math.hypot((x - 0.56) / 0.12, (y - 0.28) / 0.10) >= 1 && x >= 0.46)
  || (Math.hypot((x - 0.62) / 0.28, (y - 0.71) / 0.23) <= 1 && Math.hypot((x - 0.58) / 0.13, (y - 0.71) / 0.11) >= 1 && x >= 0.46)

const drawC = (x, y) => Math.hypot((x - 0.54) / 0.44, (y - 0.50) / 0.44) <= 1 && Math.hypot((x - 0.56) / 0.24, (y - 0.50) / 0.26) >= 1 && !(x >= 0.62 && y >= 0.30 && y <= 0.70)

test('真实对局记录截图可准确识别大评级 A', () => {
  const realShot = readPngRgba('public/assets/aistudio/_____2026-12-04_130055_9b5743a7.png')
  const hit = recognizeRatingPixels(realShot)
  assert.ok(hit, '应能识别出真实截图上的 A 评级')
  assert.equal(hit.rating, 'A')
  assert.ok(hit.confidence >= 0.8)
})

test('支持金色 S/SS/SSS、紫色 A、蓝色 B、绿色 C 评级，即使外圈有菱形边框', () => {
  const hint = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
  const cases = [
    { label: 'A', color: [230, 198, 94], draw: (c) => paint(c, 255, 135, 90, 110, [230, 198, 94], drawA) },
    { label: 'B', color: [85, 175, 255], draw: (c) => paint(c, 260, 135, 80, 110, [85, 175, 255], drawB) },
    { label: 'C', color: [110, 220, 145], draw: (c) => paint(c, 260, 135, 85, 110, [110, 220, 145], drawC) },
    { label: 'S', color: [245, 215, 115], draw: (c) => paint(c, 260, 135, 80, 110, [245, 215, 115], drawS) },
    {
      label: 'SS',
      draw: (c) => {
        paint(c, 210, 135, 76, 110, [250, 222, 125], drawS)
        paint(c, 305, 135, 76, 110, [250, 222, 125], drawS)
      }
    },
    {
      label: 'SSS',
      draw: (c) => {
        paint(c, 165, 135, 72, 110, [255, 232, 140], drawS)
        paint(c, 255, 135, 72, 110, [255, 232, 140], drawS)
        paint(c, 345, 135, 72, 110, [255, 232, 140], drawS)
      }
    }
  ]

  for (const item of cases) {
    const canvas = makeCanvas(600, 400)
    // 画一圈菱形边框干扰（高对比度，且在中心留白）
    paint(canvas, 120, 45, 360, 310, [185, 155, 85], (x, y) => {
      const d = Math.abs(x - 0.5) + Math.abs(y - 0.5)
      return d >= 0.45 && d <= 0.49
    })
    item.draw(canvas)
    const hit = recognizeRatingPixels(canvas, hint)
    assert.ok(hit, `应识别出 ${item.label}`)
    assert.equal(hit.rating, item.label)
  }
})

test('纯空菱形边框或数字 8 不应误判为评级', () => {
  const hint = { x: 0.1, y: 0.1, width: 0.8, height: 0.8 }
  const emptyDiamond = makeCanvas(600, 400)
  paint(emptyDiamond, 120, 45, 360, 310, [210, 180, 95], (x, y) => {
    const d = Math.abs(x - 0.5) + Math.abs(y - 0.5)
    return d >= 0.45 && d <= 0.49
  })
  assert.equal(recognizeRatingPixels(emptyDiamond, hint), null)

  // 数字 8（双环无左侧直竖脊）不应被误认成 B
  const eight = makeCanvas(600, 400)
  paint(eight, 260, 135, 80, 110, [240, 240, 240], (x, y) => {
    const top = Math.hypot((x - 0.50) / 0.36, (y - 0.29) / 0.23) <= 1 && Math.hypot((x - 0.50) / 0.18, (y - 0.29) / 0.11) >= 1
    const bot = Math.hypot((x - 0.50) / 0.38, (y - 0.71) / 0.23) <= 1 && Math.hypot((x - 0.50) / 0.19, (y - 0.71) / 0.11) >= 1
    return top || bot
  })
  const eightHit = recognizeRatingPixels(eight, hint)
  assert.notEqual(eightHit?.rating, 'B')
})
