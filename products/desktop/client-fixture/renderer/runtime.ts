import type { OnboardingContinuation } from "@outer/client/onboarding"
import type { OnboardingAccountHistory } from "@outer/client/onboarding-host"
import { makeWebCrypto } from "@outer/utils/web-crypto"
import { mountOuterClientApplication } from "@outer/client"
import {
  OuterHostApplicationActivity,
  OuterHostFocus,
} from "@outer/client/host"
import { makeOuterClientWebRouteDirectiveSourceLayer } from "@outer/client/router-host"
import {
  OuterClientFixtureCommandKeymap,
  OuterClientFixtureSpaceCatalog,
  makeOuterClientEmptyShellHostFixture,
  makeOuterClientSpaceThreadFixturePartitionProducer,
  type OuterClientSetupFixtureOptions,
  type OuterClientSpaceThreadFixtureOptions,
} from "@outer/client/fixture-shell"
import { Cause, Effect, Exit, Fiber, Layer, Scope, Stream } from "effect"
import { makeOuterClientDesktopLocalStateHostLayer } from "@outer/client/desktop-shell"
import { makeOuterClientDesktopAppearanceEnvironmentLayer } from "@outer/client/desktop-shell"
import * as Crypto from "@outer/utils/crypto"

export interface OuterDesktopClientFixtureTermination {
  readonly await: Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

export interface OuterDesktopClientFixtureInput {
  readonly container: Element
  readonly onReady?: () => void
  readonly onboardingContinuation?: OnboardingContinuation
  readonly onboardingAccountHistory?: OnboardingAccountHistory
  readonly termination: OuterDesktopClientFixtureTermination
  /** Fixture switches: stream turns on an interval, preload a long history. */
  readonly spaceThread?: OuterClientSpaceThreadFixtureOptions | undefined
  readonly setup?: OuterClientSetupFixtureOptions | undefined
}

class OuterDesktopClientFixtureDefect extends Error {
  readonly _tag = "OuterDesktopClientFixtureDefect"
}

type BodyOutcome =
  | { readonly _tag: "termination" }
  | { readonly _tag: "driver"; readonly exit: Exit.Exit<never> }
  | { readonly _tag: "router"; readonly exit: Exit.Exit<never> }
  | { readonly _tag: "released"; readonly exit: Exit.Exit<void> }

const replayDistinctExits = <A, E>(
  exits: ReadonlyArray<Exit.Exit<A, E>>,
): Effect.Effect<void, E> => {
  const causes: Array<Cause.Cause<E>> = []
  for (const exit of exits) {
    if (Exit.isFailure(exit) && !causes.includes(exit.cause)) {
      causes.push(exit.cause)
    }
  }
  const [first, ...rest] = causes
  return first === undefined
    ? Effect.void
    : Effect.failCause(
        rest.reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

const bodyExit = (outcome: BodyOutcome): Exit.Exit<void> => {
  if (outcome._tag === "termination") {
    return Exit.void
  }
  if (outcome._tag === "released") {
    return outcome.exit
  }
  return Exit.isFailure(outcome.exit)
    ? outcome.exit
    : Exit.failCause(
        Cause.die(
          new OuterDesktopClientFixtureDefect(
            `The Desktop client fixture ${outcome._tag} completed successfully instead of remaining live.`,
          ),
        ),
      )
}

const stopDriver = (driver: Fiber.Fiber<never>): Effect.Effect<void> =>
  Effect.gen(function* () {
    yield* Fiber.interrupt(driver)
    const exit = yield* Fiber.await(driver)
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      yield* Effect.failCause(exit.cause)
    }
  })

const awaitReady = (gate: {
  readonly getSnapshot: () => { readonly value: { readonly phase: string } }
  readonly subscribe: (listener: () => void) => () => void
}): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (gate.getSnapshot().value.phase === "ready") {
      resume(Effect.void)
      return Effect.void
    }
    const unsubscribe = gate.subscribe(() => {
      if (gate.getSnapshot().value.phase === "ready") resume(Effect.void)
    })
    return Effect.sync(unsubscribe)
  })

// The fixture routes from the location hash with the window treated as active
// and focused, so route Surfaces such as the Space Thread present without the
// product's IPC-backed directive and activity sources.
const fixtureRouteSignals = Layer.mergeAll(
  makeOuterClientWebRouteDirectiveSourceLayer,
  Layer.succeed(OuterHostApplicationActivity, {
    changes: Stream.concat(
      Stream.make({ version: 1 as const, active: true }),
      Stream.never,
    ),
  }),
  Layer.succeed(OuterHostFocus, {
    changes: Stream.concat(
      Stream.make({ version: 1 as const, focused: true }),
      Stream.never,
    ),
  }),
)

