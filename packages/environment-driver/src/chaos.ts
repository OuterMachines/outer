import { Effect } from "effect"
import {
  type ChaosFaultEvent,
  type ChaosSchedule,
  type LinkChaosConfig,
  type ModelChaosConfig,
  type ModelChaosErrorStatus,
} from "#environment-driver/chaos-contracts"
import { driverError } from "#environment-driver/contracts"

export {
  ChaosScheduleSchema,
  LinkChaosConfigSchema,
  ModelChaosConfigSchema,
  ModelChaosErrorStatusSchema,
  type ChaosFaultEvent,
  type ChaosSchedule,
  type LinkChaosConfig,
  type ModelChaosConfig,
  type ModelChaosErrorStatus,
} from "#environment-driver/chaos-contracts"

const LOOPBACK = "127.0.0.1"
const MAX_CHAOS_EVENTS = 256

export type SeededRng = {
  readonly seed: number
  readonly nextFloat: () => number
  readonly nextInt: (min: number, max: number) => number
  readonly chance: (probability: number) => boolean
  readonly pick: <T>(items: ReadonlyArray<T>) => T | undefined
  readonly pickWeighted: <T>(
    items: ReadonlyArray<{ readonly item: T; readonly weight: number }>,
  ) => T | undefined
  readonly calls: () => number
}

/**
 * Deterministic Mulberry32 PRNG for reproducible exploration, shrinking, and
 * boundary fault scheduling.
 */
export function makeSeededRng(seed: number): SeededRng {
  const normalized = Math.trunc(seed) >>> 0 || 1
  let state = normalized
  let count = 0

  const nextFloat = (): number => {
    count += 1
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
  }

  const nextInt = (min: number, max: number): number => {
    const low = Math.ceil(Math.min(min, max))
    const high = Math.floor(Math.max(min, max))
    if (low >= high) return low
    return low + Math.floor(nextFloat() * (high - low + 1))
  }

  const chance = (probability: number): boolean => {
    if (probability <= 0) return false
    if (probability >= 1) return true
    return nextFloat() < probability
  }

  const pick = <T>(items: ReadonlyArray<T>): T | undefined => {
    if (items.length === 0) return undefined
    return items[Math.floor(nextFloat() * items.length)]
  }

  const pickWeighted = <T>(
    items: ReadonlyArray<{ readonly item: T; readonly weight: number }>,
  ): T | undefined => {
    let total = 0
    for (const entry of items) {
      if (entry.weight > 0) total += entry.weight
    }
    if (total <= 0) return undefined
    let target = nextFloat() * total
    for (const entry of items) {
      if (entry.weight <= 0) continue
      target -= entry.weight
      if (target <= 0) return entry.item
    }
    return items[items.length - 1]?.item
  }

  return {
    seed: normalized,
    nextFloat,
    nextInt,
    chance,
    pick,
    pickWeighted,
    calls: () => count,
  }
}

export type ChaosScheduler = {
  readonly nextPriority: (streamKey: string) => number
  readonly rng: SeededRng
}

/**
 * Deterministic scheduler supporting pure random priorities and PCT-style
 * (Probabilistic Concurrency Testing) priority-change-point scheduling.
 * Lower priority values execute first when concurrent arrivals are reordered.
 */
export function makeChaosScheduler(input: {
  readonly seed: number
  readonly schedule: ChaosSchedule
  readonly pctDepth: number
}): ChaosScheduler {
  const rng = makeSeededRng(input.seed)
  const basePriority = new Map<string, number>()
  const switchPoints = new Set<number>()
  let step = 0
  if (input.schedule === "pct") {
    const depth = Math.max(1, Math.min(8, input.pctDepth))
    for (let index = 0; index < depth; index += 1) {
      switchPoints.add(rng.nextInt(1, 32))
    }
  }
  let loweredPriority = 10_000
  return {
    rng,
    nextPriority: (streamKey: string) => {
      step += 1
      if (input.schedule === "random") return rng.nextFloat()
      let priority = basePriority.get(streamKey)
      if (priority === undefined) {
        priority = rng.nextInt(1, 1_000)
        basePriority.set(streamKey, priority)
      }
      if (switchPoints.has(step)) {
        loweredPriority += 1
        priority = loweredPriority
        basePriority.set(streamKey, priority)
      }
      return priority
    },
  }
}

export type ReorderGate = {
  readonly enqueue: (streamKey: string, run: () => void) => void
  readonly flush: () => void
  readonly reordered: () => number
}

/**
 * Bounded concurrency reordering gate: holds concurrent operations briefly
 * inside `windowMs` and releases them in deterministic scheduler priority order.
 */
