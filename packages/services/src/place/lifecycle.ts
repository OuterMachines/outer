import {
  Cause,
  Clock,
  Context,
  Data,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Option,
  Scope,
  Semaphore,
} from "effect"
import {
  type PlaceCapacityLease,
  type PlaceCapacityPriority,
  makePlaceCapacity,
} from "#services/place/capacity"

export type PlaceLifecycleState =
  | "queued"
  | "allocating"
  | "ready"
  | "attaching"
  | "active"
  | "detaching"
  | "closing"
  | "closed"
  | "failed"

export class PlaceLifecycleError extends Data.TaggedError(
  "PlaceLifecycleError",
)<{
  readonly reason: "busy" | "closed" | "stale_attachment" | "preparation_failed"
  readonly message: string
  readonly cause?: unknown
}> {}

export class PlaceBeingPrepared extends Context.Service<
  PlaceBeingPrepared,
  { readonly retire: Effect.Effect<void> }
>()("@outer/services/PlaceBeingPrepared") {}

export type PlaceSelection = {
  readonly taskId: string
  readonly placeId: string
  readonly identity: string
  readonly units: number
  readonly source?: string
}

export type PlaceAttemptAuthority = {
  readonly attemptId: string
  readonly generation: number
  readonly validate: Effect.Effect<void, PlaceLifecycleError>
  readonly run: <A, E, R>(
    operation: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E | PlaceLifecycleError, R>
}

export type PlaceAttemptAttachment<A> = PlaceAttemptAuthority & {
  readonly resource: A
  readonly detach: Effect.Effect<void>
}

type Attachment = {
  readonly attemptId: string
  readonly generation: number
  readonly scope: Scope.Closeable
  readonly activityScope: Scope.Closeable
  readonly drain: Effect.Effect<void>
}

type PlaceEntry<A> = {
  readonly selection: PlaceSelection
  readonly scope: Scope.Closeable
  readonly capacityScope: Scope.Closeable
  readonly ready: Deferred.Deferred<A, PlaceLifecycleError>
  readonly closed: Deferred.Deferred<void>
  readonly permit: Semaphore.Semaphore
  readonly capacityId: string
  retain: boolean
  idleTimeout: Duration.Input
  normalIdleTimeout: Duration.Input
  shortened: boolean
  workPending: boolean
  priority: PlaceCapacityPriority
  state: PlaceLifecycleState
  attachment: Attachment | undefined
  allocation: PlaceCapacityLease | undefined
  expiry: Fiber.Fiber<void> | undefined
  preparation: Fiber.Fiber<void> | undefined
  retired: boolean
  generation: number
  holds: number
  kept: boolean
  readonly startedAt: number
  expiresAt: number | undefined
  used: boolean
}

const expiresAfter = (now: number, idleTimeout: Duration.Input) => {
  const after = Duration.toMillis(Duration.fromInputUnsafe(idleTimeout))
  return Number.isFinite(after) ? now + after : undefined
}

export function makePlaceLifecycle<A>(input: {
  readonly capacity: Effect.Success<ReturnType<typeof makePlaceCapacity>>
  readonly idleTimeout: Duration.Input
}) {
  return Effect.gen(function* () {
    const ownerScope = yield* Effect.scope
    const entries = new Map<string, PlaceEntry<A>>()
    const permit = yield* Semaphore.make(1)
    let sequence = 0
    let stopped = false
    const failure = (
      reason: PlaceLifecycleError["reason"],
      message: string,
      cause?: unknown,
    ) =>
      new PlaceLifecycleError({
        reason,
        message,
        ...(cause === undefined ? {} : { cause }),
      })
    const present = (entry: PlaceEntry<A>) =>
      !stopped &&
      entries.get(entry.selection.taskId) === entry &&
      !entry.retired
    const cancelExpiry = (entry: PlaceEntry<A>) =>
      Effect.gen(function* () {
        const expiry = entry.expiry
        entry.expiry = undefined
        entry.expiresAt = undefined
        if (expiry !== undefined)
          yield* Fiber.interrupt(expiry).pipe(Effect.forkIn(ownerScope))
      })
    const close = (entry: PlaceEntry<A>, idleGeneration?: number) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const action = yield* entry.permit.withPermits(1)(
            Effect.sync(() => {
              if (
                idleGeneration !== undefined &&
                (entry.state !== "ready" ||
                  entry.generation !== idleGeneration ||
                  entry.holds > 0 ||
                  entry.kept)
              )
                return "ignore"
              if (entry.state === "closed" || entry.state === "closing")
                return "wait"
              entry.state = "closing"
              return "close"
            }),
          )
          if (action === "ignore") return yield* Effect.void
          if (action === "wait") return yield* Deferred.await(entry.closed)
          const result = yield* Effect.gen(function* () {
            yield* cancelExpiry(entry)
            if (entry.preparation !== undefined)
              yield* Fiber.interrupt(entry.preparation)
            const attachment = entry.attachment
            entry.attachment = undefined
            const drained = yield* (attachment?.drain ?? Effect.void).pipe(
              Effect.exit,
            )
            yield* Deferred.fail(
              entry.ready,
              failure(
                "closed",
                "The Task place closed before preparation completed.",
              ),
            )
            yield* Scope.close(entry.scope, Exit.void)
            yield* Scope.close(entry.capacityScope, Exit.void)
            if (entries.get(entry.selection.taskId) === entry)
              entries.delete(entry.selection.taskId)
            entry.state = "closed"
            if (Exit.isFailure(drained)) yield* drained
          }).pipe(Effect.exit)
          if (Exit.isFailure(result)) entry.state = "failed"
          yield* Deferred.done(entry.closed, result)
          return yield* result
        }),
      )
    const letGo = (entry: PlaceEntry<A>) =>
      Effect.gen(function* () {
        const next = yield* entry.permit.withPermits(1)(
          Effect.sync(() => {
            if (
              entries.get(entry.selection.taskId) !== entry ||
              !entry.workPending ||
              entry.attachment !== undefined ||
              entry.holds > 0 ||
              entry.kept
            )
              return "keep" as const
            if (entry.state === "ready") {
              entry.workPending = false
              return "idle" as const
            }
            return entry.state === "queued" || entry.state === "allocating"
              ? ("close" as const)
              : ("keep" as const)
          }),
        )
        if (next === "idle") yield* idle(entry)
        if (next === "close") yield* close(entry)
      })
    const retire = (entry: PlaceEntry<A>) =>
      Effect.gen(function* () {
        if (entries.get(entry.selection.taskId) !== entry || entry.workPending)
          return
        entry.retired = true
        if (entry.attachment === undefined && entry.holds === 0 && !entry.kept)
          yield* close(entry)
      })
    const idle = (entry: PlaceEntry<A>) =>
      Effect.gen(function* () {
        const shouldClose = yield* entry.permit.withPermits(1)(
          Effect.gen(function* () {
            if (
              entry.state === "closing" ||
              entry.state === "closed" ||
              entry.state === "failed"
            )
              return false
            entry.state = "ready"
            if (entry.holds > 0 || entry.kept) {
              yield* cancelExpiry(entry)
              return !(yield* entry.allocation!.activate)
            }
            if (entry.retired || !entry.retain) return true
            if (!(yield* entry.allocation!.park(close(entry)))) return true
            yield* cancelExpiry(entry)
            const generation = entry.generation
            entry.expiresAt = expiresAfter(
              yield* Clock.currentTimeMillis,
              entry.idleTimeout,
            )
            entry.expiry = yield* Effect.sleep(entry.idleTimeout).pipe(
              Effect.andThen(close(entry, generation)),
              Effect.forkIn(ownerScope),
            )
            return false
          }),
        )
        if (shouldClose) yield* close(entry)
      })
    const detach = (entry: PlaceEntry<A>, attachment: Attachment) =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          const current = yield* entry.permit.withPermits(1)(
            Effect.gen(function* () {
              if (entry.attachment !== attachment || entry.state !== "active")
                return false
              entry.state = "detaching"
              return true
            }),
          )
          if (!current) return
          const drained = yield* attachment.drain.pipe(Effect.exit)
          entry.attachment = undefined
          if (Exit.isFailure(drained)) {
            yield* close(entry)
            yield* drained
          }
          yield* idle(entry)
        }),
      )
    const claim = (entry: PlaceEntry<A>) =>
      entry.permit.withPermits(1)(
        Effect.gen(function* () {
          if (!present(entry)) return "retired" as const
          if (
            entry.allocation !== undefined &&
            !(yield* entry.allocation.activate)
          )
            return "reclaimed" as const
          entry.priority = "work"
          entry.idleTimeout = entry.normalIdleTimeout
          entry.shortened = false
          if (entry.attachment === undefined) entry.workPending = true
          yield* cancelExpiry(entry)
          yield* input.capacity.promote(entry.capacityId)
          return "promoted" as const
        }),
      )
    const promote = (entry: PlaceEntry<A>) =>
      Effect.gen(function* () {
        const claimed = yield* claim(entry)
        if (claimed === "retired")
          yield* failure(
            "closed",
            "Work cannot attach to a retired Task place.",
          )
        if (claimed === "reclaimed")
          yield* failure(
            "closed",
            "Work cannot attach to reclaimed Task place capacity.",
          )
      })
    const attach = (
      entry: PlaceEntry<A>,
      request: {
        readonly attemptId: string
      },
    ) =>
      Effect.gen(function* () {
        yield* promote(entry)
        const resource = yield* Deferred.await(entry.ready)
        const attachment = yield* entry.permit.withPermits(1)(
          Effect.gen(function* () {
            if (!present(entry))
              return yield* failure(
                "closed",
                "This Task place no longer owns its prepared resources.",
              )
            if (entry.state !== "ready")
              return yield* failure(
                "busy",
                "The Task place already has an Attempt attached.",
              )
            if (!(yield* entry.allocation!.activate))
              return yield* failure(
                "closed",
                "The place's idle capacity was reclaimed.",
              )
            entry.state = "attaching"
            entry.workPending = false
            entry.kept = false
            const scope = yield* Scope.fork(entry.scope)
            const activityScope = yield* Scope.fork(scope)
            const next: Attachment = {
              attemptId: request.attemptId,
              generation: ++entry.generation,
              scope,
              activityScope,
              drain: yield* Effect.cached(
                Scope.close(activityScope, Exit.void).pipe(
                  Effect.ensuring(Scope.close(scope, Exit.void)),
                ),
              ),
            }
            entry.attachment = next
            entry.used = true
            return next
          }),
        )
        yield* cancelExpiry(entry)
        const validate = Effect.suspend(() =>
          !stopped &&
          entries.get(entry.selection.taskId) === entry &&
          entry.state === "active" &&
          entry.attachment === attachment
            ? Effect.void
            : Effect.fail(
                failure(
                  "stale_attachment",
                  "This Attempt has no current authority on the Task place.",
                ),
              ),
        )
        const authority: PlaceAttemptAuthority = {
          attemptId: attachment.attemptId,
          generation: attachment.generation,
          validate,
          run: (operation) =>
            Effect.gen(function* () {
              const fiber = yield* entry.permit.withPermits(1)(
                validate.pipe(
                  Effect.andThen(
                    operation.pipe(Effect.forkIn(attachment.activityScope)),
                  ),
                ),
              )
              return yield* Fiber.join(fiber)
            }),
        }
        yield* Effect.addFinalizer(() => detach(entry, attachment))
        yield* entry.permit.withPermits(1)(
          Effect.gen(function* () {
            if (
              !present(entry) ||
              entry.state !== "attaching" ||
              entry.attachment !== attachment
            )
              yield* failure(
                "closed",
                "The Task place closed while its Attempt was attaching.",
              )
            entry.state = "active"
          }),
        )
        return {
          ...authority,
          resource,
          detach: detach(entry, attachment),
        } satisfies PlaceAttemptAttachment<A>
      }).pipe(Effect.onInterrupt(() => close(entry)))
    const ensure = (request: {
      readonly selection: PlaceSelection
      readonly priority: PlaceCapacityPriority
      readonly keeps?: string | undefined
      readonly retain: boolean
      readonly idleTimeout?: Duration.Input
      readonly prepare: Effect.Effect<
        A,
        Error,
        Scope.Scope | PlaceBeingPrepared
      >
    }) =>
      Effect.gen(function* () {
        const select = permit.withPermits(1)(
          Effect.gen(function* () {
            if (stopped)
              return yield* failure(
                "closed",
                "The place lifecycle owner has stopped.",
              )
            const previous = entries.get(request.selection.taskId)
            if (
              previous !== undefined &&
              previous.selection.identity === request.selection.identity &&
              previous.selection.placeId === request.selection.placeId &&
              previous.selection.units === request.selection.units &&
              present(previous)
            )
              return previous
            if (
              previous !== undefined &&
              request.priority === "prewarm" &&
              previous.workPending &&
              present(previous)
            )
              return previous
            if (
              previous?.attachment !== undefined ||
              (previous?.holds ?? 0) > 0 ||
              previous?.kept === true
            )
              return yield* failure(
                "busy",
                "A running Task must detach before changing its place selection.",
              )
            if (previous !== undefined) yield* close(previous)
            const scope = yield* Scope.make()
            const capacityScope = yield* Scope.make()
            const entry: PlaceEntry<A> = {
              selection: request.selection,
              scope,
              capacityScope,
              ready: yield* Deferred.make<A, PlaceLifecycleError>(),
              closed: yield* Deferred.make<void>(),
              permit: yield* Semaphore.make(1),
              capacityId: `${request.selection.taskId}:${++sequence}`,
              retain: request.retain,
              idleTimeout: request.idleTimeout ?? input.idleTimeout,
              normalIdleTimeout: request.idleTimeout ?? input.idleTimeout,
              shortened: false,
              workPending: request.priority === "work",
              priority: request.priority,
              state: "queued",
              allocation: undefined,
              attachment: undefined,
              expiry: undefined,
              preparation: undefined,
              retired: false,
              generation: 0,
              holds: 0,
              kept: false,
              startedAt: yield* Clock.currentTimeMillis,
              expiresAt: undefined,
              used: false,
            }
            entries.set(request.selection.taskId, entry)
            entry.preparation = yield* Effect.gen(function* () {
              entry.allocation = yield* input.capacity
                .acquire({
                  id: entry.capacityId,
                  taskId: entry.selection.taskId,
                  units: entry.selection.units,
                  source: entry.selection.source,
                  keeps: request.keeps,
                  priority: entry.priority,
                })
                .pipe(Scope.provide(capacityScope))
              if (!present(entry))
                yield* failure(
                  "closed",
                  "The Task place was retired while awaiting capacity.",
                )
              entry.state = "allocating"
              const resource = yield* request.prepare.pipe(
                Scope.provide(scope),
                Effect.provideService(
                  PlaceBeingPrepared,
                  PlaceBeingPrepared.of({ retire: retire(entry) }),
                ),
              )
              if (!present(entry))
                yield* failure(
                  "closed",
                  "The Task place was retired while preparing.",
                )
              entry.preparation = undefined
              entry.state = "ready"
              if (entry.priority === "prewarm") yield* idle(entry)
              yield* Deferred.succeed(entry.ready, resource)
            }).pipe(
              Effect.catchCause((cause) =>
                Effect.gen(function* () {
                  if (entry.state === "closing" || entry.state === "closed")
                    return
                  entry.state = "failed"
                  yield* Effect.logWarning(
                    "The Task place could not finish preparation.",
                    {
                      taskId: entry.selection.taskId,
                      cause: Cause.pretty(cause),
                    },
                  )
                  const failed = Cause.findErrorOption(cause)
                  yield* Deferred.fail(
                    entry.ready,
                    failure(
                      "preparation_failed",
                      `The Task place could not finish preparation: ${
                        Option.isSome(failed)
                          ? failed.value.message
                          : "it stopped before it was ready."
                      }`,
                      cause,
                    ),
                  )
                  entry.preparation = undefined
                  yield* close(entry).pipe(Effect.forkIn(ownerScope))
                }),
              ),
              Effect.ensuring(
                Effect.sync(() => {
                  entry.preparation = undefined
                }),
              ),
              Effect.forkIn(ownerScope),
            )
            return entry
          }),
        )
        let entry = yield* select
        while (request.priority === "work") {
          const claimed = yield* claim(entry)
          if (claimed === "promoted") break
          if (claimed === "retired")
            return yield* failure(
              "closed",
              "Work cannot attach to a retired Task place.",
            )
          yield* Effect.logInfo(
            "The Task's idle place was being reclaimed for other work as this work arrived, so this work waits for a fresh one.",
            {
              code: "place_reclaimed_at_start",
              taskId: entry.selection.taskId,
            },
          )
          yield* close(entry)
          entry = yield* select
        }
        return {
          selection: entry.selection,
          state: Effect.sync(() => entry.state),
          ready: Deferred.await(entry.ready),
          closed: Deferred.await(entry.closed),
          keep: entry.permit.withPermits(1)(
            Effect.sync(() => {
              entry.kept = true
            }),
          ),
          touch: Effect.suspend(() => entry.allocation?.touch ?? Effect.void),
          room: {
            count: (units: number) =>
              Effect.suspend(
                () => entry.allocation?.count(units) ?? Effect.succeed(false),
              ),
            full: Effect.suspend(
              () => entry.allocation?.full ?? Effect.succeed(false),
            ),
          },
          hold: Effect.acquireRelease(
            entry.permit.withPermits(1)(
              Effect.gen(function* () {
                if (
                  stopped ||
                  entries.get(entry.selection.taskId) !== entry ||
                  !["ready", "attaching", "active", "detaching"].includes(
                    entry.state,
                  ) ||
                  entry.allocation === undefined ||
                  !(yield* entry.allocation.activate)
                )
                  yield* failure(
                    "closed",
                    "The shared Task place no longer owns its capacity.",
                  )
                entry.holds += 1
                yield* cancelExpiry(entry)
              }),
            ),
            () =>
              entry.permit
                .withPermits(1)(
                  Effect.sync(() => {
                    entry.holds -= 1
                    return (
                      entry.holds === 0 &&
                      entry.attachment === undefined &&
                      entry.state === "ready"
                    )
                  }),
                )
                .pipe(
                  Effect.flatMap((park) => (park ? idle(entry) : Effect.void)),
                ),
          ),
          promote: claim(entry).pipe(
            Effect.map((claimed) => claimed === "promoted"),
          ),
          park: entry.permit
            .withPermits(1)(
              Effect.sync(() => {
                if (entry.state !== "ready") return false
                entry.workPending = false
                return true
              }),
            )
            .pipe(
              Effect.flatMap((ready) => (ready ? idle(entry) : Effect.void)),
            ),
          letGo: letGo(entry),
          attach: (request: Parameters<typeof attach>[1]) =>
            attach(entry, request),
          close: close(entry),
        }
      })
    yield* Effect.addFinalizer(() =>
      Effect.gen(function* () {
        stopped = true
        yield* Effect.forEach([...entries.values()], close, { discard: true })
      }),
    )
    return {
      ensure,
      setRetention: (
        taskId: string,
        retain: boolean,
        idleTimeout?: Duration.Input,
      ) =>
        Effect.gen(function* () {
          const entry = entries.get(taskId)
          if (entry === undefined) return
          const shouldClose = yield* entry.permit.withPermits(1)(
            Effect.sync(() => {
              entry.retain = retain
              if (idleTimeout !== undefined) {
                entry.idleTimeout = idleTimeout
                entry.normalIdleTimeout = idleTimeout
              }
              return (
                !retain &&
                !entry.workPending &&
                entry.attachment === undefined &&
                entry.holds === 0 &&
                !entry.kept
              )
            }),
          )
          if (shouldClose) yield* close(entry)
        }),
      shortenIdle: (taskId: string, idleTimeout: Duration.Input) =>
        Effect.gen(function* () {
          const entry = entries.get(taskId)
          if (entry === undefined) return
          yield* entry.permit.withPermits(1)(
            Effect.gen(function* () {
              if (
                entry.shortened ||
                entry.state !== "ready" ||
                entry.attachment !== undefined ||
                entry.workPending ||
                entry.holds > 0 ||
                entry.kept
              )
                return
              entry.shortened = true
              entry.idleTimeout = idleTimeout
              if (entry.expiry === undefined) return
              yield* cancelExpiry(entry)
              const generation = entry.generation
              entry.expiresAt = expiresAfter(
                yield* Clock.currentTimeMillis,
                idleTimeout,
              )
              entry.expiry = yield* Effect.sleep(idleTimeout).pipe(
                Effect.andThen(close(entry, generation)),
                Effect.forkIn(ownerScope),
              )
            }),
          )
        }),
      invalidate: (taskId: string) =>
        Effect.suspend(() => {
          const entry = entries.get(taskId)
          return entry === undefined ? Effect.void : retire(entry)
        }),
      letGo: (taskId: string) =>
        Effect.suspend(() => {
          const entry = entries.get(taskId)
          return entry === undefined ? Effect.void : letGo(entry)
        }),
      snapshot: Effect.sync(() =>
        [...entries.values()].map((entry) => ({
          ...entry.selection,
          state: entry.state,
          attemptId: entry.attachment?.attemptId ?? null,
          priority: entry.priority,
          workPending: entry.workPending,
          used: entry.used,
          startedAt: entry.startedAt,
          expiresAt: entry.expiresAt ?? null,
        })),
      ),
    }
  })
}
