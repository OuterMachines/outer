import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  type GatewayClientAuthentication,
  type GatewayClientIdentityFailure,
  type GatewayClientIdentityGeneration,
  type GatewayClientIdentitySourceAdapter,
  GatewayClientIdentitySource,
  GatewayClientIdentitySourceError,
  type GatewayClientIdentitySubscriber,
  decodeGatewayClientIdentityGeneration,
  makeGatewayClientIdentitySource,
} from "@outer/gate/contracts/client-identity"
import type { UsersAuthStableUserId } from "@outer/gate/contracts/users-auth"
import {
  type GatewayConnectivityHandshakeChallenge,
  decodeGatewayConnectivityHandshakeAttestation,
  verifyGatewayConnectivityHandshake,
} from "@outer/gate/contracts/gateway-connectivity-handshake"
import type { GatewayRegistryCryptographicVerifier } from "@outer/gate/contracts/gateway-identity-registry"
import {
  GatewayHost,
  type GatewayHostApi,
  type GatewayHostExpectedIdentity,
  type GatewayHostHandle,
  type GatewayHostTransport,
} from "@outer/gate/host"
import { Cause, Context, Effect, Layer, Ref, Semaphore } from "effect"

export type GatewayClientIdentitySelectedConnectionInput = {
  readonly handle: GatewayHostHandle
  readonly expected: GatewayHostExpectedIdentity
  readonly handshake: {
    readonly challenge: GatewayConnectivityHandshakeChallenge
    readonly attestation: GatewayUnknownValue
    readonly verifier: GatewayRegistryCryptographicVerifier
    readonly verifiedAt: string
  }
}

type SelectedConnection = {
  readonly handle: GatewayHostHandle
  readonly expected: GatewayHostExpectedIdentity
  readonly transport: GatewayHostTransport
  readonly authoritativeLocationGeneration: number
}

type SelectedState = {
  readonly kind: "selected"
  readonly generation: GatewayClientIdentityGeneration
  readonly connection: SelectedConnection
}

type TerminalSignal =
  | {
      readonly kind: "failure"
      readonly failure: GatewayClientIdentityFailure
      readonly cause: Cause.Cause<GatewayUnknownValue>
    }
  | { readonly kind: "completed" }

type HostSessionState =
  | { readonly kind: "unselected" }
  | SelectedState
  | { readonly kind: "terminal"; readonly signal: TerminalSignal }

export type GatewayClientIdentityHostSessionApi = {
  readonly selectConnection: (
    input: GatewayClientIdentitySelectedConnectionInput,
  ) => Effect.Effect<
    GatewayClientIdentityGeneration,
    GatewayClientIdentitySourceError
  >
  readonly recordAuthenticated: (
    userId: UsersAuthStableUserId,
  ) => Effect.Effect<
    GatewayClientIdentityGeneration,
    GatewayClientIdentitySourceError
  >
  readonly recordUnauthenticated: Effect.Effect<
    GatewayClientIdentityGeneration,
    GatewayClientIdentitySourceError
  >
  readonly disconnect: (
    cause: Cause.Cause<GatewayUnknownValue>,
  ) => Effect.Effect<void>
  readonly sourceFailed: (
    cause: Cause.Cause<GatewayUnknownValue>,
  ) => Effect.Effect<void>
  readonly complete: Effect.Effect<void>
}

export class GatewayClientIdentityHostSession extends Context.Service<
  GatewayClientIdentityHostSession,
  GatewayClientIdentityHostSessionApi
>()("@outer/gate/GatewayClientIdentityHostSession") {}

export type GatewayClientIdentityUserRuntimeReadiness = (input: {
  readonly generation: GatewayClientIdentityGeneration
  readonly userId: UsersAuthStableUserId
}) => Effect.Effect<void, GatewayUnknownValue>

function sourceError(
  kind: GatewayClientIdentityFailure["kind"],
  cause: Cause.Cause<GatewayUnknownValue>,
) {
  return new GatewayClientIdentitySourceError({
    failure: { kind, redacted: true },
    cause,
  })
}

function connectionUnavailable(cause: GatewayUnknownValue) {
  return sourceError("connected-gateway-unavailable", Cause.fail(cause))
}

