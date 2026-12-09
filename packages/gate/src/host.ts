import type { GatewayRecord } from "@outer/gate/contracts/common"
import { ComputerIdSchema } from "@outer/gate/contracts/computer-identity"
import {
  Data,
  Effect,
  Context as EffectContext,
  Layer,
  Schema,
  Semaphore,
} from "effect"
import * as Crypto from "@outer/utils/crypto"

export const GATEWAY_HOST_REGISTRATION_SCHEMA_VERSION =
  "outer.gateway-host-registration.v1" as const
const GATEWAY_HOST_TRANSPORT_SCHEMA_VERSION =
  "outer.gateway-host-transport.v1" as const
const GATEWAY_HOST_HANDLE_SCHEMA_VERSION =
  "outer.gateway-host-handle.v1" as const

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const HttpUrlSchema = Schema.Trim.check(
  Schema.isPattern(/^https?:\/\/[^\s/?#]+[^\s]*$/),
)
const Sha256ContentAddressSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/),
)

export const GatewayHostTargetSchema = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("automatic-local") }),
  Schema.Struct({ kind: Schema.Literal("explicit"), url: HttpUrlSchema }),
])
export type GatewayHostTarget = Schema.Schema.Type<
  typeof GatewayHostTargetSchema
>

export const GatewayHostExpectedIdentitySchema = Schema.Struct({
  gatewayContractVersion: NonEmptyStringSchema,
  releaseVersion: Schema.optional(NonEmptyStringSchema),
  executableSha256: Schema.optional(Sha256ContentAddressSchema),
})
export type GatewayHostExpectedIdentity = Schema.Schema.Type<
  typeof GatewayHostExpectedIdentitySchema
>

export const GatewayHostReleaseIdentitySchema = Schema.Struct({
  releaseVersion: NonEmptyStringSchema,
  sourceRevision: NonEmptyStringSchema,
  gatewayContractVersion: NonEmptyStringSchema,
  executableSha256: Sha256ContentAddressSchema,
})
export type GatewayHostReleaseIdentity = Schema.Schema.Type<
  typeof GatewayHostReleaseIdentitySchema
>

export const GatewayHostLifetimeSchema = Schema.Struct({
  kind: Schema.Literals(["foreground", "service"]),
  relationship: Schema.Literals(["owned", "foreign"]),
  label: NonEmptyStringSchema,
})
export type GatewayHostLifetime = Schema.Schema.Type<
  typeof GatewayHostLifetimeSchema
>

export const GatewayHostRegistrationSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_HOST_REGISTRATION_SCHEMA_VERSION),
  url: HttpUrlSchema,
  identity: GatewayHostReleaseIdentitySchema,
  instanceId: NonEmptyStringSchema,
  successorOfInstanceId: Schema.NullOr(NonEmptyStringSchema),
  epoch: PositiveIntegerSchema,
  readiness: Schema.Literals(["starting", "ready", "terminated"]),
  lifetime: GatewayHostLifetimeSchema,
})
export type GatewayHostRegistration = Schema.Schema.Type<
  typeof GatewayHostRegistrationSchema
>

export const GatewayPointerDocument = Schema.Struct({
  ...GatewayHostRegistrationSchema.fields,
  version: Schema.Literal(3),
  holderId: NonEmptyStringSchema,
  computerId: ComputerIdSchema,
  pid: PositiveIntegerSchema,
  updatedAt: NonEmptyStringSchema,
})
export type GatewayPointerDocument = Schema.Schema.Type<
  typeof GatewayPointerDocument
>

export const GatewayHostHandleSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_HOST_HANDLE_SCHEMA_VERSION),
  handleId: NonEmptyStringSchema,
  mode: Schema.Literals(["attached", "ensured"]),
  target: GatewayHostTargetSchema,
  registration: GatewayHostRegistrationSchema,
})
export type GatewayHostHandle = Schema.Schema.Type<
  typeof GatewayHostHandleSchema
>

export const GatewayHostObservationSchema = Schema.Struct({
  status: Schema.Literals([
    "ready",
    "starting",
    "stale",
    "incompatible",
    "digest-skew",
  ]),
  registration: GatewayHostRegistrationSchema,
})
export type GatewayHostObservation = Schema.Schema.Type<
  typeof GatewayHostObservationSchema
