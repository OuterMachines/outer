import { desktopShellBridge } from "#internal/desktop-shell-bridge"
import {
  type OuterClientAppearanceReadResult,
  type OuterClientLocalStateFailure,
  OuterClientLocalStateFailureSchema,
  OuterClientLocalStateHost,
  type OuterClientLocalStateHostService,
} from "#local-state-host"
import { Effect, Layer, Queue, Schema, Stream } from "effect"

import type { DesktopClientAppearanceLiveEvent } from "#internal/desktop-local-state-ipc"

const strictDecodeOptions = { onExcessProperty: "error" as const }

const fallbackFailure = (
  operation: OuterClientLocalStateFailure["operation"],
): OuterClientLocalStateFailure => ({
  version: 1,
  _tag: "local-state-host-failure",
  operation,
  reason: "io-failed",
  redacted: true,
})

const decodeFailure = (
  operation: OuterClientLocalStateFailure["operation"],
  cause: unknown,
): OuterClientLocalStateFailure => {
  try {
    return Schema.decodeUnknownSync(
      OuterClientLocalStateFailureSchema,
      strictDecodeOptions,
    )(cause)
  } catch {
    return fallbackFailure(operation)
  }
}

const makeDesktopClientLocalStateHost = Effect.gen(function* () {
  const subscribers = new Set<Queue.Queue<DesktopClientAppearanceLiveEvent>>()
  const preSnapshotEvents: Array<DesktopClientAppearanceLiveEvent> = []
  let snapshotInstalled = false
  let terminalFailure: OuterClientLocalStateFailure | undefined
  let currentSequence = 0
  let currentValue: OuterClientAppearanceReadResult = {
    version: 1,
    _tag: "absent",
  }
  const settleTerminal = (failure: OuterClientLocalStateFailure) => {
    if (terminalFailure !== undefined) return
    terminalFailure = failure
    const event = Object.freeze({
      version: 1 as const,
      _tag: "failure" as const,
      failure,
    })
    for (const subscriber of subscribers) Queue.offerUnsafe(subscriber, event)
  }
  const ingest = (event: DesktopClientAppearanceLiveEvent) => {
    if (terminalFailure !== undefined) return
    if (event._tag === "failure") {
      settleTerminal(event.failure)
      return
    }
    let published = event
    if (event._tag === "change") {
      if (event.sequence <= currentSequence) return
      if (event.sequence !== currentSequence + 1) {
        settleTerminal(fallbackFailure("changes"))
        return
      } else {
        currentSequence = event.sequence
        currentValue = event.value
      }
    }
    for (const subscriber of subscribers)
      Queue.offerUnsafe(subscriber, published)
  }
  let releasePhysicalSubscription: (() => void) | undefined
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => releasePhysicalSubscription?.()).pipe(
      Effect.ensuring(
        Effect.forEach(
          subscribers,
          (subscriber) => Queue.shutdown(subscriber),
          { discard: true },
        ).pipe(Effect.andThen(Effect.sync(() => subscribers.clear()))),
      ),
    ),
  )

  const subscription = yield* Effect.try({
    try: () =>
      desktopShellBridge().subscribeToClientAppearanceChanges((event) => {
        if (terminalFailure !== undefined) return
        if (event._tag === "failure") {
          settleTerminal(event.failure)
          return
        }
        if (!snapshotInstalled) {
          preSnapshotEvents.push(event)
          return
        }
        ingest(event)
      }),
    catch: (cause) => decodeFailure("changes", cause),
  }).pipe(
    Effect.match({
      onFailure: (failure) => ({ _tag: "failure" as const, failure }),
      onSuccess: (release) => ({ _tag: "success" as const, release }),
    }),
  )
  if (subscription._tag === "failure") {
    settleTerminal(subscription.failure)
  } else {
    releasePhysicalSubscription = subscription.release
    if (terminalFailure === undefined) {
      const snapshotResult = yield* Effect.tryPromise({
        try: () => desktopShellBridge().getClientAppearanceSnapshot(),
        catch: (cause) => decodeFailure("changes", cause),
      }).pipe(
        Effect.match({
          onFailure: (failure) => ({ _tag: "failure" as const, failure }),
          onSuccess: (snapshot) => ({ _tag: "success" as const, snapshot }),
        }),
      )
      if (snapshotResult._tag === "failure") {
        settleTerminal(snapshotResult.failure)
      } else {
        currentSequence = snapshotResult.snapshot.sequence
        currentValue = snapshotResult.snapshot.value
        if (terminalFailure === undefined) {
          const installResult = yield* Effect.tryPromise({
            try: () => desktopShellBridge().installClientAppearanceChanges(),
            catch: (cause) => decodeFailure("changes", cause),
          }).pipe(
            Effect.match({
              onFailure: (failure) => ({ _tag: "failure" as const, failure }),
              onSuccess: () => ({ _tag: "success" as const }),
            }),
          )
          if (installResult._tag === "failure") {
            settleTerminal(installResult.failure)
          } else {
            snapshotInstalled = true
            for (const event of preSnapshotEvents.splice(0)) ingest(event)
          }
        }
      }
    }
  }

  const operation = <A>(
    name: OuterClientLocalStateFailure["operation"],
    evaluate: () => Promise<A>,
  ) =>
    Effect.tryPromise({
      try: evaluate,
      catch: (cause) => decodeFailure(name, cause),
    })

  const appearanceChanges = Stream.unwrap(
    Effect.suspend(() => {
      if (terminalFailure !== undefined) {
        return Effect.succeed(Stream.fail(terminalFailure))
      }
      return Effect.acquireRelease(
        Queue.unbounded<DesktopClientAppearanceLiveEvent>().pipe(
          Effect.tap((queue) => Effect.sync(() => subscribers.add(queue))),
        ),
        (queue) =>
          Effect.sync(() => subscribers.delete(queue)).pipe(
            Effect.andThen(Queue.shutdown(queue)),
          ),
      ).pipe(
        Effect.map((queue) =>
          Stream.concat(
            Stream.succeed(currentValue),
            Stream.fromQueue(queue).pipe(
              Stream.mapEffect((event) =>
                event._tag === "failure"
                  ? Effect.fail(event.failure)
                  : Effect.succeed(event.value),
              ),
              Stream.concat(Stream.fail(fallbackFailure("changes"))),
            ),
          ),
        ),
      )
    }),
  )

  return Object.freeze({
    readAppearance: operation("read", () =>
      desktopShellBridge().readClientAppearance(),
    ),
    compareAndSetAppearance: (input) =>
      operation("compare-and-set", () =>
        desktopShellBridge().compareAndSetClientAppearance(input),
      ),
    appearanceChanges,
    resetCorruptAppearance: operation("reset-corrupt", () =>
      desktopShellBridge().resetCorruptClientAppearance(),
    ),
    allocateThemeProfileId: operation("allocate-profile-id", () =>
      desktopShellBridge().allocateClientThemeProfileId(),
    ),
  } satisfies OuterClientLocalStateHostService)
})

export const makeOuterClientDesktopLocalStateHostLayer: Layer.Layer<OuterClientLocalStateHost> =
  Layer.effect(OuterClientLocalStateHost, makeDesktopClientLocalStateHost)
