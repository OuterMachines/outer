import {
  type UserThemeProfileId,
  UserThemeProfileIdSchema,
  validateThemeSelection,
} from "@outer/design-contract"
import {
  type OuterClientAppearanceCompareAndSet,
  OuterClientAppearanceCompareAndSetSchema,
  type OuterClientAppearanceDocumentV1,
  OuterClientAppearanceDocumentV1Schema,
  type OuterClientAppearanceReadResult,
  type OuterClientLocalStateFailure,
  OuterClientLocalStateHost,
  type OuterClientLocalStateHostService,
} from "@outer/client/local-state-host"
import { makeWebCrypto } from "@outer/utils/web-crypto"
import {
  Cause,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Schema,
  Semaphore,
  Stream,
} from "effect"

const appearanceSlot = "outer.client.appearance.v1"
const appearanceDocumentByteLimit = 1_048_576
const strictDecodeOptions = { onExcessProperty: "error" as const }
const uuidV4Pattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u

class OuterClientWebLocalStateHostDefect extends Error {
  readonly _tag = "OuterClientWebLocalStateHostDefect"
}

interface PreparedAppearanceDocument {
  readonly document: OuterClientAppearanceDocumentV1
  readonly json: string
}

interface PhysicalChange {
  readonly _tag: "change"
  readonly sequence: number
  readonly oldRaw: string | null
  readonly newRaw: string | null
}

interface PhysicalSourceFailure {
  readonly _tag: "failure"
  readonly sequence: number
  readonly failure: OuterClientLocalStateFailure
}

type PhysicalEvent = PhysicalChange | PhysicalSourceFailure

interface PublishedChange {
  readonly _tag: "change"
  readonly sequence: number
  readonly oldRaw: string | null
  readonly newRaw: string | null
  readonly value: OuterClientAppearanceReadResult
}

interface PublishedSourceFailure {
  readonly _tag: "failure"
  readonly sequence: number
  readonly failure: OuterClientLocalStateFailure
}

type PublishedEvent = PublishedChange | PublishedSourceFailure

const failure = (
  operation: OuterClientLocalStateFailure["operation"],
  reason: OuterClientLocalStateFailure["reason"],
): OuterClientLocalStateFailure =>
  Object.freeze({
    version: 1,
    _tag: "local-state-host-failure",
    operation,
    reason,
    redacted: true,
  })

const absent = (): OuterClientAppearanceReadResult =>
  Object.freeze({ version: 1, _tag: "absent" })

const corrupt = (): OuterClientAppearanceReadResult =>
  Object.freeze({ version: 1, _tag: "corrupt", redacted: true })

const encodedByteLength = (value: string) =>
  new TextEncoder().encode(value).length

const prepareDecodedDocument = (input: unknown) =>
  Schema.decodeUnknownEffect(
    OuterClientAppearanceDocumentV1Schema,
    strictDecodeOptions,
  )(input).pipe(
    Effect.flatMap((document) =>
      validateThemeSelection({
        library: document.themeLibrary,
        selection: document.themeSelection,
      }).pipe(Effect.as(document)),
    ),
    Effect.map((document) => {
      const encoded = Schema.encodeSync(OuterClientAppearanceDocumentV1Schema)(
        document,
      )
      return {
        document,
        json: JSON.stringify({
          version: encoded.version,
          revision: encoded.revision,
          themeLibrary: encoded.themeLibrary,
          themeSelection: encoded.themeSelection,
          presentationPreferences: encoded.presentationPreferences,
        }),
      }
    }),
  )

const prepareOperationDocument = (
  operation: "compare-and-set",
  input: OuterClientAppearanceDocumentV1,
): Effect.Effect<PreparedAppearanceDocument, OuterClientLocalStateFailure> =>
  prepareDecodedDocument(input).pipe(
    Effect.mapError(
      () =>
        new OuterClientWebLocalStateHostDefect(
          "The Web local-state host received an invalid appearance document.",
        ),
    ),
    Effect.orDie,
    Effect.flatMap((prepared) =>
      encodedByteLength(prepared.json) <= appearanceDocumentByteLimit
        ? Effect.succeed(prepared)
        : Effect.fail(failure(operation, "document-too-large")),
    ),
  )

