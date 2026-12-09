import { makeWebCrypto } from "@outer/utils/web-crypto"
import {
  mountOuterClientApplication,
  type OuterClientMountHandle,
} from "@outer/client"
import { installOuterClientHostDriver } from "@outer/client/host"
import {
  makeOuterClientWebRouteDirectiveSourceLayer,
  type OuterClientRouteHostFailure,
} from "@outer/client/router-host"
import { type OuterContractUpdateRequired } from "@outer/sdk/gate/client"
import { Cause, Context, Effect, Exit, Fiber, Layer, Scope } from "effect"

import { makeOuterClientWebAppearanceEnvironmentLayer } from "@/client-appearance-environment"
import {
  makeOuterClientLiveGatewaySession,
  type OuterClientLiveGatewaySessionError,
} from "@/client-live-gateway-session"
import { makeOuterClientWebLocalStateHostLayer } from "@/client-local-state-host"
import { makeOuterClientWebWindowEnvironmentLayer } from "@/client-window-environment"
import * as Crypto from "@outer/utils/crypto"

interface OuterClientLiveRootViewTermination {
  readonly await: Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

interface OuterClientLiveRootViewInput {
  readonly container: Element
  readonly termination: OuterClientLiveRootViewTermination
}

class OuterClientLiveRootViewDefect extends Error {
  readonly _tag = "OuterClientLiveRootViewDefect"
}

type BodyOutcome =
  | { readonly _tag: "termination" }
  | {
      readonly _tag: "session"
      readonly exit: Exit.Exit<
        never,
        OuterClientLiveGatewaySessionError | OuterContractUpdateRequired
      >
    }
  | { readonly _tag: "driver"; readonly exit: Exit.Exit<never> }
  | {
      readonly _tag: "router"
      readonly exit: Exit.Exit<never, OuterClientRouteHostFailure>
    }
  | { readonly _tag: "released"; readonly exit: Exit.Exit<void> }

type OuterClientLiveRootViewFailure =
  | OuterClientLiveGatewaySessionError
  | OuterContractUpdateRequired
  | OuterClientRouteHostFailure

const terminationOutcome: BodyOutcome = Object.freeze({
  _tag: "termination",
})

const authenticationRequiredMarker =
  "data-outer-client-live-root-view-authentication-required"

const sessionOutcome = (
  exit: Exit.Exit<
    never,
    OuterClientLiveGatewaySessionError | OuterContractUpdateRequired
  >,
): BodyOutcome => Object.freeze({ _tag: "session", exit })

const routerOutcome = (
  exit: Exit.Exit<never, OuterClientRouteHostFailure>,
): BodyOutcome => Object.freeze({ _tag: "router", exit })

const driverOutcome = (exit: Exit.Exit<never>): BodyOutcome =>
  Object.freeze({ _tag: "driver", exit })

const releasedOutcome = (exit: Exit.Exit<void>): BodyOutcome =>
  Object.freeze({ _tag: "released", exit })

const replayOrderedExits = <Failure>(
  exits: ReadonlyArray<Exit.Exit<void, Failure>>,
): Effect.Effect<void, Failure> => {
  const causes = exits.filter(Exit.isFailure).map((exit) => exit.cause)
  const first = causes[0]
  return first === undefined
    ? Effect.void
    : Effect.failCause(
        causes
          .slice(1)
          .reduce((combined, cause) => Cause.combine(combined, cause), first),
      )
}

const widenLiveRootViewExit = <
  Success,
  Failure extends OuterClientLiveRootViewFailure,
>(
  exit: Exit.Exit<Success, Failure>,
): Exit.Exit<Success, OuterClientLiveRootViewFailure> => exit

const unexpectedCompletion = (owner: "router" | "driver") =>
  Exit.failCause(
    Cause.die(
      new OuterClientLiveRootViewDefect(
        `The live Task View ${owner} completed while the application remained active.`,
      ),
    ),
  )

const bodyExit = (
  outcome: BodyOutcome,
): Exit.Exit<void, OuterClientLiveRootViewFailure> => {
  switch (outcome._tag) {
    case "termination":
      return Exit.void
    case "released":
    case "session":
      return outcome.exit
    case "driver":
    case "router":
      return Exit.isFailure(outcome.exit)
        ? outcome.exit
        : unexpectedCompletion(outcome._tag)
    default:
      return Exit.die(
        new OuterClientLiveRootViewDefect(
          "The live Task View observed an invalid body outcome.",
        ),
      )
  }
}

const stopFiber = <E>(fiber: Fiber.Fiber<never, E>): Effect.Effect<void, E> =>
  Effect.gen(function* () {
    yield* Fiber.interrupt(fiber)
    const exit = yield* Fiber.await(fiber)
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      yield* Effect.failCause(exit.cause)
    }
  })

