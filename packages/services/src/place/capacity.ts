import {
  Cause,
  Clock,
  Data,
  Deferred,
  Effect,
  Fiber,
  Queue,
  Semaphore,
} from "effect"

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
}

export type PlaceCapacityCharge = {
  readonly units: number
  readonly limit: number
}

export type PlaceCapacityKindLimit = {
  readonly places: number | undefined
}

export type PlaceCapacitySnapshot = {
  readonly kinds: ReadonlyArray<
    PlaceCapacityKindLimit & {
      readonly source: string
      readonly holding: number
    }
  >
  readonly held: ReadonlyArray<{
    readonly id: string
    readonly taskId: string
    readonly source: string | undefined
    readonly state: PlaceCapacityState
  }>
  readonly queued: ReadonlyArray<{
    readonly id: string
    readonly taskId: string
    readonly source: string | undefined
    readonly priority: PlaceCapacityPriority
    readonly keeping: string | undefined
  }>
}

type HeldCapacity = {
  readonly request: CapacityRequest
  readonly id: string
  readonly taskId: string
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
  readonly source?: string
  readonly charge?: PlaceCapacityCharge
  readonly room?: "free" | "occupied" | "reclaim"
  readonly keeps?: string | undefined
  keepHeld: boolean
  priority: PlaceCapacityPriority
  readonly ready: Deferred.Deferred<PlaceCapacityLease, PlaceCapacityError>
}

export function makePlaceCapacity(input?: {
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
    const cooldownMs = input?.reclaimCooldownMs ?? 30_000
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
    const heldOfKind = (source: string) =>
      [...held.values()].filter((entry) => entry.request.source === source)
    const shortfallOf = (request: CapacityRequest) => {
      const { source, charge } = request
      if (source === undefined) return { places: 0, units: 0 }
      const limit = kindLimits.get(source)?.places
      const active = heldOfKind(source)
      const places =
        limit === undefined ? 0 : Math.max(0, active.length + 1 - limit)
      const units =
        charge === undefined
          ? 0
          : active.reduce(
              (needed, entry) => needed + (entry.request.charge?.units ?? 0),
              charge.units - charge.limit,
            )
      return { places, units: Math.max(0, units) }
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
    })
    const grant = (request: CapacityRequest) =>
      Effect.gen(function* () {
        queued.delete(request.id)
        const entry: HeldCapacity = {
          request,
          id: request.id,
          taskId: request.taskId,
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
          ...waiting.filter((request) => request.priority === "work"),
          ...waiting.filter(
            (request) =>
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
          needed: ReturnType<typeof shortfallOf>,
        ) => {
          let units = 0
          for (const [index, entry] of from.entries()) {
            units += entry.request.charge?.units ?? 0
            if (index + 1 >= needed.places && units >= needed.units)
              return from.slice(0, index + 1)
          }
          return undefined
        }
        const reclaimFor = (
          request: CapacityRequest,
          from: ReadonlyArray<HeldCapacity>,
          places: ReturnType<typeof shortfallOf>,
        ) =>
          covering(
            from.filter((entry) => entry.id !== request.keeps),
            places,
          ) ?? covering(from, places)
        const reclaiming = (chosen: ReadonlyArray<HeldCapacity>) => {
          for (const entry of chosen) {
            entry.state = "reclaiming"
            cooldown.set(entry.taskId, now + cooldownMs)
          }
          return chosen
        }
        for (const request of candidates) {
          const shortfall = shortfallOf(request)
          if (shortfall.places === 0 && shortfall.units === 0) {
            yield* grant(request)
            return []
          }
          if (request.priority !== "work") continue
          const chosen = reclaimFor(
            request,
            reclaimable.filter(
              (entry) => entry.request.source === request.source,
            ),
            shortfall,
          )
          if (chosen !== undefined) return reclaiming(chosen)
          if (request.room === "reclaim") {
            queued.delete(request.id)
            yield* Deferred.fail(
              request.ready,
              new PlaceCapacityError({
                message:
                  "This job would need capacity held by an active Place.",
              }),
            )
            continue
          }
          if (input?.roomWanted !== undefined) yield* input.roomWanted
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
            Effect.ensuring(release(entry)),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logError(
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
      readonly source?: string
      readonly charge?: PlaceCapacityCharge
      readonly keeps?: string | undefined
      readonly priority: PlaceCapacityPriority
      readonly room?: CapacityRequest["room"]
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
              if (closed || held.has(request.id) || queued.has(request.id))
                yield* new PlaceCapacityError({
                  message: "Capacity requires a unique live request.",
                })
              const charge = request.charge
              if (
                charge &&
                (!request.source ||
                  !Number.isSafeInteger(charge.limit) ||
                  !Number.isSafeInteger(charge.units) ||
                  charge.units < 0 ||
                  charge.units > charge.limit)
              )
                yield* new PlaceCapacityError({
                  message:
                    "The provider cannot admit this Place within its capacity.",
                })
              if (request.room === undefined || request.room === "reclaim") {
                queued.set(request.id, ticket)
                yield* notify
                return
              }
              const shortfall = shortfallOf(ticket)
              if (
                request.room === "free" &&
                (shortfall.places > 0 ||
                  shortfall.units > 0 ||
                  (request.source !== undefined &&
                    kindLimits.has(request.source) &&
                    [...queued.values()].some(
                      (other) => other.source === request.source,
                    )))
              )
                yield* new PlaceCapacityError({
                  message:
                    "This kind of place has no free capacity now, and this request does not wait for it.",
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
          return yield* chosen.reclaim.pipe(
            Effect.as(true),
            Effect.ensuring(release(chosen.entry)),
            Effect.catchCause((cause) =>
              Cause.hasInterruptsOnly(cause)
                ? Effect.interrupt
                : Effect.logError(
                    "Idle place reclamation did not release capacity.",
                    cause,
                  ).pipe(Effect.as(false)),
            ),
          )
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
      setKindLimit: (source: string, next: PlaceCapacityKindLimit) =>
        permit.withPermits(1)(
          Effect.gen(function* () {
            if (
              next.places !== undefined &&
              (!Number.isSafeInteger(next.places) || next.places < 0)
            )
              yield* new PlaceCapacityError({
                message:
                  "A kind of place's capacity must be a non-negative integer.",
              })
            const previous = kindLimits.get(source)
            if (previous !== undefined && previous.places === next.places)
              return
            if (next.places === undefined) kindLimits.delete(source)
            else kindLimits.set(source, next)
            yield* notify
          }),
        ),
      snapshot: permit.withPermits(1)(
        Effect.sync(
          (): PlaceCapacitySnapshot => ({
            kinds: [...kindLimits].map(([source, limits]) => ({
              source,
              places: limits.places,
              holding: heldOfKind(source).length,
            })),
            held: [...held.values()].map(({ id, taskId, request, state }) => ({
              id,
              taskId,
              source: request.source,
              state,
            })),
            queued: [...queued.values()].map((request) => ({
              id: request.id,
              taskId: request.taskId,
              source: request.source,
              priority: request.priority,
              keeping: keepingFor(request),
            })),
          }),
        ),
      ),
    }
  })
}
