import { Schema } from "effect"
import { GatewayContentAddressSchema } from "@outer/gate/contracts/common"
import {
  KEPT_EXACT_CONTRACT_BODY,
  SIGNED_CONTRACT_BODY,
} from "@outer/gate/contracts/contract-rule"
import {
  FleetFactEnvelopeSchema,
  FleetFullComputerFactAuthorSchema,
  FleetHeldStreamsSchema,
  FleetOwnerRefSchema,
} from "@outer/gate/contracts/fleet-fact"
import { FleetReplicaBootstrapFactSchema } from "@outer/gate/contracts/fleet-replica-bootstrap"
import { JournalContentObjectSchema } from "@outer/gate/contracts/journal"
import { ComputerIdentityRefSchema } from "@outer/gate/contracts/computer-identity"

export const JOURNAL_COMMAND_SIGNATURE_DOMAIN = "outer.journal.command-relay.v1"
export const JOURNAL_COMMAND_DELIVERY_SCHEMA_VERSION =
  "journal-command-delivery.v1" as const
export const JOURNAL_COMMAND_REPLY_SCHEMA_VERSION =
  "journal-command-reply.v1" as const
export const JOURNAL_COMMAND_PROBE_SCHEMA_VERSION =
  "journal-command-probe.v1" as const
export const JOURNAL_COMMAND_TRUST_SCHEMA_VERSION =
  "journal-command-trust.v1" as const
export const JOURNAL_COMMAND_DELIVERY_PATH =
  "/gateway/v1/computers/journal-command"
export const JOURNAL_COMMAND_REQUEST_MAXIMUM_BYTES = 1024 * 1024
export const JOURNAL_COMMAND_REPLY_MAXIMUM_BYTES = 2 * 1024 * 1024
export const PLACE_PROVISION_COMMAND = "place.provision"
export const SPACE_WARM_COMMAND = "space.warm"
export const TASK_SOURCE_EVENT_COMMAND = "task.source-event"

export const OutboxCommandSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  kind: Schema.NonEmptyString,
  sourceEntryId: Schema.NonEmptyString,
  sourceTaskId: Schema.NullOr(Schema.NonEmptyString),
  target: Schema.NonEmptyString,
  payload: Schema.JsonObject,
})
export type OutboxCommand = Schema.Schema.Type<typeof OutboxCommandSchema>

const CertifiedSignatureSchema = Schema.Struct({
  keyId: Schema.NonEmptyString,
  payloadDigest: Schema.String.check(
    Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
  ),
  signatureMultibase: Schema.NonEmptyString,
})
export const JournalCommandTargetSchema = Schema.Struct({
  owner: FleetOwnerRefSchema,
  computer: ComputerIdentityRefSchema,
  spaceId: Schema.NullOr(Schema.NonEmptyString),
  subject: Schema.NonEmptyString,
})
export const ComputerCommandCallSchema = Schema.Struct({
  command: OutboxCommandSchema,
  target: JournalCommandTargetSchema,
})
export const ComputerCommandAnswerSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("recorded"),
    entryId: Schema.NonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literals([
      "waiting",
      "refused",
      "identity_conflict",
      "unauthorized",
    ]),
    message: Schema.NonEmptyString,
  }),
])
const targetAddressed = (
  commandKind: string,
  target: Schema.Schema.Type<typeof JournalCommandTargetSchema>,
) =>
  target.spaceId !== null ||
  target.owner.kind === "collective" ||
  commandKind === PLACE_PROVISION_COMMAND ||
  commandKind === SPACE_WARM_COMMAND
    ? undefined
    : "Only a collective's own stream, the setup of a person's computer's place or the warming of a person's computer for a Space they opened is addressed without a Space."
