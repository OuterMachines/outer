import { sha256 } from "@noble/hashes/sha2.js"
import { utf8ToBytes } from "@noble/hashes/utils.js"
import { ComputerLeadReportSchema } from "@outer/gate/contracts/computer-lead"
import { Effect, Schema } from "effect"

export const FleetFactSyncPolicyRevisionRefusalSchema = Schema.Struct({
  code: Schema.Literal("policy_revision_changed"),
  currentPolicyRevision: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import { SpaceRefSchema } from "@outer/gate/contracts/space-refs"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"
import { ownerPrincipalRefsEqual } from "@outer/gate/contracts/owner-principal"
import { SpaceTimestampSchema } from "@outer/gate/contracts/folder-space"
import {
  FleetEd25519Verifier,
  FleetFactEnvelopeSchema,
  FleetFactFrontierSchema,
  FleetFullComputerFactAuthorSchema,
  FleetHeldStreamSchema,
  FleetHeldStreamsSchema,
  FleetOwnerRefSchema,
  fleetHeldStreamKey,
  FleetFactRecordFamilySchema,
  FleetFactRefSchema,
  FleetFactScopeSchema,
  FleetFactStreamPositionSchema,
  FLEET_BLOB_MAX_CHUNK_BYTES,
  FLEET_FACT_SYNC_MAX_BATCH_BYTES,
  FLEET_FACT_SYNC_MAX_BATCH_FACTS,
  canonicalFleetFactJsonBytes,
} from "@outer/gate/contracts/fleet-fact"
import { GatewayRegistryDetachedSignatureSchema } from "@outer/gate/contracts/gateway-identity-registry"
import { JournalContentObjectSchema } from "@outer/gate/contracts/journal"
import { FleetReplicaBootstrapFactSchema } from "@outer/gate/contracts/fleet-replica-bootstrap"
import {
  KEPT_EXACT_CONTRACT_BODY,
  SIGNED_CONTRACT_BODY,
} from "@outer/gate/contracts/contract-rule"
import {
  JOURNAL_COMMAND_DELIVERY_PATH,
  JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES,
} from "@outer/gate/contracts/journal-command"
import {
  COMPUTER_STATUS_CHANGED_PEER_PATH,
  COMPUTER_STATUS_PEER_PATH,
} from "@outer/gate/contracts/computer-setup"
import * as Base64Url from "effect/encoding/Base64Url"

export const FLEET_FACT_SYNC_PROTOCOL_VERSION = "fleet-fact-sync.v1"
export const FLEET_FACT_SYNC_ZSTD_ENCODING = "zstd"
export const FLEET_FACT_SYNC_ZSTD_FROM_BYTES = 1024
export const FLEET_OWNER_HELD_WINDOW_BYTES = 32 * 1024
export const FleetOwnerMovedHeadSchema = Schema.Struct({
  owner: FleetOwnerRefSchema,
  authorComputerId: Schema.NonEmptyString,
  streamId: Schema.NonEmptyString,
  sequence: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
})
export type FleetOwnerMovedHead = Schema.Schema.Type<
  typeof FleetOwnerMovedHeadSchema
>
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
export const FLEET_FACT_SYNC_SIGNATURE_DOMAIN = "outer.fleet.fact-sync.v1"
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
export const FleetFactSyncFrontierRequestSchema = RequestBindingSchema
export const FleetFactSyncTrustSchema = Schema.Array(
  FleetReplicaBootstrapFactSchema,
).check(Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS))
export const FleetFactSyncRequesterTrustRefusalSchema = Schema.Struct({
  code: Schema.Literal("requester_trust_stale"),
  held: FleetHeldStreamsSchema,
})
export const FleetFactSyncSpaceDeletedRefusalSchema = Schema.Struct({
  code: Schema.Literal("space_deleted"),
  message: Schema.String,
})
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
export const FleetFactSyncRangeRequestSchema = Schema.Struct({
  ...RequestBindingSchema.fields,
  heldTrust: FleetHeldStreamsSchema,
  frontierId: GatewayContentAddressSchema,
  afterSequence: NonNegativeSequenceSchema,
  throughSequence: PositiveSequenceSchema,
  maximumFacts: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
  maximumBytes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_BYTES),
  ),
}).check(
  Schema.makeFilter((request) =>
    request.throughSequence > request.afterSequence
      ? undefined
      : "A fact range must advance beyond its exclusive starting position.",
  ),
)

