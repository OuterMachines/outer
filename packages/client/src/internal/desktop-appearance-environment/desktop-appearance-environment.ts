import { desktopShellBridge } from "#internal/desktop-shell-bridge"
import {
  OuterHostAppearanceEnvironment,
  type OuterHostAppearanceEnvironmentV1,
  OuterHostAppearanceEnvironmentV1Schema,
} from "#host"
import type {
  DesktopClientAppearanceEnvironmentLiveEvent,
  DesktopClientNativeAppearanceEnvironmentV1,
} from "#internal/desktop-appearance-environment-ipc"
import {
  DesktopClientAppearanceEnvironmentLiveEventSchema,
  DesktopClientAppearanceEnvironmentSnapshotSchema,
} from "#internal/desktop-appearance-environment-ipc"
import { Cause, Effect, Exit, Layer, PubSub, Schema, Stream } from "effect"

const finePointerQuery = "(pointer: fine)"
const reducedMotionQuery = "(prefers-reduced-motion: reduce)"
const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeEnvironment = Schema.decodeUnknownSync(
  OuterHostAppearanceEnvironmentV1Schema,
  strictDecodeOptions,
)
const decodeSnapshot = Schema.decodeUnknownSync(
  DesktopClientAppearanceEnvironmentSnapshotSchema,
  strictDecodeOptions,
)
const decodeLiveEvent = Schema.decodeUnknownSync(
  DesktopClientAppearanceEnvironmentLiveEventSchema,
  strictDecodeOptions,
)

class OuterClientDesktopAppearanceEnvironmentDefect extends Error {
  readonly _tag = "OuterClientDesktopAppearanceEnvironmentDefect"
}

const sameEnvironment = (
  left: OuterHostAppearanceEnvironmentV1,
  right: OuterHostAppearanceEnvironmentV1,
) =>
  left.systemAppearance === right.systemAppearance &&
  left.finePointer === right.finePointer &&
  left.reducedMotionSystem === right.reducedMotionSystem &&
  left.reducedMotionHostEnforced === right.reducedMotionHostEnforced &&
  left.reducedTransparencySystem === right.reducedTransparencySystem &&
  left.reducedTransparencyHostEnforced ===
    right.reducedTransparencyHostEnforced &&
  left.fontSmoothing === right.fontSmoothing

const hasGrayscaleControl = () => {
  const css = globalThis.CSS
  return (
    css !== undefined &&
    typeof css.supports === "function" &&
    css.supports("-webkit-font-smoothing", "antialiased")
  )
}

const noCause: Cause.Cause<never> = Cause.empty

const sequentialCause = (causes: ReadonlyArray<Cause.Cause<never>>) =>
  causes.reduce((combined, cause) => Cause.combine(combined, cause), noCause)

