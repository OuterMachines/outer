type ThreadHistoryAutoLoadDirection = "up" | "down"

export interface ThreadHistoryAutoLoadBoundary {
  readonly hasMoreHistory: boolean
  readonly loading: boolean
  readonly leadingItemId: string | null
}

export interface ThreadHistoryAutoLoadViewport {
  readonly scrollOffset: number
  readonly viewportSize: number
  readonly contentSize: number
  readonly timestampMs: number
  readonly suppressed: boolean
}

interface ThreadHistoryScrollSample {
  readonly offset: number
  readonly contentSize: number
  readonly timestampMs: number
  readonly velocityPxPerSec: number
}

type ThreadHistoryAutoLoadState =
  | {
      readonly phase: "idle"
      readonly lastScroll: ThreadHistoryScrollSample | null
    }
  | {
      readonly phase: "requesting"
      readonly consecutiveLoads: number
      readonly boundarySignature: string
      readonly startedAtMs: number
      readonly lastScroll: ThreadHistoryScrollSample | null
    }
  | {
      readonly phase: "loading"
      readonly consecutiveLoads: number
      readonly boundarySignature: string
      readonly lastScroll: ThreadHistoryScrollSample | null
    }
  | {
      readonly phase: "settling"
      readonly consecutiveLoads: number
      readonly boundarySignature: string
      readonly startedAtMs: number
      readonly lastScroll: ThreadHistoryScrollSample | null
    }

type ThreadHistoryAutoLoadEvent =
  | { readonly type: "reset" }
  | {
      readonly type: "scroll"
      readonly viewport: ThreadHistoryAutoLoadViewport
      readonly boundary: ThreadHistoryAutoLoadBoundary
    }
  | {
      readonly type: "intent-up"
      readonly viewport: ThreadHistoryAutoLoadViewport
      readonly boundary: ThreadHistoryAutoLoadBoundary
    }
  | {
      readonly type: "sync"
      readonly viewport: ThreadHistoryAutoLoadViewport
      readonly boundary: ThreadHistoryAutoLoadBoundary
    }
  | {
      readonly type: "layout-settled"
      readonly viewport: ThreadHistoryAutoLoadViewport
      readonly boundary: ThreadHistoryAutoLoadBoundary
    }

interface ThreadHistoryAutoLoadTransition {
  readonly state: ThreadHistoryAutoLoadState
  readonly shouldLoad: boolean
}

const PREFETCH_VIEWPORTS = 1.25
const MIN_PREFETCH_DISTANCE_PX = 700
const MAX_PREFETCH_VIEWPORTS = 3
const MAX_PREFETCH_DISTANCE_PX = 2_400
const MAX_SCROLL_PREFETCH_RATIO = 0.65
const VELOCITY_LOOKAHEAD_SECONDS = 0.6
const MAX_CONSECUTIVE_AUTO_LOADS = 4
export const THREAD_HISTORY_LOAD_START_TIMEOUT_MS = 1_500
export const THREAD_HISTORY_SETTLE_TIMEOUT_MS = 500

const MAX_TRACKED_VELOCITY_PX_PER_SEC = 8_000
const VELOCITY_RESET_GAP_MS = 400
const MIN_VELOCITY_SAMPLE_DT_MS = 8
const SCROLL_DELTA_EPSILON_PX = 1
const CONTENT_RESIZE_EPSILON_PX = 2
const PREPEND_ANCHOR_TOLERANCE_PX = 4

export const INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE: ThreadHistoryAutoLoadState =
  {
    phase: "idle",
    lastScroll: null,
  }

function boundarySignatureOf(boundary: ThreadHistoryAutoLoadBoundary): string {
  return `${boundary.hasMoreHistory ? 1 : 0}:${boundary.leadingItemId ?? ""}`
}