export const FleetFactSyncContentRequestSchema = Schema.Struct({
  ...RequestBindingSchema.fields,
  digests: Schema.Array(GatewayContentAddressSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
})
export type FleetFactSyncContentRequest = Schema.Schema.Type<
  typeof FleetFactSyncContentRequestSchema
>
export const FleetFactSyncContentResponseSchema = Schema.Struct({
  ...RequestBindingSchema.fields,
  content: Schema.Array(JournalContentObjectSchema).check(
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
})

export const FLEET_FACT_SYNC_MAX_STREAMS = 64
export const FLEET_FACT_SYNC_MAX_LISTINGS = 64
export const FLEET_FACT_SYNC_MAX_RECORD_REFS = 16
const {
  streamId: _streamBindingId,
  author: _authorBinding,
  ruleId: _ruleBinding,
  family: _familyBinding,
  additionalVersions: _versionsBinding,
  ...StreamsBindingFields
} = RequestBindingSchema.fields
export const FleetFactSyncStreamListingRequestSchema = Schema.Struct({
  ruleId: RequestBindingSchema.fields.ruleId,
  family: RequestBindingSchema.fields.family,
  additionalVersions: RequestBindingSchema.fields.additionalVersions,
  authorComputer: ComputerIdentityRefSchema,
  afterStreamId: Schema.NullOr(SyncIdentifierSchema),
  recordRefs: Schema.optionalKey(
    Schema.Array(SyncIdentifierSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(FLEET_FACT_SYNC_MAX_RECORD_REFS),
    ),
  ),
})
export const FleetFactSyncStreamsRequestSchema = Schema.Struct({
  ...StreamsBindingFields,
  listings: Schema.Array(FleetFactSyncStreamListingRequestSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_LISTINGS),
  ),
  heldTrust: FleetHeldStreamsSchema,
  requester: FleetFullComputerFactAuthorSchema,
  requesterTrust: Schema.optionalKey(FleetFactSyncTrustSchema),
  maximumStreams: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_STREAMS),
  ),
}).check(
  Schema.makeFilter((request) =>
    new Set(
      request.listings.map(
        (listing) => `${listing.ruleId}|${listing.authorComputer.computerId}`,
      ),
    ).size === request.listings.length
      ? undefined
      : "A stream request names each rule and author once.",
  ),
)
export const FleetFactSyncStreamHeadSchema = Schema.Struct({
  streamId: SyncIdentifierSchema,
  contiguousSequence: PositiveSequenceSchema,
  contiguousFactId: GatewayContentAddressSchema,
  recordSchemaVersion: SyncIdentifierSchema,
})

export const FleetOwnerCursorSchema = Schema.Struct({
  run: SyncIdentifierSchema,
  position: NonNegativeSequenceSchema,
})
export type FleetOwnerCursor = Schema.Schema.Type<typeof FleetOwnerCursorSchema>
const FleetOwnerStreamBoundSchema = Schema.NullOr(
  Schema.Struct({
    authorComputerId: FleetHeldStreamSchema.fields.authorComputerId,
    streamId: FleetHeldStreamSchema.fields.streamId,
  }),
)
export const FleetOwnerHeldWindowSchema = Schema.Struct({
  after: FleetOwnerStreamBoundSchema,
  through: FleetOwnerStreamBoundSchema,
})
export type FleetOwnerHeldWindow = Schema.Schema.Type<
  typeof FleetOwnerHeldWindowSchema
>
export const fleetOwnerWindowHolds = (
  window: FleetOwnerHeldWindow | undefined,
  stream: { readonly authorComputerId: string; readonly streamId: string },
) => {
  if (window === undefined) return true
  const key = fleetHeldStreamKey(stream)
  return (
    (window.after === null || key > fleetHeldStreamKey(window.after)) &&
    (window.through === null || key <= fleetHeldStreamKey(window.through))
  )
}
export const FleetFactSyncOwnerRequestSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  owner: FleetOwnerRefSchema,
  held: FleetHeldStreamsSchema,
  since: Schema.optional(FleetOwnerCursorSchema),
  window: Schema.optional(FleetOwnerHeldWindowSchema),
}).check(
  Schema.makeFilter((request) => {
    if (request.sourceComputer.computerId === request.targetComputer.computerId)
      return "An owner stream request binds distinct full computers."
    if (request.since !== undefined && request.window !== undefined)
      return "An owner stream request names either the position it holds through or a window of the streams it holds, not both."
    const window = request.window
    if (
      window !== undefined &&
      window.after !== null &&
      window.through !== null &&
      fleetHeldStreamKey(window.after) >= fleetHeldStreamKey(window.through)
    )
      return "An owner stream window must end after it starts."
    if (!request.held.every((stream) => fleetOwnerWindowHolds(window, stream)))
      return "An owner stream request names only held streams inside its window."
    return undefined
  }),
)
export type FleetFactSyncOwnerRequest = Schema.Schema.Type<
  typeof FleetFactSyncOwnerRequestSchema
