import {
  mountOuterClientApplication,
  type OuterClientMountHandle,
  type OuterClientStartFailure,
} from "@outer/client"
import { makeOuterClientWebRouteDirectiveSourceLayer } from "@outer/client/router-host"
import {
  makeOnboardingContinuation,
  mountOuterClientOnboarding,
  type OnboardingContinuation,
} from "@outer/client/onboarding"
import {
  makeOnboardingAccountHistory,
  type OnboardingAccountHistory,
  type OnboardingCommand,
  type OnboardingResult,
  OuterClientOnboardingHost,
} from "@outer/client/onboarding-host"
import {
  OuterHostApplicationActivity,
  OuterHostConnectivity,
  OuterHostFocus,
  installOuterClientHostDriver,
} from "@outer/client/host"
import type { OuterContractUpdateRequired } from "@outer/sdk/gate/client"
import {
  Cause,
  Console,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  Option,
  Scope,
  Stream,
} from "effect"

import {
  encodeOuterClientHostSessionBrowserState,
  decodeOuterClientHostSessionDiagnostics,
  type OuterClientHostSessionBrowserState,
} from "@/client-host-session-acceptance"
import {
  inspectCurrentOuterClientLiveGatewaySessionDiagnosticVerification,
  makeOuterClientLiveGatewaySessionWithDiagnosticVerification,
  type OuterClientLiveGatewaySession,
  type OuterClientLiveGatewaySessionError,
  type PairSignInResult,
} from "@/client-live-gateway-session"
import {
  type DevicePairingLink,
  parseDevicePairingLink,
} from "@outer/gate/contracts/device-pairing"
import { parseAccountInviteLink } from "@outer/gate/contracts/account-invite"
import { makeOuterClientWebRendererHostLayer } from "@/client-renderer-host"
import {
  makeWebFirstAccountCommand,
  makeWebSignInCommand,
  type WebCredentials,
  webContractUpdateCommand,
  webSetupRequired,
} from "@/client-web-sign-in"
import type { OuterClientWebWindowDiagnosticVerificationReceipt } from "@/client-window-environment"
import type { OuterClientDesktopWindowDiagnosticVerificationReceipt } from "@outer/client/desktop-shell"
import {
  makeOnboardingAppSettingsLayer,
  makeShellWindowEnvironmentVerification,
} from "@/client-desktop-shell"
import { outerClientSessionCatalog } from "@/client-session-catalog"
import * as Crypto from "@outer/utils/crypto"

const outerClientHostSessionStateAttribute =
  "data-outer-client-host-session-state"
const outerClientHostSessionStateEvent = "outer:client-host-session:state"
export const outerClientHostSessionTerminationEvent =
  "outer:client-host-session:terminate"
export const outerClientHostSessionSettlementAttribute =
  "data-outer-client-host-session-settlement"
export const outerClientHostSessionSettlementEvent =
  "outer:client-host-session:settled"

interface OuterClientHostSessionTermination {
  readonly await: Effect.Effect<void>
  readonly release: Effect.Effect<void>
}

interface OuterClientHostSessionInput {
  readonly container: Element
  readonly termination: OuterClientHostSessionTermination
}

class OuterClientHostSessionDefect extends Error {
  readonly _tag = "OuterClientHostSessionDefect"
}

export class OuterClientHostSessionRouterStopped extends Error {
  readonly _tag = "OuterClientHostSessionRouterStopped"
}

export class OuterClientHostSessionStartFailed extends Error {
  readonly _tag = "OuterClientHostSessionStartFailed"
  constructor(
    readonly failure: OuterClientStartFailure,
    readonly gatewayMessage: string | undefined,
  ) {
    super(
      `The window's start failed at ${failure.kind === "gate" ? failure.stage : "appearance"}.`,
    )
  }
}

const startFailureOf = (
  startFailed: Deferred.Deferred<OuterClientStartFailure>,
  session: OuterClientLiveGatewaySession,
): Effect.Effect<never> =>
  Deferred.await(startFailed).pipe(
    Effect.flatMap((failure) =>
      session.startFailure.pipe(
        Effect.map((recorded) =>
          failure.kind === "gate" && failure.stage === "runtime-readiness"
            ? Option.getOrUndefined(
                Option.flatMap(recorded, (error) =>
                  Option.fromNullishOr(error.gatewayMessage),
                ),
              )
            : undefined,
        ),
        Effect.flatMap((gatewayMessage) =>
          Effect.die(
            new OuterClientHostSessionStartFailed(failure, gatewayMessage),
          ),
        ),
      ),
    ),
  )

