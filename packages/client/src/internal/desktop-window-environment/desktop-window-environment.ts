import { desktopShellBridge } from "#internal/desktop-shell-bridge"
import {
  OuterHostApplicationActivity,
  type OuterHostApplicationActivityValue,
  OuterHostFocus,
  type OuterHostFocusValue,
} from "#host"
import {
  DesktopClientApplicationActivityLiveEventSchema,
  type DesktopClientApplicationActivityLiveEvent,
  DesktopClientApplicationActivitySnapshotSchema,
  DesktopClientFocusLiveEventSchema,
  type DesktopClientFocusLiveEvent,
  DesktopClientFocusSnapshotSchema,
} from "#internal/desktop-window-environment-ipc"
import {
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Layer,
  Queue,
  Schema,
  Scope,
  Stream,
} from "effect"

const strictDecodeOptions = Object.freeze({
  onExcessProperty: "error",
})

type WindowEnvironmentDiagnosticOperation = "activity" | "focus"

interface OuterClientDesktopWindowDiagnosticVerificationEntry {
  readonly operation: WindowEnvironmentDiagnosticOperation
  readonly latestBeforeClose: {
    readonly sequence: number
    readonly redacted: true
  } | null
  readonly replacementCount: number
  readonly clearedAfterClose: boolean
}

type OuterClientDesktopWindowDiagnosticVerificationSnapshot = readonly [
  OuterClientDesktopWindowDiagnosticVerificationEntry,
  OuterClientDesktopWindowDiagnosticVerificationEntry,
]

interface WindowEnvironmentDiagnosticRecord {
  readonly cause: Cause.Cause<never>
  readonly sequence: number
  readonly replacementCount: number
}

interface WindowDiagnosticReceiptEffects {
  readonly current: Effect.Effect<OuterClientDesktopWindowDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<OuterClientDesktopWindowDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<OuterClientDesktopWindowDiagnosticVerificationSnapshot>
}

class OuterClientDesktopWindowEnvironmentDefect extends Error {
  readonly _tag = "OuterClientDesktopWindowEnvironmentDefect"
}

class OuterClientDesktopWindowDiagnosticVerificationDefect extends Error {
  readonly _tag = "OuterClientDesktopWindowDiagnosticVerificationDefect"
}