>
export const FleetFactSyncOwnerResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  owner: FleetOwnerRefSchema,
  entries: Schema.Array(
    Schema.Struct({
      ...FleetReplicaBootstrapFactSchema.fields,
      content: Schema.optionalKey(Schema.Array(JournalContentObjectSchema)),
    }).annotate(KEPT_EXACT_CONTRACT_BODY),
  ).check(Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS)),
  complete: Schema.Boolean,
  cursor: Schema.optional(FleetOwnerCursorSchema),
  sinceUnknown: Schema.optional(Schema.Literal(true)),
}).check(
  Schema.makeFilter((response) => {
    if (
      response.sinceUnknown === true &&
      (response.entries.length > 0 || response.complete)
    )
      return "An owner answer that does not know the position it was asked from carries no entries and is not complete."
    if (response.cursor !== undefined && !response.complete)
      return "An owner answer names the position it holds through only once it is complete."
    return undefined
  }),
)

export const FLEET_FACT_SYNC_FEED_MAX_SPACES = 256
export const FLEET_FACT_SYNC_FEED_MAX_OWNERS = 64
export const FLEET_FACT_SYNC_FEED_ORIGIN = "origin"
export const FLEET_FACT_SYNC_FEED_PATH = "/gateway/v1/computers/fact-sync/feed"
export const FLEET_FEED_SOCKET_PING_EVERY_MILLIS = 10_000
export const FLEET_FEED_SOCKET_PONG_WITHIN_MILLIS = 20_000
export const FLEET_FEED_SOCKET_PAGE_MAX_BYTES = 8 * 1024 * 1024
export const FLEET_FACT_SYNC_FEED_MAX_HEADS = 4096
export const FleetFactSyncFeedSpaceSchema = Schema.Struct({
  space: SpaceRefSchema,
  owner: FleetOwnerRefSchema,
  expectedPolicyRevision: PositiveSequenceSchema,
  rules: Schema.Array(
    Schema.Struct({
      ruleId: SyncIdentifierSchema,
      family: FamilySelectionSchema,
    }),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_LISTINGS),
  ),
})
export type FleetFactSyncFeedSpace = Schema.Schema.Type<
  typeof FleetFactSyncFeedSpaceSchema
>
export const FLEET_FACT_SYNC_FEED_MAX_WANTED = 16
export const FleetFactSyncFeedWantedSchema = Schema.Struct({
  space: SpaceRefSchema,
  recordRefs: Schema.Array(SyncIdentifierSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_RECORD_REFS),
  ),
}).annotate({
  description:
    "Records a follower waits for by name, such as the Task an authoring address it holds names; the computer it follows sends the ones it holds and may share with it in the first answer, as named entries that do not move the follower's position.",
})
export type FleetFactSyncFeedWanted = Schema.Schema.Type<
  typeof FleetFactSyncFeedWantedSchema
>
export const FleetFactSyncFeedRequestSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  owner: FleetOwnerRefSchema,
  owners: Schema.Array(FleetOwnerRefSchema).check(
    Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OWNERS),
  ),
  spaces: Schema.Array(FleetFactSyncFeedSpaceSchema).check(
    Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_SPACES),
  ),
  after: Schema.NullOr(FleetOwnerCursorSchema),
  until: Schema.optionalKey(FleetOwnerCursorSchema),
  maximumFacts: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
  headsAfter: Schema.optionalKey(NonNegativeSequenceSchema),
  standIn: Schema.optionalKey(Schema.Literal(true)),
  wanted: Schema.optionalKey(
    Schema.Array(FleetFactSyncFeedWantedSchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_WANTED),
    ),
  ),
  ownersHeld: Schema.optionalKey(
    Schema.Array(FleetOwnerRefSchema)
      .check(
        Schema.isMinLength(1),
        Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OWNERS),
      )
      .annotate({
        description:
          "Owners whose records the asking computer already follows and holds through its cursor; a catch-up of a Space they own leaves out their trust records, which that follow carries.",
      }),
  ),
  authorsFollowed: Schema.optionalKey(
    Schema.Array(ComputerIdentityRefSchema)
      .check(
        Schema.isMinLength(1),
        Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OWNERS),
      )
      .annotate({
        description:
          "Computers the asking computer also follows over a feed of its own; the computer it follows offers the records those computers wrote before it passes them on, and leaves out the ones the asking computer answers it holds.",
      }),
  ),
}).check(
  Schema.makeFilter((request) => {
    if (request.sourceComputer.computerId === request.targetComputer.computerId)
      return "A feed request binds distinct full computers."
    if (
      new Set(request.spaces.map((each) => each.space.spaceId)).size !==
      request.spaces.length
    )
      return "A feed request names each Space once."
    if (request.owners.length === 0 && request.spaces.length === 0)
      return "A feed request names an owner or a Space."
    if (
      request.until !== undefined &&
      (request.after === null ||
        request.until.position < request.after.position)
    )
      return "A feed request's catch-up bound lies at or after its cursor."
    return undefined
  }),
)
export type FleetFactSyncFeedRequest = Schema.Schema.Type<
  typeof FleetFactSyncFeedRequestSchema
