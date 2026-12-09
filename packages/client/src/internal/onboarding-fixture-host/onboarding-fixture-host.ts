import type { OnboardingCommand, OnboardingResult } from "#onboarding-host"
import { Deferred, Effect, Ref } from "effect"

export const makeOnboardingFixtureHost = (options: {
  readonly startup?: "failed" | "slow"
  readonly login?: "failed"
}) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const ready = yield* Deferred.make<void>()
    const state = yield* Ref.make<OnboardingResult>({
      kind: "starting",
      message: "Starting Outer…",
    })
    const loginFailure = yield* Ref.make(options.login === "failed")
    const welcome: OnboardingResult = { kind: "welcome", setupRequired: true }
    yield* Effect.forkIn(
      Effect.sleep(options.startup === "slow" ? "5 seconds" : "1 second").pipe(
        Effect.andThen(
          Ref.set(
            state,
            options.startup === "failed"
              ? { kind: "failed", message: "Outer could not start. Try again." }
              : welcome,
          ),
        ),
      ),
      scope,
    )
    const command = (
      input: OnboardingCommand,
    ): Effect.Effect<OnboardingResult> =>
      Effect.gen(function* () {
        const current = yield* Ref.get(state)
        if (input.kind === "status") {
          if (current.kind === "failed") yield* Ref.set(state, welcome)
          if (current.kind === "ready")
            yield* Deferred.succeed(ready, undefined)
          return current
        }
        yield* Effect.sleep("400 millis")
        if (yield* Ref.getAndSet(loginFailure, false)) {
          const failed: OnboardingResult = {
            kind: "failed",
            message:
              input.kind === "connect"
                ? "Could not connect to Outer. Check the address and try again."
                : "Could not create your account. Try again.",
          }
          yield* Ref.set(state, welcome)
          return failed
        }
        const starting: OnboardingResult = {
          kind: "starting",
          message:
            input.kind === "connect"
              ? "Connecting to Outer…"
              : "Preparing your workspace…",
        }
        yield* Ref.set(state, starting)
        yield* Effect.forkIn(
          Effect.sleep("1 second").pipe(
            Effect.andThen(Ref.set(state, { kind: "ready" })),
          ),
          scope,
        )
        return starting
      })
    return { command, ready: Deferred.await(ready) }
  })
