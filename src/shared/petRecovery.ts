export type PetWebglPhase = 'healthy' | 'lost-waiting' | 'fallback'

export interface WebglRecoveryState {
  phase: PetWebglPhase
  /** 最近窗口期内发生上下文丢失/致命错误的时间戳（毫秒） */
  lossTimestamps: number[]
  /** 当前恢复周期已重建 WebGLRenderer 的次数 */
  rebuildAttempts: number
  /** 进入降级态的时间戳（用于后续冷却判断） */
  fallbackAt: number | null
  /** 降级原因 */
  reason: string | null
}

export interface WebglRecoveryConfig {
  /** 判断为频繁抖动的时间窗口（毫秒） */
  windowMs?: number
  /** 窗口内累计失活达到该次数则直接停用 3D，避免继续争抢显存 */
  maxLossesInWindow?: number
  /** 允许自动重建 WebGL 的最多次数（仅在非频繁抖动时尝试） */
  maxRebuildAttempts?: number
}

export interface WebglRecoveryDecision {
  state: WebglRecoveryState
  action: 'wait-restore' | 'rebuild' | 'fallback' | 'none'
  /** 是否属于高频显存不足/驱动重置 */
  chronic: boolean
}

const DEFAULT_WEBGL_WINDOW_MS = 60_000
const DEFAULT_MAX_LOSSES = 3
const DEFAULT_MAX_REBUILDS = 1

export function createInitialWebglRecoveryState(): WebglRecoveryState {
  return {
    phase: 'healthy',
    lossTimestamps: [],
    rebuildAttempts: 0,
    fallbackAt: null,
    reason: null
  }
}

function pruneTimestamps(timestamps: readonly number[], now: number, windowMs: number): number[] {
  const cutoff = now - windowMs
  return timestamps.filter((t) => Number.isFinite(t) && t >= cutoff && t <= now + 1000)
}

export function onWebglContextLost(
  state: WebglRecoveryState,
  now: number,
  config: WebglRecoveryConfig = {}
): WebglRecoveryDecision {
  const windowMs = config.windowMs ?? DEFAULT_WEBGL_WINDOW_MS
  const maxLosses = config.maxLossesInWindow ?? DEFAULT_MAX_LOSSES
  const recent = [...pruneTimestamps(state.lossTimestamps, now, windowMs), now]
  const chronic = recent.length >= maxLosses
  if (chronic) {
    return {
      chronic: true,
      action: 'fallback',
      state: {
        phase: 'fallback',
        lossTimestamps: recent,
        rebuildAttempts: state.rebuildAttempts,
        fallbackAt: now,
        reason: 'chronic-context-loss'
      }
    }
  }
  return {
    chronic: false,
    action: 'wait-restore',
    state: {
      ...state,
      phase: 'lost-waiting',
      lossTimestamps: recent,
      reason: 'context-lost'
    }
  }
}

export function onWebglRestoreTimeout(
  state: WebglRecoveryState,
  now: number,
  config: WebglRecoveryConfig = {}
): WebglRecoveryDecision {
  if (state.phase !== 'lost-waiting') {
    return { state, action: 'none', chronic: false }
  }
  const windowMs = config.windowMs ?? DEFAULT_WEBGL_WINDOW_MS
  const maxLosses = config.maxLossesInWindow ?? DEFAULT_MAX_LOSSES
  const maxRebuilds = config.maxRebuildAttempts ?? DEFAULT_MAX_REBUILDS
  const recent = pruneTimestamps(state.lossTimestamps, now, windowMs)
  const chronic = recent.length >= maxLosses

  if (!chronic && state.rebuildAttempts < maxRebuilds) {
    return {
      chronic: false,
      action: 'rebuild',
      state: {
        ...state,
        phase: 'lost-waiting',
        lossTimestamps: recent,
        rebuildAttempts: state.rebuildAttempts + 1,
        reason: 'restore-timeout-rebuild'
      }
    }
  }

  return {
    chronic,
    action: 'fallback',
    state: {
      phase: 'fallback',
      lossTimestamps: recent,
      rebuildAttempts: state.rebuildAttempts,
      fallbackAt: now,
      reason: chronic ? 'chronic-context-loss' : 'restore-timeout'
    }
  }
}

