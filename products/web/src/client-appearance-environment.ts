import {
  OuterHostAppearanceEnvironment,
  type OuterHostAppearanceEnvironmentV1,
  OuterHostAppearanceEnvironmentV1Schema,
} from "@outer/client/host"
import { Cause, Effect, Exit, Layer, PubSub, Schema, Stream } from "effect"

const darkAppearanceQuery = "(prefers-color-scheme: dark)"
const finePointerQuery = "(pointer: fine)"
const reducedMotionQuery = "(prefers-reduced-motion: reduce)"

const strictDecodeOptions = { onExcessProperty: "error" as const }
const decodeAppearanceEnvironment = Schema.decodeUnknownSync(
  OuterHostAppearanceEnvironmentV1Schema,
  strictDecodeOptions,
)

class OuterClientWebAppearanceEnvironmentDefect extends Error {
  readonly _tag = "OuterClientWebAppearanceEnvironmentDefect"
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

const makeOuterClientWebAppearanceEnvironment = Effect.gen(function* () {
  const generations = yield* PubSub.unbounded<OuterHostAppearanceEnvironmentV1>(
    { replay: 1 },
  )
  const retainedCauses: Array<Cause.Cause<never>> = []
  const browserWindow = typeof window === "undefined" ? undefined : window
  const retainCause = (cause: unknown) => {
    retainedCauses.push(Cause.die(cause))
  }
  const acquireMediaQuery = (query: string): MediaQueryList | undefined => {
    if (browserWindow === undefined) return undefined
    try {
      const matchMedia = browserWindow.matchMedia
      if (typeof matchMedia !== "function") return undefined
      const source = matchMedia.call(browserWindow, query)
      if (
        typeof source.addEventListener !== "function" ||
        typeof source.removeEventListener !== "function"
      ) {
        return undefined
      }
      return source
    } catch (cause) {
      retainCause(cause)
      return undefined
    }
  }
  let darkAppearance = acquireMediaQuery(darkAppearanceQuery)
  let finePointer = acquireMediaQuery(finePointerQuery)
  let reducedMotion = acquireMediaQuery(reducedMotionQuery)
  const installed: Array<{
    readonly source: MediaQueryList
    readonly listener: () => void
  }> = []
  let acceptingEvents = true
  let initialized = false
  let current: OuterHostAppearanceEnvironmentV1 | undefined

  const readSignal = <A>(
    source: MediaQueryList | undefined,
    present: A,
    absent: A,
    unavailable: A,
  ): A => {
    if (source === undefined) return unavailable
    try {
      return source.matches ? present : absent
    } catch (cause) {
      retainCause(cause)
      return unavailable
    }
  }

  const readFontSmoothing =
    (): OuterHostAppearanceEnvironmentV1["fontSmoothing"] => {
      try {
        const css = globalThis.CSS
        if (css === undefined || typeof css.supports !== "function") {
          return "unavailable"
        }
        return css.supports("-webkit-font-smoothing", "antialiased") ||
          css.supports("-moz-osx-font-smoothing", "grayscale")
          ? "grayscale-controllable"
          : "unavailable"
      } catch (cause) {
        retainCause(cause)
        return "unavailable"
      }
    }

  const snapshot = (): OuterHostAppearanceEnvironmentV1 =>
    Object.freeze(
      decodeAppearanceEnvironment({
        version: 1,
        systemAppearance: readSignal(
          darkAppearance,
          "dark",
          "light",
          "unavailable",
        ),
        finePointer: readSignal(finePointer, "fine", "not-fine", "unavailable"),
        reducedMotionSystem: readSignal(
          reducedMotion,
          "reduced",
          "not-reduced",
          "unavailable",
        ),
        reducedMotionHostEnforced: false,
        reducedTransparencySystem: "unavailable",
        reducedTransparencyHostEnforced: false,
        fontSmoothing: readFontSmoothing(),
      }),
    )

  const publish = () => {
    if (!acceptingEvents || !initialized) return
    try {
      const next = snapshot()
      if (current !== undefined && sameEnvironment(current, next)) return
      current = next
      if (!PubSub.publishUnsafe(generations, next)) {
        throw new OuterClientWebAppearanceEnvironmentDefect(
          "The Web appearance generation stream closed while its owner was active.",
        )
      }
    } catch (cause) {
      retainCause(cause)
    }
  }

  yield* Effect.addFinalizer(() =>
    Effect.uninterruptible(
      Effect.gen(function* () {
        acceptingEvents = false
        for (const registration of installed.toReversed()) {
          const removal = yield* Effect.exit(
            Effect.sync(() =>
              registration.source.removeEventListener(
                "change",
                registration.listener,
              ),
            ),
          )
          if (Exit.isFailure(removal)) retainedCauses.push(removal.cause)
        }
        installed.length = 0
        yield* PubSub.shutdown(generations)
        if (retainedCauses.length > 0) {
          let retainedCause = retainedCauses[0]
          for (const cause of retainedCauses.slice(1)) {
            retainedCause = Cause.combine(retainedCause, cause)
          }
          yield* Effect.failCause(retainedCause)
        }
      }),
    ),
  )

  const register = (
    source: MediaQueryList | undefined,
    makeUnavailable: () => void,
  ) => {
    if (source === undefined) return
    const listener = () => publish()
    try {
      source.addEventListener("change", listener)
      installed.push({ source, listener })
    } catch (cause) {
      retainCause(cause)
      makeUnavailable()
    }
  }

  for (const install of [
    () => register(darkAppearance, () => (darkAppearance = undefined)),
    () => register(finePointer, () => (finePointer = undefined)),
    () => register(reducedMotion, () => (reducedMotion = undefined)),
  ]) {
    yield* Effect.uninterruptible(Effect.sync(install))
  }
  initialized = true
  publish()

  return Object.freeze({ generations: Stream.fromPubSub(generations) })
})

export const makeOuterClientWebAppearanceEnvironmentLayer: Layer.Layer<OuterHostAppearanceEnvironment> =
  Layer.effect(
    OuterHostAppearanceEnvironment,
    makeOuterClientWebAppearanceEnvironment,
  )
