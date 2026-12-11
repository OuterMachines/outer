import {
  OuterHostApplicationActivity,
  type OuterHostApplicationActivityValue,
  OuterHostApplicationActivitySchema,
  OuterHostFocus,
  type OuterHostFocusValue,
  OuterHostFocusSchema,
} from "@outer/client/host"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Queue,
  Schema,
  Scope,
  Semaphore,
  Stream,
} from "effect"

type WindowEnvironmentSource = "activity" | "focus"
type WindowEnvironmentEvent = WindowEnvironmentSource

interface OuterClientWebWindowDiagnosticVerificationEntry {
  readonly operation: WindowEnvironmentSource
  readonly latestBeforeClose: {
    readonly sequence: number
    readonly redacted: true
  } | null
  readonly replacementCount: number
  readonly clearedAfterClose: boolean
}

type OuterClientWebWindowDiagnosticVerificationSnapshot = readonly [
  OuterClientWebWindowDiagnosticVerificationEntry,
  OuterClientWebWindowDiagnosticVerificationEntry,
]

interface WindowEnvironmentDiagnosticRecord {
  readonly cause: Cause.Cause<never>
  readonly sequence: number
  readonly replacementCount: number
}

interface InstalledListener {
  readonly target: EventTarget
  readonly type: "visibilitychange" | "focus" | "blur"
  readonly listener: EventListener
}

type SourceDelivery<A> =
  | {
      readonly _tag: "value"
      readonly value: A
    }
  | {
      readonly _tag: "failure"
      readonly cause: Cause.Cause<never>
    }

interface SourceState<A> {
  current: A | undefined
  open: boolean
  terminal: Cause.Cause<never> | undefined
  terminalObserved: boolean
  terminalOwnedByClose: boolean
  readonly subscribers: Set<Queue.Queue<SourceDelivery<A>>>
}

type SourceSubscription<A> =
  | {
      readonly _tag: "live"
      readonly queue: Queue.Queue<SourceDelivery<A>>
      readonly snapshot: A
    }
  | {
      readonly _tag: "terminal"
      readonly queue: Queue.Queue<SourceDelivery<A>>
      readonly cause: Cause.Cause<never>
    }
  | {
      readonly _tag: "closed"
      readonly queue: Queue.Queue<SourceDelivery<A>>
      readonly cause: Cause.Cause<never>
    }

const decodeActivity = Schema.decodeUnknownSync(
  OuterHostApplicationActivitySchema,
  { onExcessProperty: "error" },
)
const decodeFocus = Schema.decodeUnknownSync(OuterHostFocusSchema, {
  onExcessProperty: "error",
})

class OuterClientWebWindowEnvironmentDefect extends Error {
  readonly _tag = "OuterClientWebWindowEnvironmentDefect"
}

class OuterClientWebWindowDiagnosticVerificationDefect extends Error {
  readonly _tag = "OuterClientWebWindowDiagnosticVerificationDefect"
}

interface WindowDiagnosticReceiptEffects {
  readonly current: Effect.Effect<OuterClientWebWindowDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<OuterClientWebWindowDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<OuterClientWebWindowDiagnosticVerificationSnapshot>
}

class WebWindowDiagnosticVerificationReceipt {
  readonly #effects: Effect.Effect<WindowDiagnosticReceiptEffects>
  readonly current: Effect.Effect<OuterClientWebWindowDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<OuterClientWebWindowDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<OuterClientWebWindowDiagnosticVerificationSnapshot>

  constructor(effects: Effect.Effect<WindowDiagnosticReceiptEffects>) {
    this.#effects = effects
    this.current = this.#effects.pipe(
      Effect.flatMap((receiptEffects) => receiptEffects.current),
    )
    this.final = this.#effects.pipe(
      Effect.flatMap((receiptEffects) => receiptEffects.final),
    )
    this.awaitCleared = this.#effects.pipe(
      Effect.flatMap((receiptEffects) => receiptEffects.awaitCleared),
    )
    Object.freeze(this)
  }
}

export type OuterClientWebWindowDiagnosticVerificationReceipt =
  WebWindowDiagnosticVerificationReceipt

interface OuterClientWebWindowEnvironmentVerification {
  readonly layer: Layer.Layer<OuterHostApplicationActivity | OuterHostFocus>
  readonly receipt: OuterClientWebWindowDiagnosticVerificationReceipt
}

const sameActivity = (
  left: OuterHostApplicationActivityValue,
  right: OuterHostApplicationActivityValue,
) => left.active === right.active

