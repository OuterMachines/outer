import { ComputerLeadReportSchema } from "@outer/gate/contracts/computer-lead"
import { Schema } from "effect"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import {
  FleetFactEnvelopeSchema,
  FleetFactFrontierSchema,
  FleetFullComputerFactAuthorSchema,
  FleetHeldStreamsSchema,
  FleetOwnerRefSchema,
  FleetFactRecordFamilySchema,
  FLEET_BLOB_MAX_CHUNK_BYTES,
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
} from "@outer/gate/contracts/fleet-fact"
import { GatewayRegistryDetachedSignatureSchema } from "@outer/gate/contracts/gateway-identity-registry"
import { JournalContentObjectSchema } from "@outer/gate/contracts/journal"
import { FleetReplicaBootstrapFactSchema } from "@outer/gate/contracts/fleet-replica-bootstrap"
import {
  KEPT_EXACT_CONTRACT_BODY,
  SIGNED_CONTRACT_BODY,
} from "@outer/gate/contracts/contract-rule"

export const FLEET_FACT_SYNC_PROTOCOL_VERSION = "fleet-fact-sync.v1"

export const FLEET_FACT_SYNC_ZSTD_ENCODING = "zstd"

export const FLEET_FACT_SYNC_ZSTD_FROM_BYTES = 1024

export const FLEET_PRESENCE_MAX_FOLDERS_NOT_ON_DISK = 256

export const FleetPresenceSchema = Schema.Struct({
  reachableMillis: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  foldersNotOnDisk: Schema.Array(Schema.NonEmptyString).check(
    Schema.isMaxLength(FLEET_PRESENCE_MAX_FOLDERS_NOT_ON_DISK),
  ),
})

export const FLEET_GATEWAY_INSTANCE_MAX_STANDING_DOWN = 8

export const FleetGatewayInstanceSchema = Schema.Struct({
  instanceId: Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u)),
  since: SpaceTimestampSchema,
})
export type FleetGatewayInstance = Schema.Schema.Type<
  typeof FleetGatewayInstanceSchema
>

export const FleetGatewayTwinsSchema = Schema.Struct({
  stays: FleetGatewayInstanceSchema,
  standsDown: Schema.Array(FleetGatewayInstanceSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_GATEWAY_INSTANCE_MAX_STANDING_DOWN),
  ),
})
export type FleetGatewayTwins = Schema.Schema.Type<
  typeof FleetGatewayTwinsSchema
>

export const FleetInstancePresenceSchema = Schema.Struct({
  ...FleetPresenceSchema.fields,
  instance: FleetGatewayInstanceSchema,
  twins: Schema.NullOr(FleetGatewayTwinsSchema),
  watch: Schema.Boolean,
  lead: Schema.optionalKey(ComputerLeadReportSchema),
})
export type FleetInstancePresence = Schema.Schema.Type<
  typeof FleetInstancePresenceSchema
>

export const FLEET_FACT_SYNC_REQUEST_MAX_BYTES = 64 * 1024

export const FLEET_FACT_SYNC_MAX_ADDITIONAL_VERSIONS = 64

const SyncIdentifierSchema = Schema.String.check(
  Schema.isPattern(/^[a-z0-9][a-z0-9._:-]*$/u),
  Schema.isMaxLength(256),
)

const NonNegativeSequenceSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

const PositiveSequenceSchema = NonNegativeSequenceSchema.check(
  Schema.isGreaterThanOrEqualTo(1),
)

const FamilySelectionSchema = Schema.Struct({
  recordFamily: FleetFactRecordFamilySchema,
  recordSchemaVersion: SyncIdentifierSchema,
})

const RequestBindingSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  owner: FleetOwnerRefSchema,
  space: SpaceRefSchema,
  ruleId: SyncIdentifierSchema,
  expectedPolicyRevision: PositiveSequenceSchema,
  family: FamilySelectionSchema,
  additionalVersions: Schema.optional(
    Schema.Array(
      Schema.Struct({
        ruleId: SyncIdentifierSchema,
        recordSchemaVersion: SyncIdentifierSchema,
      }),
    ).check(Schema.isMaxLength(FLEET_FACT_SYNC_MAX_ADDITIONAL_VERSIONS)),
  ),
  author: FleetFullComputerFactAuthorSchema,
  streamId: SyncIdentifierSchema,
})

export const FleetFactSyncTrustSchema = Schema.Array(
  FleetReplicaBootstrapFactSchema,
).check(Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS))

export const FLEET_MEMBER_REFUSAL_SIGNATURE_DOMAIN =
  "outer.fleet.member-refusal.v1"

export const FLEET_MEMBER_REFUSAL_KEPT_MILLIS = 10 * 60_000

