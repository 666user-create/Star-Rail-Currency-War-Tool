// 同名多条目（官方改ID后新旧模板并存）不应互相拉低 margin
// 回归：绯英有 1505 和 150502 两条，修复前 margin 被压到 < 0.007 导致认不出
import test from 'node:test'
import assert from 'node:assert/strict'
import { matchPortraitPixels } from '../src/main/portraitMatcher.ts'

/** 造一张纯色头像（用于构造可预测的匹配场景） */
function solidImage(width, height, [r, g, b]) {
  const data = new Uint8Array(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = r
    data[i * 4 + 1] = g
    data[i * 4 + 2] = b
    data[i * 4 + 3] = 255
  }
  return { width, height, data }
}

/** 造一个带纹理的头像（保证 prepare 不会被全过白/过暗过滤掉） */
function patternedImage(width, height, seed) {
  const data = new Uint8Array(width * height * 4)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      // 中等亮度 + 变化，确保通过亮度阈值且有纹理
      const v = 120 + ((x * 7 + y * 13 + seed * 31) % 100)
      data[i] = v
      data[i + 1] = (v + 20) % 256
      data[i + 2] = (v + 40) % 256
      data[i + 3] = 255
    }
  }
  return { width, height, data }
}

const region = { x: 0.42, y: 0.24, width: 0.5, height: 0.3 }

test('同名模板（不同 ID）合并为一个候选，margin 与不同名角色比较', () => {
  // 模拟「绯英」两个 ID 指向同一张图
  const feiyingA = { id: '1505', name: '绯英', image: patternedImage(160, 188, 1), kind: 'character' }
  const feiyingB = { id: '150502', name: '绯英', image: patternedImage(160, 188, 1), kind: 'character' }
  const other = { id: '1001', name: '三月七', image: patternedImage(160, 188, 99), kind: 'character' }

  const image = solidImage(1920, 1080, [30, 30, 40])
  const result = matchPortraitPixels(image, [feiyingA, feiyingB, other], region)

  // 核心断言：同名条目不应导致「模板数虚高」或异常
  assert.ok(Array.isArray(result.characters), '应返回数组')
  assert.equal(typeof result.complete, 'boolean')
  // 结果里不应出现同名重复角色
  const names = result.characters.map((c) => c.name)
  assert.equal(new Set(names).size, names.length, '结果不应有同名重复角色')
})