export function makeReorderGate(input: {
  readonly windowMs: number
  readonly scheduler: ChaosScheduler
}): ReorderGate {
  type Pending = {
    readonly priority: number
    readonly order: number
    readonly run: () => void
  }
  const queued: Array<Pending> = []
  let timer: ReturnType<typeof setTimeout> | null = null
  let sequence = 0
  let reorderedCount = 0

  const flush = () => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    if (queued.length === 0) return
    const batch = queued.splice(0, queued.length)
    if (batch.length > 1) {
      batch.sort((left, right) =>
        left.priority !== right.priority
          ? left.priority - right.priority
          : left.order - right.order,
      )
      for (let index = 0; index < batch.length; index += 1) {
        if (batch[index]!.order !== batch[0]!.order + index) {
          reorderedCount += 1
          break
        }
      }
    }
    for (const item of batch) item.run()
  }

  return {
    enqueue: (streamKey: string, run: () => void) => {
      if (input.windowMs <= 0) {
        run()
        return
      }
      sequence += 1
      queued.push({
        priority: input.scheduler.nextPriority(streamKey),
        order: sequence,
        run,
      })
      if (timer === null) {
        timer = setTimeout(flush, input.windowMs)
        timer.unref?.()
      }
    },
    flush,
    reordered: () => reorderedCount,
  }
}

export type ModelChaosStats = {
  readonly enabled: boolean
  readonly seed: number
  readonly schedule: ChaosSchedule
  readonly requestsSeen: number
  readonly faultsInjected: number
  readonly errorsInjected: number
  readonly streamsAborted: number
  readonly delayed: number
  readonly reordered: number
  readonly events: ReadonlyArray<ChaosFaultEvent>
}

export type ModelChaosProxy = {
  readonly baseUrl: string
  readonly configure: (
    config: ModelChaosConfig | null,
  ) => Effect.Effect<ModelChaosStats>
  readonly stats: () => ModelChaosStats
}

function modelErrorBody(status: ModelChaosErrorStatus, seed: number) {
  return JSON.stringify({
    type: "error",
    error: {
      type: status === 429 ? "rate_limit_error" : "overloaded_error",
      message: `Injected transient model fault (HTTP ${status}, chaos seed ${seed}).`,
    },
  })
}

function waitAbortedOrDelay(
  delayMs: number,
  signal: AbortSignal,
  activeTimers: Set<ReturnType<typeof setTimeout>>,
): Promise<boolean> {
  if (signal.aborted) return Promise.resolve(false)
  if (delayMs <= 0) return Promise.resolve(true)
  return new Promise<boolean>((resolve) => {
    const onAbort = () => {
      clearTimeout(timer)
      activeTimers.delete(timer)
      resolve(false)
    }
    const timer = setTimeout(() => {
      activeTimers.delete(timer)
      signal.removeEventListener("abort", onAbort)
      resolve(!signal.aborted)
    }, delayMs)
    timer.unref?.()
    activeTimers.add(timer)
    signal.addEventListener("abort", onAbort, { once: true })
  })
}

/**
 * Transparent loopback HTTP proxy in front of flauxde that adds zero overhead
 * when chaos is off, propagates client disconnects immediately via AbortSignal,
 * and provides deterministic seeded fault injection, mid-stream aborts, jitter,
 * and concurrent request reordering when enabled.
 */