export function onWebglContextRestored(state: WebglRecoveryState): WebglRecoveryState {
  return {
    ...state,
    phase: 'healthy',
    rebuildAttempts: 0,
    fallbackAt: null,
    reason: null
  }
}

export function onWebglFatalError(
  state: WebglRecoveryState,
  now: number,
  reason: string,
  config: WebglRecoveryConfig = {}
): WebglRecoveryDecision {
  const windowMs = config.windowMs ?? DEFAULT_WEBGL_WINDOW_MS
  const recent = [...pruneTimestamps(state.lossTimestamps, now, windowMs), now]
  return {
    chronic: recent.length >= (config.maxLossesInWindow ?? DEFAULT_MAX_LOSSES),
    action: 'fallback',
    state: {
      phase: 'fallback',
      lossTimestamps: recent,
      rebuildAttempts: state.rebuildAttempts,
      fallbackAt: now,
      reason: reason || 'fatal-webgl-error'
    }
  }
}

export function resetWebglRecoveryForRetry(state: WebglRecoveryState): WebglRecoveryState {
  return {
    ...state,
    phase: 'healthy',
    rebuildAttempts: 0,
    fallbackAt: null,
    reason: null
  }
}

/** 结合当前硬件/渲染器特征决定内存更友好的 WebGL 参数。 */
export function chooseWebglSettings(options: {
  devicePixelRatio?: number
  isSoftwareRenderer?: boolean
  lowMemoryRetry?: boolean
}): {
  antialias: boolean
  alpha: true
  stencil: false
  depth: true
  powerPreference: 'default' | 'low-power'
  pixelRatio: number
} {
  const dpr = Number.isFinite(options.devicePixelRatio) && (options.devicePixelRatio ?? 0) > 0
    ? options.devicePixelRatio!
    : 1
  if (options.lowMemoryRetry || options.isSoftwareRenderer) {
    return {
      alpha: true,
      antialias: false,
      stencil: false,
      depth: true,
      powerPreference: 'low-power',
      pixelRatio: 1
    }
  }
  return {
    alpha: true,
    antialias: true,
    stencil: false,
    depth: true,
    powerPreference: 'default',
    // 高分屏上限 1.5：桌宠仅 176×212，既保持清晰又比 2.0 省下约 44% 显存与填充带宽
    pixelRatio: Math.min(dpr, 1.5)
  }
}

export function isSoftwareGlRendererString(rendererString: string | null | undefined): boolean {
  if (!rendererString) return false
  return /swiftshader|llvmpipe|softpipe|software|microsoft basic render/i.test(rendererString)
}

export type ProcessCrashAction = 'ignore' | 'reload' | 'reload-safe-2d' | 'cooldown-safe-2d'

export interface ProcessCrashDecision {
  action: ProcessCrashAction
  delayMs: number
  nextTimestamps: number[]
}

/**
 * 渲染进程崩溃 / OOM 自愈策略（按滑动时间窗计数，避免刚 load 就又崩导致的死循环）。
 */
export function decideProcessCrashRecovery(input: {
  reason: string
  now: number
  recentTimestamps: readonly number[]
  windowMs?: number
  maxFastRetries?: number
}): ProcessCrashDecision {
  if (input.reason === 'clean-exit') {
    return { action: 'ignore', delayMs: 0, nextTimestamps: [...input.recentTimestamps] }
  }
  const windowMs = input.windowMs ?? 60_000
  const maxFastRetries = input.maxFastRetries ?? 3
  const nextTimestamps = [...pruneTimestamps(input.recentTimestamps, input.now, windowMs), input.now]
  const count = nextTimestamps.length

  if (count > maxFastRetries) {
    // 不永久放弃桌宠：等待内存缓和后以轻量 2D 安全模式拉起
    return {
      action: 'cooldown-safe-2d',
      delayMs: 15_000,
      nextTimestamps
    }
  }

  const delayMs = 600 * 2 ** (count - 1)
  if (input.reason === 'oom' || count >= 2) {
    return {
      action: 'reload-safe-2d',
      delayMs,
      nextTimestamps
    }
  }

  return {
    action: 'reload',
    delayMs,
    nextTimestamps
  }
}
