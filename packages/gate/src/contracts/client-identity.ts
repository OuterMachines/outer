import type { GatewayUnknownValue } from "@outer/gate/contracts/common"
import {
  ContextIdentityIdSchema,
  ContextIdentityRefSchema,
} from "@outer/gate/contracts/context-identity"
import {
  type UsersAuthStableUserId,
  UsersAuthStableUserIdSchema,
} from "@outer/gate/contracts/users-auth"
import { GatewayHostRegistrationSchema } from "@outer/gate/host"
import {
  Cause,
  Context,
  Data,
  Effect,
  Queue,
  Ref,
  Schema,
  Scope,
  Stream,
} from "effect"

const GatewayClientIdentityPositiveSafeIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
const gatewayClientIdentityUtf8Encoder = new TextEncoder()
const GatewayClientIdentityUserIdSchema = UsersAuthStableUserIdSchema.check(
  Schema.makeFilter((userId) => {
    const byteLength =
      gatewayClientIdentityUtf8Encoder.encode(userId).byteLength
    return byteLength >= 1 && byteLength <= 120
      ? undefined
      : "A Gateway client authenticated user ID must contain 1-120 UTF-8 bytes."
  }),
)

const GatewayClientIdentityNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)

export const DESKTOP_GATEWAY_IDENTITY_SELECTION_ROUTE =
  "/__outer/desktop/client-live/selected-gateway" as const

export const GatewayPhysicalSessionSelectedGatewaySchema = Schema.Struct({
  registration: GatewayHostRegistrationSchema,
  gatewayContext: ContextIdentityRefSchema,
  authoritativeLocationBindingId: GatewayClientIdentityNonEmptyStringSchema,
  authoritativeLocationGeneration:
    GatewayClientIdentityPositiveSafeIntegerSchema,
})
export type GatewayPhysicalSessionSelectedGateway = Schema.Schema.Type<
  typeof GatewayPhysicalSessionSelectedGatewaySchema
>

export const GatewayPhysicalSessionSelectionResponseSchema = Schema.Struct({
  ok: Schema.Literal(true),
  data: GatewayPhysicalSessionSelectedGatewaySchema,
})

export const GatewayClientAuthenticationSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("unauthenticated"),
  }),
  Schema.Struct({
    kind: Schema.Literal("authenticated"),
    userId: GatewayClientIdentityUserIdSchema,
  }),
])
export type GatewayClientAuthentication = Schema.Schema.Type<
  typeof GatewayClientAuthenticationSchema
>

export const GatewayClientIdentityGenerationSchema = Schema.Struct({
  version: Schema.Literal(1),
  generation: GatewayClientIdentityPositiveSafeIntegerSchema,
  gatewayContextIdentityId: ContextIdentityIdSchema,
  authentication: GatewayClientAuthenticationSchema,
})
export type GatewayClientIdentityGeneration = Schema.Schema.Type<
  typeof GatewayClientIdentityGenerationSchema
>

const gatewayClientIdentityFailureKinds = [
  "connected-gateway-unavailable",
  "authentication-state-unavailable",
  "source-failed",
  "source-completed",
  "generation-exhausted",
] as const

export const GatewayClientIdentityFailureSchema = Schema.Struct({
  kind: Schema.Literals(gatewayClientIdentityFailureKinds),
  redacted: Schema.Literal(true),
})
export type GatewayClientIdentityFailure = Schema.Schema.Type<
  typeof GatewayClientIdentityFailureSchema
>

export class GatewayClientIdentitySourceError extends Data.TaggedError(
  "GatewayClientIdentitySourceError",
)<{
  readonly failure: GatewayClientIdentityFailure
  readonly cause: Cause.Cause<GatewayUnknownValue>
}> {}

