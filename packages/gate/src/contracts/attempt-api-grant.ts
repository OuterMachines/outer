import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { TaskPlaceBindingSchema } from "@outer/gate/contracts/place"
import { GATEWAY_API_OPERATION_IDS } from "@outer/gate/contracts/gateway-api-operation-inventory"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import { canonicalJson } from "@outer/utils/canonical-json"
import { Effect, Schema } from "effect"
import * as Crypto from "@outer/utils/crypto"
import * as Hex from "effect/encoding/Hex"

export const ATTEMPT_API_GRANT_SCHEMA_VERSION = "attempt-api-grant.v1" as const

export const ATTEMPT_API_GRANT_MAXIMUM_LIFETIME_MS = 15 * 60 * 1_000

const Identifier = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
const Digest = Schema.String.check(Schema.isPattern(/^sha256:[a-f0-9]{64}$/u))
const OperationId = Schema.Literals(GATEWAY_API_OPERATION_IDS)

export const AttemptApiGrantBodySchema = Schema.Struct({
  schemaVersion: Schema.Literal(ATTEMPT_API_GRANT_SCHEMA_VERSION),
  principal: ContextIdentityRefSchema,
  rootId: Identifier,
  taskId: Identifier,
  attemptId: Identifier,
  spaceId: Identifier,
  place: TaskPlaceBindingSchema,
  audience: Schema.Struct({
    gatewayContext: ContextIdentityRefSchema,
    computer: ComputerIdentityRefSchema,
    locationGeneration: Schema.Int.check(Schema.isGreaterThan(0)),
    candidateId: Identifier,
    routeRef: Identifier,
    endpointDigest: Digest,
  }),
  correlationPrefix: Identifier,
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
})

export const AttemptApiGrantSchema = Schema.Struct({
  ...AttemptApiGrantBodySchema.fields,
  grantId: Identifier,
  digest: Digest,
}).check(
  Schema.makeFilter((grant) => {
    const lifetime = Date.parse(grant.expiresAt) - Date.parse(grant.issuedAt)
    if (lifetime <= 0 || lifetime > ATTEMPT_API_GRANT_MAXIMUM_LIFETIME_MS)
      return "Attempt API authority requires a bounded positive lifetime."
    if (grant.place.taskId !== grant.taskId)
      return "Attempt API authority must bind its exact Task place."
    if (grant.grantId !== `attempt-api:${grant.digest}`)
      return "Attempt API grant identity must name its digest."
    return undefined
  }),
)
export type AttemptApiGrant = Schema.Schema.Type<typeof AttemptApiGrantSchema>
export type AttemptApiGrantBody = Schema.Schema.Type<
  typeof AttemptApiGrantBodySchema
>

export const AttemptApiReceiptContextSchema = Schema.Struct({
  grantId: Identifier,
  grantDigest: Digest,
  principal: ContextIdentityRefSchema,
  rootId: Identifier,
  taskId: Identifier,
  attemptId: Identifier,
  operationId: OperationId,
  inputDigest: Digest,
  interactionId: Identifier,
  correlationId: Identifier,
})
export type AttemptApiReceiptContext = Schema.Schema.Type<
  typeof AttemptApiReceiptContextSchema
>

export function attemptApiDigest(value: Schema.Json) {
  return Effect.gen(function* () {
    const crypto = yield* Crypto.Crypto
    const digest = yield* crypto.digest(
      "SHA-256",
      new TextEncoder().encode(canonicalJson(value)),
    )
    return `sha256:${Hex.encode(digest)}`
  })
}

export function commitAttemptApiGrant(body: AttemptApiGrantBody) {
  return Effect.gen(function* () {
    const decoded = yield* Schema.decodeUnknownEffect(
      AttemptApiGrantBodySchema,
      { onExcessProperty: "error" },
    )(body)
    const digest = yield* attemptApiDigest(decoded)
    return yield* Schema.decodeUnknownEffect(AttemptApiGrantSchema)({
      ...decoded,
      grantId: `attempt-api:${digest}`,
      digest,
    })
  })
}

export function verifyAttemptApiGrantDigest(grant: AttemptApiGrant) {
  const { grantId: _grantId, digest, ...body } = grant
  return attemptApiDigest(body).pipe(
    Effect.map((expected) => expected === digest),
  )
}