export const runOuterDesktopClientFixture = (
  input: OuterDesktopClientFixtureInput,
): Effect.Effect<void> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential")
      const setup = yield* Effect.exit(
        restore(
          Scope.provide(scope)(
            Effect.gen(function* () {
              const services = yield* Layer.build(
                Layer.mergeAll(
                  Layer.succeed(
                    Crypto.Crypto,
                    makeWebCrypto(globalThis.crypto),
                  ),
                  makeOuterClientDesktopLocalStateHostLayer,
                  makeOuterClientDesktopAppearanceEnvironmentLayer,
                ),
              )
              const partitionProducer =
                yield* makeOuterClientSpaceThreadFixturePartitionProducer({
                  spaceThread: input.spaceThread,
                  setup: input.setup,
                })
              const hostFixture = yield* makeOuterClientEmptyShellHostFixture()
              const handle = yield* mountOuterClientApplication({
                container: input.container,
                onReady: input.onReady,
                onboardingAccountHistory: input.onboardingAccountHistory,
                onboardingContinuation: input.onboardingContinuation,
                initialServer: hostFixture.initialServer,
                partitionProducer,
                shellMode: "desktop",
                commandKeymap: OuterClientFixtureCommandKeymap,
                spaceCatalog: OuterClientFixtureSpaceCatalog,
                onboardingConversationPreview: input.setup?.conversationPreview,
              }).pipe(Effect.provide(services))
              const driver = yield* Effect.forkIn(
                hostFixture.install(handle.controller),
                scope,
              )
              const router = yield* Effect.forkIn(
                awaitReady(handle.gate).pipe(
                  Effect.andThen(
                    handle.installWebDesktopSurfaceRouter.pipe(
                      Effect.provide(fixtureRouteSignals),
                      Effect.orDie,
                    ),
                  ),
                ),
                scope,
              )
              return { driver, handle, router }
            }),
          ),
        ),
      )

      if (Exit.isFailure(setup)) {
        const scopeCleanup = yield* Effect.exit(Scope.close(scope, setup))
        const terminationCleanup = yield* Effect.exit(input.termination.release)
        return yield* replayDistinctExits([
          Exit.failCause(setup.cause),
          scopeCleanup,
          terminationCleanup,
        ])
      }

      const raced = yield* Effect.exit(
        restore(
          Effect.raceFirst(
            input.termination.await.pipe(
              Effect.as({ _tag: "termination" } as const),
            ),
            Effect.raceFirst(
              Fiber.await(setup.value.router).pipe(
                Effect.map((exit) => ({ _tag: "router" as const, exit })),
              ),
              Effect.raceFirst(
                Fiber.await(setup.value.driver).pipe(
                  Effect.map((exit) => ({ _tag: "driver" as const, exit })),
                ),
                Effect.exit(setup.value.handle.awaitReleased).pipe(
                  Effect.map((exit) => ({ _tag: "released" as const, exit })),
                ),
              ),
            ),
          ),
        ),
      )
      const outcome = Exit.isSuccess(raced) ? raced.value : undefined
      const body = Exit.isFailure(raced) ? raced : bodyExit(raced.value)
      const routerCleanup =
        outcome?._tag === "router"
          ? Exit.void
          : yield* Effect.exit(stopDriver(setup.value.router))
      const driverCleanup =
        outcome?._tag === "driver"
          ? Exit.void
          : yield* Effect.exit(stopDriver(setup.value.driver))
      const mountCleanup =
        outcome?._tag === "released"
          ? Exit.void
          : yield* Effect.exit(
              Effect.gen(function* () {
                const release = yield* Effect.exit(setup.value.handle.release)
                const awaited = yield* Effect.exit(
                  setup.value.handle.awaitReleased,
                )
                return yield* replayDistinctExits([release, awaited])
              }),
            )
      const scopeCleanup = yield* Effect.exit(Scope.close(scope, body))
      const terminationCleanup = yield* Effect.exit(input.termination.release)
      return yield* replayDistinctExits([
        body,
        routerCleanup,
        driverCleanup,
        mountCleanup,
        scopeCleanup,
        terminationCleanup,
      ])
    }),
  )
