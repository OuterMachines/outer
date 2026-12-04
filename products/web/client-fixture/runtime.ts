import type { OnboardingContinuation } from "@outer/client/onboarding"
import type { OnboardingAccountHistory } from "@outer/client/onboarding-host"
import { mountOuterClientApplication } from "@outer/client"
import {
  OuterClientFixtureCommandKeymap,
  OuterClientFixtureSpaceCatalog,
  makeOuterClientEmptyShellHostFixture,
  makeOuterClientSpaceThreadFixturePartitionProducer,
  type OuterClientSpaceThreadFixtureOptions,
} from "@outer/client/testing"
import { makeOuterClientWebRouteDirectiveSourceLayer } from "@outer/client/router-host"
import { Cause, Effect, Exit, Fiber, Layer, Scope } from "effect"
import { makeOuterClientWebRendererHostLayer } from "@/client-renderer-host"
import { makeOuterClientWebWindowEnvironmentLayer } from "@/client-window-environment"

export interface OuterWebClientFixtureTermination {
  readonly await: Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

export interface OuterWebClientFixtureInput {
  readonly container: Element
  readonly onReady?: () => void
  readonly onboardingContinuation?: OnboardingContinuation
  readonly onboardingAccountHistory?: OnboardingAccountHistory
  readonly termination: OuterWebClientFixtureTermination
  /** Fixture switches: stream turns on an interval, preload a long history. */
  readonly spaceThread?: OuterClientSpaceThreadFixtureOptions | undefined
  readonly setup?:
    | {
        readonly state?: "pending" | "completed" | "skipped"
        readonly codexSignIn?: "ambient" | "signed_out"
        readonly home?: "outer" | "legacy-main"
        readonly conversationPreview?: boolean
      }
    | undefined
}

class OuterWebClientFixtureDefect extends Error {
  readonly _tag = "OuterWebClientFixtureDefect"
}

type BodyOutcome =
  | { readonly _tag: "termination" }
  | { readonly _tag: "driver"; readonly exit: Exit.Exit<never> }
  | { readonly _tag: "router"; readonly exit: Exit.Exit<never> }
  | { readonly _tag: "released"; readonly exit: Exit.Exit<void> }

const replayDistinctExits = (
  exits: ReadonlyArray<Exit.Exit<void>>,
): Effect.Effect<void> => {
  const causes: Array<Cause.Cause<never>> = []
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
          new OuterWebClientFixtureDefect(
            `The Web client fixture ${outcome._tag} completed successfully instead of remaining live.`,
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

export const runOuterWebClientFixture = (
  input: OuterWebClientFixtureInput,
): Effect.Effect<void> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make("sequential")
      const setup = yield* Effect.exit(
        restore(
          Scope.provide(scope)(
            Effect.gen(function* () {
              const partitionProducer =
                yield* makeOuterClientSpaceThreadFixturePartitionProducer({
                  spaceThread: input.spaceThread,
                  setup: input.setup,
                })
              const hostFixture = yield* makeOuterClientEmptyShellHostFixture()
              const physicalContext = yield* Layer.build(
                makeOuterClientWebRendererHostLayer(
                  makeOuterClientWebWindowEnvironmentLayer,
                ),
              )
              const handle = yield* mountOuterClientApplication({
                container: input.container,
                onReady: input.onReady,
                onboardingAccountHistory: input.onboardingAccountHistory,
                onboardingContinuation: input.onboardingContinuation,
                initialServer: hostFixture.initialServer,
                partitionProducer,
                shellMode: "web-attached",
                commandKeymap: OuterClientFixtureCommandKeymap,
                spaceCatalog: OuterClientFixtureSpaceCatalog,
                onboardingConversationPreview: input.setup?.conversationPreview,
              }).pipe(Effect.provide(physicalContext))
              const driver = yield* Effect.forkIn(
                hostFixture.install(handle.controller),
                scope,
              )
              // The fixture routes like the product: once the gate is ready,
              // the Web/Desktop surface router admits route Surfaces such as
              // the Space Thread from the location hash. Waiting for readiness
              // happens inside the router fiber so an early release never
              // strands setup.
              const router = yield* Effect.forkIn(
                awaitReady(handle.gate).pipe(
                  Effect.andThen(
                    handle.installWebDesktopSurfaceRouter.pipe(
                      Effect.provide(
                        makeOuterClientWebRouteDirectiveSourceLayer,
                      ),
                      Effect.provide(physicalContext),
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