type GatewayClientIdentitySignal =
  | {
      readonly kind: "generation"
      readonly value: GatewayUnknownValue
    }
  | {
      readonly kind: "failure"
      readonly failure: GatewayUnknownValue
      readonly cause: Cause.Cause<GatewayUnknownValue>
    }
  | {
      readonly kind: "completed"
    }
  | {
      readonly kind: "snapshot-boundary"
    }

export type GatewayClientIdentitySubscriber = {
  readonly generation: (value: GatewayUnknownValue) => Effect.Effect<void>
  readonly failure: (
    failure: GatewayUnknownValue,
    cause: Cause.Cause<GatewayUnknownValue>,
  ) => Effect.Effect<void>
  readonly complete: Effect.Effect<void>
}

export type GatewayClientIdentitySourceAdapter = {
  readonly subscribe: (
    subscriber: GatewayClientIdentitySubscriber,
  ) => Effect.Effect<Effect.Effect<void>, GatewayUnknownValue>
  readonly snapshot: Effect.Effect<GatewayUnknownValue, GatewayUnknownValue>
  readonly serverReadiness: (
    generation: GatewayClientIdentityGeneration,
  ) => Effect.Effect<void, GatewayUnknownValue>
  readonly userRuntimeReadiness: (input: {
    readonly generation: GatewayClientIdentityGeneration
    readonly userId: UsersAuthStableUserId
  }) => Effect.Effect<void, GatewayUnknownValue>
}

export type GatewayClientIdentitySourceApi = {
  readonly observe: Effect.Effect<
    Stream.Stream<
      GatewayClientIdentityGeneration,
      GatewayClientIdentitySourceError
    >,
    GatewayClientIdentitySourceError,
    Scope.Scope
  >
  readonly serverReadiness: (
    generation: GatewayClientIdentityGeneration,
  ) => Effect.Effect<void, GatewayClientIdentitySourceError>
  readonly userRuntimeReadiness: (input: {
    readonly generation: GatewayClientIdentityGeneration
    readonly userId: UsersAuthStableUserId
  }) => Effect.Effect<void, GatewayClientIdentitySourceError>
}

export class GatewayClientIdentitySource extends Context.Service<
  GatewayClientIdentitySource,
  GatewayClientIdentitySourceApi
>()("@outer/gate/GatewayClientIdentitySource") {}

export const decodeGatewayClientIdentityGeneration = Schema.decodeUnknownSync(
  GatewayClientIdentityGenerationSchema,
  { onExcessProperty: "error" },
)
export const decodeGatewayClientIdentityFailure = Schema.decodeUnknownSync(
  GatewayClientIdentityFailureSchema,
  { onExcessProperty: "error" },
)
const decodeGenerationEffect = Schema.decodeUnknownEffect(
  GatewayClientIdentityGenerationSchema,
  { onExcessProperty: "error" },
)
const decodeFailureEffect = Schema.decodeUnknownEffect(
  GatewayClientIdentityFailureSchema,
  { onExcessProperty: "error" },
)

function clientIdentityError(
  kind: GatewayClientIdentityFailure["kind"],
  cause: Cause.Cause<GatewayUnknownValue>,
) {
  return new GatewayClientIdentitySourceError({
    failure: { kind, redacted: true },
    cause,
  })
}

function sourceFailure(cause: GatewayUnknownValue) {
  return clientIdentityError("source-failed", Cause.fail(cause))
}

function retainSourceError(error: GatewayUnknownValue) {
  return error instanceof GatewayClientIdentitySourceError
    ? error
    : sourceFailure(error)
}

function sameAuthentication(
  left: GatewayClientAuthentication,
  right: GatewayClientAuthentication,
) {
  return (
    left.kind === right.kind &&
    (left.kind === "unauthenticated" ||
      (right.kind === "authenticated" && left.userId === right.userId))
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
    sameAuthentication(left.authentication, right.authentication)
  )
}