export const FLEET_MEMBER_REFUSAL_MAX_STATEMENTS = 8

export const FleetMemberRefusalStatementBodySchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  domain: Schema.Literal(FLEET_MEMBER_REFUSAL_SIGNATURE_DOMAIN),
  code: Schema.Literal("member_access_revoked"),
  ownerId: Schema.String.check(Schema.isMaxLength(512)),
  refusedPersonId: Schema.String.check(Schema.isMaxLength(512)),
  author: FleetFullComputerFactAuthorSchema,
  signedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
})
  .annotate(SIGNED_CONTRACT_BODY)
  .check(
    Schema.makeFilter((body) =>
      body.signedAt < body.expiresAt &&
      Date.parse(body.expiresAt) - Date.parse(body.signedAt) <=
        FLEET_MEMBER_REFUSAL_KEPT_MILLIS
        ? undefined
        : "A member refusal statement expires after it is signed, within its kept time.",
    ),
  )

export const FleetMemberRefusalStatementSchema = Schema.Struct({
  body: FleetMemberRefusalStatementBodySchema,
  signature: GatewayRegistryDetachedSignatureSchema,
}).annotate({
  description:
    "A Space owner's computer's statement, signed with its certified computer key for the owner, that the owner turned off a person's access. A computer of that person carries it to the person's other computers, which check the signature and that the signer is one of the owner's computers before they show the person's Tasks in the owner's Spaces as waiting on it.",
})
export type FleetMemberRefusalStatement = Schema.Schema.Type<
  typeof FleetMemberRefusalStatementSchema
>

export const FleetFactSyncMemberRefusalSchema = Schema.Struct({
  code: Schema.Literals(["member_access_revoked", "member_removed"]),
  message: Schema.String,
  statements: Schema.optionalKey(
    Schema.Array(FleetMemberRefusalStatementSchema).check(
      Schema.isMaxLength(FLEET_MEMBER_REFUSAL_MAX_STATEMENTS),
    ),
  ),
}).annotate({
  description:
    "The answer, with HTTP 403, to a fact-sync request from a computer of a person whose access this computer's owner revoked (member_access_revoked) or whose account here ended (member_removed), from peer protocol 59.",
})

export const FLEET_FACT_SYNC_MAX_STREAMS = 64

export const FLEET_MESSAGE_FILES_PER_EXCHANGE = 8

const FolderObjectBytesBase64Schema = Schema.String.check(
  Schema.isMaxLength(Math.ceil(FLEET_BLOB_MAX_CHUNK_BYTES / 3) * 4),
)

export const FleetFactSyncMessageFileRangeSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("bytes"),
    contentDigest: GatewayContentAddressSchema,
    offset: NonNegativeSequenceSchema,
    totalBytes: NonNegativeSequenceSchema,
    bytesBase64: FolderObjectBytesBase64Schema,
  }),
  Schema.Struct({
    kind: Schema.Literal("absent"),
    contentDigest: GatewayContentAddressSchema,
  }),
])
export type FleetFactSyncMessageFileRange = Schema.Schema.Type<
  typeof FleetFactSyncMessageFileRangeSchema
>

export const FleetFactSyncMessageFileResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  entryId: GatewayContentAddressSchema,
  objects: Schema.Array(FleetFactSyncMessageFileRangeSchema).check(
    Schema.isMaxLength(FLEET_MESSAGE_FILES_PER_EXCHANGE),
  ),
})

export const FleetFactSyncMessageFileRequestSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  content: Schema.Literal("message_file"),
  entryId: GatewayContentAddressSchema,
  objects: Schema.Array(
    Schema.Struct({
      contentDigest: GatewayContentAddressSchema,
      offset: NonNegativeSequenceSchema,
    }),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_MESSAGE_FILES_PER_EXCHANGE),
  ),
  maxBytes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_BLOB_MAX_CHUNK_BYTES),
  ),
}).check(
  Schema.makeFilter((request) =>
    request.sourceComputer.computerId !== request.targetComputer.computerId
      ? undefined
      : "A message's file is carried between distinct computers.",
  ),
)
export type FleetFactSyncMessageFileRequest = Schema.Schema.Type<
  typeof FleetFactSyncMessageFileRequestSchema
>

const { streamId: _rangesStreamBinding, ...RangesBindingFields } =
  RequestBindingSchema.fields

const FleetFactSyncRangeEntrySchema = Schema.Struct({
  envelope: FleetFactEnvelopeSchema,
  frontier: FleetFactFrontierSchema,
  content: Schema.optionalKey(Schema.Array(JournalContentObjectSchema)),
}).annotate(KEPT_EXACT_CONTRACT_BODY)