export const makeOuterClientDesktopAppearanceEnvironment = Effect.gen(
  function* () {
    const generations = yield* PubSub.unbounded<
      Exit.Exit<OuterHostAppearanceEnvironmentV1>
    >({ replay: 1 })
    const retainedSourceCauses: Array<Cause.Cause<never>> = []
    let finePointer: MediaQueryList | undefined
    let reducedMotion: MediaQueryList | undefined
    const installedMedia: Array<
      readonly [MediaQueryList, (event: MediaQueryListEvent) => void]
    > = []
    const buffered: Array<DesktopClientAppearanceEnvironmentLiveEvent> = []
    let releasePhysical: (() => Promise<void>) | undefined
    let accepting = true
    let initialized = false
    let currentSequence = 0
    let nativeValue: DesktopClientNativeAppearanceEnvironmentV1 | undefined
    let nativeUnavailable = false
    let nativeTerminal = false
    let current: OuterHostAppearanceEnvironmentV1 | undefined

    const retainUnavailable = (cause: unknown) => {
      retainedSourceCauses.push(Cause.die(cause))
    }

    const acquireMediaQuery = (query: string) => {
      if (typeof window.matchMedia !== "function") return undefined
      try {
        const source = window.matchMedia(query)
        if (
          source === undefined ||
          typeof source.addEventListener !== "function" ||
          typeof source.removeEventListener !== "function"
        ) {
          return undefined
        }
        return source
      } catch (cause) {
        retainUnavailable(cause)
        return undefined
      }
    }

    finePointer = acquireMediaQuery(finePointerQuery)
    reducedMotion = acquireMediaQuery(reducedMotionQuery)

    const fail = (cause: unknown) => {
      if (!accepting) return
      accepting = false
      const terminalCause = Cause.die(cause)
      retainedSourceCauses.push(terminalCause)
      PubSub.publishUnsafe(generations, Exit.failCause(terminalCause))
    }

    const readMedia = (
      signal: "fine-pointer" | "reduced-motion",
      source: MediaQueryList | undefined,
    ): boolean | undefined => {
      if (source === undefined) return undefined
      try {
        return source.matches
      } catch (cause) {
        retainUnavailable(cause)
        if (signal === "fine-pointer") finePointer = undefined
        else reducedMotion = undefined
        return undefined
      }
    }

    const readGrayscaleControl = () => {
      try {
        return hasGrayscaleControl()
      } catch (cause) {
        retainUnavailable(cause)
        return false
      }
    }

    const snapshot = (): OuterHostAppearanceEnvironmentV1 => {
      const finePointerMatches = readMedia("fine-pointer", finePointer)
      const reducedMotionMatches = readMedia("reduced-motion", reducedMotion)
      return Object.freeze(
        decodeEnvironment({
          version: 1,
          systemAppearance: nativeUnavailable
            ? "unavailable"
            : nativeValue?.systemAppearance,
          finePointer:
            finePointerMatches === undefined
              ? "unavailable"
              : finePointerMatches
                ? "fine"
                : "not-fine",
          reducedMotionSystem:
            reducedMotionMatches === undefined
              ? "unavailable"
              : reducedMotionMatches
                ? "reduced"
                : "not-reduced",
          reducedMotionHostEnforced: false,
          reducedTransparencySystem: nativeUnavailable
            ? "unavailable"
            : nativeValue?.reducedTransparencySystem,
          reducedTransparencyHostEnforced: false,
          fontSmoothing: readGrayscaleControl()
            ? "grayscale-controllable"
            : "unavailable",
        }),
      )
    }

    const publish = () => {
      if (!accepting || !initialized) return
      try {
        const next = snapshot()
        if (current !== undefined && sameEnvironment(current, next)) return
        current = next
        if (!PubSub.publishUnsafe(generations, Exit.succeed(next))) {
          throw new OuterClientDesktopAppearanceEnvironmentDefect(
            "The Desktop appearance generation stream closed while its owner was active.",
          )
        }
      } catch (cause) {
        fail(cause)
      }
    }

    const ingest = (eventInput: Parameters<typeof decodeLiveEvent>[0]) => {
      if (!accepting) return
      try {
        const event = decodeLiveEvent(eventInput)
        if (!initialized) {
          buffered.push(event)
          return
        }
        if (event._tag === "unavailable") {
          nativeUnavailable = true
          nativeTerminal = true
          publish()
          return
        }
        if (nativeTerminal) return
        if (event.sequence <= currentSequence) return
        if (event.sequence !== currentSequence + 1) {
          throw new OuterClientDesktopAppearanceEnvironmentDefect(
            "The Desktop appearance environment observed a sequence gap.",
          )
        }
        currentSequence = event.sequence
        nativeValue = event.value
        nativeUnavailable = false
        publish()
      } catch (cause) {
        fail(cause)
      }
    }

    const installMediaListener = (
      signal: "fine-pointer" | "reduced-motion",
      source: MediaQueryList | undefined,
    ) => {
      if (source === undefined) return
      const listener = () => publish()
      try {
        source.addEventListener("change", listener)
        installedMedia.push([source, listener])
      } catch (cause) {
        retainUnavailable(cause)
        if (signal === "fine-pointer") finePointer = undefined
        else reducedMotion = undefined
      }
    }
    yield* Effect.addFinalizer(() =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          accepting = false
          const cleanupCauses: Array<Cause.Cause<never>> = []
          if (releasePhysical !== undefined) {
            const released = yield* Effect.exit(
              Effect.tryPromise({
                try: releasePhysical,
                catch: (cause) => cause,
              }).pipe(Effect.orDie),
            )
            if (Exit.isFailure(released)) cleanupCauses.push(released.cause)
            releasePhysical = undefined
          }
          for (const [source, listener] of installedMedia.toReversed()) {
            const removed = yield* Effect.exit(
              Effect.sync(() => source.removeEventListener("change", listener)),
            )
            if (Exit.isFailure(removed)) cleanupCauses.push(removed.cause)
          }
          installedMedia.length = 0
          yield* PubSub.shutdown(generations)
          current = undefined
          nativeValue = undefined
          const retainedCauses = [...retainedSourceCauses, ...cleanupCauses]
          retainedSourceCauses.length = 0
          if (retainedCauses.length > 0) {
            yield* Effect.failCause(sequentialCause(retainedCauses))
          }
        }),
      ),
    )

    releasePhysical = yield* Effect.sync(() =>
      desktopShellBridge().subscribeToClientAppearanceEnvironmentChanges(
        ingest,
      ),
    )
    yield* Effect.uninterruptible(
      Effect.sync(() => {
        installMediaListener("fine-pointer", finePointer)
        installMediaListener("reduced-motion", reducedMotion)
      }),
    )
    const physicalSnapshot = yield* Effect.tryPromise({
      try: () => desktopShellBridge().getClientAppearanceEnvironmentSnapshot(),
      catch: (cause) => cause,
    }).pipe(Effect.orDie, Effect.map(decodeSnapshot))
    currentSequence = physicalSnapshot.sequence
    nativeValue = physicalSnapshot.value
    yield* Effect.tryPromise({
      try: () =>
        desktopShellBridge().installClientAppearanceEnvironmentChanges(),
      catch: (cause) => cause,
    }).pipe(Effect.orDie)
    initialized = true
    publish()
    for (const event of buffered.splice(0)) ingest(event)

    return Object.freeze({
      generations: Stream.fromPubSub(generations).pipe(
        Stream.mapEffect((event) =>
          Exit.isSuccess(event)
            ? Effect.succeed(event.value)
            : Effect.failCause(event.cause),
        ),
      ),
    })
  },
)

export const makeOuterClientDesktopAppearanceEnvironmentLayer: Layer.Layer<OuterHostAppearanceEnvironment> =
  Layer.effect(
    OuterHostAppearanceEnvironment,
    makeOuterClientDesktopAppearanceEnvironment,
  )