function authenticationUnavailable(cause: GatewayUnknownValue) {
  return sourceError("authentication-state-unavailable", Cause.fail(cause))
}

function sameTransport(
  left: GatewayHostTransport,
  right: GatewayHostTransport,
) {
  return (
    left.baseUrl === right.baseUrl &&
    left.instanceId === right.instanceId &&
    left.epoch === right.epoch &&
    left.identity.releaseVersion === right.identity.releaseVersion &&
    left.identity.sourceRevision === right.identity.sourceRevision &&
    left.identity.gatewayContractVersion ===
      right.identity.gatewayContractVersion &&
    left.identity.executableSha256 === right.identity.executableSha256
  )
}

function sameGeneration(
  left: GatewayClientIdentityGeneration,
  right: GatewayClientIdentityGeneration,
) {
  return (
    left.version === right.version &&
    left.generation === right.generation &&
    left.gatewayContextIdentityId === right.gatewayContextIdentityId &&
    left.authentication.kind === right.authentication.kind &&
    (left.authentication.kind === "unauthenticated" ||
      (right.authentication.kind === "authenticated" &&
        left.authentication.userId === right.authentication.userId))
  )
}

function nextGeneration(input: {
  readonly previous: GatewayClientIdentityGeneration | null
  readonly gatewayContextIdentityId: string
  readonly authentication: GatewayClientAuthentication
}) {
  const generation = (input.previous?.generation ?? 0) + 1
  if (!Number.isSafeInteger(generation)) {
    return Effect.fail(
      sourceError(
        "generation-exhausted",
        Cause.fail("Gateway client identity generation is exhausted."),
      ),
    )
  }
  return Effect.try({
    try: () =>
      decodeGatewayClientIdentityGeneration({
        version: 1,
        generation,
        gatewayContextIdentityId: input.gatewayContextIdentityId,
        authentication: input.authentication,
      }),
    catch: (cause) => authenticationUnavailable(cause),
  })
}

function requireGenerationCapacity(
  current: GatewayClientIdentityGeneration | null,
  count: number,
) {
  const last = (current?.generation ?? 0) + count
  return Number.isSafeInteger(last)
    ? Effect.void
    : Effect.fail(
        sourceError(
          "generation-exhausted",
          Cause.fail("Gateway client identity generation is exhausted."),
        ),
      )
}