>
export const FleetFactSyncFeedEntrySchema = Schema.Struct({
  position: PositiveSequenceSchema,
  ...FleetReplicaBootstrapFactSchema.fields,
  content: Schema.optionalKey(Schema.Array(JournalContentObjectSchema)),
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export type FleetFactSyncFeedEntry = Schema.Schema.Type<
  typeof FleetFactSyncFeedEntrySchema
>
export const FLEET_FACT_SYNC_FEED_MAX_OFFERED = 4096
export const FLEET_FACT_SYNC_FEED_MAX_OFFER_AUTHORS = 256
export const FLEET_FACT_SYNC_FEED_MAX_OFFER_RANGES = 32
export const FLEET_FACT_SYNC_FEED_MAX_OFFER_RECORDS = 65_536
const OfferTextSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
)
export const FleetFeedOfferAuthorSchema = Schema.Struct({
  contextIdentityId: OfferTextSchema,
  authorPrincipalId: OfferTextSchema,
  authorComputerId: OfferTextSchema,
})
export type FleetFeedOfferAuthor = Schema.Schema.Type<
  typeof FleetFeedOfferAuthorSchema
>
export const FleetFeedOfferStreamSchema = Schema.Struct({
  author: NonNegativeSequenceSchema,
  streamId: OfferTextSchema,
  ranges: Schema.Array(
    Schema.Tuple([PositiveSequenceSchema, PositiveSequenceSchema]),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OFFER_RANGES),
  ),
  digest: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/u)),
})
export type FleetFeedOfferStream = Schema.Schema.Type<
  typeof FleetFeedOfferStreamSchema
>
export const FleetFeedOfferSchema = Schema.Struct({
  authors: Schema.Array(FleetFeedOfferAuthorSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OFFER_AUTHORS),
  ),
  streams: Schema.Array(FleetFeedOfferStreamSchema).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OFFERED),
  ),
})
  .check(
    Schema.makeFilter((offer) => {
      let records = 0
      for (const stream of offer.streams) {
        if (stream.author >= offer.authors.length)
          return "An offered stream names one of the offer's authors."
        let prior = 0
        for (const [from, through] of stream.ranges) {
          if (from <= prior || through < from)
            return "An offered stream's sequence ranges are ascending and apart."
          prior = through + 1
          records += through - from + 1
        }
      }
      if (records > FLEET_FACT_SYNC_FEED_MAX_OFFER_RECORDS)
        return "An offer names at most 65,536 records."
      return undefined
    }),
  )
  .annotate({
    description:
      "The streams a computer plans to bring a follower, each with the sequences it would send and a digest of those records' ids in sequence order. The follower answers with the streams it already holds exactly, and those records are left out.",
  })
export type FleetFeedOffer = Schema.Schema.Type<typeof FleetFeedOfferSchema>
export const fleetFeedOfferDigest = (factIds: ReadonlyArray<string>) =>
  Base64Url.encode(sha256(utf8ToBytes(factIds.join("\n"))).subarray(0, 16))
export const fleetFeedOfferSequences = (stream: FleetFeedOfferStream) =>
  stream.ranges.flatMap(([from, through]) =>
    Array.from({ length: through - from + 1 }, (_, index) => from + index),
  )