export const JournalCommandEntryAdmissionSchema = Schema.Struct({
  frontier: FleetReplicaBootstrapFactSchema.fields.frontier,
  admittedAt: FleetReplicaBootstrapFactSchema.fields.admittedAt,
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export type JournalCommandEntryAdmission = Schema.Schema.Type<
  typeof JournalCommandEntryAdmissionSchema
>
export const JournalCommandDeliveryBodySchema = Schema.Struct({
  pairId: Schema.NonEmptyString,
  deliveryId: Schema.NonEmptyString,
  phase: Schema.Literals(["inspect", "deliver", "trust"]),
  command: OutboxCommandSchema,
  sourceEntry: FleetFactEnvelopeSchema,
  sourceValue: Schema.optionalKey(JournalContentObjectSchema),
  sourceAdmission: Schema.optionalKey(JournalCommandEntryAdmissionSchema),
  sourceSpaceId: Schema.NullOr(Schema.NonEmptyString),
  authority: Schema.optional(Schema.JsonObject),
  trustFacts: Schema.Array(FleetReplicaBootstrapFactSchema),
  held: FleetHeldStreamsSchema,
  target: JournalCommandTargetSchema,
  author: FleetFullComputerFactAuthorSchema,
  signedAt: Schema.NonEmptyString,
}).check(
  Schema.makeFilter((body) => targetAddressed(body.command.kind, body.target)),
)
export const JournalCommandDeliveryRequestSchema = Schema.Struct({
  schemaVersion: Schema.Literal(JOURNAL_COMMAND_DELIVERY_SCHEMA_VERSION),
  body: JournalCommandDeliveryBodySchema,
  signature: CertifiedSignatureSchema,
}).annotate(SIGNED_CONTRACT_BODY)
export const JournalCommandOutcomeValueSchema = Schema.Struct({
  commandId: Schema.NonEmptyString,
  commandKind: Schema.NonEmptyString,
  sourceTaskId: Schema.NullOr(Schema.NonEmptyString),
  sourceEntryId: Schema.NonEmptyString,
  commandDigest: Schema.NonEmptyString,
  sourceOwner: FleetOwnerRefSchema,
  target: JournalCommandTargetSchema,
  result: Schema.JsonObject,
  trustFrontiers: Schema.Array(GatewayContentAddressSchema),
})
  .annotate(KEPT_EXACT_CONTRACT_BODY)
  .check(
    Schema.makeFilter((outcome) =>
      targetAddressed(outcome.commandKind, outcome.target),
    ),
  )
export const JournalCommandDeliveryReplySchema = Schema.Struct({
  schemaVersion: Schema.Literal(JOURNAL_COMMAND_REPLY_SCHEMA_VERSION),
  outcomeEntry: FleetFactEnvelopeSchema,
  outcomeValue: Schema.optionalKey(JournalContentObjectSchema),
  outcomeAdmission: Schema.optionalKey(JournalCommandEntryAdmissionSchema),
  trustFacts: Schema.Array(FleetReplicaBootstrapFactSchema),
  trustComplete: Schema.Boolean,
})
export const JournalCommandProbeReplySchema = Schema.Struct({
  schemaVersion: Schema.Literal(JOURNAL_COMMAND_PROBE_SCHEMA_VERSION),
  answer: Schema.JsonObject,
})
export const JournalCommandTrustNeededSchema = Schema.Struct({
  kind: Schema.Literal("refused"),
  code: Schema.Literal("trust_needed"),
  message: Schema.String,
})
export const JournalCommandRefusedSchema = Schema.Struct({
  kind: Schema.Literal("refused"),
  code: Schema.Literals(["member_access_revoked", "refused"]),
  message: Schema.NonEmptyString,
}).annotate({
  description:
    "The answer, with HTTP 403, to a command the receiving computer will never take: member_access_revoked when its owner revoked the sending person's access, refused when it is sure the command itself can never be taken there, from peer protocol 57. The sender ends its wait with this sentence.",
})
export const JournalCommandWaitingSchema = Schema.Literals([
  "task_not_here",
  "task_moved",
  "deciding",
])
export type JournalCommandWaiting = Schema.Schema.Type<
  typeof JournalCommandWaitingSchema
>
export const JournalCommandUnavailableSchema = Schema.Struct({
  kind: Schema.Literal("unavailable"),
  code: Schema.Literal("command_unavailable"),
  deliveryState: Schema.Literal("possibly_started"),
  waiting: JournalCommandWaitingSchema,
  message: Schema.NonEmptyString,
  holderComputerId: Schema.optionalKey(Schema.NonEmptyString),
}).annotate({
  description:
    "The answer, with HTTP 503, from peer protocol 57, to a command the receiving computer could not decide yet: what it waits for (its Task to arrive here, the computer it believes now holds the Task, named by holderComputerId, or its own decision) and its sentence. The sender keeps the command and tries again.",
})
export const JournalCommandTrustReplySchema = Schema.Struct({
  schemaVersion: Schema.Literal(JOURNAL_COMMAND_TRUST_SCHEMA_VERSION),
  trustFacts: Schema.Array(FleetReplicaBootstrapFactSchema),
  trustComplete: Schema.Boolean,
  trustNeeds: FleetHeldStreamsSchema,
  held: FleetHeldStreamsSchema,
})
export type JournalCommandTarget = Schema.Schema.Type<
  typeof JournalCommandTargetSchema
>
export type JournalCommandDeliveryRequest = Schema.Schema.Type<
  typeof JournalCommandDeliveryRequestSchema
>