const sameFocus = (left: OuterHostFocusValue, right: OuterHostFocusValue) =>
  left.focused === right.focused

const combineSequentially = (causes: ReadonlyArray<Cause.Cause<never>>) => {
  const [first, ...rest] = causes
  if (first === undefined) return undefined
  return rest.reduce((combined, cause) => Cause.combine(combined, cause), first)
}

const retainClosedBodyCause = (
  cause: Cause.Cause<unknown>,
): Cause.Cause<never> | undefined => {
  const causes: Array<Cause.Cause<never>> = []
  for (const reason of cause.reasons) {
    if (Cause.isDieReason(reason)) {
      causes.push(Cause.die(reason.defect))
    } else if (Cause.isFailReason(reason)) {
      causes.push(Cause.die(reason.error))
    }
  }
  return combineSequentially(causes)
}

const makeOuterClientWebWindowEnvironmentCore = (
  verificationEnabled: boolean,
) =>
  Effect.uninterruptibleMask(() =>
    Effect.gen(function* () {
      const browserWindow = typeof window === "undefined" ? undefined : window
      const browserDocument =
        typeof document === "undefined" ? undefined : document
      const publicationPermit = yield* Semaphore.make(1)
      const physicalEvents = yield* Queue.unbounded<WindowEnvironmentEvent>()
      const initialized = yield* Deferred.make<void>()
      const workerScope = yield* Scope.make("sequential")
      const installed: Array<InstalledListener> = []
      const terminalOrder: Array<WindowEnvironmentSource> = []
      const diagnostics = new Map<
        WindowEnvironmentSource,
        WindowEnvironmentDiagnosticRecord
      >()
      const verificationCustody = verificationEnabled
        ? {
            final:
              yield* Deferred.make<OuterClientWebWindowDiagnosticVerificationSnapshot>(),
            cleared:
              yield* Deferred.make<OuterClientWebWindowDiagnosticVerificationSnapshot>(),
          }
        : undefined
      let diagnosticSequence = 0
      const activityState: SourceState<OuterHostApplicationActivityValue> = {
        current: undefined,
        open: true,
        terminal: undefined,
        terminalObserved: false,
        terminalOwnedByClose: false,
        subscribers: new Set(),
      }
      const focusState: SourceState<OuterHostFocusValue> = {
        current: undefined,
        open: true,
        terminal: undefined,
        terminalObserved: false,
        terminalOwnedByClose: false,
        subscribers: new Set(),
      }
      let accepting = true

      const stateFor = (source: WindowEnvironmentSource) =>
        source === "activity" ? activityState : focusState

      const retain = (
        source: WindowEnvironmentSource,
        cause: Cause.Cause<never>,
      ) => {
        const nextSequence = diagnosticSequence + 1
        if (!Number.isSafeInteger(nextSequence)) {
          throw new OuterClientWebWindowDiagnosticVerificationDefect(
            "The Web window diagnostic sequence was exhausted.",
          )
        }
        diagnosticSequence = nextSequence
        const previous = diagnostics.get(source)
        diagnostics.set(source, {
          cause,
          sequence: nextSequence,
          replacementCount:
            previous === undefined ? 0 : previous.replacementCount + 1,
        })
      }

      const snapshotDiagnostics = (
        clearedAfterClose: boolean,
      ): OuterClientWebWindowDiagnosticVerificationSnapshot => {
        const entry = (
          operation: WindowEnvironmentSource,
        ): OuterClientWebWindowDiagnosticVerificationEntry => {
          const record = diagnostics.get(operation)
          return Object.freeze({
            operation,
            latestBeforeClose:
              record === undefined
                ? null
                : Object.freeze({
                    sequence: record.sequence,
                    redacted: true,
                  }),
            replacementCount: record?.replacementCount ?? 0,
            clearedAfterClose,
          })
        }
        return Object.freeze([entry("activity"), entry("focus")])
      }

      const verification:
        | OuterClientWebWindowDiagnosticVerificationReceipt
        | undefined =
        verificationCustody === undefined
          ? undefined
          : new WebWindowDiagnosticVerificationReceipt(
              Effect.succeed(
                Object.freeze({
                  current: Effect.sync(() => {
                    if (!accepting) {
                      throw new OuterClientWebWindowDiagnosticVerificationDefect(
                        "The Web window diagnostic owner is closed.",
                      )
                    }
                    return snapshotDiagnostics(false)
                  }),
                  final: Deferred.await(verificationCustody.final),
                  awaitCleared: Deferred.await(verificationCustody.cleared),
                }),
              ),
            )

      const terminalizeUnsafe = <A>(
        source: WindowEnvironmentSource,
        state: SourceState<A>,
        cause: Cause.Cause<never>,
      ) => {
        if (!state.open) return
        state.open = false
        state.terminal = cause
        retain(source, cause)
        terminalOrder.push(source)
        const delivery: SourceDelivery<A> = { _tag: "failure", cause }
        for (const subscriber of state.subscribers) {
          Queue.offerUnsafe(subscriber, delivery)
        }
      }

      const terminalize = <A>(
        source: WindowEnvironmentSource,
        state: SourceState<A>,
        cause: Cause.Cause<never>,
      ) =>
        publicationPermit.withPermit(
          Effect.sync(() => terminalizeUnsafe(source, state, cause)),
        )

      const readActivity = (): OuterHostApplicationActivityValue => {
        if (browserDocument === undefined) {
          throw new OuterClientWebWindowEnvironmentDefect(
            "The Web activity source requires a document.",
          )
        }
        return Object.freeze(
          decodeActivity({
            version: 1,
            active: browserDocument.visibilityState === "visible",
          }),
        )
      }

      const readFocus = (): OuterHostFocusValue => {
        if (
          browserDocument === undefined ||
          typeof browserDocument.hasFocus !== "function"
        ) {
          throw new OuterClientWebWindowEnvironmentDefect(
            "The Web focus source requires document.hasFocus.",
          )
        }
        return Object.freeze(
          decodeFocus({ version: 1, focused: browserDocument.hasFocus() }),
        )
      }

      const publishValue = <A>(
        state: SourceState<A>,
        next: A,
        same: (left: A, right: A) => boolean,
      ) =>
        publicationPermit.withPermit(
          Effect.sync(() => {
            if (!accepting || !state.open) return
            if (state.current !== undefined && same(state.current, next)) return
            state.current = next
            const delivery: SourceDelivery<A> = { _tag: "value", value: next }
            for (const subscriber of state.subscribers) {
              if (!Queue.offerUnsafe(subscriber, delivery)) {
                throw new OuterClientWebWindowEnvironmentDefect(
                  "A Web window environment subscriber closed while registered.",
                )
              }
            }
          }),
        )

      const publishActivity = Effect.sync(readActivity).pipe(
        Effect.flatMap((next) =>
          publishValue(activityState, next, sameActivity),
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : terminalize("activity", activityState, cause),
        ),
      )

      const publishFocus = Effect.sync(readFocus).pipe(
        Effect.flatMap((next) => publishValue(focusState, next, sameFocus)),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : terminalize("focus", focusState, cause),
        ),
      )

      const processPhysicalEvent = (event: WindowEnvironmentEvent) =>
        event === "activity" ? publishActivity : publishFocus

      const worker = yield* Deferred.await(initialized).pipe(
        Effect.andThen(
          Effect.forever(
            Queue.take(physicalEvents).pipe(
              Effect.flatMap(processPhysicalEvent),
            ),
          ),
        ),
        Effect.onExit((exit) => {
          if (!accepting) return Effect.void
          const cause = Cause.die(
            new OuterClientWebWindowEnvironmentDefect(
              Exit.isSuccess(exit)
                ? "The Web window environment worker completed unexpectedly."
                : "The Web window environment worker terminated unexpectedly.",
            ),
          )
          return terminalize("activity", activityState, cause).pipe(
            Effect.andThen(terminalize("focus", focusState, cause)),
          )
        }),
        Effect.forkIn(workerScope),
      )

      yield* Effect.addFinalizer((bodyExit) =>
        Effect.uninterruptible(
          Effect.gen(function* () {
            const bodyCause = Exit.isFailure(bodyExit)
              ? retainClosedBodyCause(bodyExit.cause)
              : undefined
            const cleanupCauses: Array<Cause.Cause<never>> = []

            yield* publicationPermit.withPermit(
              Effect.sync(() => {
                accepting = false
              }),
            )

            yield* Fiber.interrupt(worker)
            const workerExit = yield* Fiber.await(worker)
            if (
              Exit.isFailure(workerExit) &&
              !Cause.hasInterruptsOnly(workerExit.cause)
            ) {
              cleanupCauses.push(workerExit.cause)
            }
            const workerScopeExit = yield* Effect.exit(
              Scope.close(workerScope, Exit.void),
            )
            if (Exit.isFailure(workerScopeExit)) {
              cleanupCauses.push(workerScopeExit.cause)
            }

            for (const registration of installed.toReversed()) {
              const removed = yield* Effect.exit(
                Effect.sync(() =>
                  registration.target.removeEventListener(
                    registration.type,
                    registration.listener,
                  ),
                ),
              )
              if (Exit.isFailure(removed)) cleanupCauses.push(removed.cause)
            }
            installed.length = 0

            const retainedSourceCauses = yield* publicationPermit.withPermit(
              Effect.gen(function* () {
                const retained: Array<Cause.Cause<never>> = []
                for (const source of terminalOrder) {
                  const state = stateFor(source)
                  const cause = state.terminal
                  if (
                    cause !== undefined &&
                    !state.terminalObserved &&
                    !retained.includes(cause)
                  ) {
                    state.terminalOwnedByClose = true
                    retained.push(cause)
                  }
                }
                const activitySubscribers = [...activityState.subscribers]
                const focusSubscribers = [...focusState.subscribers]
                activityState.subscribers.clear()
                focusState.subscribers.clear()
                for (const queue of activitySubscribers) {
                  yield* Queue.shutdown(queue)
                }
                for (const queue of focusSubscribers) {
                  yield* Queue.shutdown(queue)
                }
                yield* Queue.shutdown(physicalEvents)
                activityState.current = undefined
                focusState.current = undefined
                return retained
              }),
            )

            const finalSnapshot =
              verificationCustody === undefined
                ? undefined
                : snapshotDiagnostics(false)
            if (
              finalSnapshot !== undefined &&
              verificationCustody !== undefined
            ) {
              yield* Deferred.succeed(verificationCustody.final, finalSnapshot)
            }
            diagnostics.clear()
            if (
              finalSnapshot !== undefined &&
              verificationCustody !== undefined
            ) {
              const [activity, focus] = finalSnapshot
              yield* Deferred.succeed(
                verificationCustody.cleared,
                Object.freeze([
                  Object.freeze({ ...activity, clearedAfterClose: true }),
                  Object.freeze({ ...focus, clearedAfterClose: true }),
                ]),
              )
            }
            const causes = [
              ...(bodyCause === undefined ? [] : [bodyCause]),
              ...retainedSourceCauses,
              ...cleanupCauses,
            ]
            const closeCause = combineSequentially(causes)
            if (closeCause !== undefined) yield* Effect.failCause(closeCause)
          }),
        ),
      )

      if (
        browserWindow === undefined ||
        browserDocument === undefined ||
        typeof browserWindow.addEventListener !== "function" ||
        typeof browserWindow.removeEventListener !== "function" ||
        typeof browserDocument.addEventListener !== "function" ||
        typeof browserDocument.removeEventListener !== "function"
      ) {
        return yield* Effect.die(
          new OuterClientWebWindowEnvironmentDefect(
            "The Web window environment requires observable window and document primitives.",
          ),
        )
      }

      const enqueue = (source: WindowEnvironmentSource) => {
        if (!accepting) return
        if (!Queue.offerUnsafe(physicalEvents, source)) {
          const cause = Cause.die(
            new OuterClientWebWindowEnvironmentDefect(
              "The Web window event queue closed while its owner was active.",
            ),
          )
          terminalizeUnsafe("activity", activityState, cause)
          terminalizeUnsafe("focus", focusState, cause)
        }
      }
      const visibilityListener = () => enqueue("activity")
      const focusListener = () => enqueue("focus")

      const install = (
        source: WindowEnvironmentSource,
        target: EventTarget,
        type: InstalledListener["type"],
        listener: EventListener,
      ) =>
        Effect.sync(() => {
          target.addEventListener(type, listener)
          installed.push({ target, type, listener })
        }).pipe(
          Effect.onError((cause) => Effect.sync(() => retain(source, cause))),
        )

      yield* install(
        "activity",
        browserDocument,
        "visibilitychange",
        visibilityListener,
      ).pipe(
        Effect.andThen(install("focus", browserWindow, "focus", focusListener)),
        Effect.andThen(install("focus", browserWindow, "blur", focusListener)),
      )

      const initialActivity = yield* Effect.sync(readActivity).pipe(
        Effect.onError((cause) => Effect.sync(() => retain("activity", cause))),
      )
      const initialFocus = yield* Effect.sync(readFocus).pipe(
        Effect.onError((cause) => Effect.sync(() => retain("focus", cause))),
      )
      activityState.current = initialActivity
      focusState.current = initialFocus
      yield* Deferred.succeed(initialized, undefined)

      const changes = <A>(state: SourceState<A>): Stream.Stream<A> => {
        const claimTerminal = (cause: Cause.Cause<never>) =>
          publicationPermit.withPermit(
            Effect.suspend(() => {
              if (state.terminalOwnedByClose) return Effect.interrupt
              state.terminalObserved = true
              return Effect.failCause(cause)
            }),
          )

        return Stream.unwrap(
          Effect.acquireRelease(
            Queue.unbounded<SourceDelivery<A>>().pipe(
              Effect.flatMap((queue) =>
                publicationPermit.withPermit(
                  Effect.sync((): SourceSubscription<A> => {
                    if (!accepting) {
                      return {
                        _tag: "closed",
                        queue,
                        cause: Cause.die(
                          new OuterClientWebWindowEnvironmentDefect(
                            "The Web window environment is closed.",
                          ),
                        ),
                      }
                    }
                    if (state.terminal !== undefined) {
                      return {
                        _tag: "terminal",
                        queue,
                        cause: state.terminal,
                      }
                    }
                    if (state.current === undefined) {
                      return {
                        _tag: "closed",
                        queue,
                        cause: Cause.die(
                          new OuterClientWebWindowEnvironmentDefect(
                            "The Web window environment has no current snapshot.",
                          ),
                        ),
                      }
                    }
                    state.subscribers.add(queue)
                    return { _tag: "live", queue, snapshot: state.current }
                  }),
                ),
              ),
            ),
            (subscription) =>
              publicationPermit.withPermit(
                Effect.sync(() => {
                  state.subscribers.delete(subscription.queue)
                }).pipe(Effect.andThen(Queue.shutdown(subscription.queue))),
              ),
          ).pipe(
            Effect.map((subscription) => {
              if (subscription._tag !== "live") {
                return Stream.fromEffect(claimTerminal(subscription.cause))
              }
              const live = Stream.fromQueue(subscription.queue).pipe(
                Stream.mapEffect((delivery) =>
                  delivery._tag === "value"
                    ? Effect.succeed(delivery.value)
                    : claimTerminal(delivery.cause),
                ),
              )
              return Stream.concat(Stream.succeed(subscription.snapshot), live)
            }),
          ),
        )
      }

      return {
        context: Context.make(
          OuterHostApplicationActivity,
          Object.freeze({ changes: changes(activityState) }),
        ).pipe(
          Context.add(
            OuterHostFocus,
            Object.freeze({ changes: changes(focusState) }),
          ),
        ),
        verification,
      }
    }),
  )