function makeHostSession(input: {
  readonly host: GatewayHostApi
  readonly userRuntimeReadiness: GatewayClientIdentityUserRuntimeReadiness
}) {
  return Effect.gen(function* () {
    const permit = yield* Semaphore.make(1)
    const state = yield* Ref.make<HostSessionState>({ kind: "unselected" })
    const subscribers = new Map<symbol, GatewayClientIdentitySubscriber>()

    const notifyGeneration = (generation: GatewayClientIdentityGeneration) =>
      Effect.forEach(
        Array.from(subscribers.values()),
        (subscriber) => subscriber.generation(generation),
        { discard: true },
      )

    const notifyTerminal = (signal: TerminalSignal) =>
      Effect.forEach(
        Array.from(subscribers.values()),
        (subscriber) =>
          signal.kind === "failure"
            ? subscriber.failure(signal.failure, signal.cause)
            : subscriber.complete,
        { discard: true },
      )

    const publish = (
      current: SelectedState | null,
      connection: SelectedConnection,
      gatewayContextIdentityId: string,
      authentication: GatewayClientAuthentication,
    ) =>
      Effect.gen(function* () {
        const generation = yield* nextGeneration({
          previous: current?.generation ?? null,
          gatewayContextIdentityId,
          authentication,
        })
        const selected: SelectedState = {
          kind: "selected",
          generation,
          connection,
        }
        yield* Effect.uninterruptible(
          Ref.set(state, selected).pipe(
            Effect.andThen(notifyGeneration(generation)),
          ),
        )
        return selected
      })

    const terminate = (signal: TerminalSignal) =>
      permit.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(state)
          if (current.kind === "terminal") return
          yield* Effect.uninterruptible(
            Ref.set(state, { kind: "terminal", signal }).pipe(
              Effect.andThen(notifyTerminal(signal)),
              Effect.andThen(
                Effect.sync(() => {
                  subscribers.clear()
                }),
              ),
            ),
          )
        }),
      )

    const adapter: GatewayClientIdentitySourceAdapter = {
      subscribe: (subscriber) =>
        permit.withPermit(
          Effect.gen(function* () {
            const current = yield* Ref.get(state)
            const subscription = Symbol("GatewayClientIdentitySubscription")
            if (current.kind !== "terminal") {
              subscribers.set(subscription, subscriber)
            }
            if (current.kind === "selected") {
              yield* subscriber.generation(current.generation)
            } else if (current.kind === "terminal") {
              yield* current.signal.kind === "failure"
                ? subscriber.failure(
                    current.signal.failure,
                    current.signal.cause,
                  )
                : subscriber.complete
            }
            return permit.withPermit(
              Effect.sync(() => {
                subscribers.delete(subscription)
              }),
            )
          }),
        ),
      snapshot: permit.withPermit(
        Ref.get(state).pipe(
          Effect.flatMap((current) =>
            current.kind === "selected"
              ? Effect.succeed(current.generation)
              : current.kind === "terminal" && current.signal.kind === "failure"
                ? Effect.fail(
                    new GatewayClientIdentitySourceError({
                      failure: current.signal.failure,
                      cause: current.signal.cause,
                    }),
                  )
                : current.kind === "terminal"
                  ? Effect.fail(
                      sourceError(
                        "source-completed",
                        Cause.fail(
                          "Gateway client identity source completed early.",
                        ),
                      ),
                    )
                  : Effect.fail(
                      connectionUnavailable(
                        "No verified Gateway connection is selected.",
                      ),
                    ),
          ),
        ),
      ),
      serverReadiness: (generation) =>
        Effect.gen(function* () {
          const selected = yield* permit.withPermit(
            Ref.get(state).pipe(
              Effect.flatMap((current) =>
                current.kind === "selected" &&
                sameGeneration(current.generation, generation)
                  ? Effect.succeed(current)
                  : Effect.fail(
                      connectionUnavailable(
                        "Server readiness requires the exact selected generation.",
                      ),
                    ),
              ),
            ),
          )
          const currentTransport = yield* input.host
            .requireCurrentTransport({
              handle: selected.connection.handle,
              expected: selected.connection.expected,
            })
            .pipe(Effect.mapError(connectionUnavailable))
          if (!sameTransport(currentTransport, selected.connection.transport)) {
            return yield* Effect.fail(
              connectionUnavailable(
                "The selected Gateway transport was replaced during readiness.",
              ),
            )
          }
          return yield* permit.withPermit(
            Ref.get(state).pipe(
              Effect.flatMap((current) =>
                current.kind === "selected" &&
                sameGeneration(current.generation, generation) &&
                sameTransport(
                  current.connection.transport,
                  selected.connection.transport,
                )
                  ? Effect.void
                  : Effect.fail(
                      connectionUnavailable(
                        "The selected Gateway generation changed during readiness.",
                      ),
                    ),
              ),
            ),
          )
        }),
      userRuntimeReadiness: input.userRuntimeReadiness,
    }

    const session = GatewayClientIdentityHostSession.of({
      selectConnection: (selection) =>
        permit.withPermit(
          Effect.gen(function* () {
            const current = yield* Ref.get(state)
            if (current.kind === "terminal") {
              return yield* Effect.fail(
                connectionUnavailable(
                  "The Gateway client identity host session is terminated.",
                ),
              )
            }
            const before = yield* input.host
              .requireCurrentTransport({
                handle: selection.handle,
                expected: selection.expected,
              })
              .pipe(Effect.mapError(connectionUnavailable))
            const identity = yield* verifyGatewayConnectivityHandshake({
              attestation: selection.handshake.attestation,
              challenge: selection.handshake.challenge,
              now: selection.handshake.verifiedAt,
              verifier: selection.handshake.verifier,
            }).pipe(Effect.mapError(connectionUnavailable))
            const attestation = yield* Effect.try({
              try: () =>
                decodeGatewayConnectivityHandshakeAttestation(
                  selection.handshake.attestation,
                ),
              catch: connectionUnavailable,
            })
            const after = yield* input.host
              .requireCurrentTransport({
                handle: selection.handle,
                expected: selection.expected,
              })
              .pipe(Effect.mapError(connectionUnavailable))
            if (!sameTransport(before, after)) {
              return yield* Effect.fail(
                connectionUnavailable(
                  "The Gateway transport changed during identity verification.",
                ),
              )
            }
            const connection: SelectedConnection = {
              handle: selection.handle,
              expected: selection.expected,
              transport: after,
              authoritativeLocationGeneration:
                attestation.proof.authoritativeLocationGeneration,
            }
            let selected = current.kind === "selected" ? current : null
            const sameSelection =
              selected !== null &&
              selected.generation.gatewayContextIdentityId ===
                identity.contextIdentityId &&
              selected.connection.authoritativeLocationGeneration ===
                connection.authoritativeLocationGeneration &&
              sameTransport(selected.connection.transport, connection.transport)
            yield* requireGenerationCapacity(
              selected?.generation ?? null,
              sameSelection
                ? 1
                : selected?.generation.authentication.kind === "authenticated"
                  ? 2
                  : 1,
            )
            if (sameSelection && selected !== null) {
              return (yield* publish(
                selected,
                connection,
                identity.contextIdentityId,
                selected.generation.authentication,
              )).generation
            }
            if (selected?.generation.authentication.kind === "authenticated") {
              selected = yield* publish(
                selected,
                selected.connection,
                selected.generation.gatewayContextIdentityId,
                { kind: "unauthenticated" },
              )
            }
            selected = yield* publish(
              selected,
              connection,
              identity.contextIdentityId,
              { kind: "unauthenticated" },
            )
            return selected.generation
          }),
        ),
      recordAuthenticated: (userId) =>
        permit.withPermit(
          Effect.gen(function* () {
            const current = yield* Ref.get(state)
            if (current.kind !== "selected") {
              return yield* Effect.fail(
                authenticationUnavailable(
                  "Authentication requires a selected Gateway connection.",
                ),
              )
            }
            yield* requireGenerationCapacity(current.generation, 1)
            return (yield* publish(
              current,
              current.connection,
              current.generation.gatewayContextIdentityId,
              { kind: "authenticated", userId },
            )).generation
          }),
        ),
      recordUnauthenticated: permit.withPermit(
        Effect.gen(function* () {
          const current = yield* Ref.get(state)
          if (current.kind !== "selected") {
            return yield* Effect.fail(
              authenticationUnavailable(
                "Logout requires a selected Gateway connection.",
              ),
            )
          }
          yield* requireGenerationCapacity(current.generation, 1)
          return (yield* publish(
            current,
            current.connection,
            current.generation.gatewayContextIdentityId,
            { kind: "unauthenticated" },
          )).generation
        }),
      ),
      disconnect: (cause) =>
        terminate({
          kind: "failure",
          failure: {
            kind: "connected-gateway-unavailable",
            redacted: true,
          },
          cause,
        }),
      sourceFailed: (cause) =>
        terminate({
          kind: "failure",
          failure: { kind: "source-failed", redacted: true },
          cause,
        }),
      complete: terminate({ kind: "completed" }),
    })
    const source = yield* makeGatewayClientIdentitySource(adapter)
    yield* Effect.addFinalizer(() => session.complete)
    return { session, source }
  })
}

export function gatewayClientIdentityHostLayer(input: {
  readonly userRuntimeReadiness: GatewayClientIdentityUserRuntimeReadiness
}): Layer.Layer<
  GatewayClientIdentityHostSession | GatewayClientIdentitySource,
  never,
  GatewayHost
> {
  return Layer.effectContext(
    Effect.gen(function* () {
      const host = yield* GatewayHost
      const services = yield* makeHostSession({
        host,
        userRuntimeReadiness: input.userRuntimeReadiness,
      })
      return Context.make(
        GatewayClientIdentityHostSession,
        services.session,
      ).pipe(Context.add(GatewayClientIdentitySource, services.source))
    }),
  )
}