const superviseRouter = <Failure>(
  router: Fiber.Fiber<never, Failure>,
): Effect.Effect<never> =>
  Fiber.await(router).pipe(
    Effect.flatMap((exit) =>
      Exit.isFailure(exit) && Cause.hasInterruptsOnly(exit.cause)
        ? Effect.interrupt
        : Console.error(
            "Outer's page router stopped, so pages can no longer be switched.",
            Exit.isFailure(exit)
              ? Cause.pretty(exit.cause)
              : "The router ended without a failure.",
          ).pipe(
            Effect.andThen(
              Effect.die(
                new OuterClientHostSessionRouterStopped(
                  "The Web/Desktop surface router stopped while the application remained active.",
                ),
              ),
            ),
          ),
    ),
  )

const windowStartFailed = (cause: Cause.Cause<unknown>): boolean => {
  const failure = Cause.squash(cause)
  return (
    failure instanceof OuterClientHostSessionStartFailed &&
    !(
      failure.failure.kind === "gate" &&
      failure.failure.stage === "authentication"
    )
  )
}

const initialState = (): OuterClientHostSessionBrowserState => ({
  version: 1,
  phase: "starting",
  physicalSessionAcquired: false,
  identityInstalled: false,
  hostDriverSupervised: false,
  serverReadinessObserved: false,
  runtimeReadinessObserved: false,
  authenticationRequiredObserved: false,
  accountAdmittedObserved: false,
  activityObserved: false,
  focusObserved: false,
  predecessorFenced: false,
  ownersDisposed: false,
  diagnostics: null,
})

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

const stopFiber = <Failure>(
  fiber: Fiber.Fiber<never, Failure>,
): Effect.Effect<void, Failure> =>
  Effect.gen(function* () {
    yield* Fiber.interrupt(fiber)
    const exit = yield* Fiber.await(fiber)
    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
      return yield* Effect.failCause(exit.cause)
    }
    return yield* Effect.void
  })

const releaseMount = (
  handle: OuterClientMountHandle<never, never>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const release = yield* Effect.exit(handle.release)
    const awaited = yield* Effect.exit(handle.awaitReleased)
    return yield* replayOrderedExits([release, awaited])
  })

const requireHead = <Value>(
  name: "activity" | "focus",
  stream: Stream.Stream<Value>,
): Effect.Effect<Value> =>
  Stream.runHead(stream).pipe(
    Effect.flatMap(
      Option.match({
        onNone: () =>
          Effect.die(
            new OuterClientHostSessionDefect(
              `The Web ${name} source completed before its initial value.`,
            ),
          ),
        onSome: Effect.succeed,
      }),
    ),
  )

const landingHashes = new Set(["", "#/", "#/roots", "#/tasks"])

const COMPUTER_LINK_NOTICE =
  "That link adds a computer, so it does not sign in a browser. On the new computer, open the Outer app, choose Add this computer to my Outer and paste the link there."

const takeInviteCode = Effect.sync(() => {
  const link = parseAccountInviteLink(window.location.href)
  if (link === undefined) return undefined
  window.history.replaceState(window.history.state, "", "#/")
  return link.code
})

const takePairingLink = Effect.sync(() => {
  const link = parseDevicePairingLink(window.location.href)
  if (link === undefined) return Option.none<DevicePairingLink>()
  window.history.replaceState(window.history.state, "", "#/")
  return Option.some(link)
})

const withNotice =
  (
    command: (command: OnboardingCommand) => Effect.Effect<OnboardingResult>,
    notice: string | undefined,
  ) =>
  (input: OnboardingCommand): Effect.Effect<OnboardingResult> => {
    if (notice === undefined || input.kind !== "status") return command(input)
    const shown: OnboardingResult = { kind: "failed", message: notice }
    notice = undefined
    return Effect.succeed(shown)
  }

const keepingReady = (
  command: (command: OnboardingCommand) => Effect.Effect<OnboardingResult>,
) => {
  let ready: OnboardingResult | undefined
  return (input: OnboardingCommand): Effect.Effect<OnboardingResult> =>
    ready !== undefined
      ? Effect.succeed(ready)
      : command(input).pipe(
          Effect.tap((result) =>
            Effect.sync(() => {
              if (result.kind === "ready") ready = result
            }),
          ),
        )
}

