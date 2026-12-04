import { KEPT_EXACT_CONTRACT_BODY } from "@outer/gate/contracts/contract-rule"
import {
  FleetFactAuthorPolicyRefSchema,
  FleetFactEntitlementRefSchema,
  FleetFactJsonValueSchema,
  FleetFactRefSchema,
  FleetFactRetentionPolicyRefSchema,
} from "@outer/gate/contracts/fleet-fact"
import { ContextIdentityRefSchema } from "@outer/gate/contracts/context-identity"
import { OwnerPrincipalRefSchema } from "@outer/gate/contracts/owner-principal"
import { Schema } from "effect"

const JournalSha256Schema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)

export function journalRecordSchemaVersion(kind: string, version: number) {
  return `${kind}.v${version}`
}

const JournalRestrictedSpaceIdSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(256),
)

export const JournalRestrictedDisclosureSchema = Schema.Struct({
  restrictedTo: Schema.Array(JournalRestrictedSpaceIdSchema).check(
    Schema.isMinLength(1),
    Schema.makeFilter((spaceIds) =>
      spaceIds.every(
        (spaceId, index) => index === 0 || spaceIds[index - 1]! < spaceId,
      )
        ? undefined
        : "A restricted disclosure names each Space once, in sorted order.",
    ),
  ),
})
export type JournalRestrictedDisclosure = Schema.Schema.Type<
  typeof JournalRestrictedDisclosureSchema
>

export const JournalDisclosureClassSchema = Schema.Union([
  Schema.Literal("private"),
  JournalRestrictedDisclosureSchema,
])
export type JournalDisclosureClass = Schema.Schema.Type<
  typeof JournalDisclosureClassSchema
>

export function journalDisclosureRestriction(
  disclosure: JournalDisclosureClass,
): ReadonlyArray<string> {
  return disclosure === "private" ? [] : disclosure.restrictedTo
}

export const JournalActorSchema = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("person"),
    person: ContextIdentityRefSchema,
  }),
  Schema.Struct({
    kind: Schema.Literal("runtime"),
    for: OwnerPrincipalRefSchema,
  }),
])
export type JournalActor = Schema.Schema.Type<typeof JournalActorSchema>

export const JournalPolicyBindingSchema = Schema.Struct({
  lawFrontierDigest: JournalSha256Schema,
  authorPolicy: FleetFactAuthorPolicyRefSchema,
  entitlement: FleetFactEntitlementRefSchema,
  retention: FleetFactRetentionPolicyRefSchema,
}).check(
  Schema.makeFilter((binding) =>
    binding.authorPolicy.lawFrontierDigest !== binding.lawFrontierDigest ||
    binding.entitlement.lawFrontierDigest !== binding.lawFrontierDigest
      ? "A policy binding must hold one law revision across its author policy and entitlement."
      : undefined,
  ),
)
export type JournalPolicyBinding = Schema.Schema.Type<
  typeof JournalPolicyBindingSchema
>

export const decodeJournalPolicyBinding = Schema.decodeUnknownEffect(
  JournalPolicyBindingSchema,
  { onExcessProperty: "error" },
)

export const JournalBindingRefSchema = Schema.Struct({
  bindingDigest: JournalSha256Schema,
  introducedBy: FleetFactRefSchema,
})
export type JournalBindingRef = Schema.Schema.Type<
  typeof JournalBindingRefSchema
>

export const JournalCommandIdentitySchema = Schema.Struct({
  commandId: JournalSha256Schema,
  idempotencyKey: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(256),
  ),
  inputDigest: JournalSha256Schema,
  inputKey: Schema.optionalKey(JournalSha256Schema),
})
export type JournalCommandIdentity = Schema.Schema.Type<
  typeof JournalCommandIdentitySchema
>

export const JournalChangeSchema = Schema.Struct({
  ref: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
  from: Schema.NullOr(JournalSha256Schema),
  to: JournalSha256Schema,
})
export type JournalChange = Schema.Schema.Type<typeof JournalChangeSchema>

export const JournalSeatSchema = Schema.Struct({
  epoch: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  recoveryGeneration: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  seatFact: FleetFactRefSchema,
  position: Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)),
  previous: Schema.NullOr(FleetFactRefSchema),
}).check(
  Schema.makeFilter((seat) =>
    (seat.position === 1) === (seat.previous === null)
      ? undefined
      : "Only the first entry of a seated stream has no previous entry.",
  ),
)
export type JournalSeat = Schema.Schema.Type<typeof JournalSeatSchema>

export const JournalEntryBodySchema = Schema.Struct({
  command: JournalCommandIdentitySchema,
  author: JournalActorSchema,
  binding: JournalBindingRefSchema,
  changes: Schema.Array(JournalChangeSchema),
  content: Schema.Array(JournalSha256Schema),
  disclosure: JournalDisclosureClassSchema,
  seat: Schema.optionalKey(JournalSeatSchema),
  value: FleetFactJsonValueSchema,
  valueRef: Schema.optionalKey(JournalSha256Schema),
}).check(
  Schema.makeFilter((body) =>
    body.valueRef === undefined || body.value === null
      ? undefined
      : "A referenced Journal value must not also be carried inline.",
  ),
)
export type JournalEntryBody = Schema.Schema.Type<typeof JournalEntryBodySchema>

export const decodeJournalEntryBody = Schema.decodeUnknownEffect(
  JournalEntryBodySchema,
  { onExcessProperty: "error" },
)

export const JournalContentObjectSchema = Schema.Struct({
  digest: JournalSha256Schema,
  nonce: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/u)),
  value: FleetFactJsonValueSchema,
}).annotate(KEPT_EXACT_CONTRACT_BODY)
export type JournalContentObject = Schema.Schema.Type<
  typeof JournalContentObjectSchema
>

export const decodeJournalContentObject = Schema.decodeUnknownEffect(
  JournalContentObjectSchema,
  { onExcessProperty: "error" },
)