export const FleetFactSyncFeedResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  owner: FleetOwnerRefSchema,
  entries: Schema.Array(FleetFactSyncFeedEntrySchema).check(
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
  cursor: FleetOwnerCursorSchema,
  complete: Schema.Boolean,
  restarted: Schema.optionalKey(Schema.Literal(true)),
  ahead: Schema.optionalKey(Schema.Literal(true)),
  named: Schema.optionalKey(
    Schema.Array(FleetFactSyncFeedEntrySchema).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
    ),
  ),
  heads: Schema.optionalKey(
    Schema.Struct({
      after: NonNegativeSequenceSchema,
      factIds: Schema.Array(GatewayContentAddressSchema).check(
        Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_HEADS),
      ),
      cut: Schema.Boolean,
    }),
  ),
  refused: Schema.Array(
    Schema.Struct({
      space: SpaceRefSchema,
      message: Schema.String,
      currentPolicyRevision: Schema.optionalKey(NonNegativeSequenceSchema),
      deleted: Schema.optionalKey(Schema.Literal(true)),
    }),
  ).check(Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_SPACES)),
  refusedOwners: Schema.Array(
    Schema.Struct({
      owner: FleetOwnerRefSchema,
      message: Schema.String,
    }),
  ).check(Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OWNERS)),
  offer: Schema.optionalKey(FleetFeedOfferSchema),
}).check(
  Schema.makeFilter((response) => {
    if (
      response.sourceComputer.computerId === response.targetComputer.computerId
    )
      return "A feed answer binds distinct full computers."
    if (
      response.offer !== undefined &&
      (response.entries.length > 0 ||
        response.complete ||
        response.restarted === true ||
        response.named !== undefined ||
        response.heads !== undefined)
    )
      return "A feed answer that offers streams carries no records and does not end a round."
    if (response.restarted === true && response.entries.length > 0)
      return "A feed answer that starts a new position carries no entries."
    if (response.ahead === true) {
      const seen = new Set<number>()
      for (const { position } of response.entries) {
        if (position <= response.cursor.position || seen.has(position))
          return "A feed answer that brings records ahead of its cursor carries distinct positions after it."
        seen.add(position)
      }
      return undefined
    }
    let prior = 0
    for (const { position } of response.entries) {
      if (position <= prior || position > response.cursor.position)
        return "A feed answer carries entries in strictly ascending positions up to its cursor."
      prior = position
    }
    return undefined
  }),
)
export type FleetFactSyncFeedResponse = Schema.Schema.Type<
  typeof FleetFactSyncFeedResponseSchema
>
export const FleetFeedSocketByeReasonSchema = Schema.Literals([
  "stopping",
  "duplicate",
  "unpaired",
  "silent",
  "unserved",
  "refused",
])
export type FleetFeedSocketByeReason = Schema.Schema.Type<
  typeof FleetFeedSocketByeReasonSchema
>
export const FLEET_FEED_SOCKET_CALL_PATHS = [
  JOURNAL_COMMAND_DELIVERY_PATH,
  COMPUTER_STATUS_PEER_PATH,
  COMPUTER_STATUS_CHANGED_PEER_PATH,
] as const
export const FLEET_FEED_SOCKET_CALL_HEADERS_MAX = 32
const FeedSocketCallHeadersSchema = Schema.Record(
  Schema.String.check(Schema.isMaxLength(128)),
  Schema.String.check(Schema.isMaxLength(16_384)),
).check(
  Schema.makeFilter((headers) =>
    Object.keys(headers).length > FLEET_FEED_SOCKET_CALL_HEADERS_MAX
      ? "A call over the feed socket carries at most 32 headers."
      : undefined,
  ),
)
export const FleetFeedSocketFrameSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("hello"),
    authorization: Schema.String.check(Schema.isMaxLength(8192)),
    protocol: Schema.optionalKey(
      Schema.Struct({
        oldest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
        newest: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
      }),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("follow"),
    request: FleetFactSyncFeedRequestSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("page"),
    answer: FleetFactSyncFeedResponseSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("ack"),
    exchangeId: SyncIdentifierSchema,
    cursor: FleetOwnerCursorSchema,
    holds: Schema.optionalKey(
      Schema.Array(NonNegativeSequenceSchema).check(
        Schema.isMaxLength(FLEET_FACT_SYNC_FEED_MAX_OFFERED),
      ),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("ping"),
    presence: FleetInstancePresenceSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("pong"),
    instance: FleetGatewayInstanceSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("bye"),
    reason: FleetFeedSocketByeReasonSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("run-ask"),
    askId: SyncIdentifierSchema,
    taskId: Schema.String.check(Schema.isMaxLength(512)),
    run: Schema.String.check(Schema.isMaxLength(512)),
  }),
  Schema.Struct({
    kind: Schema.Literal("run-answer"),
    askId: SyncIdentifierSchema,
    granted: Schema.Boolean,
  }),
  Schema.Struct({
    kind: Schema.Literal("member-refusal"),
    statement: FleetMemberRefusalStatementSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("member-refusal-cleared"),
    ownerId: Schema.String.check(Schema.isMaxLength(512)),
    ownerComputerId: Schema.String.check(Schema.isMaxLength(512)),
  }),
  Schema.Struct({
    kind: Schema.Literal("call"),
    callId: SyncIdentifierSchema,
    path: Schema.Literals(FLEET_FEED_SOCKET_CALL_PATHS),
    headers: FeedSocketCallHeadersSchema,
    body: Schema.String.check(
      Schema.isMaxLength(
        Math.ceil(JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES / 3) * 4,
      ),
    ),
  }).annotate({
    description:
      "A request a paired computer would otherwise POST to this computer, sent on the feed socket from peer protocol 79, its body base64; answered by a reply with the same callId.",
  }),
  Schema.Struct({
    kind: Schema.Literal("reply"),
    callId: SyncIdentifierSchema,
    status: Schema.Int.check(Schema.isBetween({ minimum: 100, maximum: 599 })),
    headers: FeedSocketCallHeadersSchema,
    body: Schema.String.check(
      Schema.isMaxLength(Math.ceil(FLEET_FEED_SOCKET_PAGE_MAX_BYTES / 3) * 4),
    ),
  }),
])
export type FleetFeedSocketFrame = Schema.Schema.Type<
  typeof FleetFeedSocketFrameSchema