const releaseMount = (
  handle: OuterClientMountHandle<never, never>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const release = yield* Effect.exit(handle.release)
    const awaited = yield* Effect.exit(handle.awaitReleased)
    return yield* replayOrderedExits([release, awaited])
  })

const awaitAuthenticated = (gate: {
  readonly getSnapshot: () => {
    readonly value: { readonly phase: string }
  }
  readonly subscribe: (listener: () => void) => () => void
}): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const settle = () => {
      const phase = gate.getSnapshot().value.phase
      if (phase === "ready") {
        resume(Effect.void)
        return true
      }
      if (phase === "failed") {
        resume(
          Effect.die(
            new OuterClientLiveRootViewDefect(
              "The live Task View client gate failed before authentication.",
            ),
          ),
        )
        return true
      }
      return false
    }
    if (settle()) return Effect.void
    const unsubscribe = gate.subscribe(() => {
      if (settle()) unsubscribe()
    })
    return Effect.sync(unsubscribe)
  })

const awaitAuthenticationRequired = (gate: {
  readonly getSnapshot: () => {
    readonly value: { readonly phase: string }
  }
  readonly subscribe: (listener: () => void) => () => void
}): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const settle = () => {
      const phase = gate.getSnapshot().value.phase
      if (phase === "authentication-required") {
        resume(Effect.void)
        return true
      }
      if (phase === "ready" || phase === "failed") {
        resume(
          Effect.die(
            new OuterClientLiveRootViewDefect(
              "The live Task View did not observe its initial authentication-required phase.",
            ),
          ),
        )
        return true
      }
      return false
    }
    if (settle()) return Effect.void
    const unsubscribe = gate.subscribe(() => {
      if (settle()) unsubscribe()
    })
    return Effect.sync(unsubscribe)
  })