>

export const GatewayHostTransportSchema = Schema.Struct({
  schemaVersion: Schema.Literal(GATEWAY_HOST_TRANSPORT_SCHEMA_VERSION),
  baseUrl: HttpUrlSchema,
  identity: GatewayHostReleaseIdentitySchema,
  instanceId: NonEmptyStringSchema,
  epoch: PositiveIntegerSchema,
})
export type GatewayHostTransport = Schema.Schema.Type<
  typeof GatewayHostTransportSchema
>

export class GatewayHostError extends Data.TaggedError("GatewayHostError")<{
  readonly code:
    | "automatic_activation_failed"
    | "digest_skew"
    | "explicit_target_unavailable"
    | "gateway_incompatible"
    | "gateway_not_ready"
    | "gateway_pointer_stale"
    | "invalid_successor"
  readonly message: string
  readonly details?: Readonly<GatewayRecord>
}> {}

export function gatewayHostError(
  code: GatewayHostError["code"],
  message: string,
  details?: Readonly<GatewayRecord>,
) {
  return new GatewayHostError({
    code,
    message,
    ...(details ? { details } : {}),
  })
}

export type GatewayHostPlatformAdapter = {
  readonly resolve: (
    target: GatewayHostTarget,
  ) => Effect.Effect<GatewayHostRegistration | null, GatewayHostError>
  readonly activateAutomatic: (
    expected: GatewayHostExpectedIdentity,
  ) => Effect.Effect<GatewayHostRegistration, GatewayHostError>
  readonly awaitReady: (
    registration: GatewayHostRegistration,
  ) => Effect.Effect<GatewayHostRegistration, GatewayHostError>
}

export type GatewayHostApi = {
  readonly attach: (input: {
    readonly target: Extract<GatewayHostTarget, { readonly kind: "explicit" }>
    readonly expected: GatewayHostExpectedIdentity
  }) => Effect.Effect<GatewayHostHandle, GatewayHostError>
  readonly ensure: (input: {
    readonly expected: GatewayHostExpectedIdentity
  }) => Effect.Effect<GatewayHostHandle, GatewayHostError>
  readonly observe: (input: {
    readonly handle: GatewayHostHandle
    readonly expected: GatewayHostExpectedIdentity
  }) => Effect.Effect<GatewayHostObservation>
  readonly followSuccessor: (input: {
    readonly handle: GatewayHostHandle
    readonly expected: GatewayHostExpectedIdentity
  }) => Effect.Effect<GatewayHostHandle, GatewayHostError>
  readonly acquireTransport: (input: {
    readonly handle: GatewayHostHandle
    readonly expected: GatewayHostExpectedIdentity
  }) => Effect.Effect<GatewayHostTransport, GatewayHostError>
  readonly requireCurrentTransport: (input: {
    readonly handle: GatewayHostHandle
    readonly expected: GatewayHostExpectedIdentity
  }) => Effect.Effect<GatewayHostTransport, GatewayHostError>
  readonly release: (handle: GatewayHostHandle) => Effect.Effect<void>
}

export class GatewayHost extends EffectContext.Service<
  GatewayHost,
  GatewayHostApi
>()("@outer/gate/GatewayHost") {}

function observation(
  registration: GatewayHostRegistration,
  expected: GatewayHostExpectedIdentity,
): GatewayHostObservation {
  if (registration.readiness === "terminated") {
    return { status: "stale", registration }
  }
  if (
    expected.executableSha256 &&
    registration.identity.executableSha256 !== expected.executableSha256
  ) {
    return { status: "digest-skew", registration }
  }
  if (
    registration.identity.gatewayContractVersion !==
      expected.gatewayContractVersion ||
    (expected.releaseVersion !== undefined &&
      registration.identity.releaseVersion !== expected.releaseVersion)
  ) {
    return { status: "incompatible", registration }
  }
  return {
    status: registration.readiness === "ready" ? "ready" : "starting",
    registration,
  }
}