>

export const FLEET_FEED_SOCKET_FRAME_KINDS: ReadonlyArray<string> =
  FleetFeedSocketFrameSchema.members.map((member) => member.fields.kind.literal)

export const FleetFeedSocketUnreadFrameSchema = Schema.Struct({
  kind: Schema.String.check(Schema.isMaxLength(128)),
  callId: Schema.optionalKey(SyncIdentifierSchema),
  path: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2048))),
  headers: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})

export const FLEET_FOLDER_OBJECTS_PER_STREAM = 512
export const FLEET_MESSAGE_FILES_PER_EXCHANGE = 8

const FolderObjectBytesBase64Schema = Schema.String.check(
  Schema.isMaxLength(Math.ceil(FLEET_BLOB_MAX_CHUNK_BYTES / 3) * 4),
)

const ContentStreamPositionSchema = Schema.Struct({
  contentDigest: GatewayContentAddressSchema,
  offset: NonNegativeSequenceSchema,
})

export const FleetFactSyncFolderStreamRequestSchema = Schema.Struct({
  ...RequestBindingSchema.fields,
  entryId: GatewayContentAddressSchema,
  want: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("objects"),
      objects: Schema.Array(ContentStreamPositionSchema).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(FLEET_FOLDER_OBJECTS_PER_STREAM),
      ),
    }),
    Schema.Struct({
      kind: Schema.Literal("difference"),
      heldManifestAddress: GatewayContentAddressSchema,
      resume: Schema.NullOr(ContentStreamPositionSchema),
    }),
  ]),
}).check(
  Schema.makeFilter((request) =>
    request.family.recordFamily === "folder" &&
    request.sourceComputer.computerId !== request.targetComputer.computerId
      ? undefined
      : "A Folder content stream names a Folder entry between distinct full computers.",
  ),
)
export type FleetFactSyncFolderStreamRequest = Schema.Schema.Type<
  typeof FleetFactSyncFolderStreamRequestSchema
>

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

export const FLEET_PLUGIN_BUILD_READ_BYTES = 1_048_576
export const FLEET_PLUGIN_BUILD_LISTING_PATH = "*"

export const FleetFactSyncPluginBuildRequestSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  content: Schema.Literal("plugin_build"),
  checksum: GatewayContentAddressSchema,
  path: Schema.NonEmptyString,
  offset: NonNegativeSequenceSchema,
})
export type FleetFactSyncPluginBuildRequest = Schema.Schema.Type<
  typeof FleetFactSyncPluginBuildRequestSchema
>

export const FleetFactSyncPluginBuildResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  file: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("bytes"),
      offset: NonNegativeSequenceSchema,
      totalBytes: NonNegativeSequenceSchema,
      executable: Schema.Boolean,
      bytesBase64: FolderObjectBytesBase64Schema,
    }),
    Schema.Struct({ kind: Schema.Literal("absent") }),
  ]),
})
export type FleetFactSyncPluginBuildResponse = Schema.Schema.Type<
  typeof FleetFactSyncPluginBuildResponseSchema
>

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

export const FleetFactSyncFolderBundleRequestSchema = Schema.Struct({
  ...RequestBindingSchema.fields,
  entryId: GatewayContentAddressSchema,
  heldVersionId: Schema.NullOr(Schema.NonEmptyString),
}).check(
  Schema.makeFilter((request) =>
    request.family.recordFamily === "folder" &&
    request.sourceComputer.computerId !== request.targetComputer.computerId
      ? undefined
      : "A Folder bundle names a Folder entry between distinct full computers.",
  ),
)
export type FleetFactSyncFolderBundleRequest = Schema.Schema.Type<
  typeof FleetFactSyncFolderBundleRequestSchema