class DesktopWindowDiagnosticVerificationReceipt {
  readonly #effects: Effect.Effect<WindowDiagnosticReceiptEffects>
  readonly current: Effect.Effect<OuterClientDesktopWindowDiagnosticVerificationSnapshot>
  readonly final: Effect.Effect<OuterClientDesktopWindowDiagnosticVerificationSnapshot>
  readonly awaitCleared: Effect.Effect<OuterClientDesktopWindowDiagnosticVerificationSnapshot>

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

export type OuterClientDesktopWindowDiagnosticVerificationReceipt =
  DesktopWindowDiagnosticVerificationReceipt

export interface OuterClientDesktopWindowEnvironmentVerification {
  readonly layer: Layer.Layer<OuterHostApplicationActivity | OuterHostFocus>
  readonly receipt: OuterClientDesktopWindowDiagnosticVerificationReceipt
}

const noCause: Cause.Cause<never> = Cause.empty

const sequentialCause = (causes: ReadonlyArray<Cause.Cause<never>>) =>
  causes.reduce((combined, cause) => Cause.combine(combined, cause), noCause)

const freezeActivity = (
  value: OuterHostApplicationActivityValue,
): OuterHostApplicationActivityValue =>
  Object.freeze({ version: value.version, active: value.active })

const freezeFocus = (value: OuterHostFocusValue): OuterHostFocusValue =>
  Object.freeze({ version: value.version, focused: value.focused })

const makeOuterClientDesktopWindowEnvironmentCore = (
  verificationEnabled: boolean,
) =>
  Effect.gen(function* () {
    const activitySubscribers = new Set<
      Queue.Queue<OuterHostApplicationActivityValue, Cause.Done>
    >()
    const focusSubscribers = new Set<
      Queue.Queue<OuterHostFocusValue, Cause.Done>
    >()
    const activityBuffered: Array<DesktopClientApplicationActivityLiveEvent> =
      []
    const focusBuffered: Array<DesktopClientFocusLiveEvent> = []
    const diagnostics = new Map<
      WindowEnvironmentDiagnosticOperation,
      WindowEnvironmentDiagnosticRecord
    >()
    const terminalOrder: Array<WindowEnvironmentDiagnosticOperation> = []
    const verificationCustody = verificationEnabled
      ? {
          final:
            yield* Deferred.make<OuterClientDesktopWindowDiagnosticVerificationSnapshot>(),
          cleared:
            yield* Deferred.make<OuterClientDesktopWindowDiagnosticVerificationSnapshot>(),
        }
      : undefined
    let diagnosticSequence = 0
    let activityRelease: (() => Promise<void>) | undefined
    let focusRelease: (() => Promise<void>) | undefined
    let currentActivity: OuterHostApplicationActivityValue | undefined
    let currentFocus: OuterHostFocusValue | undefined
    let activitySequence = 0
    let focusSequence = 0
    let activityInitialized = false
    let focusInitialized = false
    let accepting = true
    let activityTerminalCause: Cause.Cause<never> | undefined
    let focusTerminalCause: Cause.Cause<never> | undefined

    const retain = (
      operation: WindowEnvironmentDiagnosticOperation,
      cause: Cause.Cause<never>,
    ) => {
      const nextSequence = diagnosticSequence + 1
      if (!Number.isSafeInteger(nextSequence)) {
        throw new OuterClientDesktopWindowDiagnosticVerificationDefect(
          "The Desktop window diagnostic sequence was exhausted.",
        )
      }
      diagnosticSequence = nextSequence
      const previous = diagnostics.get(operation)
      diagnostics.set(operation, {
        cause,
        sequence: nextSequence,
        replacementCount:
          previous === undefined ? 0 : previous.replacementCount + 1,
      })
    }

    const snapshotDiagnostics = (
      clearedAfterClose: boolean,
    ): OuterClientDesktopWindowDiagnosticVerificationSnapshot => {
      const entry = (
        operation: WindowEnvironmentDiagnosticOperation,
      ): OuterClientDesktopWindowDiagnosticVerificationEntry => {
        const record = diagnostics.get(operation)
        return Object.freeze({
          operation,
          latestBeforeClose:
            record === undefined
              ? null
              : Object.freeze({ sequence: record.sequence, redacted: true }),
          replacementCount: record?.replacementCount ?? 0,
          clearedAfterClose,
        })
      }
      return Object.freeze([entry("activity"), entry("focus")])
    }

    const verification:
      | OuterClientDesktopWindowDiagnosticVerificationReceipt
      | undefined =
      verificationCustody === undefined
        ? undefined
        : new DesktopWindowDiagnosticVerificationReceipt(
            Effect.succeed(
              Object.freeze({
                current: Effect.sync(() => {
                  if (!accepting) {
                    throw new OuterClientDesktopWindowDiagnosticVerificationDefect(
                      "The Desktop window diagnostic owner is closed.",
                    )
                  }
                  return snapshotDiagnostics(false)
                }),
                final: Deferred.await(verificationCustody.final),
                awaitCleared: Deferred.await(verificationCustody.cleared),
              }),
            ),
          )

    const fail = (
      signal: WindowEnvironmentDiagnosticOperation,
      cause: unknown,
    ) => {
      if (!accepting) return
      const terminalCause = Cause.die(cause)
      if (signal === "activity") {
        if (activityTerminalCause !== undefined) return
        activityTerminalCause = terminalCause
        retain(signal, terminalCause)
        terminalOrder.push(signal)
        for (const subscriber of activitySubscribers) {
          Queue.failCauseUnsafe(subscriber, terminalCause)
        }
        activitySubscribers.clear()
        return
      }
      if (focusTerminalCause !== undefined) return
      focusTerminalCause = terminalCause
      retain(signal, terminalCause)
      terminalOrder.push(signal)
      for (const subscriber of focusSubscribers) {
        Queue.failCauseUnsafe(subscriber, terminalCause)
      }
      focusSubscribers.clear()
    }

    const publishActivity = (value: OuterHostApplicationActivityValue) => {
      if (!accepting || activityTerminalCause !== undefined) return
      const next = freezeActivity(value)
      if (currentActivity?.active === next.active) return
      currentActivity = next
      for (const subscriber of activitySubscribers) {
        if (!Queue.offerUnsafe(subscriber, next))
          activitySubscribers.delete(subscriber)
      }
    }

    const publishFocus = (value: OuterHostFocusValue) => {
      if (!accepting || focusTerminalCause !== undefined) return
      const next = freezeFocus(value)
      if (currentFocus?.focused === next.focused) return
      currentFocus = next
      for (const subscriber of focusSubscribers) {
        if (!Queue.offerUnsafe(subscriber, next))
          focusSubscribers.delete(subscriber)
      }
    }

    const ingestActivity = (
      input: DesktopClientApplicationActivityLiveEvent,
    ) => {
      if (!accepting) return
      if (!activityInitialized) {
        activityBuffered.push(input)
        return
      }
      if (activityTerminalCause !== undefined) return
      try {
        const event = Object.freeze(
          Schema.decodeUnknownSync(
            DesktopClientApplicationActivityLiveEventSchema,
            strictDecodeOptions,
          )(input),
        )
        if (event._tag === "unavailable") {
          throw new OuterClientDesktopWindowEnvironmentDefect(
            "The Desktop application activity source became unavailable.",
          )
        }
        if (event.sequence <= activitySequence) return
        if (event.sequence !== activitySequence + 1) {
          throw new OuterClientDesktopWindowEnvironmentDefect(
            "The Desktop application activity source observed a sequence gap.",
          )
        }
        activitySequence = event.sequence
        publishActivity(event.value)
      } catch (cause) {
        fail("activity", cause)
      }
    }

    const ingestFocus = (input: DesktopClientFocusLiveEvent) => {
      if (!accepting) return
      if (!focusInitialized) {
        focusBuffered.push(input)
        return
      }
      if (focusTerminalCause !== undefined) return
      try {
        const event = Object.freeze(
          Schema.decodeUnknownSync(
            DesktopClientFocusLiveEventSchema,
            strictDecodeOptions,
          )(input),
        )
        if (event._tag === "unavailable") {
          throw new OuterClientDesktopWindowEnvironmentDefect(
            "The Desktop focus source became unavailable.",
          )
        }
        if (event.sequence <= focusSequence) return
        if (event.sequence !== focusSequence + 1) {
          throw new OuterClientDesktopWindowEnvironmentDefect(
            "The Desktop focus source observed a sequence gap.",
          )
        }
        focusSequence = event.sequence
        publishFocus(event.value)
      } catch (cause) {
        fail("focus", cause)
      }
    }

    yield* Effect.addFinalizer(() =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          accepting = false
          const cleanupCauses: Array<Cause.Cause<never>> = []
          for (const subscriber of focusSubscribers)
            yield* Queue.end(subscriber)
          for (const subscriber of activitySubscribers) {
            yield* Queue.end(subscriber)
          }
          focusSubscribers.clear()
          activitySubscribers.clear()
          currentFocus = undefined
          currentActivity = undefined
          for (const release of [focusRelease, activityRelease]) {
            if (release === undefined) continue
            const exit = yield* Effect.exit(
              Effect.tryPromise({ try: release, catch: (cause) => cause }).pipe(
                Effect.orDie,
              ),
            )
            if (Exit.isFailure(exit)) cleanupCauses.push(exit.cause)
          }
          const retainedCauses = terminalOrder.flatMap((operation) => {
            const record = diagnostics.get(operation)
            return record === undefined ? [] : [record.cause]
          })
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
          const causes = [...retainedCauses, ...cleanupCauses]
          terminalOrder.length = 0
          if (causes.length > 0)
            yield* Effect.failCause(sequentialCause(causes))
        }),
      ),
    )

    activityRelease = yield* Effect.sync(() =>
      desktopShellBridge().subscribeToClientApplicationActivityChanges(
        ingestActivity,
      ),
    )
    focusRelease = yield* Effect.sync(() =>
      desktopShellBridge().subscribeToClientFocusChanges(ingestFocus),
    )
    const decodedActivitySnapshot = yield* Effect.tryPromise({
      try: () => desktopShellBridge().getClientApplicationActivitySnapshot(),
      catch: (cause) => cause,
    }).pipe(
      Effect.orDie,
      Effect.map(
        Schema.decodeUnknownSync(
          DesktopClientApplicationActivitySnapshotSchema,
          strictDecodeOptions,
        ),
      ),
    )
    const activitySnapshot = Object.freeze({
      version: decodedActivitySnapshot.version,
      sequence: decodedActivitySnapshot.sequence,
      value: freezeActivity(decodedActivitySnapshot.value),
    })
    const decodedFocusSnapshot = yield* Effect.tryPromise({
      try: () => desktopShellBridge().getClientFocusSnapshot(),
      catch: (cause) => cause,
    }).pipe(
      Effect.orDie,
      Effect.map(
        Schema.decodeUnknownSync(
          DesktopClientFocusSnapshotSchema,
          strictDecodeOptions,
        ),
      ),
    )
    const focusSnapshot = Object.freeze({
      version: decodedFocusSnapshot.version,
      sequence: decodedFocusSnapshot.sequence,
      value: freezeFocus(decodedFocusSnapshot.value),
    })
    activitySequence = activitySnapshot.sequence
    focusSequence = focusSnapshot.sequence
    yield* Effect.tryPromise({
      try: () => desktopShellBridge().installClientApplicationActivityChanges(),
      catch: (cause) => cause,
    }).pipe(Effect.orDie)
    yield* Effect.tryPromise({
      try: () => desktopShellBridge().installClientFocusChanges(),
      catch: (cause) => cause,
    }).pipe(Effect.orDie)
    currentActivity = activitySnapshot.value
    currentFocus = focusSnapshot.value
    activityInitialized = true
    focusInitialized = true
    for (const event of activityBuffered.splice(0)) ingestActivity(event)
    for (const event of focusBuffered.splice(0)) ingestFocus(event)

    const makeActivityChanges: Effect.Effect<
      Stream.Stream<OuterHostApplicationActivityValue>,
      never,
      Scope.Scope
    > = Effect.gen(function* () {
      if (!accepting) return Stream.empty
      if (activityTerminalCause !== undefined) {
        return Stream.failCause(activityTerminalCause)
      }
      const subscriber = yield* Queue.unbounded<
        OuterHostApplicationActivityValue,
        Cause.Done
      >()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => activitySubscribers.delete(subscriber)).pipe(
          Effect.andThen(Queue.shutdown(subscriber)),
        ),
      )
      if (!accepting) return Stream.empty
      if (activityTerminalCause !== undefined) {
        return Stream.failCause(activityTerminalCause)
      }
      if (
        currentActivity === undefined ||
        !Queue.offerUnsafe(subscriber, currentActivity)
      ) {
        return Stream.fail(
          new OuterClientDesktopWindowEnvironmentDefect(
            "The Desktop application activity subscription cannot replay its current value.",
          ),
        ).pipe(Stream.orDie)
      }
      activitySubscribers.add(subscriber)
      return Stream.fromQueue(subscriber)
    })
    const activityChanges = Stream.scoped(Stream.unwrap(makeActivityChanges))

    const makeFocusChanges: Effect.Effect<
      Stream.Stream<OuterHostFocusValue>,
      never,
      Scope.Scope
    > = Effect.gen(function* () {
      if (!accepting) return Stream.empty
      if (focusTerminalCause !== undefined)
        return Stream.failCause(focusTerminalCause)
      const subscriber = yield* Queue.unbounded<
        OuterHostFocusValue,
        Cause.Done
      >()
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => focusSubscribers.delete(subscriber)).pipe(
          Effect.andThen(Queue.shutdown(subscriber)),
        ),
      )
      if (!accepting) return Stream.empty
      if (focusTerminalCause !== undefined)
        return Stream.failCause(focusTerminalCause)
      if (
        currentFocus === undefined ||
        !Queue.offerUnsafe(subscriber, currentFocus)
      ) {
        return Stream.fail(
          new OuterClientDesktopWindowEnvironmentDefect(
            "The Desktop focus subscription cannot replay its current value.",
          ),
        ).pipe(Stream.orDie)
      }
      focusSubscribers.add(subscriber)
      return Stream.fromQueue(subscriber)
    })
    const focusChanges = Stream.scoped(Stream.unwrap(makeFocusChanges))

    return {
      context: Context.make(
        OuterHostApplicationActivity,
        Object.freeze({ changes: activityChanges }),
      ).pipe(
        Context.add(OuterHostFocus, Object.freeze({ changes: focusChanges })),
      ),
      verification,
    }
  })

