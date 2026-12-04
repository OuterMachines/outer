import {
  makeOnboardingContinuation,
  type OnboardingContinuation,
} from "#onboarding-continuation"
import { mountOuterClientOnboarding } from "#mount"
import {
  OuterClientOnboardingHost,
  makeOnboardingAccountHistory,
  type OnboardingAccountHistory,
} from "#onboarding-host"
import type { OuterHostAppearanceEnvironment } from "#host"
import type { OuterClientLocalStateHost } from "#local-state-host"
import { makeOnboardingFixtureHost } from "#internal/onboarding-fixture-host"
import {
  APP_SETTINGS_FIXTURE_RECORD,
  makeAppSettingsFixtureLayer,
} from "#internal/app-settings-fixture"
import { makeWebCrypto } from "@outer/utils/web-crypto"
import { Deferred, Effect, Exit, Scope } from "effect"
import * as Crypto from "@outer/utils/crypto"

export const runOnboardingFixture = (input: {
  readonly container: Element
  readonly search: string
  readonly enabled: boolean
  readonly runApplication: (target: {
    readonly container: Element
    readonly onReady: () => void
    readonly onboardingContinuation?: OnboardingContinuation
    readonly onboardingAccountHistory?: OnboardingAccountHistory
  }) => Effect.Effect<void>
}): Effect.Effect<
  void,
  never,
  OuterClientLocalStateHost | OuterHostAppearanceEnvironment
> =>
  Effect.suspend(() => {
    const query = new URLSearchParams(input.search)
    if (query.get("onboarding") === "setup" || !input.enabled)
      return input.runApplication({
        container: input.container,
        onReady: () => {},
      })
    return Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* makeOnboardingFixtureHost({
          startup:
            query.get("startup") === "failed"
              ? "failed"
              : query.get("startup") === "slow"
                ? "slow"
                : undefined,
          login: query.get("login") === "failed" ? "failed" : undefined,
        })
        const onboardingScope = yield* Scope.make()
        yield* Effect.addFinalizer(() =>
          Scope.close(onboardingScope, Exit.void),
        )
        const containers = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const onboarding = document.createElement("div")
            const application = document.createElement("div")
            onboarding.style.height = "100%"
            application.style.height = "100%"
            application.hidden = true
            input.container.append(onboarding, application)
            return { onboarding, application }
          }),
          ({ onboarding, application }) =>
            Effect.sync(() => {
              onboarding.remove()
              application.remove()
            }),
        )
        const accountHistory = yield* makeOnboardingAccountHistory
        const continuation = yield* makeOnboardingContinuation
        yield* Scope.provide(onboardingScope)(
          mountOuterClientOnboarding({
            container: containers.onboarding,
            continuation,
            appSettings: makeAppSettingsFixtureLayer({
              ...APP_SETTINGS_FIXTURE_RECORD,
              general: {
                ...APP_SETTINGS_FIXTURE_RECORD.general,
                updateChannel: "local",
              },
            }),
          }),
        ).pipe(
          Effect.provideService(OuterClientOnboardingHost, {
            command: (command) =>
              fixture
                .command(command)
                .pipe(
                  Effect.tap((result) =>
                    accountHistory.record(command, result),
                  ),
                ),
          }),
          Effect.orDie,
        )
        yield* fixture.ready
        const visible = yield* Deferred.make<void>()
        yield* Effect.raceFirst(
          input.runApplication({
            container: containers.application,
            onboardingAccountHistory: yield* accountHistory.read,
            onboardingContinuation: continuation,
            onReady: () => {
              containers.onboarding.hidden = true
              containers.application.hidden = false
              Effect.runFork(Deferred.succeed(visible, undefined))
            },
          }),
          Deferred.await(visible).pipe(
            Effect.andThen(Effect.yieldNow),
            Effect.andThen(Scope.close(onboardingScope, Exit.void)),
            Effect.andThen(Effect.never),
          ),
        )
      }).pipe(
        Effect.provideService(Crypto.Crypto, makeWebCrypto(globalThis.crypto)),
      ),
    )
  })