function resolveThreadHistoryPrefetchDistance(
  viewportSize: number,
  speedPxPerSec = 0,
  maxScrollOffset?: number,
): number {
  const rawBase = Math.max(
    viewportSize * PREFETCH_VIEWPORTS,
    MIN_PREFETCH_DISTANCE_PX,
  )
  const base =
    maxScrollOffset !== undefined &&
    Number.isFinite(maxScrollOffset) &&
    maxScrollOffset > 0
      ? Math.min(rawBase, maxScrollOffset * MAX_SCROLL_PREFETCH_RATIO)
      : rawBase
  const max = Math.max(
    viewportSize * MAX_PREFETCH_VIEWPORTS,
    MAX_PREFETCH_DISTANCE_PX,
  )
  const clampedSpeed = Math.max(
    0,
    Math.min(MAX_TRACKED_VELOCITY_PX_PER_SEC, speedPxPerSec),
  )
  return Math.min(max, base + clampedSpeed * VELOCITY_LOOKAHEAD_SECONDS)
}

function clampScrollOffset(viewport: ThreadHistoryAutoLoadViewport): number {
  if (viewport.contentSize > 0) {
    const maxOffset = Math.max(0, viewport.contentSize - viewport.viewportSize)
    return Math.max(0, Math.min(maxOffset, viewport.scrollOffset))
  }
  return Math.max(0, viewport.scrollOffset)
}

function makeStillSample(
  viewport: ThreadHistoryAutoLoadViewport,
): ThreadHistoryScrollSample {
  return {
    offset: clampScrollOffset(viewport),
    contentSize: viewport.contentSize,
    timestampMs: viewport.timestampMs,
    velocityPxPerSec: 0,
  }
}

interface ScrollSampleAdvance {
  readonly sample: ThreadHistoryScrollSample
  readonly direction: ThreadHistoryAutoLoadDirection | null
}

function advanceScrollSample(
  previous: ThreadHistoryScrollSample | null,
  viewport: ThreadHistoryAutoLoadViewport,
): ScrollSampleAdvance {
  if (previous === null)
    return { sample: makeStillSample(viewport), direction: null }
  const clampedOffset = clampScrollOffset(viewport)
  const deltaOffset = clampedOffset - previous.offset
  const deltaContent = viewport.contentSize - previous.contentSize
  const contentResized = Math.abs(deltaContent) > CONTENT_RESIZE_EPSILON_PX
  if (
    contentResized &&
    Math.abs(deltaOffset - deltaContent) <= PREPEND_ANCHOR_TOLERANCE_PX
  )
    return { sample: makeStillSample(viewport), direction: null }
  const direction: ThreadHistoryAutoLoadDirection | null =
    deltaOffset < -SCROLL_DELTA_EPSILON_PX
      ? "up"
      : deltaOffset > SCROLL_DELTA_EPSILON_PX
        ? "down"
        : null
  const dtMs = viewport.timestampMs - previous.timestampMs
  let velocityPxPerSec = 0
  if (!contentResized && dtMs > 0 && dtMs <= VELOCITY_RESET_GAP_MS) {
    const instant =
      (deltaOffset / Math.max(dtMs, MIN_VELOCITY_SAMPLE_DT_MS)) * 1_000
    const clamped = Math.max(
      -MAX_TRACKED_VELOCITY_PX_PER_SEC,
      Math.min(MAX_TRACKED_VELOCITY_PX_PER_SEC, instant),
    )
    velocityPxPerSec = previous.velocityPxPerSec * 0.6 + clamped * 0.4
  }
  return {
    sample: {
      offset: clampedOffset,
      contentSize: viewport.contentSize,
      timestampMs: viewport.timestampMs,
      velocityPxPerSec,
    },
    direction,
  }
}

function withinPrefetchWindow(
  viewport: ThreadHistoryAutoLoadViewport,
  speedPxPerSec: number,
): boolean {
  const maxScrollOffset = Math.max(
    0,
    viewport.contentSize - viewport.viewportSize,
  )
  const distance = resolveThreadHistoryPrefetchDistance(
    viewport.viewportSize,
    speedPxPerSec,
    maxScrollOffset > 0 ? maxScrollOffset : undefined,
  )
  return clampScrollOffset(viewport) <= distance
}