const makeOuterClientDesktopWindowEnvironmentWithVerification =
  makeOuterClientDesktopWindowEnvironmentCore(true).pipe(
    Effect.flatMap((result) =>
      result.verification === undefined
        ? Effect.die(
            new OuterClientDesktopWindowDiagnosticVerificationDefect(
              "The Desktop window verification receipt was not constructed.",
            ),
          )
        : Effect.succeed({
            context: result.context,
            verification: result.verification,
          }),
    ),
  )

const makeOuterClientDesktopWindowEnvironment =
  makeOuterClientDesktopWindowEnvironmentCore(false).pipe(
    Effect.map(({ context }) => context),
  )

export const makeOuterClientDesktopWindowEnvironmentLayer: Layer.Layer<
  OuterHostApplicationActivity | OuterHostFocus
> = Layer.effectContext(makeOuterClientDesktopWindowEnvironment)

export const makeOuterClientDesktopWindowEnvironmentVerification: Effect.Effect<OuterClientDesktopWindowEnvironmentVerification> =
  Effect.gen(function* () {
    const acquired = yield* Deferred.make<WindowDiagnosticReceiptEffects>()
    let acceptingAcquisition = true
    const layer: OuterClientDesktopWindowEnvironmentVerification["layer"] =
      Layer.effectContext(
        Effect.suspend(() => {
          if (!acceptingAcquisition) {
            return Effect.die(
              new OuterClientDesktopWindowDiagnosticVerificationDefect(
                "The Desktop window verification Layer was acquired more than once.",
              ),
            )
          }
          acceptingAcquisition = false
          return makeOuterClientDesktopWindowEnvironmentWithVerification.pipe(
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
      receipt: new DesktopWindowDiagnosticVerificationReceipt(
        Deferred.await(acquired),
      ),
    })
  })