const makeOuterClientWebWindowEnvironmentWithVerification =
  makeOuterClientWebWindowEnvironmentCore(true).pipe(
    Effect.flatMap((result) =>
      result.verification === undefined
        ? Effect.die(
            new OuterClientWebWindowDiagnosticVerificationDefect(
              "The Web window verification receipt was not constructed.",
            ),
          )
        : Effect.succeed({
            context: result.context,
            verification: result.verification,
          }),
    ),
  )

const makeOuterClientWebWindowEnvironment =
  makeOuterClientWebWindowEnvironmentCore(false).pipe(
    Effect.map(({ context }) => context),
  )

export const makeOuterClientWebWindowEnvironmentLayer: Layer.Layer<
  OuterHostApplicationActivity | OuterHostFocus
> = Layer.effectContext(makeOuterClientWebWindowEnvironment)

export const makeOuterClientWebWindowEnvironmentVerification: Effect.Effect<OuterClientWebWindowEnvironmentVerification> =
  Effect.gen(function* () {
    const acquired = yield* Deferred.make<WindowDiagnosticReceiptEffects>()
    let acceptingAcquisition = true
    const layer: OuterClientWebWindowEnvironmentVerification["layer"] =
      Layer.effectContext(
        Effect.suspend(() => {
          if (!acceptingAcquisition) {
            return Effect.die(
              new OuterClientWebWindowDiagnosticVerificationDefect(
                "The Web window verification Layer was acquired more than once.",
              ),
            )
          }
          acceptingAcquisition = false
          return makeOuterClientWebWindowEnvironmentWithVerification.pipe(
            Effect.tap(({ verification }) =>
              Deferred.succeed(
                acquired,
                Object.freeze({
                  current: verification.current,
                  final: verification.final,
                  awaitCleared: verification.awaitCleared,
                }),
              ),
            ),
            Effect.map(({ context }) => context),
          )
        }),
      )
    return Object.freeze({
      layer,
      receipt: new WebWindowDiagnosticVerificationReceipt(
        Deferred.await(acquired),
      ),
    })
  })