const routeOutletSettled = Effect.callback<void>((resume) => {
  const deadline = performance.now() + 2000
  let frame = 0
  const look = () => {
    const outlet = document.querySelector(
      '[data-testid="client-route-catalog-shell"]',
    )
    if (
      (outlet !== null &&
        outlet.childElementCount > 0 &&
        outlet.querySelector("[data-outer-not-found]") === null) ||
      performance.now() > deadline
    ) {
      resume(Effect.void)
      return
    }
    frame = requestAnimationFrame(look)
  }
  frame = requestAnimationFrame(look)
  return Effect.sync(() => cancelAnimationFrame(frame))
})

type GatePhaseSource = {
  readonly getSnapshot: () => {
    readonly value: { readonly phase: string }
  }
  readonly subscribe: (listener: () => void) => () => void
}

const awaitGatePhase = (
  gate: GatePhaseSource,
  matches: (phase: string) => boolean,
): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const settle = () => {
      if (!matches(gate.getSnapshot().value.phase)) return false
      resume(Effect.void)
      return true
    }
    if (settle()) return Effect.void
    const unsubscribe = gate.subscribe(() => {
      if (settle()) unsubscribe()
    })
    return Effect.sync(unsubscribe)
  })

const awaitGateReady = (gate: GatePhaseSource) =>
  awaitGatePhase(gate, (phase) => phase === "ready")

const mountOnboardingOverlay = (input: {
  readonly container: Element
  readonly continuation?: OnboardingContinuation
  readonly command: (
    command: OnboardingCommand,
  ) => Effect.Effect<OnboardingResult>
}) =>
  Effect.gen(function* () {
    const overlay = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const element = document.createElement("div")
        element.style.position = "fixed"
        element.style.inset = "0"
        element.style.zIndex = "10"
        ;(input.container.parentElement ?? document.body).append(element)
        return element
      }),
      (element) => Effect.sync(() => element.remove()),
    )
    const application = input.container
    if (application instanceof HTMLElement)
      yield* Effect.acquireRelease(
        Effect.sync(() => {
          application.style.visibility = "hidden"
        }),
        () =>
          Effect.sync(() => {
            application.style.visibility = ""
          }),
      )
    yield* mountOuterClientOnboarding({
      container: overlay,
      continuation: input.continuation,
      appSettings: makeOnboardingAppSettingsLayer(),
    }).pipe(
      Effect.provideService(OuterClientOnboardingHost, {
        command: input.command,
      }),
    )
    return overlay
  })

interface FirstAccount {
  readonly credentials: WebCredentials
  readonly accountHistory: OnboardingAccountHistory | undefined
  readonly continuation: OnboardingContinuation
  readonly conceal: () => void
  readonly handOver: () => void
}

const createFirstAccountIfRequired = (input: {
  readonly container: Element
  readonly scope: Scope.Scope
}) =>
  Effect.gen(function* () {
    if (!(yield* webSetupRequired)) return Option.none<FirstAccount>()
    const created = yield* Deferred.make<WebCredentials>()
    const history = yield* makeOnboardingAccountHistory
    const continuation = yield* makeOnboardingContinuation
    const overlayScope = yield* Scope.fork(input.scope, "sequential")
    const command = makeWebFirstAccountCommand((credentials) =>
      Deferred.succeed(created, credentials).pipe(Effect.asVoid),
    )
    let ready: OnboardingResult | undefined
    const overlay = yield* Scope.provide(overlayScope)(
      mountOnboardingOverlay({
        container: input.container,
        continuation,
        command: (onboardingCommand) =>
          ready === undefined
            ? command(onboardingCommand).pipe(
                Effect.tap((result) =>
                  history.record(onboardingCommand, result).pipe(
                    Effect.andThen(
                      Effect.sync(() => {
                        if (result.kind === "ready") ready = result
                      }),
                    ),
                  ),
                ),
              )
            : Effect.succeed(ready),
      }),
    )
    const credentials = yield* Deferred.await(created)
    const application = input.container
    return Option.some({
      credentials,
      accountHistory: yield* history.read,
      continuation,
      conceal: () => {
        overlay.style.visibility = "hidden"
      },
      handOver: () => {
        setTimeout(() => {
          if (application instanceof HTMLElement)
            application.style.visibility = ""
          Effect.runFork(Scope.close(overlayScope, Exit.void))
        }, 0)
      },
    })
  })