const decodeStored = (
  raw: string | null,
): Effect.Effect<OuterClientAppearanceReadResult> => {
  if (raw === null) return Effect.succeed(absent())
  if (encodedByteLength(raw) > appearanceDocumentByteLimit) {
    return Effect.succeed(corrupt())
  }
  return Effect.try({
    try: () => Schema.decodeUnknownSync(Schema.Unknown)(JSON.parse(raw)),
    catch: (cause) => cause,
  }).pipe(
    Effect.flatMap(prepareDecodedDocument),
    Effect.match({
      onFailure: () => corrupt(),
      onSuccess: (prepared): OuterClientAppearanceReadResult =>
        prepared.json === raw
          ? Object.freeze({
              version: 1,
              _tag: "present",
              document: prepared.document,
            })
          : corrupt(),
    }),
  )
}

const physicalFailureReason = (
  cause: unknown,
): OuterClientLocalStateFailure["reason"] => {
  if (cause instanceof DOMException) {
    if (cause.name === "SecurityError" || cause.name === "NotAllowedError") {
      return "permission-denied"
    }
    if (cause.name === "QuotaExceededError") return "quota-exceeded"
  }
  return "io-failed"
}

const makeOuterClientWebLocalStateHost = Effect.gen(function* () {
  const lifecyclePermit = yield* Semaphore.make(1)
  const serializationPermit = yield* Semaphore.make(1)
  const physicalEvents = yield* Queue.unbounded<PhysicalEvent>()
  const subscribers = new Set<Queue.Queue<PublishedEvent>>()
  const operationsDrained = yield* Deferred.make<void>()
  const activeOperations = new Set<AbortController>()
  const retainedCauses: Array<Cause.Cause<unknown>> = []
  let open = true
  let acceptingEvents = true
  let eventSequence = 0
  let terminalSourceFailure: OuterClientLocalStateFailure | undefined

  const retainCause = (cause: unknown) => {
    retainedCauses.push(Cause.die(cause))
  }

  const nextSequence = () => {
    if (eventSequence === Number.MAX_SAFE_INTEGER) {
      const cause = new OuterClientWebLocalStateHostDefect(
        "The Web local-state physical event sequence was exhausted.",
      )
      retainCause(cause)
      return undefined
    }
    eventSequence += 1
    return eventSequence
  }

  const enqueueSourceFailure = (cause: unknown) => {
    if (!acceptingEvents || terminalSourceFailure !== undefined) return
    retainCause(cause)
    terminalSourceFailure = failure("changes", "io-failed")
    const sequence = nextSequence()
    if (sequence !== undefined) {
      Queue.offerUnsafe(physicalEvents, {
        _tag: "failure",
        sequence,
        failure: terminalSourceFailure,
      })
    }
  }

  let browserWindow: Window | undefined
  let storageListener: ((event: StorageEvent) => void) | undefined
  try {
    browserWindow = typeof window === "undefined" ? undefined : window
    if (browserWindow !== undefined) {
      storageListener = (event) => {
        if (!acceptingEvents || event.key !== appearanceSlot) return
        try {
          if (event.storageArea !== browserWindow?.localStorage) return
          const sequence = nextSequence()
          if (sequence !== undefined) {
            Queue.offerUnsafe(physicalEvents, {
              _tag: "change",
              sequence,
              oldRaw: event.oldValue,
              newRaw: event.newValue,
            })
          }
        } catch (cause) {
          enqueueSourceFailure(cause)
        }
      }
      browserWindow.addEventListener("storage", storageListener)
    }
  } catch (cause) {
    enqueueSourceFailure(cause)
  }

  const publishUnsafe = (event: PublishedEvent) => {
    for (const subscriber of subscribers) {
      if (!Queue.offerUnsafe(subscriber, event)) {
        throw new OuterClientWebLocalStateHostDefect(
          "A local-state subscriber queue closed while still registered.",
        )
      }
    }
  }

  const publishPhysicalEvent = (event: PhysicalEvent) =>
    event._tag === "failure"
      ? Effect.sync(() => publishUnsafe(event))
      : decodeStored(event.newRaw).pipe(
          Effect.tap((value) =>
            Effect.sync(() =>
              publishUnsafe({
                _tag: "change",
                sequence: event.sequence,
                oldRaw: event.oldRaw,
                newRaw: event.newRaw,
                value,
              }),
            ),
          ),
          Effect.asVoid,
        )

  const physicalEventWorker = Effect.forever(
    Queue.take(physicalEvents).pipe(
      Effect.flatMap((event) =>
        serializationPermit.withPermit(publishPhysicalEvent(event)),
      ),
    ),
  )
  // The worker lives with the host's scope, not with the fiber that built
  // the Layer: a child fork would be interrupted as soon as construction
  // returned and no committed change would ever reach a subscriber. The
  // host's finalizer interrupts it explicitly on close.
  const worker = yield* Effect.forkScoped(physicalEventWorker)

  const unavailable = (operation: OuterClientLocalStateFailure["operation"]) =>
    Effect.fail(failure(operation, "unavailable"))

  const withOperation = <A, E>(
    operation: OuterClientLocalStateFailure["operation"],
    evaluate: (signal: AbortSignal) => Effect.Effect<A, E>,
  ): Effect.Effect<A, E | OuterClientLocalStateFailure> =>
    Effect.uninterruptibleMask((restore) =>
      Effect.gen(function* () {
        const controller = new AbortController()
        yield* lifecyclePermit.withPermit(
          Effect.suspend(() => {
            if (!open) return unavailable(operation)
            activeOperations.add(controller)
            return Effect.void
          }),
        )
        return yield* restore(evaluate(controller.signal)).pipe(
          Effect.ensuring(
            Effect.uninterruptible(
              lifecyclePermit.withPermit(
                Effect.sync(() => {
                  activeOperations.delete(controller)
                  if (!open && activeOperations.size === 0) {
                    Deferred.doneUnsafe(
                      operationsDrained,
                      Effect.succeed(undefined),
                    )
                  }
                }),
              ),
            ),
          ),
        )
      }),
    )

  const storageFor = (
    operation: OuterClientLocalStateFailure["operation"],
  ): Effect.Effect<Storage, OuterClientLocalStateFailure> =>
    Effect.try({
      try: () => browserWindow?.localStorage,
      catch: (cause) => {
        retainCause(cause)
        return failure(operation, physicalFailureReason(cause))
      },
    }).pipe(
      Effect.flatMap((storage) =>
        storage === undefined
          ? unavailable(operation)
          : Effect.succeed(storage),
      ),
    )

  const underWebLock = <A>(
    operation: OuterClientLocalStateFailure["operation"],
    signal: AbortSignal,
    evaluate: (storage: Storage) => A,
  ): Effect.Effect<A, OuterClientLocalStateFailure> =>
    Effect.gen(function* () {
      const storage = yield* storageFor(operation)
      const lockManager = yield* Effect.try({
        try: () =>
          typeof navigator === "undefined" ? undefined : navigator.locks,
        catch: (cause) => {
          retainCause(cause)
          return failure(operation, physicalFailureReason(cause))
        },
      })
      if (lockManager === undefined)
        return yield* Effect.try({
          try: () => evaluate(storage),
          catch: (cause) => {
            retainCause(cause)
            return failure(operation, physicalFailureReason(cause))
          },
        })
      return yield* Effect.tryPromise({
        try: (effectSignal) => {
          const abort = () => controllerAbort(signal)
          effectSignal.addEventListener("abort", abort, { once: true })
          return lockManager
            .request(appearanceSlot, { mode: "exclusive", signal }, () =>
              evaluate(storage),
            )
            .finally(() => effectSignal.removeEventListener("abort", abort))
        },
        catch: (cause) => {
          retainCause(cause)
          return failure(
            operation,
            !open &&
              cause instanceof DOMException &&
              cause.name === "AbortError"
              ? "unavailable"
              : physicalFailureReason(cause),
          )
        },
      })
    })

  const controllerAbort = (signal: AbortSignal) => {
    if (!signal.aborted) {
      const controller = Array.from(activeOperations).find(
        (candidate) => candidate.signal === signal,
      )
      controller?.abort()
    }
  }

  const readRaw = (
    operation: OuterClientLocalStateFailure["operation"],
    signal: AbortSignal,
  ) =>
    underWebLock(operation, signal, (storage) =>
      storage.getItem(appearanceSlot),
    )

  const readAppearance = withOperation("read", (signal) =>
    serializationPermit.withPermit(
      readRaw("read", signal).pipe(Effect.flatMap(decodeStored)),
    ),
  )

  const compareAndSetAppearance = (input: OuterClientAppearanceCompareAndSet) =>
    withOperation("compare-and-set", (signal) =>
      Effect.gen(function* () {
        const decodedInput = yield* Schema.decodeUnknownEffect(
          OuterClientAppearanceCompareAndSetSchema,
          strictDecodeOptions,
        )(input).pipe(
          Effect.mapError(
            () =>
              new OuterClientWebLocalStateHostDefect(
                "The Web local-state host received an invalid compare-and-set input.",
              ),
          ),
          Effect.orDie,
        )
        const expected =
          decodedInput.expected._tag === "absent"
            ? undefined
            : yield* prepareOperationDocument(
                "compare-and-set",
                decodedInput.expected.document,
              )
        if (
          expected !== undefined &&
          expected.document.revision === Number.MAX_SAFE_INTEGER
        ) {
          return yield* Effect.fail(
            failure("compare-and-set", "revision-exhausted"),
          )
        }
        const requiredRevision =
          expected === undefined ? 1 : expected.document.revision + 1
        if (decodedInput.next.revision !== requiredRevision) {
          return Object.freeze({
            version: 1 as const,
            _tag: "conflict" as const,
            redacted: true as const,
          })
        }
        const next = yield* prepareOperationDocument(
          "compare-and-set",
          decodedInput.next,
        )
        return yield* serializationPermit.withPermit(
          underWebLock("compare-and-set", signal, (storage) => {
            const current = storage.getItem(appearanceSlot)
            if (
              (expected === undefined && current !== null) ||
              (expected !== undefined && expected.json !== current)
            ) {
              return Object.freeze({
                version: 1 as const,
                _tag: "conflict" as const,
                redacted: true as const,
              })
            }
            if (!open || !acceptingEvents) {
              throw new DOMException(
                "The local-state host is closed.",
                "AbortError",
              )
            }
            const sequence = nextSequence()
            if (sequence === undefined) {
              throw new OuterClientWebLocalStateHostDefect(
                "The local-state publication sequence was exhausted.",
              )
            }
            storage.setItem(appearanceSlot, next.json)
            if (
              !Queue.offerUnsafe(physicalEvents, {
                _tag: "change",
                sequence,
                oldRaw: current,
                newRaw: next.json,
              })
            ) {
              throw new OuterClientWebLocalStateHostDefect(
                "The local-state physical event queue closed during a committed transition.",
              )
            }
            return Object.freeze({
              version: 1 as const,
              _tag: "committed" as const,
              document: next.document,
            })
          }),
        )
      }),
    )

  const resetCorruptAppearance = withOperation("reset-corrupt", (signal) =>
    serializationPermit.withPermit(
      underWebLock("reset-corrupt", signal, (storage) =>
        storage.getItem(appearanceSlot),
      ).pipe(
        Effect.flatMap((raw) => decodeStored(raw).pipe(Effect.as(raw))),
        Effect.flatMap((raw) =>
          decodeStored(raw).pipe(
            Effect.flatMap((current) =>
              current._tag !== "corrupt"
                ? Effect.succeed(
                    Object.freeze({
                      version: 1 as const,
                      _tag: "conflict" as const,
                      redacted: true as const,
                    }),
                  )
                : underWebLock("reset-corrupt", signal, (storage) => {
                    if (storage.getItem(appearanceSlot) !== raw) {
                      return Object.freeze({
                        version: 1 as const,
                        _tag: "conflict" as const,
                        redacted: true as const,
                      })
                    }
                    if (!open || !acceptingEvents) {
                      throw new DOMException(
                        "The local-state host is closed.",
                        "AbortError",
                      )
                    }
                    const sequence = nextSequence()
                    if (sequence === undefined) {
                      throw new OuterClientWebLocalStateHostDefect(
                        "The local-state publication sequence was exhausted.",
                      )
                    }
                    storage.removeItem(appearanceSlot)
                    if (
                      !Queue.offerUnsafe(physicalEvents, {
                        _tag: "change",
                        sequence,
                        oldRaw: raw,
                        newRaw: null,
                      })
                    ) {
                      throw new OuterClientWebLocalStateHostDefect(
                        "The local-state physical event queue closed during a committed reset.",
                      )
                    }
                    return Object.freeze({
                      version: 1 as const,
                      _tag: "reset" as const,
                    })
                  }),
            ),
          ),
        ),
      ),
    ),
  )

  const allocateThemeProfileId = withOperation(
    "allocate-profile-id",
    () =>
      Effect.suspend(() => makeWebCrypto(globalThis.crypto).randomUUIDv4).pipe(
        Effect.flatMap((uuid) =>
          Effect.try(() => {
            if (!uuidV4Pattern.test(uuid)) {
              throw new OuterClientWebLocalStateHostDefect(
                "The physical UUID owner returned a noncanonical UUID-v4.",
              )
            }
            return Schema.decodeUnknownSync(
              UserThemeProfileIdSchema,
              strictDecodeOptions,
            )(`user_${uuid}`)
          }),
        ),
        Effect.mapError((cause) => {
          retainCause(cause)
          return failure("allocate-profile-id", "uuid-unavailable")
        }),
      ) satisfies Effect.Effect<
        UserThemeProfileId,
        OuterClientLocalStateFailure
      >,
  )

  const appearanceChanges = Stream.unwrap(
    Effect.gen(function* () {
      const subscription = yield* Effect.acquireRelease(
        Queue.unbounded<PublishedEvent>().pipe(
          Effect.tap((queue) =>
            serializationPermit.withPermit(
              Effect.sync(() => subscribers.add(queue)),
            ),
          ),
        ),
        (queue) =>
          serializationPermit.withPermit(
            Effect.sync(() => subscribers.delete(queue)).pipe(
              Effect.andThen(Queue.shutdown(queue)),
            ),
          ),
      )
      const snapshot = yield* withOperation("changes", (signal) =>
        serializationPermit.withPermit(
          readRaw("changes", signal).pipe(
            Effect.flatMap((raw) =>
              decodeStored(raw).pipe(
                Effect.map((value) => ({
                  floor: eventSequence,
                  raw,
                  sourceFailure: terminalSourceFailure,
                  value,
                })),
              ),
            ),
          ),
        ),
      )
      if (snapshot.sourceFailure !== undefined) {
        return Stream.fail(snapshot.sourceFailure)
      }
      let currentRaw = snapshot.raw
      let currentValue = snapshot.value
      const pendingByPredecessor = new Map<string | null, PublishedChange>()

      const isOlderPresentTransition = (event: PublishedChange) =>
        currentValue._tag === "present" &&
        event.value._tag === "present" &&
        event.value.document.revision < currentValue.document.revision

      const isCurrentPresentTransition = (event: PublishedChange) =>
        currentValue._tag === "present" &&
        event.value._tag === "present" &&
        event.newRaw === currentRaw

      const reconcileChange = (
        event: PublishedChange,
      ): Effect.Effect<
        ReadonlyArray<OuterClientAppearanceReadResult>,
        OuterClientLocalStateFailure
      > =>
        Effect.suspend(() => {
          if (
            isOlderPresentTransition(event) ||
            isCurrentPresentTransition(event)
          ) {
            return Effect.succeed([])
          }
          if (event.oldRaw !== currentRaw) {
            const pending = pendingByPredecessor.get(event.oldRaw)
            if (pending === undefined) {
              pendingByPredecessor.set(event.oldRaw, event)
              return Effect.succeed([])
            }
            if (pending.newRaw === event.newRaw) return Effect.succeed([])
            const cause = new OuterClientWebLocalStateHostDefect(
              "The Web local-state transition lane received conflicting successors.",
            )
            retainCause(cause)
            return Effect.fail(failure("changes", "io-failed"))
          }

          if (event.newRaw === currentRaw) return Effect.succeed([])

          const values: Array<OuterClientAppearanceReadResult> = []
          let next: PublishedChange | undefined = event
          while (next !== undefined) {
            pendingByPredecessor.delete(next.oldRaw)
            if (next.newRaw === currentRaw || isOlderPresentTransition(next)) {
              break
            }
            currentRaw = next.newRaw
            currentValue = next.value
            values.push(next.value)
            for (const [predecessor, pending] of pendingByPredecessor) {
              if (
                isOlderPresentTransition(pending) ||
                isCurrentPresentTransition(pending)
              ) {
                pendingByPredecessor.delete(predecessor)
              }
            }
            next = pendingByPredecessor.get(currentRaw)
          }
          return Effect.succeed(values)
        })

      const live = Stream.fromQueue(subscription).pipe(
        Stream.filter((event) => event.sequence > snapshot.floor),
        Stream.mapEffect((event) => {
          if (event._tag === "failure") return Effect.fail(event.failure)
          return reconcileChange(event)
        }),
        Stream.flatMap((values) => Stream.fromIterable(values)),
        Stream.concat(Stream.fail(failure("changes", "source-completed"))),
      )
      return Stream.concat(Stream.succeed(snapshot.value), live)
    }),
  )

  yield* Effect.addFinalizer((bodyExit) =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        if (
          Exit.isFailure(bodyExit) &&
          !Cause.hasInterruptsOnly(bodyExit.cause)
        ) {
          retainedCauses.push(bodyExit.cause)
        }
        yield* lifecyclePermit.withPermit(
          Effect.sync(() => {
            open = false
            acceptingEvents = false
            for (const controller of activeOperations) controller.abort()
            if (activeOperations.size === 0) {
              Deferred.doneUnsafe(operationsDrained, Effect.succeed(undefined))
            }
          }),
        )
        yield* Deferred.await(operationsDrained)
        yield* Fiber.interrupt(worker)
        if (browserWindow !== undefined && storageListener !== undefined) {
          browserWindow.removeEventListener("storage", storageListener)
        }
        yield* Queue.shutdown(physicalEvents)
        for (const subscriber of subscribers) {
          yield* Queue.shutdown(subscriber)
        }
        subscribers.clear()
        retainedCauses.length = 0
      }),
    ),
  )

  return Object.freeze({
    readAppearance,
    compareAndSetAppearance,
    appearanceChanges,
    resetCorruptAppearance,
    allocateThemeProfileId,
  } satisfies OuterClientLocalStateHostService)
})

export const makeOuterClientWebLocalStateHostLayer: Layer.Layer<OuterClientLocalStateHost> =
  Layer.effect(OuterClientLocalStateHost, makeOuterClientWebLocalStateHost)
