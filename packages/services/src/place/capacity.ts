import { Clock, Data, Deferred, Effect, Fiber, Queue, Semaphore } from "effect"

export type PlaceCapacityPriority = "work" | "prewarm"
export type PlaceCapacityState = "allocating" | "active" | "idle" | "reclaiming"

export class PlaceCapacityError extends Data.TaggedError("PlaceCapacityError")<{
  readonly message: string
}> {}

export type PlaceCapacityLease = {
  readonly id: string
  readonly activate: Effect.Effect<boolean>
  readonly park: (
    reclaim: Effect.Effect<void>,
    order?: "first",
  ) => Effect.Effect<boolean>
  readonly release: Effect.Effect<void>
  readonly released: Effect.Effect<void>
  readonly touch: Effect.Effect<void>
  readonly count: (units: number) => Effect.Effect<boolean>
  readonly full: Effect.Effect<boolean, PlaceCapacityError>
}

export type PlaceCapacityKindLimit = {
  readonly bytes: number | undefined
  readonly places: number | undefined
}

export type PlaceCapacitySnapshot = {
  readonly limit: number
  readonly used: number
  readonly kinds: ReadonlyArray<
    PlaceCapacityKindLimit & {
      readonly source: string
      readonly used: number
      readonly holding: number
    }
  >
  readonly held: ReadonlyArray<{
    readonly id: string
    readonly taskId: string
    readonly source: string | undefined
    readonly units: number
    readonly reserved: number
    readonly counted: boolean
    readonly state: PlaceCapacityState
  }>
  readonly queued: ReadonlyArray<{
    readonly id: string
    readonly taskId: string
    readonly source: string | undefined
    readonly units: number
    readonly priority: PlaceCapacityPriority
    readonly keeping: string | undefined
    readonly waitsFor: "room" | "kind"
  }>
}

type Shortfall = { readonly bytes: number; readonly places: number }

const NO_SHORTFALL: Shortfall = { bytes: 0, places: 0 }

const short = (shortfall: Shortfall) =>
  shortfall.bytes > 0 || shortfall.places > 0

type HeldCapacity = {
  readonly request: CapacityRequest
  readonly id: string
  readonly taskId: string
  units: number
  readonly reserved: number
  counted: boolean
  growing: CapacityRequest | undefined
  state: PlaceCapacityState
  lastUsed: number
  parkedFirst: boolean
  reclaim: Effect.Effect<void> | undefined
  readonly allocated: Deferred.Deferred<void>
  readonly released: Deferred.Deferred<void>
}

type CapacityRequest = {
  readonly id: string
  readonly taskId: string
  readonly units: number
  readonly source?: string
  readonly keeps?: string | undefined
  readonly grows?: HeldCapacity
  keepHeld: boolean
  waiters: number
  priority: PlaceCapacityPriority
  readonly ready: Deferred.Deferred<PlaceCapacityLease, PlaceCapacityError>
}