>

export const FleetFactSyncFolderBundleResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  entryId: GatewayContentAddressSchema,
  contentDigest: GatewayContentAddressSchema,
  byteLength: NonNegativeSequenceSchema,
})

export const FleetFactSyncFrontierStatementSchema = Schema.Struct({
  ...RequestBindingSchema.fields,
  kind: Schema.Literal("frontier"),
  signer: FleetFullComputerFactAuthorSchema,
  authorFrontierId: GatewayContentAddressSchema,
  policyDigest: GatewayContentAddressSchema,
  frontier: Schema.NullOr(FleetFactFrontierSchema),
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
      statement.frontier !== null &&
      (statement.frontier.scope.kind !== "space" ||
        statement.frontier.scope.space.spaceId !== statement.space.spaceId)
    )
      return "A signed frontier must belong to the requested Space."
    const lifetime =
      Date.parse(statement.expiresAt) - Date.parse(statement.issuedAt)
    return lifetime > 0 && lifetime <= 60_000
      ? undefined
      : "Fact synchronization statements have a bounded sixty-second verification interval."
  }),
)
export const FleetFactSyncRangeResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  frontierId: GatewayContentAddressSchema,
  streamId: SyncIdentifierSchema,
  afterSequence: NonNegativeSequenceSchema,
  throughSequence: PositiveSequenceSchema,
  entries: Schema.Array(
    Schema.Struct({
      envelope: FleetFactEnvelopeSchema,
      frontier: FleetFactFrontierSchema,
      content: Schema.optionalKey(Schema.Array(JournalContentObjectSchema)),
    }).annotate(KEPT_EXACT_CONTRACT_BODY),
  ).check(Schema.isMaxLength(FLEET_FACT_SYNC_MAX_BATCH_FACTS)),
  nextAfterSequence: Schema.NullOr(NonNegativeSequenceSchema),
  trust: FleetFactSyncTrustSchema,
  moreTrust: Schema.Boolean,
  needs: FleetHeldStreamsSchema,
}).check(
  Schema.makeFilter((response) => {
    let prior = response.afterSequence
    for (const { envelope: fact, frontier } of response.entries) {
      if (
        !frontier.streams.some(
          (stream) =>
            stream.streamId === response.streamId &&
            stream.contiguousSequence === fact.payload.stream.sequence &&
            stream.contiguousFact?.factId === fact.factId &&
            stream.contiguousFact.payloadDigest === fact.payloadDigest,
        )
      )
        return "Each transferred fact must carry its exact original admission frontier."
      if (
        fact.payload.stream.streamId !== response.streamId ||
        fact.payload.stream.sequence <= prior ||
        fact.payload.stream.sequence > response.throughSequence
      )
        return "A response must carry unique increasing facts inside the exact requested stream range."
      prior = fact.payload.stream.sequence
    }
    if (
      response.nextAfterSequence !== null &&
      (response.nextAfterSequence !== prior ||
        prior <= response.afterSequence ||
        prior >= response.throughSequence)
    )
      return "A continued range must expose the exact last transferred position without skipping history."
    if (
      response.sourceComputer.computerId === response.targetComputer.computerId
    )
      return "A range response must bind distinct full computers."
    if (
      response.moreTrust &&
      response.trust.length === 0 &&
      response.needs.length === 0
    )
      return "Continued certificate history must carry a page or name the streams it needs."
    let coveredThrough = response.afterSequence
    for (const { envelope } of response.entries) {
      if (envelope.payload.stream.sequence !== coveredThrough + 1)
        return "Every transferred position must form an exact gapless prefix."
      coveredThrough = envelope.payload.stream.sequence
    }
    if (
      coveredThrough !==
      (response.nextAfterSequence ?? response.throughSequence)
    )
      return "A completed range cannot truncate its declared suffix."
    return undefined
  }),
)

const { streamId: _rangesStreamBinding, ...RangesBindingFields } =
  RequestBindingSchema.fields