export function advanceThreadHistoryAutoLoad(
  state: ThreadHistoryAutoLoadState,
  event: ThreadHistoryAutoLoadEvent,
): ThreadHistoryAutoLoadTransition {
  if (event.type === "reset")
    return { state: INITIAL_THREAD_HISTORY_AUTO_LOAD_STATE, shouldLoad: false }

  const { viewport, boundary } = event
  const signature = boundarySignatureOf(boundary)
  const { sample, direction } =
    event.type === "scroll"
      ? advanceScrollSample(state.lastScroll, viewport)
      : {
          sample: state.lastScroll ?? makeStillSample(viewport),
          direction: null,
        }

  if (viewport.suppressed || !boundary.hasMoreHistory)
    return {
      state: { phase: "idle", lastScroll: makeStillSample(viewport) },
      shouldLoad: false,
    }

  if (state.phase === "requesting") {
    if (boundary.loading)
      return {
        state: {
          phase: "loading",
          consecutiveLoads: state.consecutiveLoads,
          boundarySignature: state.boundarySignature,
          lastScroll: sample,
        },
        shouldLoad: false,
      }
    if (signature !== state.boundarySignature)
      return {
        state: {
          phase: "settling",
          consecutiveLoads: state.consecutiveLoads,
          boundarySignature: signature,
          startedAtMs: viewport.timestampMs,
          lastScroll: makeStillSample(viewport),
        },
        shouldLoad: false,
      }
    if (
      viewport.timestampMs - state.startedAtMs >=
      THREAD_HISTORY_LOAD_START_TIMEOUT_MS
    )
      return {
        state: { phase: "idle", lastScroll: sample },
        shouldLoad: false,
      }
    return {
      state: { ...state, lastScroll: sample },
      shouldLoad: false,
    }
  }

  if (state.phase === "loading") {
    if (boundary.loading)
      return {
        state: { ...state, lastScroll: sample },
        shouldLoad: false,
      }
    if (signature !== state.boundarySignature)
      return {
        state: {
          phase: "settling",
          consecutiveLoads: state.consecutiveLoads,
          boundarySignature: signature,
          startedAtMs: viewport.timestampMs,
          lastScroll: makeStillSample(viewport),
        },
        shouldLoad: false,
      }
    return {
      state: { phase: "idle", lastScroll: sample },
      shouldLoad: false,
    }
  }

  if (state.phase === "settling") {
    const timedOut =
      viewport.timestampMs - state.startedAtMs >=
      THREAD_HISTORY_SETTLE_TIMEOUT_MS
    if (event.type !== "layout-settled" && !timedOut)
      return {
        state: { ...state, lastScroll: sample },
        shouldLoad: false,
      }
    const stillNear =
      state.consecutiveLoads < MAX_CONSECUTIVE_AUTO_LOADS &&
      withinPrefetchWindow(viewport, 0)
    if (stillNear && !boundary.loading)
      return {
        state: {
          phase: "requesting",
          consecutiveLoads: state.consecutiveLoads + 1,
          boundarySignature: signature,
          startedAtMs: viewport.timestampMs,
          lastScroll: makeStillSample(viewport),
        },
        shouldLoad: true,
      }
    return {
      state: { phase: "idle", lastScroll: makeStillSample(viewport) },
      shouldLoad: false,
    }
  }

  if (boundary.loading)
    return {
      state: {
        phase: "loading",
        consecutiveLoads: 1,
        boundarySignature: signature,
        lastScroll: sample,
      },
      shouldLoad: false,
    }

  const triggeredByScroll = event.type === "scroll" && direction === "up"
  const triggeredByIntent = event.type === "intent-up"
  if (!triggeredByScroll && !triggeredByIntent)
    return {
      state: { phase: "idle", lastScroll: sample },
      shouldLoad: false,
    }

  const upwardSpeed = Math.max(0, -sample.velocityPxPerSec)
  if (!withinPrefetchWindow(viewport, triggeredByScroll ? upwardSpeed : 0))
    return {
      state: { phase: "idle", lastScroll: sample },
      shouldLoad: false,
    }

  return {
    state: {
      phase: "requesting",
      consecutiveLoads: 1,
      boundarySignature: signature,
      startedAtMs: viewport.timestampMs,
      lastScroll: sample,
    },
    shouldLoad: true,
  }
}