function validateNextGeneration(input: {
  readonly previous: GatewayClientIdentityGeneration | null
  readonly next: GatewayClientIdentityGeneration
}) {
  if (input.previous === null) return Effect.succeed(input.next)
  if (input.previous.generation === Number.MAX_SAFE_INTEGER) {
    return Effect.fail(
      clientIdentityError(
        "generation-exhausted",
        Cause.fail("Gateway client identity generation is exhausted."),
      ),
    )
  }
  if (input.next.generation !== input.previous.generation + 1) {
    return Effect.fail(
      sourceFailure(
        `Gateway client identity generation ${input.next.generation} does not immediately follow ${input.previous.generation}.`,
      ),
    )
  }
  if (
    input.next.gatewayContextIdentityId !==
      input.previous.gatewayContextIdentityId &&
    (input.previous.authentication.kind !== "unauthenticated" ||
      input.next.authentication.kind !== "unauthenticated")
  ) {
    return Effect.fail(
      sourceFailure(
        "A Gateway profile switch must invalidate predecessor authentication before pairing the successor.",
      ),
    )
  }
  return Effect.succeed(input.next)
}

function decodeSourceGeneration(value: GatewayUnknownValue) {
  return decodeGenerationEffect(value).pipe(Effect.mapError(sourceFailure))
}

function decodeSourceFailure(input: {
  readonly failure: GatewayUnknownValue
  readonly cause: Cause.Cause<GatewayUnknownValue>
}) {
  return decodeFailureEffect(input.failure).pipe(
    Effect.mapError(sourceFailure),
    Effect.flatMap((failure) =>
      Effect.fail(
        new GatewayClientIdentitySourceError({
          failure,
          cause: input.cause,
        }),
      ),
    ),
  )
}