export const FleetFactSyncRangesStatementSchema = Schema.Struct({
  ...RangesBindingFields,
  kind: Schema.Literal("ranges"),
  signer: FleetFullComputerFactAuthorSchema,
  authorFrontierId: GatewayContentAddressSchema,
  policyDigest: GatewayContentAddressSchema,
  heads: Schema.Array(
    Schema.Struct({
      streamId: SyncIdentifierSchema,
      frontier: FleetFactFrontierSchema,
    }),
  ).check(Schema.isMaxLength(FLEET_FACT_SYNC_MAX_STREAMS)),
  issuedAt: SpaceTimestampSchema,
  expiresAt: SpaceTimestampSchema,
}).check(
  Schema.makeFilter((statement) => {
    if (
      !ownerPrincipalRefsEqual(statement.signer.owner, statement.owner) ||
      statement.signer.computer.computerId !==
        statement.sourceComputer.computerId ||
      statement.sourceComputer.computerId ===
        statement.targetComputer.computerId
    )
      return "A peer statement must bind distinct source and target computers and its exact owner signer."
    if (
      new Set(statement.heads.map((head) => head.streamId)).size !==
      statement.heads.length
    )
      return "A ranges statement names each stream head once."
    if (
      statement.heads.some(
        ({ frontier }) =>
          frontier.scope.kind !== "space" ||
          frontier.scope.space.spaceId !== statement.space.spaceId,
      )
    )
      return "A signed frontier must belong to the requested Space."
    const lifetime =
      Date.parse(statement.expiresAt) - Date.parse(statement.issuedAt)
    return lifetime > 0 && lifetime <= 60_000
      ? undefined
      : "Fact synchronization statements have a bounded sixty-second verification interval."
  }),
)

export const FleetFactSyncSignedRangesSchema = Schema.Struct({
  statement: FleetFactSyncRangesStatementSchema,
  signature: GatewayRegistryDetachedSignatureSchema,
}).annotate(SIGNED_CONTRACT_BODY)

export const FleetFactSyncStreamRangeSchema = Schema.Struct({
  streamId: SyncIdentifierSchema,
  afterSequence: NonNegativeSequenceSchema,
  throughSequence: PositiveSequenceSchema,
  entries: Schema.Array(FleetFactSyncRangeEntrySchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
  nextAfterSequence: Schema.NullOr(NonNegativeSequenceSchema),
}).check(
  Schema.makeFilter((range) => {
    let prior = range.afterSequence
    for (const { envelope: fact, frontier } of range.entries) {
      if (
        !frontier.streams.some(
          (stream) =>
            stream.streamId === range.streamId &&
            stream.contiguousSequence === fact.payload.stream.sequence &&
            stream.contiguousFact?.factId === fact.factId &&
            stream.contiguousFact.payloadDigest === fact.payloadDigest,
        )
      )
        return "Each transferred fact must carry its exact original admission frontier."
      if (
        fact.payload.stream.streamId !== range.streamId ||
        fact.payload.stream.sequence !== prior + 1 ||
        fact.payload.stream.sequence > range.throughSequence
      )
        return "Every transferred position must form an exact gapless prefix inside the requested stream range."
      prior = fact.payload.stream.sequence
    }
    if (range.nextAfterSequence !== null && range.nextAfterSequence !== prior)
      return "A continued range must expose the exact last transferred position without skipping history."
    return prior === (range.nextAfterSequence ?? range.throughSequence) &&
      (range.nextAfterSequence === null ||
        range.nextAfterSequence < range.throughSequence)
      ? undefined
      : "A completed range cannot truncate its declared suffix."
  }),
)

export const FleetFactSyncRangesResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  signed: FleetFactSyncSignedRangesSchema,
  ranges: Schema.Array(FleetFactSyncStreamRangeSchema).check(
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_STREAMS),
  ),
  trust: FleetFactSyncTrustSchema,
  moreTrust: Schema.Boolean,
  needs: FleetHeldStreamsSchema,
}).check(
  Schema.makeFilter((response) => {
    if (
      response.sourceComputer.computerId === response.targetComputer.computerId
    )
      return "A range response must bind distinct full computers."
    if (
      response.ranges.reduce(
        (total, range) => total + range.entries.length,
        0,
      ) > FLEET_FACT_SYNC_MAX_BATCH_FACTS
    )
      return "A ranges response carries one bounded batch of facts."
    const heads = response.signed.statement.heads
    if (
      heads.length !== response.ranges.length ||
      heads.some(
        (head, index) => head.streamId !== response.ranges[index]?.streamId,
      )
    )
      return "A ranges response signs exactly the head of every stream it carries, in order."
    if (
      response.moreTrust &&
      response.trust.length === 0 &&
      response.needs.length === 0
    )
      return "Continued certificate history must carry a page or name the streams it needs."
    return undefined
  }),
)