const FleetFactSyncRangeEntrySchema = Schema.Struct({
  envelope: FleetFactEnvelopeSchema,
  frontier: FleetFactFrontierSchema,
  content: Schema.optionalKey(Schema.Array(JournalContentObjectSchema)),
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export const FleetFactSyncRangesRequestSchema = Schema.Struct({
  ...RangesBindingFields,
  heldTrust: FleetHeldStreamsSchema,
  streams: Schema.Array(
    Schema.Struct({
      streamId: SyncIdentifierSchema,
      afterSequence: NonNegativeSequenceSchema,
      throughSequence: PositiveSequenceSchema,
    }),
  ).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(FLEET_FACT_SYNC_MAX_STREAMS),
  ),
  maximumFacts: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_FACTS),
  ),
  maximumBytes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(1),
    Schema.isLessThanOrEqualTo(FLEET_FACT_SYNC_MAX_BATCH_BYTES),
  ),
}).check(
  Schema.makeFilter((request) => {
    if (
      new Set(request.streams.map((stream) => stream.streamId)).size !==
      request.streams.length
    )
      return "A ranges request names each stream once."
    return request.streams.every(
      (stream) => stream.throughSequence > stream.afterSequence,
    )
      ? undefined
      : "Every requested range must advance beyond its exclusive starting position."
  }),
)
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
export type FleetFactSyncRangesRequest = Schema.Schema.Type<
  typeof FleetFactSyncRangesRequestSchema
>
export type FleetFactSyncRangesStatement = Schema.Schema.Type<
  typeof FleetFactSyncRangesStatementSchema
>
export type FleetFactSyncRangesResponse = Schema.Schema.Type<
  typeof FleetFactSyncRangesResponseSchema
>

export type FleetFactSyncStreamsRequest = Schema.Schema.Type<
  typeof FleetFactSyncStreamsRequestSchema
>
export type FleetFactSyncStreamHead = Schema.Schema.Type<
  typeof FleetFactSyncStreamHeadSchema
>
export type FleetFactSyncFrontierRequest = Schema.Schema.Type<
  typeof FleetFactSyncFrontierRequestSchema
>
export type FleetFactSyncRangeRequest = Schema.Schema.Type<
  typeof FleetFactSyncRangeRequestSchema
>
export type FleetFactSyncFrontierStatement = Schema.Schema.Type<
  typeof FleetFactSyncFrontierStatementSchema
>
export type FleetFactSyncRangeResponse = Schema.Schema.Type<
  typeof FleetFactSyncRangeResponseSchema
>

export function fleetFactSyncRangesStatementDigest(
  statement: FleetFactSyncRangesStatement,
) {
  return Schema.decodeUnknownEffect(FleetFactSyncRangesStatementSchema, {
    onExcessProperty: "error",
  })(statement).pipe(Effect.flatMap(fleetFactSyncSignedDigest))
}

function fleetFactSyncSignedDigest(
  decoded: FleetFactSyncFrontierStatement | FleetFactSyncRangesStatement,
) {
  return Effect.gen(function* () {
    const bytes = yield* canonicalFleetFactJsonBytes(decoded)
    const prefix = new TextEncoder().encode(
      `${FLEET_FACT_SYNC_SIGNATURE_DOMAIN}\n`,
    )
    const payload = new Uint8Array(prefix.byteLength + bytes.byteLength)
    payload.set(prefix)
    payload.set(bytes, prefix.byteLength)
    return yield* (yield* FleetEd25519Verifier).sha256(payload)
  })
}

export const FLEET_OWN_STREAMS_MAX_HEADS = 256
export const FleetOwnStreamHeadSchema = Schema.Struct({
  owner: FleetOwnerRefSchema,
  scope: FleetFactScopeSchema,
  recordFamily: FleetFactRecordFamilySchema,
  streamId: FleetHeldStreamSchema.fields.streamId,
  sequence: FleetFactStreamPositionSchema.fields.sequence,
  factId: FleetFactRefSchema.fields.factId,
})
export type FleetOwnStreamHead = Schema.Schema.Type<
  typeof FleetOwnStreamHeadSchema
>
export const FleetFactSyncOwnRequestSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  since: SpaceTimestampSchema,
  afterStreamId: Schema.NullOr(FleetHeldStreamSchema.fields.streamId),
})
export const FleetFactSyncOwnResponseSchema = Schema.Struct({
  protocolVersion: Schema.Literal(FLEET_FACT_SYNC_PROTOCOL_VERSION),
  exchangeId: SyncIdentifierSchema,
  sourceComputer: ComputerIdentityRefSchema,
  targetComputer: ComputerIdentityRefSchema,
  heads: Schema.Array(FleetOwnStreamHeadSchema).check(
    Schema.isMaxLength(FLEET_OWN_STREAMS_MAX_HEADS),
  ),
  nextAfterStreamId: Schema.NullOr(FleetHeldStreamSchema.fields.streamId),
})
export type FleetFactSyncOwnResponse = Schema.Schema.Type<
  typeof FleetFactSyncOwnResponseSchema
>