export function makePlaceCapacity(input: {
  readonly limit: number
  readonly reclaimCooldownMs?: number
  readonly roomWanted?: Effect.Effect<void>
}) {
  return Effect.gen(function* () {
    const scope = yield* Effect.scope
    const permit = yield* Semaphore.make(1)
    const changed = yield* Queue.unbounded<void>()
    const held = new Map<string, HeldCapacity>()
    const queued = new Map<string, CapacityRequest>()
    const cooldown = new Map<string, number>()
    const workIntents = new Map<string, number>()
    const cooldownMs = input.reclaimCooldownMs ?? 30_000
    let limit = Math.max(0, input.limit)
    let order = 0
    let closed = false
    let wakeAt: number | undefined
    let wake: Fiber.Fiber<void> | undefined
    const notify = Queue.offer(changed, undefined).pipe(Effect.asVoid)
    let freedSignal = Deferred.makeUnsafe<void>()
    const freed = Effect.suspend(() => {
      const was = freedSignal
      freedSignal = Deferred.makeUnsafe<void>()
      return Deferred.succeed(was, undefined)
    })
    const kindLimits = new Map<string, PlaceCapacityKindLimit>()
    const used = () =>
      [...held.values()].reduce((total, entry) => total + entry.units, 0)
    const heldOfKind = (source: string) =>
      [...held.values()].filter((entry) => entry.request.source === source)
    const kindBytes = (limits: PlaceCapacityKindLimit) =>
      limits.bytes !== undefined && limits.bytes < limit
        ? limits.bytes
        : undefined
    const kindShortfall = (request: CapacityRequest): Shortfall => {
      const source = request.source
      const limits = source === undefined ? undefined : kindLimits.get(source)
      if (source === undefined || limits === undefined) return NO_SHORTFALL
      const holding = heldOfKind(source)
      const bytesHeld = holding.reduce((total, entry) => total + entry.units, 0)
      const bytes = kindBytes(limits)
      return {
        bytes:
          bytes === undefined
            ? 0
            : Math.max(0, bytesHeld + request.units - bytes),
        places:
          limits.places === undefined || request.grows !== undefined
            ? 0
            : Math.max(0, holding.length + 1 - limits.places),
      }
    }
    const keepingFor = (request: CapacityRequest) =>
      request.priority === "work" && request.keepHeld
        ? request.keeps
        : undefined
    const keptByWaitingWork = () =>
      new Set(
        [...queued.values()].flatMap((request) => {
          const keeping = keepingFor(request)
          return keeping === undefined ? [] : [keeping]
        }),
      )
    const release = (entry: HeldCapacity) =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          if (held.get(entry.id) !== entry) return
          held.delete(entry.id)
          const growing = entry.growing
          entry.growing = undefined
          if (growing !== undefined) {
            queued.delete(growing.id)
            yield* Deferred.succeed(growing.ready, lease(entry))
          }
          yield* Deferred.succeed(entry.allocated, undefined)
          yield* Deferred.succeed(entry.released, undefined)
          yield* notify
          yield* freed
        }),
      )
    const lease = (entry: HeldCapacity): PlaceCapacityLease => ({
      id: entry.id,
      activate: permit.withPermits(1)(
        Effect.gen(function* () {
          if (held.get(entry.id) !== entry || entry.state === "reclaiming")
            return false
          entry.state = "active"
          entry.lastUsed = ++order
          entry.parkedFirst = false
          entry.reclaim = undefined
          yield* Deferred.succeed(entry.allocated, undefined)
          return true
        }),
      ),
      park: (reclaim, reclaimed) =>
        permit.withPermits(1)(
          Effect.gen(function* () {
            if (held.get(entry.id) !== entry || entry.state === "reclaiming")
              return false
            entry.state = "idle"
            entry.lastUsed = reclaimed === "first" ? 0 : ++order
            entry.parkedFirst = reclaimed === "first"
            entry.reclaim = reclaim
            yield* Deferred.succeed(entry.allocated, undefined)
            yield* notify
            return true
          }),
        ),
      release: release(entry),
      released: Deferred.await(entry.released),
      touch: permit.withPermits(1)(
        Effect.sync(() => {
          if (held.get(entry.id) !== entry || entry.state !== "idle") return
          entry.lastUsed = ++order
          entry.parkedFirst = false
        }),
      ),
      count: (units) =>
        permit.withPermits(1)(
          Effect.gen(function* () {
            if (
              held.get(entry.id) !== entry ||
              entry.state === "reclaiming" ||
              entry.growing !== undefined ||
              !Number.isFinite(units)
            )
              return false
            const counted = Math.max(0, Math.ceil(units))
            entry.counted = true
            if (counted === entry.units) return true
            const lowered = counted < entry.units
            entry.units = counted
            yield* notify
            if (lowered) yield* freed
            return true
          }),
        ),
      full: Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const waiting = yield* permit.withPermits(1)(
            Effect.gen(function* () {
              if (held.get(entry.id) !== entry || !entry.counted)
                return undefined
              if (entry.growing !== undefined) {
                entry.growing.waiters += 1
                return entry.growing
              }
              if (entry.units >= entry.reserved) {
                entry.counted = false
                return null
              }
              const request: CapacityRequest = {
                id: `${entry.id}:full`,
                taskId: entry.taskId,
                units: entry.reserved - entry.units,
                source: entry.request.source,
                grows: entry,
                keepHeld: false,
                waiters: 1,
                priority: "work",
                ready: yield* Deferred.make<
                  PlaceCapacityLease,
                  PlaceCapacityError
                >(),
              }
              entry.growing = request
              queued.set(request.id, request)
              yield* notify
              return request
            }),
          )
          if (waiting === undefined) return false
          if (waiting === null) return true
          const leave = permit.withPermits(1)(
            Effect.gen(function* () {
              waiting.waiters -= 1
              if (waiting.waiters > 0 || queued.get(waiting.id) !== waiting)
                return
              queued.delete(waiting.id)
              if (entry.growing === waiting) entry.growing = undefined
              yield* notify
            }),
          )
          yield* restore(Deferred.await(waiting.ready)).pipe(
            Effect.onInterrupt(() => leave),
          )
          return true
        }),
      ),
    })
    const grant = (request: CapacityRequest) =>
      Effect.gen(function* () {
        queued.delete(request.id)
        const grown = request.grows
        if (grown !== undefined) {
          if (held.get(grown.id) === grown) {
            grown.units = Math.max(grown.units, grown.reserved)
            grown.counted = false
          }
          grown.growing = undefined
          yield* Deferred.succeed(request.ready, lease(grown))
          return
        }
        const entry: HeldCapacity = {
          request,
          id: request.id,
          taskId: request.taskId,
          units: request.units,
          reserved: request.units,
          counted: false,
          growing: undefined,
          state: "allocating",
          lastUsed: ++order,
          parkedFirst: false,
          reclaim: undefined,
          allocated: yield* Deferred.make<void>(),
          released: yield* Deferred.make<void>(),
        }
        held.set(entry.id, entry)
        yield* Deferred.succeed(request.ready, lease(entry))
      })
    const plan = permit.withPermits(1)(
      Effect.gen(function* () {
        if (closed) return undefined
        const now = yield* Clock.currentTimeMillis
        for (const [taskId, until] of cooldown)
          if (until <= now) cooldown.delete(taskId)
        const waiting = [...queued.values()]
        const candidates = [
          ...waiting.filter((request) => request.units === 0),
          ...waiting.filter(
            (request) => request.units > 0 && request.priority === "work",
          ),
          ...waiting.filter(
            (request) =>
              request.units > 0 &&
              request.priority === "prewarm" &&
              !workIntents.has(request.taskId) &&
              (cooldown.get(request.taskId) ?? 0) <= now,
          ),
        ]
        const kept = keptByWaitingWork()
        const reclaimable = [...held.values()]
          .filter(
            (entry) =>
              entry.state === "idle" &&
              entry.reclaim !== undefined &&
              !kept.has(entry.id),
          )
          .sort((left, right) => left.lastUsed - right.lastUsed)
        const covering = (
          from: ReadonlyArray<HeldCapacity>,
          shortfall: Shortfall,
        ) => {
          const picked: HeldCapacity[] = []
          let bytes = 0
          for (const entry of from) {
            if (bytes >= shortfall.bytes && picked.length >= shortfall.places)
              break
            picked.push(entry)
            bytes += entry.units
          }
          return bytes < shortfall.bytes || picked.length < shortfall.places
            ? undefined
            : picked
        }
        const reclaimFor = (
          request: CapacityRequest,
          from: ReadonlyArray<HeldCapacity>,
          shortfall: Shortfall,
        ) =>
          covering(
            from.filter((entry) => entry.id !== request.keeps),
            shortfall,
          ) ?? covering(from, shortfall)
        const reclaiming = (chosen: ReadonlyArray<HeldCapacity>) => {
          for (const entry of chosen) {
            entry.state = "reclaiming"
            cooldown.set(entry.taskId, now + cooldownMs)
          }
          return chosen
        }
        for (const request of candidates) {
          if (request.units > limit) continue
          const ofKind = kindShortfall(request)
          if (short(ofKind)) {
            if (request.priority !== "work") continue
            const chosen = reclaimFor(
              request,
              reclaimable.filter(
                (entry) => entry.request.source === request.source,
              ),
              ofKind,
            )
            if (chosen !== undefined) return reclaiming(chosen)
            if (input.roomWanted !== undefined) yield* input.roomWanted
            continue
          }
          const deficit =
            request.units === 0 ? 0 : used() + request.units - limit
          if (deficit <= 0) {
            yield* grant(request)
            return []
          }
          if (request.priority !== "work") return undefined
          const chosen = reclaimFor(request, reclaimable, {
            bytes: deficit,
            places: 0,
          })
          if (chosen !== undefined) return reclaiming(chosen)
          if (input.roomWanted !== undefined) yield* input.roomWanted
          return undefined
        }
        const nextWake = Math.min(
          ...waiting.flatMap((candidate) => {
            const until = cooldown.get(candidate.taskId)
            return until !== undefined && until > now ? [until] : []
          }),
        )
        if (
          Number.isFinite(nextWake) &&
          (wakeAt === undefined || nextWake < wakeAt)
        ) {
          if (wake !== undefined) yield* Fiber.interrupt(wake)
          wakeAt = nextWake
          wake = yield* Effect.sleep(nextWake - now).pipe(
            Effect.andThen(
              Effect.sync(() => {
                wakeAt = undefined
                wake = undefined
              }),
            ),
            Effect.andThen(notify),
            Effect.forkIn(scope),
          )
        }
        return undefined
      }),
    )
    const drain = Effect.gen(function* () {
      while (true) {
        const actions = yield* plan
        if (actions === undefined) return
        for (const entry of actions) {
          yield* entry.reclaim!.pipe(
            Effect.andThen(release(entry)),
            Effect.catchCause((cause) =>
              Effect.logError(
                "Idle place reclamation did not release capacity.",
                cause,
              ),
            ),
          )
        }
      }
    })
    yield* Effect.addFinalizer(() =>
      permit.withPermits(1)(
        Effect.gen(function* () {
          closed = true
          for (const request of queued.values())
            yield* Deferred.fail(
              request.ready,
              new PlaceCapacityError({
                message: "The place capacity owner closed.",
              }),
            )
          queued.clear()
        }),
      ),
    )
    yield* Effect.forever(Queue.take(changed).pipe(Effect.andThen(drain))).pipe(
      Effect.forkScoped,
    )
    const acquire = (request: {
      readonly id: string
      readonly taskId: string
      readonly units: number
      readonly source?: string
      readonly keeps?: string | undefined
      readonly priority: PlaceCapacityPriority
      readonly room?: "free" | "occupied"
    }) =>
      Effect.uninterruptibleMask((restore) =>
        Effect.gen(function* () {
          const ready = yield* Deferred.make<
            PlaceCapacityLease,
            PlaceCapacityError
          >()
          const ticket: CapacityRequest = {
            ...request,
            keepHeld: request.keeps !== undefined,
            waiters: 1,
            ready,
          }
          const cancel = permit.withPermits(1)(
            Effect.gen(function* () {
              if (queued.get(request.id) === ticket) queued.delete(request.id)
              const entry = held.get(request.id)
              if (entry?.request === ticket) {
                held.delete(request.id)
                yield* Deferred.succeed(entry.allocated, undefined)
                yield* Deferred.succeed(entry.released, undefined)
                yield* freed
              }
              yield* notify
            }),
          )
          yield* Effect.addFinalizer(() => cancel)
          yield* permit.withPermits(1)(
            Effect.gen(function* () {
              if (
                closed ||
                !Number.isSafeInteger(request.units) ||
                request.units < 0 ||
                held.has(request.id) ||
                queued.has(request.id)
              )
                yield* new PlaceCapacityError({
                  message:
                    "Capacity requires a unique live request and a non-negative allocation size.",
                })
              if (request.room === undefined) {
                queued.set(request.id, ticket)
                yield* notify
                return
              }
              if (
                request.room === "free" &&
                (queued.size > 0 ||
                  used() + request.units > limit ||
                  short(kindShortfall(ticket)))
              )
                yield* new PlaceCapacityError({
                  message:
                    "The host has no free capacity now, and this request does not wait for it.",
                })
              yield* grant(ticket)
            }),
          )
          return yield* restore(Deferred.await(ready)).pipe(
            Effect.onInterrupt(() => cancel),
          )
        }),
      )
    return {
      acquire,
      roomFreed: Effect.suspend(() => Deferred.await(freedSignal)),
      promote: (id: string) =>
        permit.withPermits(1)(
          Effect.gen(function* () {
            const request = queued.get(id)
            if (request !== undefined) request.priority = "work"
            yield* notify
          }),
        ),
      prioritize: (taskId: string) =>
        Effect.gen(function* () {
          yield* Effect.acquireRelease(
            permit.withPermits(1)(
              Effect.gen(function* () {
                workIntents.set(taskId, (workIntents.get(taskId) ?? 0) + 1)
                for (const request of queued.values()) {
                  if (
                    request.taskId !== taskId ||
                    request.priority !== "prewarm"
                  )
                    continue
                  queued.delete(request.id)
                  yield* Deferred.fail(
                    request.ready,
                    new PlaceCapacityError({
                      message:
                        "Triggered work superseded this queued prewarm request.",
                    }),
                  )
                }
                yield* notify
              }),
            ),
            () =>
              permit.withPermits(1)(
                Effect.gen(function* () {
                  const remaining = (workIntents.get(taskId) ?? 1) - 1
                  if (remaining <= 0) workIntents.delete(taskId)
                  else workIntents.set(taskId, remaining)
                  yield* notify
                }),
              ),
          )
          const allocating = yield* permit.withPermits(1)(
            Effect.sync(() =>
              [...held.values()].find(
                (entry) =>
                  entry.taskId === taskId &&
                  entry.request.priority === "prewarm" &&
                  entry.state === "allocating",
              ),
            ),
          )
          if (allocating !== undefined)
            yield* Deferred.await(allocating.allocated)
        }),
      reclaimIdle: (
        source: string,
        except?: "first",
        only?: ReadonlySet<string>,
      ) =>
        Effect.gen(function* () {
          const chosen = yield* permit.withPermits(1)(
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              const kept = keptByWaitingWork()
              const entry = [...held.values()]
                .filter(
                  (candidate) =>
                    candidate.request.source === source &&
                    candidate.state === "idle" &&
                    candidate.reclaim !== undefined &&
                    !(except === "first" && candidate.parkedFirst) &&
                    (only === undefined || only.has(candidate.taskId)),
                )
                .sort(
                  (left, right) =>
                    Number(kept.has(left.id)) - Number(kept.has(right.id)) ||
                    left.lastUsed - right.lastUsed,
                )[0]
              const reclaim = entry?.reclaim
              if (entry === undefined || reclaim === undefined) return undefined
              entry.state = "reclaiming"
              cooldown.set(entry.taskId, now + cooldownMs)
              return { entry, reclaim }
            }),
          )
          if (chosen === undefined) return false
          yield* chosen.reclaim.pipe(
            Effect.andThen(release(chosen.entry)),
            Effect.catchCause((cause) =>
              Effect.logError(
                "Idle place reclamation did not release capacity.",
                cause,
              ),
            ),
          )
          return true
        }),
      letKeepsGo: permit.withPermits(1)(
        Effect.gen(function* () {
          const keeping = [...queued.values()].filter(
            (request) => keepingFor(request) !== undefined,
          )
          for (const request of keeping) request.keepHeld = false
          if (keeping.length > 0) yield* notify
        }),
      ),
      setLimit: (next: number) =>
        permit.withPermits(1)(
          Effect.gen(function* () {
            if (!Number.isSafeInteger(next) || next < 0)
              yield* new PlaceCapacityError({
                message: "Place capacity must be a non-negative integer.",
              })
            limit = next
            yield* notify
          }),
        ),
      setKindLimit: (source: string, next: PlaceCapacityKindLimit) =>
        permit.withPermits(1)(
          Effect.gen(function* () {
            const counts = [next.bytes, next.places].filter(
              (value) => value !== undefined,
            )
            if (
              counts.some((value) => !Number.isSafeInteger(value) || value < 0)
            )
              yield* new PlaceCapacityError({
                message:
                  "A kind of place's capacity must be non-negative integers.",
              })
            const previous = kindLimits.get(source)
            if (
              previous !== undefined &&
              previous.bytes === next.bytes &&
              previous.places === next.places
            )
              return
            if (counts.length === 0) kindLimits.delete(source)
            else kindLimits.set(source, next)
            yield* notify
          }),
        ),
      snapshot: permit.withPermits(1)(
        Effect.sync(
          (): PlaceCapacitySnapshot => ({
            limit,
            used: used(),
            kinds: [...kindLimits].map(([source, limits]) => {
              const holding = heldOfKind(source)
              return {
                source,
                bytes: kindBytes(limits),
                places: limits.places,
                used: holding.reduce((total, entry) => total + entry.units, 0),
                holding: holding.length,
              }
            }),
            held: [...held.values()].map(
              ({ id, taskId, request, units, reserved, counted, state }) => ({
                id,
                taskId,
                source: request.source,
                units,
                reserved,
                counted,
                state,
              }),
            ),
            queued: [...queued.values()].map((request) => ({
              id: request.id,
              taskId: request.taskId,
              source: request.source,
              units: request.units,
              priority: request.priority,
              keeping: keepingFor(request),
              waitsFor: short(kindShortfall(request))
                ? ("kind" as const)
                : ("room" as const),
            })),
          }),
        ),
      ),
    }
  })
}