export function makeModelChaosProxy(targetBaseUrl: string) {
  return Effect.gen(function* () {
    const target = new URL(targetBaseUrl)
    const targetOrigin = target.origin

    let config: ModelChaosConfig | null = null
    let scheduler = makeChaosScheduler({
      seed: 1,
      schedule: "random",
      pctDepth: 2,
    })
    let reorderGate = makeReorderGate({ windowMs: 0, scheduler })
    let requestsSeen = 0
    let faultsInjected = 0
    let errorsInjected = 0
    let streamsAborted = 0
    let delayed = 0
    let eventSeq = 0
    const events: Array<ChaosFaultEvent> = []
    const activeTimers = new Set<ReturnType<typeof setTimeout>>()

    const recordEvent = (
      event: Omit<ChaosFaultEvent, "seq" | "seed" | "boundary">,
    ) => {
      eventSeq += 1
      events.push({
        seq: eventSeq,
        seed: scheduler.rng.seed,
        boundary: "model",
        ...event,
      })
      if (events.length > MAX_CHAOS_EVENTS) events.shift()
    }

    const canInjectFault = () => {
      if (config === null || !config.enabled) return false
      if (config.maxFaults !== undefined && faultsInjected >= config.maxFaults)
        return false
      return true
    }

    const forwardRequest = async (
      req: Request,
      pathAndQuery: string,
      abortMidStream: boolean,
    ): Promise<Response> => {
      const headers = new Headers(req.headers)
      headers.delete("host")
      headers.delete("accept-encoding")
      const upstreamRes = await fetch(`${targetOrigin}${pathAndQuery}`, {
        method: req.method,
        headers,
        body:
          req.method === "GET" || req.method === "HEAD" ? undefined : req.body,
        signal: req.signal,
      })
      if (!abortMidStream || upstreamRes.body === null) {
        return upstreamRes
      }
      const reader = upstreamRes.body.getReader()
      let chunksForwarded = 0
      const abortedBody = new ReadableStream<Uint8Array>({
        async pull(controller) {
          const next = await reader.read()
          if (next.done) {
            controller.close()
            return
          }
          chunksForwarded += 1
          controller.enqueue(next.value)
          if (chunksForwarded >= 1) {
            faultsInjected += 1
            streamsAborted += 1
            recordEvent({
              action: "abort_stream",
              target: pathAndQuery,
              status: upstreamRes.status,
            })
            await reader.cancel().catch(() => undefined)
            controller.error(
              new Error(
                `Injected mid-stream model abort (chaos seed ${scheduler.rng.seed}).`,
              ),
            )
          }
        },
        async cancel() {
          await reader.cancel().catch(() => undefined)
        },
      })
      return new Response(abortedBody, {
        status: upstreamRes.status,
        statusText: upstreamRes.statusText,
        headers: upstreamRes.headers,
      })
    }

    const server = yield* Effect.try({
      try: () =>
        Bun.serve({
          hostname: LOOPBACK,
          port: 0,
          idleTimeout: 255,
          async fetch(req) {
            requestsSeen += 1
            const incoming = new URL(req.url)
            const pathAndQuery = `${incoming.pathname}${incoming.search}`
            const active = config
            const isModelCall =
              req.method === "POST" &&
              !incoming.pathname.startsWith("/_control")

            if (active === null || !active.enabled || !isModelCall) {
              return await forwardRequest(req, pathAndQuery, false)
            }

            const streamKey = `${req.headers.get("x-outer-environment-gateway") ?? "first"}:${req.headers.get("x-outer-environment-task") ?? pathAndQuery}`

            if ((active.reorderWindowMs ?? 0) > 0) {
              const released = await new Promise<boolean>((resolve) => {
                if (req.signal.aborted) {
                  resolve(false)
                  return
                }
                const onAbort = () => resolve(false)
                req.signal.addEventListener("abort", onAbort, { once: true })
                reorderGate.enqueue(streamKey, () => {
                  req.signal.removeEventListener("abort", onAbort)
                  resolve(!req.signal.aborted)
                })
              })
              if (!released) {
                return new Response(null, { status: 499 })
              }
            }

            if (
              canInjectFault() &&
              active.errorRate !== undefined &&
              scheduler.rng.chance(active.errorRate)
            ) {
              const statuses = active.errorStatuses ?? ([503, 429] as const)
              const status = scheduler.rng.pick(statuses) ?? 503
              faultsInjected += 1
              errorsInjected += 1
              recordEvent({
                action: "http_error",
                target: pathAndQuery,
                status,
              })
              const body = modelErrorBody(status, scheduler.rng.seed)
              const responseHeaders = new Headers({
                "content-type": "application/json",
              })
              if (status === 429) responseHeaders.set("retry-after", "1")
              return new Response(body, {
                status,
                headers: responseHeaders,
              })
            }

            const abortMidStream =
              canInjectFault() &&
              active.abortStreamRate !== undefined &&
              scheduler.rng.chance(active.abortStreamRate)

            const jitter =
              active.jitterMs !== undefined && active.jitterMs > 0
                ? scheduler.rng.nextInt(0, active.jitterMs)
                : 0

            if (jitter > 0) {
              delayed += 1
              recordEvent({
                action: "jitter_delay",
                target: pathAndQuery,
                delayMs: jitter,
              })
              const continued = await waitAbortedOrDelay(
                jitter,
                req.signal,
                activeTimers,
              )
              if (!continued) {
                return new Response(null, { status: 499 })
              }
            }

            return await forwardRequest(req, pathAndQuery, abortMidStream)
          },
        }),
      catch: () =>
        driverError(
          "unavailable",
          "The model chaos proxy could not listen on a loopback port.",
        ),
    })

    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        reorderGate.flush()
        for (const timer of activeTimers) clearTimeout(timer)
        activeTimers.clear()
        void server.stop(true)
      }),
    )

    const stats = (): ModelChaosStats => ({
      enabled: config?.enabled === true,
      seed: scheduler.rng.seed,
      schedule: config?.schedule ?? "random",
      requestsSeen,
      faultsInjected,
      errorsInjected,
      streamsAborted,
      delayed,
      reordered: reorderGate.reordered(),
      events: [...events],
    })

    return {
      baseUrl: `http://${LOOPBACK}:${server.port}`,
      configure: (next: ModelChaosConfig | null) =>
        Effect.sync(() => {
          reorderGate.flush()
          config = next
          if (next !== null && next.enabled) {
            scheduler = makeChaosScheduler({
              seed: next.seed ?? 1,
              schedule: next.schedule ?? "random",
              pctDepth: next.pctDepth ?? 2,
            })
            reorderGate = makeReorderGate({
              windowMs: next.reorderWindowMs ?? 0,
              scheduler,
            })
            faultsInjected = 0
            errorsInjected = 0
            streamsAborted = 0
            delayed = 0
            eventSeq = 0
            events.length = 0
          } else {
            reorderGate = makeReorderGate({ windowMs: 0, scheduler })
          }
          return stats()
        }),
      stats,
    } satisfies ModelChaosProxy
  })
}
