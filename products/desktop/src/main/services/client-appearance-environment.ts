import type {
  DesktopClientAppearanceEnvironmentChange,
  DesktopClientAppearanceEnvironmentSnapshot,
  DesktopClientNativeAppearanceEnvironmentV1,
} from "@outer/client/desktop-shell-contract"
import { Cause, Effect, Exit, Queue, Stream } from "effect"

export interface DesktopNativeThemeSource {
  readonly shouldUseDarkColors: boolean
  readonly prefersReducedTransparency: boolean
  readonly on: (event: "updated", listener: () => void) => void
  readonly removeListener: (event: "updated", listener: () => void) => void
}

export interface DesktopClientAppearanceEnvironmentApi {
  readonly snapshot: Effect.Effect<DesktopClientAppearanceEnvironmentSnapshot>
  readonly changes: Stream.Stream<DesktopClientAppearanceEnvironmentChange>
}

class DesktopClientAppearanceEnvironmentDefect extends Error {
  readonly _tag = "DesktopClientAppearanceEnvironmentDefect"
}

const sameValue = (
  left: DesktopClientNativeAppearanceEnvironmentV1,
  right: DesktopClientNativeAppearanceEnvironmentV1,
) =>
  left.systemAppearance === right.systemAppearance &&
  left.reducedTransparencySystem === right.reducedTransparencySystem

export const makeDesktopClientAppearanceEnvironment = (input: {
  readonly nativeTheme: DesktopNativeThemeSource
}) =>
  Effect.gen(function* () {
    const changes =
      yield* Queue.unbounded<DesktopClientAppearanceEnvironmentChange>()
    let accepting = true
    let initialized = false
    let changedBeforeInitialization = false
    let sequence = 0
    let current: DesktopClientNativeAppearanceEnvironmentV1 | undefined

    const read = (): DesktopClientNativeAppearanceEnvironmentV1 =>
      Object.freeze({
        version: 1,
        systemAppearance: input.nativeTheme.shouldUseDarkColors
          ? "dark"
          : "light",
        reducedTransparencySystem: input.nativeTheme.prefersReducedTransparency
          ? "reduced"
          : "not-reduced",
      })

    const fail = (cause: unknown) => {
      if (!accepting) return
      accepting = false
      Queue.failCauseUnsafe(changes, Cause.die(cause))
    }

    const publish = () => {
      if (!accepting) return
      if (!initialized) {
        changedBeforeInitialization = true
        return
      }
      try {
        const next = read()
        if (current !== undefined && sameValue(current, next)) return
        if (sequence === Number.MAX_SAFE_INTEGER) {
          throw new DesktopClientAppearanceEnvironmentDefect(
            "The Desktop appearance environment exhausted its safe sequence.",
          )
        }
        sequence += 1
        current = next
        if (
          !Queue.offerUnsafe(
            changes,
            Object.freeze({
              version: 1,
              _tag: "change",
              sequence,
              value: next,
            }),
          )
        ) {
          throw new DesktopClientAppearanceEnvironmentDefect(
            "The Desktop appearance environment queue closed while its owner was active.",
          )
        }
      } catch (cause) {
        fail(cause)
      }
    }

    const listener = () => publish()
    yield* Effect.addFinalizer(() =>
      Effect.uninterruptible(
        Effect.gen(function* () {
          accepting = false
          const removal = yield* Effect.exit(
            Effect.sync(() =>
              input.nativeTheme.removeListener("updated", listener),
            ),
          )
          yield* Queue.shutdown(changes)
          current = undefined
          if (Exit.isFailure(removal)) yield* Effect.failCause(removal.cause)
        }),
      ),
    )

    yield* Effect.uninterruptible(
      Effect.sync(() => input.nativeTheme.on("updated", listener)),
    )
    current = yield* Effect.sync(read)
    initialized = true
    if (changedBeforeInitialization) publish()

    return Object.freeze({
      snapshot: Effect.sync(
        (): DesktopClientAppearanceEnvironmentSnapshot =>
          Object.freeze({
            version: 1,
            sequence,
            value: current ?? read(),
          }),
      ),
      changes: Stream.fromQueue(changes),
    } satisfies DesktopClientAppearanceEnvironmentApi)
  })
