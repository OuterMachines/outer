import { AppScopeSchema } from "@outer/gate/contracts/apps"
import { SIGNED_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  SignedFleetAppGrantSchema,
  SignedFleetDeviceRequestProofSchema,
  SignedFleetComputerLocalSessionSchema,
  SignedManagedWorkloadCredentialSchema,
  SignedManagedWorkloadSessionSchema,
} from "@outer/gate/contracts/fleet-authority"
import { TargetShareSpaceRefSchema } from "@outer/gate/contracts/target-share"
import { Effect, Schema } from "effect"
import * as Base64Url from "effect/encoding/Base64Url"

export const FLEET_SESSION_EXCHANGE_SCHEMA_VERSION =
  "fleet-session-exchange.v1" as const
export const FLEET_SESSION_EXCHANGE_RESULT_SCHEMA_VERSION =
  "fleet-session-exchange-result.v1" as const

export const FLEET_SESSION_EXCHANGE_PATH =
  "/gateway/v1/apps/fleet-session/exchange" as const
export const FLEET_SESSION_EXCHANGE_OPERATION =
  "apps.fleet-session.exchange" as const
export const MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX =
  "managed_workload_credential:"
export const FleetSessionExchangeOptionsSchema = Schema.Struct({
  transportClass: Schema.Literals(["http", "socket"]),
  requiredScope: AppScopeSchema,
  targetSpace: Schema.NullOr(TargetShareSpaceRefSchema),
})
export const FleetDeviceSessionExchangeBodySchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SESSION_EXCHANGE_SCHEMA_VERSION),
  principalKind: Schema.Literal("fleet_device"),
  grant: SignedFleetAppGrantSchema,
  ...FleetSessionExchangeOptionsSchema.fields,
})
export const FleetDeviceSessionExchangeRequestSchema = Schema.Struct({
  ...FleetDeviceSessionExchangeBodySchema.fields,
  proof: SignedFleetDeviceRequestProofSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export const FleetManagedSessionExchangeRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SESSION_EXCHANGE_SCHEMA_VERSION),
  principalKind: Schema.Literal("managed_workload"),
  credential: SignedManagedWorkloadCredentialSchema,
  ...FleetSessionExchangeOptionsSchema.fields,
})
export const FleetSessionExchangeRequestSchema = Schema.Union([
  FleetDeviceSessionExchangeRequestSchema,
  FleetManagedSessionExchangeRequestSchema,
])
export type FleetSessionExchangeRequest = Schema.Schema.Type<
  typeof FleetSessionExchangeRequestSchema
>
export const FleetSessionExchangeResponseSchema = Schema.Struct({
  schemaVersion: Schema.Literal(FLEET_SESSION_EXCHANGE_RESULT_SCHEMA_VERSION),
  token: Schema.NonEmptyString,
  signedSession: Schema.Union([
    SignedFleetComputerLocalSessionSchema,
    SignedManagedWorkloadSessionSchema,
  ]),
  socketTicket: Schema.NullOr(
    Schema.Struct({
      ticket: Schema.NonEmptyString,
      expiresAt: Schema.NonEmptyString,
    }),
  ),
})
export type FleetSessionExchangeResponse = Schema.Schema.Type<
  typeof FleetSessionExchangeResponseSchema
>

export function fleetDeviceSessionExchangeBodyBytes(
  input: Schema.Schema.Type<typeof FleetDeviceSessionExchangeBodySchema>,
): Uint8Array {
  return new TextEncoder().encode(
    JSON.stringify([
      input.schemaVersion,
      input.principalKind,
      input.grant.payloadDigest,
      input.transportClass,
      input.requiredScope,
      input.targetSpace?.spaceId ?? null,
    ]),
  )
}

export function encodeManagedWorkloadCredentialToken(
  input: Schema.Schema.Type<typeof SignedManagedWorkloadCredentialSchema>,
) {
  return Schema.encodeEffect(
    Schema.fromJsonString(SignedManagedWorkloadCredentialSchema),
  )(input).pipe(
    Effect.map(
      (json) =>
        `${MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX}${Base64Url.encode(new TextEncoder().encode(json))}`,
    ),
  )
}

export function decodeManagedWorkloadCredentialToken(token: string) {
  return Effect.gen(function* () {
    if (!token.startsWith(MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX))
      return yield* Effect.fail(
        new Error(
          "Managed workload credential token has an unsupported prefix",
        ),
      )
    const bytes = yield* Effect.fromResult(
      Base64Url.decode(
        token.slice(MANAGED_WORKLOAD_CREDENTIAL_TOKEN_PREFIX.length),
      ),
    )
    return yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(SignedManagedWorkloadCredentialSchema),
    )(new TextDecoder().decode(bytes))
  })
}