const reloadedForGatewayRevision = "outer.contract-update.reloaded-for"

const reloadToGatewayBuild = (refusal: OuterContractUpdateRequired) =>
  Effect.try(() => {
    const revision = String(refusal.gatewayRevision)
    if (
      globalThis.sessionStorage.getItem(reloadedForGatewayRevision) === revision
    )
      return false
    globalThis.sessionStorage.setItem(reloadedForGatewayRevision, revision)
    globalThis.location.reload()
    return true
  }).pipe(Effect.orElseSucceed(() => false))

const awaitContractUpdate = (
  container: Element,
  refusal: OuterContractUpdateRequired,
) =>
  Effect.gen(function* () {
    if (refusal.code === "update_app" && (yield* reloadToGatewayBuild(refusal)))
      return yield* Effect.never
    return yield* Effect.scoped(
      mountOnboardingOverlay({
        container,
        command: webContractUpdateCommand,
      }).pipe(Effect.andThen(Effect.never)),
    )
  })

const signInWhileRequired = (input: {
  readonly gate: GatePhaseSource
  readonly container: Element
  readonly signIn: (credentials: WebCredentials) => Effect.Effect<boolean>
  readonly pairSignIn: (code: string) => Effect.Effect<PairSignInResult>
  readonly created: Option.Option<WebCredentials>
  readonly link: Option.Option<DevicePairingLink>
  readonly invite: string | undefined
}) =>
  Effect.gen(function* () {
    let pending = input.created
    let link = input.link
    let invite = input.invite
    const leaveSignIn = awaitGatePhase(
      input.gate,
      (phase) => phase !== "authentication-required",
    )
    return yield* Effect.gen(function* () {
      yield* awaitGatePhase(
        input.gate,
        (phase) => phase === "authentication-required",
      )
      const remembered = pending
      pending = Option.none()
      if (Option.isSome(remembered) && (yield* input.signIn(remembered.value)))
        return yield* leaveSignIn
      const linked = link
      link = Option.none()
      const notice = Option.isNone(linked)
        ? undefined
        : linked.value.kind === "computer"
          ? COMPUTER_LINK_NOTICE
          : yield* input
              .pairSignIn(linked.value.code)
              .pipe(
                Effect.map((result) =>
                  result.kind === "signed-in" ? null : result.message,
                ),
              )
      if (notice === null) return yield* leaveSignIn
      const offered = invite
      invite = undefined
      return yield* Effect.scoped(
        mountOnboardingOverlay({
          container: input.container,
          command: withNotice(
            keepingReady(makeWebSignInCommand(input.signIn, offered)),
            notice,
          ),
        }).pipe(Effect.andThen(leaveSignIn)),
      )
    }).pipe(Effect.forever)
  })

const awaitInitialAuthentication = (input: {
  readonly gate: {
    readonly getSnapshot: () => {
      readonly value: { readonly phase: string }
    }
    readonly subscribe: (listener: () => void) => () => void
  }
  readonly publish: (phase: string) => void
}): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    const inspect = () => {
      const phase = input.gate.getSnapshot().value.phase
      input.publish(phase)
      if (phase === "authentication-required" || phase === "ready") {
        resume(Effect.void)
        return true
      }
      if (phase === "failed") {
        resume(Effect.void)
        return true
      }
      return false
    }
    if (inspect()) return Effect.void
    const unsubscribe = input.gate.subscribe(() => {
      if (inspect()) unsubscribe()
    })
    return Effect.sync(unsubscribe)
  })

type HostSessionDiagnosticEntry = NonNullable<
  OuterClientHostSessionBrowserState["diagnostics"]
>[number]
type IdentityDiagnosticReceipt = NonNullable<
  ReturnType<
    typeof inspectCurrentOuterClientLiveGatewaySessionDiagnosticVerification
  >
>

const sameDiagnosticEntry = (
  left: HostSessionDiagnosticEntry,
  right: HostSessionDiagnosticEntry,
) =>
  left.operation === right.operation &&
  left.replacementCount === right.replacementCount &&
  left.latestBeforeClose?.sequence === right.latestBeforeClose?.sequence &&
  left.latestBeforeClose?.redacted === right.latestBeforeClose?.redacted