function observationError(value: GatewayHostObservation): GatewayHostError {
  switch (value.status) {
    case "digest-skew":
      return gatewayHostError(
        "digest_skew",
        "The Gateway executable digest does not match the requested target.",
        { instanceId: value.registration.instanceId },
      )
    case "incompatible":
      return gatewayHostError(
        "gateway_incompatible",
        "The Gateway release or public contract is incompatible with the client.",
        {
          instanceId: value.registration.instanceId,
          lifetimeRelationship: value.registration.lifetime.relationship,
        },
      )
    case "stale":
      return gatewayHostError(
        "gateway_pointer_stale",
        "The Gateway registration belongs to a Gateway that stopped.",
        { instanceId: value.registration.instanceId },
      )
    case "starting":
      return gatewayHostError(
        "gateway_not_ready",
        "The Gateway did not become ready.",
        { instanceId: value.registration.instanceId },
      )
    case "ready":
      return gatewayHostError(
        "gateway_not_ready",
        "The Gateway observation was unexpectedly not ready.",
      )
  }
  return value.status satisfies never
}

function handle(input: {
  readonly handleId: string
  readonly mode: GatewayHostHandle["mode"]
  readonly target: GatewayHostTarget
  readonly registration: GatewayHostRegistration
}): GatewayHostHandle {
  return {
    schemaVersion: GATEWAY_HOST_HANDLE_SCHEMA_VERSION,
    handleId: input.handleId,
    mode: input.mode,
    target: input.target,
    registration: input.registration,
  }
}

function registrationMatchesTarget(
  target: GatewayHostTarget,
  registration: GatewayHostRegistration,
): boolean {
  return (
    target.kind === "automatic-local" ||
    new URL(target.url).toString() === new URL(registration.url).toString()
  )
}

