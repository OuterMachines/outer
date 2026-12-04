import { desktopShellBridge } from "#internal/desktop-shell-bridge"
import { makeOuterClientDesktopAppearanceEnvironment } from "#internal/desktop-appearance-environment"
import type { Scope } from "effect"
import { Deferred, Effect, Stream } from "effect"

const nativeReduceTransparencyAttribute =
  "data-outer-native-reduce-transparency"
const bootingAttribute = "data-outer-desktop-booting"

type DesktopNativeWindowSubstrateLifecycle = {
  readonly awaitClose: Effect.Effect<void>
  readonly requestClose: () => void
  readonly run: Effect.Effect<void, never, Scope.Scope>
}

export const makeDesktopNativeWindowSubstrateLifecycle =
  (): DesktopNativeWindowSubstrateLifecycle => {
    const root = document.documentElement
    const closeRequested = Deferred.makeUnsafe<void>()
    let accepting = true
    let current: boolean | undefined

    const requestClose = () => {
      if (accepting) {
        accepting = false
        root.setAttribute(bootingAttribute, "true")
        if (
          current !== undefined &&
          root.getAttribute(nativeReduceTransparencyAttribute) ===
            String(current)
        ) {
          root.removeAttribute(nativeReduceTransparencyAttribute)
        }
        current = undefined
        Deferred.doneUnsafe(closeRequested, Effect.void)
      }
    }

    const run = Effect.gen(function* () {
      yield* Effect.addFinalizer(() => Effect.sync(requestClose))
      if (!accepting) yield* Effect.interrupt

      const platform = yield* Effect.tryPromise(() =>
        desktopShellBridge().getPlatform(),
      ).pipe(Effect.orDie)
      if (platform === "darwin") {
        const source = yield* makeOuterClientDesktopAppearanceEnvironment
        yield* source.generations.pipe(
          Stream.runForEach((place) =>
            Effect.sync(() => {
              if (!accepting) return
              const reduced = place.reducedTransparencySystem !== "not-reduced"
              if (current !== reduced) {
                current = reduced
                root.setAttribute(
                  nativeReduceTransparencyAttribute,
                  String(reduced),
                )
              }
              root.removeAttribute(bootingAttribute)
            }),
          ),
        )
      } else {
        yield* Effect.sync(() => {
          if (accepting) root.removeAttribute(bootingAttribute)
        })
        yield* Effect.never
      }
    }).pipe(Effect.onExit(() => Effect.sync(requestClose)))

    return {
      awaitClose: Deferred.await(closeRequested),
      requestClose,
      run,
    }
  }