export function makeGatewayClientIdentitySource(
  adapter: GatewayClientIdentitySourceAdapter,
): Effect.Effect<GatewayClientIdentitySourceApi> {
  return Effect.gen(function* () {
    const current = yield* Ref.make<GatewayClientIdentityGeneration | null>(
      null,
    )

    const requireCurrent = (
      generation: GatewayClientIdentityGeneration,
      unavailableKind: Extract<
        GatewayClientIdentityFailure["kind"],
        "connected-gateway-unavailable" | "authentication-state-unavailable"
      >,
    ) =>
      Ref.get(current).pipe(
        Effect.flatMap((observed) =>
          observed !== null && sameGeneration(observed, generation)
            ? Effect.succeed(observed)
            : Effect.fail(
                clientIdentityError(
                  unavailableKind,
                  Cause.fail(
                    "The requested Gateway client identity generation is not current.",
                  ),
                ),
              ),
        ),
      )

    const observe = Effect.gen(function* () {
      const signals = yield* Queue.unbounded<GatewayClientIdentitySignal>()
      const subscriber: GatewayClientIdentitySubscriber = {
        generation: (value) =>
          Queue.offer(signals, { kind: "generation", value }).pipe(
            Effect.asVoid,
          ),
        failure: (failure, cause) =>
          Queue.offer(signals, { kind: "failure", failure, cause }).pipe(
            Effect.asVoid,
          ),
        complete: Queue.offer(signals, { kind: "completed" }).pipe(
          Effect.asVoid,
        ),
      }
      yield* Effect.acquireRelease(
        adapter.subscribe(subscriber).pipe(Effect.mapError(retainSourceError)),
        (unsubscribe) =>
          Ref.set(current, null).pipe(
            Effect.andThen(unsubscribe),
            Effect.ensuring(Queue.shutdown(signals)),
          ),
      ).pipe(Effect.asVoid)
      const initial = yield* adapter.snapshot.pipe(
        Effect.mapError(retainSourceError),
        Effect.flatMap(decodeSourceGeneration),
      )
      yield* Queue.offer(signals, { kind: "snapshot-boundary" })
      const previous = yield* Ref.make<GatewayClientIdentityGeneration | null>(
        null,
      )
      const beforeSnapshotBoundary = yield* Ref.make(true)

      const accept = (next: GatewayClientIdentityGeneration) =>
        Ref.get(previous).pipe(
          Effect.flatMap((prior) =>
            validateNextGeneration({ previous: prior, next }),
          ),
          Effect.tap((accepted) => Ref.set(previous, accepted)),
          Effect.tap((accepted) => Ref.set(current, accepted)),
        )

      const live = Stream.fromQueue(signals).pipe(
        Stream.mapEffect((signal) => {
          switch (signal.kind) {
            case "generation": {
              return decodeSourceGeneration(signal.value).pipe(
                Effect.flatMap((next) =>
                  Ref.get(beforeSnapshotBoundary).pipe(
                    Effect.flatMap((beforeBoundary) => {
                      if (
                        beforeBoundary &&
                        next.generation < initial.generation
                      ) {
                        return Effect.succeed(null)
                      }
                      if (
                        beforeBoundary &&
                        next.generation === initial.generation
                      ) {
                        return sameGeneration(next, initial)
                          ? Effect.succeed(null)
                          : Effect.fail(
                              sourceFailure(
                                "The subscribed acquisition event conflicts with the same-generation snapshot.",
                              ),
                            )
                      }
                      return accept(next)
                    }),
                  ),
                ),
              )
            }
            case "failure":
              return Ref.set(current, null).pipe(
                Effect.andThen(decodeSourceFailure(signal)),
              )
            case "completed":
              return Ref.set(current, null).pipe(
                Effect.andThen(
                  Effect.fail(
                    clientIdentityError(
                      "source-completed",
                      Cause.fail(
                        "Gateway client identity source completed unexpectedly.",
                      ),
                    ),
                  ),
                ),
              )
            case "snapshot-boundary":
              return Ref.set(beforeSnapshotBoundary, false).pipe(
                Effect.as(null),
              )
          }
          return Effect.die(
            new Error("Unknown Gateway client identity source signal."),
          )
        }),
        Stream.filter(
          (generation): generation is GatewayClientIdentityGeneration =>
            generation !== null,
        ),
      )

      return Stream.concat(Stream.fromEffect(accept(initial)), live)
    })

    const serverReadiness: GatewayClientIdentitySourceApi["serverReadiness"] = (
      generation,
    ) =>
      requireCurrent(generation, "connected-gateway-unavailable").pipe(
        Effect.flatMap((currentGeneration) =>
          adapter.serverReadiness(currentGeneration),
        ),
        Effect.mapError((error) =>
          error instanceof GatewayClientIdentitySourceError
            ? error
            : sourceFailure(error),
        ),
        Effect.andThen(
          requireCurrent(generation, "connected-gateway-unavailable"),
        ),
        Effect.asVoid,
      )

    const userRuntimeReadiness: GatewayClientIdentitySourceApi["userRuntimeReadiness"] =
      (input) =>
        requireCurrent(
          input.generation,
          "authentication-state-unavailable",
        ).pipe(
          Effect.flatMap((currentGeneration) =>
            currentGeneration.authentication.kind === "authenticated" &&
            currentGeneration.authentication.userId === input.userId
              ? adapter.userRuntimeReadiness({
                  generation: currentGeneration,
                  userId: input.userId,
                })
              : Effect.fail(
                  clientIdentityError(
                    "authentication-state-unavailable",
                    Cause.fail(
                      "Runtime readiness requires the exact authenticated user for the current generation.",
                    ),
                  ),
                ),
          ),
          Effect.mapError((error) =>
            error instanceof GatewayClientIdentitySourceError
              ? error
              : sourceFailure(error),
          ),
          Effect.andThen(
            requireCurrent(
              input.generation,
              "authentication-state-unavailable",
            ),
          ),
          Effect.asVoid,
        )

    return GatewayClientIdentitySource.of({
      observe,
      serverReadiness,
      userRuntimeReadiness,
    })
  })
}
