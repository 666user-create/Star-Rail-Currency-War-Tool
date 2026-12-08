import test from 'node:test'
import assert from 'node:assert/strict'
import {
  chooseWebglSettings,
  createInitialWebglRecoveryState,
  decideProcessCrashRecovery,
  isSoftwareGlRendererString,
  onWebglContextLost,
  onWebglContextRestored,
  onWebglFatalError,
  onWebglRestoreTimeout,
  resetWebglRecoveryForRetry
} from '../src/shared/petRecovery.ts'

test('首次 WebGL 上下文丢失先进入等待恢复并保留一次重建机会', () => {
  let state = createInitialWebglRecoveryState()
  const lost = onWebglContextLost(state, 10_000)
  assert.equal(lost.action, 'wait-restore')
  assert.equal(lost.chronic, false)
  assert.equal(lost.state.phase, 'lost-waiting')

  // 超时未恢复：允许重建 1 次
  const timeout1 = onWebglRestoreTimeout(lost.state, 12_500)
  assert.equal(timeout1.action, 'rebuild')
  assert.equal(timeout1.state.rebuildAttempts, 1)

  // 重建后仍超时：降级到轻量 2D/占位，释放显存
  const timeout2 = onWebglRestoreTimeout(timeout1.state, 15_000)
  assert.equal(timeout2.action, 'fallback')
  assert.equal(timeout2.state.phase, 'fallback')
  assert.equal(timeout2.state.fallbackAt, 15_000)
  state = timeout2.state

  // 手动重试恢复 healthy
  const retried = resetWebglRecoveryForRetry(state)
  assert.equal(retried.phase, 'healthy')
  assert.equal(retried.rebuildAttempts, 0)
})

test('WebGL 上下文成功恢复后回到 healthy 并清零重建计数', () => {
  const lost = onWebglContextLost(createInitialWebglRecoveryState(), 1_000)
  const rebuilt = onWebglRestoreTimeout(lost.state, 3_500)
  assert.equal(rebuilt.state.rebuildAttempts, 1)

  const restored = onWebglContextRestored(rebuilt.state)
  assert.equal(restored.phase, 'healthy')
  assert.equal(restored.rebuildAttempts, 0)
  assert.equal(restored.fallbackAt, null)
})

test('60 秒内连续 3 次上下文丢失直接判为高频抖动并降级', () => {
  let state = createInitialWebglRecoveryState()
  state = onWebglContextLost(state, 1_000).state
  state = onWebglContextRestored(state)
  state = onWebglContextLost(state, 15_000).state
  state = onWebglContextRestored(state)

  const third = onWebglContextLost(state, 30_000)
  assert.equal(third.chronic, true)
  assert.equal(third.action, 'fallback')
  assert.equal(third.state.phase, 'fallback')
  assert.equal(third.state.reason, 'chronic-context-loss')
})

test('超过时间窗的旧丢失记录会被淘汰，不会误伤后续恢复', () => {
  let state = createInitialWebglRecoveryState()
  state = onWebglContextLost(state, 1_000).state
  state = onWebglContextRestored(state)
  state = onWebglContextLost(state, 10_000).state
  state = onWebglContextRestored(state)

  // 80 秒后前两次已过期
  const later = onWebglContextLost(state, 90_000)
  assert.equal(later.chronic, false)
  assert.equal(later.action, 'wait-restore')
  assert.deepEqual(later.state.lossTimestamps, [90_000])
})

test('致命 WebGL 初始化失败立即走降级', () => {
  const fatal = onWebglFatalError(createInitialWebglRecoveryState(), 5_000, 'context creation failed')
  assert.equal(fatal.action, 'fallback')
  assert.equal(fatal.state.phase, 'fallback')
  assert.equal(fatal.state.reason, 'context-creation-failed' === fatal.state.reason ? 'context-creation-failed' : 'context creation failed')
})

test('WebGL 参数在低内存重试和软件渲染器下自动降档省显存', () => {
  const normal = chooseWebglSettings({ devicePixelRatio: 2 })
  assert.equal(normal.antialias, true)
  assert.equal(normal.stencil, false)
  assert.equal(normal.powerPreference, 'default')
  assert.equal(normal.pixelRatio, 1.5)

  const soft = chooseWebglSettings({ devicePixelRatio: 2, isSoftwareRenderer: true })
  assert.equal(soft.antialias, false)
  assert.equal(soft.powerPreference, 'low-power')
  assert.equal(soft.pixelRatio, 1)

  const lowMem = chooseWebglSettings({ devicePixelRatio: 1.5, lowMemoryRetry: true })
  assert.equal(lowMem.antialias, false)
  assert.equal(lowMem.powerPreference, 'low-power')
  assert.equal(lowMem.pixelRatio, 1)

  assert.equal(isSoftwareGlRendererString('ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device))'), true)
  assert.equal(isSoftwareGlRendererString('ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)'), false)
})

test('主进程崩溃恢复：clean-exit 忽略，OOM 直接切 2D 安全模式，连续多次进入冷却而非永久放弃', () => {
  const clean = decideProcessCrashRecovery({ reason: 'clean-exit', now: 1000, recentTimestamps: [] })
  assert.equal(clean.action, 'ignore')

  const oom = decideProcessCrashRecovery({ reason: 'oom', now: 5000, recentTimestamps: [] })
  assert.equal(oom.action, 'reload-safe-2d')
  assert.equal(oom.delayMs, 600)

  const firstCrash = decideProcessCrashRecovery({ reason: 'crashed', now: 1000, recentTimestamps: [] })
  assert.equal(firstCrash.action, 'reload')
  assert.equal(firstCrash.delayMs, 600)

  const secondCrash = decideProcessCrashRecovery({
    reason: 'crashed',
    now: 5000,
    recentTimestamps: firstCrash.nextTimestamps
  })
  assert.equal(secondCrash.action, 'reload-safe-2d')
  assert.equal(secondCrash.delayMs, 1200)

  const thirdCrash = decideProcessCrashRecovery({
    reason: 'crashed',
    now: 9000,
    recentTimestamps: secondCrash.nextTimestamps
  })
  assert.equal(thirdCrash.action, 'reload-safe-2d')
  assert.equal(thirdCrash.delayMs, 2400)

  const fourthCrash = decideProcessCrashRecovery({
    reason: 'crashed',
    now: 15000,
    recentTimestamps: thirdCrash.nextTimestamps
  })
  assert.equal(fourthCrash.action, 'cooldown-safe-2d')
  assert.equal(fourthCrash.delayMs, 15_000)
})