export function makeGatewayHost(input: {
  readonly adapter: GatewayHostPlatformAdapter
}): Effect.Effect<GatewayHostApi, never, Crypto.Crypto> {
  return Effect.gen(function* () {
    const automaticPermit = yield* Semaphore.make(1)
    const handleIds = (yield* Crypto.Crypto).randomUUIDv4.pipe(Effect.orDie)

    const admit = (
      candidate: GatewayHostRegistration,
      expected: GatewayHostExpectedIdentity,
    ): Effect.Effect<GatewayHostRegistration, GatewayHostError> => {
      const observed = observation(candidate, expected)
      if (observed.status === "ready") return Effect.succeed(candidate)
      if (observed.status !== "starting") {
        return Effect.fail(observationError(observed))
      }
      return input.adapter.awaitReady(candidate).pipe(
        Effect.flatMap((ready) => {
          const afterWait = observation(ready, expected)
          return afterWait.status === "ready"
            ? Effect.succeed(ready)
            : Effect.fail(observationError(afterWait))
        }),
      )
    }

    const attach: GatewayHostApi["attach"] = ({ target, expected }) =>
      input.adapter.resolve(target).pipe(
        Effect.flatMap((candidate) =>
          candidate && registrationMatchesTarget(target, candidate)
            ? admit(candidate, expected)
            : Effect.fail(
                gatewayHostError(
                  "explicit_target_unavailable",
                  `The explicit Gateway target ${target.url} is unavailable; Automatic local was not attempted.`,
                ),
              ),
        ),
        Effect.flatMap((registration) =>
          Effect.map(handleIds, (handleId) =>
            handle({ handleId, mode: "attached", target, registration }),
          ),
        ),
      )

    const ensure: GatewayHostApi["ensure"] = ({ expected }) =>
      automaticPermit.withPermits(1)(
        Effect.gen(function* () {
          const target = { kind: "automatic-local" as const }
          const candidate = yield* input.adapter
            .activateAutomatic(expected)
            .pipe(
              Effect.mapError((error) =>
                error.code === "automatic_activation_failed"
                  ? error
                  : gatewayHostError(
                      "automatic_activation_failed",
                      "Automatic local could not activate the platform Gateway service.",
                      { cause: error },
                    ),
              ),
            )
          const registration = yield* admit(candidate, expected)
          return handle({
            handleId: yield* handleIds,
            mode: "ensured",
            target,
            registration,
          })
        }),
      )

    const observe: GatewayHostApi["observe"] = ({ handle, expected }) =>
      Effect.succeed(observation(handle.registration, expected))

    const followSuccessor: GatewayHostApi["followSuccessor"] = ({
      handle: current,
      expected,
    }) =>
      Effect.gen(function* () {
        const candidate = yield* input.adapter.resolve(current.target)
        if (!candidate) {
          return yield* Effect.fail(
            gatewayHostError(
              "gateway_pointer_stale",
              "The Gateway registration disappeared before a successor was published.",
              { instanceId: current.registration.instanceId },
            ),
          )
        }
        if (!registrationMatchesTarget(current.target, candidate)) {
          return yield* Effect.fail(
            gatewayHostError(
              "explicit_target_unavailable",
              "The resolved Gateway registration does not belong to the explicit target.",
              {
                target: current.target,
                candidateUrl: candidate.url,
              },
            ),
          )
        }
        if (candidate.instanceId === current.registration.instanceId) {
          const registration = yield* admit(candidate, expected)
          return { ...current, registration }
        }
        if (
          candidate.epoch < current.registration.epoch ||
          candidate.successorOfInstanceId !== current.registration.instanceId
        ) {
          return yield* Effect.fail(
            gatewayHostError(
              "invalid_successor",
              "The discovered Gateway is not an exact successor of the attached epoch.",
              {
                currentInstanceId: current.registration.instanceId,
                candidateInstanceId: candidate.instanceId,
              },
            ),
          )
        }
        const registration = yield* admit(candidate, expected)
        return {
          ...current,
          handleId: yield* handleIds,
          registration,
        }
      })

    const acquireTransport: GatewayHostApi["acquireTransport"] = ({
      handle: current,
      expected,
    }) =>
      admit(current.registration, expected).pipe(
        Effect.map(
          (registration): GatewayHostTransport => ({
            schemaVersion: GATEWAY_HOST_TRANSPORT_SCHEMA_VERSION,
            baseUrl: registration.url,
            identity: registration.identity,
            instanceId: registration.instanceId,
            epoch: registration.epoch,
          }),
        ),
      )

    const requireCurrentTransport: GatewayHostApi["requireCurrentTransport"] =
      ({ handle: current, expected }) =>
        Effect.gen(function* () {
          const candidate = yield* input.adapter.resolve(current.target)
          if (
            candidate === null ||
            !registrationMatchesTarget(current.target, candidate) ||
            candidate.instanceId !== current.registration.instanceId ||
            candidate.epoch !== current.registration.epoch ||
            new URL(candidate.url).toString() !==
              new URL(current.registration.url).toString()
          ) {
            return yield* Effect.fail(
              gatewayHostError(
                "gateway_pointer_stale",
                "The captured Gateway transport is no longer the exact current registration.",
                {
                  expectedInstanceId: current.registration.instanceId,
                  observedInstanceId: candidate?.instanceId,
                  expectedEpoch: current.registration.epoch,
                  observedEpoch: candidate?.epoch,
                },
              ),
            )
          }
          const registration = yield* admit(candidate, expected)
          if (
            registration.instanceId !== current.registration.instanceId ||
            registration.epoch !== current.registration.epoch ||
            new URL(registration.url).toString() !==
              new URL(current.registration.url).toString()
          ) {
            return yield* Effect.fail(
              gatewayHostError(
                "gateway_pointer_stale",
                "Gateway readiness resolved a replacement instead of the captured registration.",
                {
                  expectedInstanceId: current.registration.instanceId,
                  observedInstanceId: registration.instanceId,
                },
              ),
            )
          }
          return {
            schemaVersion: GATEWAY_HOST_TRANSPORT_SCHEMA_VERSION,
            baseUrl: registration.url,
            identity: registration.identity,
            instanceId: registration.instanceId,
            epoch: registration.epoch,
          }
        })

    return GatewayHost.of({
      attach,
      ensure,
      observe,
      followSuccessor,
      acquireTransport,
      requireCurrentTransport,
      release: () => Effect.void,
    })
  })
}

export function gatewayHostLayer(input: {
  readonly adapter: GatewayHostPlatformAdapter
}) {
  return Layer.effect(GatewayHost, makeGatewayHost(input))
}