const verifyClearedDiagnosticPair = (
  final: ReadonlyArray<HostSessionDiagnosticEntry>,
  cleared: ReadonlyArray<HostSessionDiagnosticEntry>,
) =>
  final.every((entry, index) => {
    const clearedEntry = cleared[index]
    return (
      !entry.clearedAfterClose &&
      clearedEntry !== undefined &&
      clearedEntry.clearedAfterClose &&
      sameDiagnosticEntry(entry, clearedEntry)
    )
  })

const settleDiagnosticReceipt = <
  Snapshot extends ReadonlyArray<HostSessionDiagnosticEntry>,
>(receipt: {
  readonly final: Effect.Effect<Snapshot>
  readonly awaitCleared: Effect.Effect<Snapshot>
}) =>
  Effect.gen(function* () {
    const final = yield* Effect.exit(receipt.final)
    const cleared = yield* Effect.exit(receipt.awaitCleared)
    if (Exit.isFailure(final) || Exit.isFailure(cleared)) {
      yield* replayOrderedExits([
        Exit.isSuccess(final) ? Exit.void : final,
        Exit.isSuccess(cleared) ? Exit.void : cleared,
      ])
      return yield* Effect.die(
        new OuterClientHostSessionDefect(
          "The Web host-session diagnostic receipt failure was not replayed.",
        ),
      )
    }
    if (!verifyClearedDiagnosticPair(final.value, cleared.value)) {
      return yield* Effect.die(
        new OuterClientHostSessionDefect(
          "The Web host-session diagnostic receipts did not settle exactly.",
        ),
      )
    }
    return cleared.value
  })

const authenticationDiagnosticRetentionDeadline = "2 seconds"
const authenticationDiagnosticRetentionPollInterval = "10 millis"

function awaitAuthenticationDiagnosticRetention(
  receipt: IdentityDiagnosticReceipt,
): Effect.Effect<void> {
  return Effect.suspend(() =>
    receipt.current.pipe(
      Effect.flatMap((snapshot) => {
        const authentication = snapshot[2]
        return authentication.operation === "authentication" &&
          authentication.latestBeforeClose !== null
          ? Effect.void
          : Effect.sleep(authenticationDiagnosticRetentionPollInterval).pipe(
              Effect.andThen(awaitAuthenticationDiagnosticRetention(receipt)),
            )
      }),
    ),
  )
}

const awaitBoundedAuthenticationDiagnosticRetention = (
  receipt: IdentityDiagnosticReceipt,
): Effect.Effect<void> =>
  awaitAuthenticationDiagnosticRetention(receipt).pipe(
    Effect.timeout(authenticationDiagnosticRetentionDeadline),
    Effect.catchTag("TimeoutError", () =>
      Effect.die(
        new OuterClientHostSessionDefect(
          "The Web host-session authentication diagnostic was not retained before cleanup.",
        ),
      ),
    ),
  )