export const runOuterClientLiveRootView = (
  input: OuterClientLiveRootViewInput,
): Effect.Effect<void, OuterClientLiveRootViewFailure> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const applicationScope = yield* Scope.make("sequential")
      const sessionScope = yield* Scope.make("sequential")
      const physicalScope = yield* Scope.make("sequential")
      let acquiredHandle: OuterClientMountHandle<never, never> | undefined
      let acquiredDriver: Fiber.Fiber<never> | undefined
      let acquiredRouter:
        | Fiber.Fiber<never, OuterClientRouteHostFailure>
        | undefined
      const clearAuthenticationRequiredMarker = Effect.sync(() =>
        input.container.removeAttribute(authenticationRequiredMarker),
      )
      const setup = yield* Effect.exit(
        restore(
          Effect.gen(function* () {
            const physicalContext = yield* Scope.provide(physicalScope)(
              Layer.build(
                Layer.mergeAll(
                  Layer.succeed(
                    Crypto.Crypto,
                    makeWebCrypto(globalThis.crypto),
                  ),
                  makeOuterClientWebLocalStateHostLayer,
                  makeOuterClientWebAppearanceEnvironmentLayer,
                ),
              ),
            )
            const session = yield* Scope.provide(sessionScope)(
              makeOuterClientLiveGatewaySession,
            ).pipe(
              Effect.provideService(
                Crypto.Crypto,
                Context.get(physicalContext, Crypto.Crypto),
              ),
            )
            const routeContext = yield* Scope.provide(physicalScope)(
              Layer.build(
                Layer.merge(
                  makeOuterClientWebRouteDirectiveSourceLayer,
                  makeOuterClientWebWindowEnvironmentLayer,
                ),
              ),
            )
            const hostContext = yield* Scope.provide(sessionScope)(
              Layer.build(session.hostLayer),
            )
            const handle = yield* Scope.provide(applicationScope)(
              mountOuterClientApplication({
                container: input.container,
                initialServer: session.initialServer,
                partitionProducer: session.partitionProducer,
                shellMode: "web-attached",
                gatewayOrigin: session.gatewayOrigin,
              }).pipe(Effect.provide(physicalContext)),
            )
            acquiredHandle = handle
            const driver = yield* Effect.forkIn(
              Scope.provide(applicationScope)(
                installOuterClientHostDriver(handle.controller).pipe(
                  Effect.provide(hostContext),
                ),
              ),
              applicationScope,
            )
            acquiredDriver = driver
            yield* awaitAuthenticationRequired(handle.gate)
            yield* Effect.sync(() =>
              input.container.setAttribute(authenticationRequiredMarker, ""),
            )
            yield* awaitAuthenticated(handle.gate)
            const router = yield* Effect.forkIn(
              Scope.provide(applicationScope)(
                handle.installWebDesktopSurfaceRouter.pipe(
                  Effect.provide(routeContext),
                ),
              ),
              applicationScope,
            )
            acquiredRouter = router
            return { driver, handle, router, session }
          }),
        ),
      )

      if (Exit.isFailure(setup)) {
        const markerCleanup = yield* Effect.exit(
          clearAuthenticationRequiredMarker,
        )
        const routerCleanup = yield* Effect.exit(
          acquiredRouter === undefined
            ? Effect.void
            : stopFiber(acquiredRouter),
        )
        const driverCleanup = yield* Effect.exit(
          acquiredDriver === undefined
            ? Effect.void
            : stopFiber(acquiredDriver),
        )
        const mountCleanup = yield* Effect.exit(
          acquiredHandle === undefined
            ? Effect.void
            : releaseMount(acquiredHandle),
        )
        const physicalCleanup = yield* Effect.exit(
          Scope.close(physicalScope, setup),
        )
        const sessionCleanup = yield* Effect.exit(
          Scope.close(sessionScope, setup),
        )
        const applicationCleanup = yield* Effect.exit(
          Scope.close(applicationScope, setup),
        )
        const terminationCleanup = yield* Effect.exit(input.termination.release)
        return yield* replayOrderedExits([
          widenLiveRootViewExit(Exit.failCause(setup.cause)),
          widenLiveRootViewExit(markerCleanup),
          widenLiveRootViewExit(routerCleanup),
          widenLiveRootViewExit(driverCleanup),
          widenLiveRootViewExit(mountCleanup),
          widenLiveRootViewExit(physicalCleanup),
          widenLiveRootViewExit(sessionCleanup),
          widenLiveRootViewExit(applicationCleanup),
          widenLiveRootViewExit(terminationCleanup),
        ])
      }

      const raced = yield* Effect.exit(
        restore(
          Effect.raceFirst(
            input.termination.await.pipe(Effect.as(terminationOutcome)),
            Effect.raceFirst(
              setup.value.session.terminal.pipe(
                Effect.exit,
                Effect.map(sessionOutcome),
              ),
              Effect.raceFirst(
                Fiber.await(setup.value.router).pipe(Effect.map(routerOutcome)),
                Effect.raceFirst(
                  Fiber.await(setup.value.driver).pipe(
                    Effect.map(driverOutcome),
                  ),
                  Effect.exit(setup.value.handle.awaitReleased).pipe(
                    Effect.map(releasedOutcome),
                  ),
                ),
              ),
            ),
          ),
        ),
      )
      const outcome = Exit.isSuccess(raced) ? raced.value : undefined
      const body = Exit.isFailure(raced) ? raced : bodyExit(raced.value)
      const markerCleanup = yield* Effect.exit(
        clearAuthenticationRequiredMarker,
      )
      const routerCleanup =
        outcome?._tag === "router"
          ? Exit.void
          : yield* Effect.exit(stopFiber(setup.value.router))
      const driverCleanup =
        outcome?._tag === "driver"
          ? Exit.void
          : yield* Effect.exit(stopFiber(setup.value.driver))
      const mountCleanup =
        outcome?._tag === "released"
          ? Exit.void
          : yield* Effect.exit(releaseMount(setup.value.handle))
      const physicalCleanup = yield* Effect.exit(
        Scope.close(physicalScope, body),
      )
      const sessionCleanup = yield* Effect.exit(Scope.close(sessionScope, body))
      const applicationCleanup = yield* Effect.exit(
        Scope.close(applicationScope, body),
      )
      const terminationCleanup = yield* Effect.exit(input.termination.release)
      return yield* replayOrderedExits([
        body,
        markerCleanup,
        routerCleanup,
        driverCleanup,
        mountCleanup,
        physicalCleanup,
        sessionCleanup,
        applicationCleanup,
        terminationCleanup,
      ])
    }),
  )