export const runOuterClientHostSession = (
  input: OuterClientHostSessionInput,
): Effect.Effect<void, OuterClientLiveGatewaySessionError> =>
  Effect.uninterruptibleMask((restore) =>
    Effect.gen(function* () {
      const applicationScope = yield* Scope.make("sequential")
      const sessionScope = yield* Scope.make("sequential")
      const physicalScope = yield* Scope.make("sequential")
      let state = initialState()
      const startFailed = yield* Deferred.make<OuterClientStartFailure>()
      let acquiredHandle: OuterClientMountHandle<never, never> | undefined
      let acquiredDriver: Fiber.Fiber<never> | undefined
      let gateUnsubscribe: (() => void) | undefined
      let identityDiagnosticReceipt: IdentityDiagnosticReceipt | undefined
      let windowDiagnosticReceipt:
        | OuterClientWebWindowDiagnosticVerificationReceipt
        | OuterClientDesktopWindowDiagnosticVerificationReceipt
        | undefined

      const publish = (update: Partial<OuterClientHostSessionBrowserState>) => {
        state = Object.freeze({ ...state, ...update })
        input.container.setAttribute(
          outerClientHostSessionStateAttribute,
          encodeOuterClientHostSessionBrowserState(state),
        )
        document.dispatchEvent(
          new CustomEvent(outerClientHostSessionStateEvent, { detail: state }),
        )
      }

      publish({})
      const setup = yield* Effect.exit(
        restore(
          Effect.gen(function* () {
            const windowVerification =
              yield* makeShellWindowEnvironmentVerification()
            const physicalContext = yield* Scope.provide(physicalScope)(
              Layer.build(
                makeOuterClientWebRendererHostLayer(windowVerification.layer),
              ),
            )
            const inviteCode = yield* takeInviteCode
            const pairingLink = yield* takePairingLink
            const firstAccount = yield* createFirstAccountIfRequired({
              container: input.container,
              scope: applicationScope,
            }).pipe(
              Effect.catchTag("OuterContractUpdateRequired", (refusal) =>
                awaitContractUpdate(input.container, refusal),
              ),
              Effect.provide(physicalContext),
              Effect.orDie,
            )
            const session = yield* Scope.provide(sessionScope)(
              makeOuterClientLiveGatewaySessionWithDiagnosticVerification,
            ).pipe(
              Effect.provideService(
                Crypto.Crypto,
                Context.get(physicalContext, Crypto.Crypto),
              ),
            )
            const inspectedIdentityReceipt =
              inspectCurrentOuterClientLiveGatewaySessionDiagnosticVerification(
                session,
              )
            if (inspectedIdentityReceipt === undefined) {
              return yield* Effect.die(
                new OuterClientHostSessionDefect(
                  "The Web live Gateway session has no diagnostic verification receipt.",
                ),
              )
            }
            identityDiagnosticReceipt = inspectedIdentityReceipt
            publish({ physicalSessionAcquired: true })
            windowDiagnosticReceipt = windowVerification.receipt
            const activity = Context.get(
              physicalContext,
              OuterHostApplicationActivity,
            )
            const focus = Context.get(physicalContext, OuterHostFocus)
            yield* requireHead("activity", activity.changes)
            publish({ activityObserved: true })
            yield* requireHead("focus", focus.changes)
            publish({ focusObserved: true })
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
                sessionCatalog: outerClientSessionCatalog,
                onStartFailure: (failure) => {
                  Deferred.doneUnsafe(startFailed, Effect.succeed(failure))
                },
                ...Option.match(firstAccount, {
                  onNone: () => ({}),
                  onSome: (account) => ({
                    onReady: () => {
                      account.conceal()
                      Effect.runFork(
                        routeOutletSettled.pipe(
                          Effect.andThen(Effect.sync(account.handOver)),
                        ),
                      )
                    },
                    onboardingAccountHistory: account.accountHistory,
                    onboardingContinuation: account.continuation,
                  }),
                }),
              }).pipe(
                Effect.provide(physicalContext),
                Effect.provideService(
                  OuterHostConnectivity,
                  session.connectivity,
                ),
              ),
            )
            acquiredHandle = handle
            const observeGate = () => {
              const phase = handle.gate.getSnapshot().value.phase
              if (phase === "server-readiness") {
                publish({ serverReadinessObserved: true })
              } else if (phase === "runtime-readiness") {
                publish({ runtimeReadinessObserved: true })
              } else if (phase === "authentication-required") {
                publish({
                  phase: "authentication-required",
                  identityInstalled: true,
                  serverReadinessObserved: true,
                  runtimeReadinessObserved: true,
                  authenticationRequiredObserved: true,
                })
              } else if (phase === "ready") {
                publish({
                  phase: "ready",
                  serverReadinessObserved: true,
                  runtimeReadinessObserved: true,
                  accountAdmittedObserved: true,
                  predecessorFenced: state.authenticationRequiredObserved,
                })
              } else if (phase === "failed") {
                publish({ phase: "failed" })
              }
            }
            gateUnsubscribe = handle.gate.subscribe(observeGate)
            observeGate()
            const driver = yield* Effect.forkIn(
              Scope.provide(applicationScope)(
                installOuterClientHostDriver(handle.controller).pipe(
                  Effect.provide(hostContext),
                ),
              ),
              applicationScope,
            )
            acquiredDriver = driver
            const router = yield* Effect.forkIn(
              Scope.provide(applicationScope)(
                awaitGateReady(handle.gate).pipe(
                  Effect.andThen(session.defaultSpace),
                  Effect.tap((space) =>
                    Effect.sync(() => {
                      if (
                        Option.isSome(space) &&
                        landingHashes.has(window.location.hash)
                      )
                        window.history.replaceState(
                          window.history.state,
                          "",
                          `#/spaces/${encodeURIComponent(space.value)}`,
                        )
                    }),
                  ),
                  Effect.andThen(handle.installWebDesktopSurfaceRouter),
                  Effect.provide(makeOuterClientWebRouteDirectiveSourceLayer),
                  Effect.provide(physicalContext),
                ),
              ),
              applicationScope,
            )
            yield* Effect.forkIn(
              Scope.provide(applicationScope)(
                signInWhileRequired({
                  gate: handle.gate,
                  container: input.container,
                  signIn: session.signIn,
                  pairSignIn: session.pairSignIn,
                  created: Option.map(
                    firstAccount,
                    (account) => account.credentials,
                  ),
                  link: pairingLink,
                  invite: inviteCode,
                }).pipe(Effect.provide(physicalContext)),
              ),
              applicationScope,
            )
            publish({ hostDriverSupervised: true })
            yield* awaitInitialAuthentication({
              gate: handle.gate,
              publish: observeGate,
            })
            return { driver, handle, router, session, physicalContext }
          }),
        ),
      )

      const body = Exit.isFailure(setup)
        ? setup
        : yield* Effect.exit(
            restore(
              Effect.raceFirst(
                input.termination.await,
                Effect.raceFirst(
                  setup.value.session.terminal.pipe(
                    Effect.catchTag("OuterContractUpdateRequired", (refusal) =>
                      awaitContractUpdate(input.container, refusal).pipe(
                        Effect.provide(setup.value.physicalContext),
                        Effect.orDie,
                      ),
                    ),
                  ),
                  Effect.raceFirst(
                    Fiber.join(setup.value.driver),
                    Effect.raceFirst(
                      superviseRouter(setup.value.router),
                      startFailureOf(startFailed, setup.value.session),
                    ),
                  ),
                ),
              ),
            ),
          )
      if (Exit.isFailure(body)) publish({ phase: "failed" })
      const authenticationDiagnosticRetention = yield* Effect.exit(
        Exit.isSuccess(setup) &&
          Exit.isFailure(body) &&
          !Cause.hasInterruptsOnly(body.cause) &&
          !windowStartFailed(body.cause) &&
          identityDiagnosticReceipt !== undefined
          ? awaitBoundedAuthenticationDiagnosticRetention(
              identityDiagnosticReceipt,
            )
          : Effect.void,
      )
      const gateCleanup = yield* Effect.exit(
        Effect.sync(() => gateUnsubscribe?.()),
      )
      const driverCleanup = yield* Effect.exit(
        acquiredDriver === undefined ? Effect.void : stopFiber(acquiredDriver),
      )
      const mountCleanup = yield* Effect.exit(
        acquiredHandle === undefined
          ? Effect.void
          : releaseMount(acquiredHandle),
      )
      const physicalCleanup = yield* Effect.exit(
        Scope.close(physicalScope, body),
      )
      const sessionCleanup = yield* Effect.exit(Scope.close(sessionScope, body))
      const applicationCleanup = yield* Effect.exit(
        Scope.close(applicationScope, body),
      )
      const identityDiagnosticCleanup = yield* Effect.exit(
        identityDiagnosticReceipt === undefined
          ? Effect.succeed(undefined)
          : settleDiagnosticReceipt(identityDiagnosticReceipt),
      )
      const windowDiagnosticCleanup = yield* Effect.exit(
        windowDiagnosticReceipt === undefined
          ? Effect.succeed(undefined)
          : settleDiagnosticReceipt(windowDiagnosticReceipt),
      )
      const diagnostics =
        Exit.isSuccess(identityDiagnosticCleanup) &&
        identityDiagnosticCleanup.value !== undefined &&
        Exit.isSuccess(windowDiagnosticCleanup) &&
        windowDiagnosticCleanup.value !== undefined
          ? decodeOuterClientHostSessionDiagnostics([
              ...identityDiagnosticCleanup.value,
              {
                operation: "connectivity",
                latestBeforeClose: null,
                replacementCount: 0,
                clearedAfterClose: true,
              },
              ...windowDiagnosticCleanup.value,
            ])
          : null
      const terminationCleanup = yield* Effect.exit(input.termination.release)
      publish({ phase: "released", ownersDisposed: true, diagnostics })
      return yield* replayOrderedExits([
        body,
        authenticationDiagnosticRetention,
        gateCleanup,
        driverCleanup,
        mountCleanup,
        physicalCleanup,
        sessionCleanup,
        applicationCleanup,
        Exit.isSuccess(identityDiagnosticCleanup)
          ? Exit.void
          : identityDiagnosticCleanup,
        Exit.isSuccess(windowDiagnosticCleanup)
          ? Exit.void
          : windowDiagnosticCleanup,
        terminationCleanup,
      ])
    }),
  )
