import { Schema } from "effect"
import { FleetCertifiedComputerAuthorIdentitySchema } from "@outer/gate/contracts/fleet-roster"

export const FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION =
  "fleet-computer-author-law-binding.v1" as const
const LawBindingDigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
export const FleetComputerAuthorLawBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(
    FLEET_COMPUTER_AUTHOR_LAW_BINDING_SCHEMA_VERSION,
  ),
  identity: FleetCertifiedComputerAuthorIdentitySchema,
  sourceLawFrontierDigest: LawBindingDigestSchema,
  sourceFrontierId: LawBindingDigestSchema,
  sourceIdentityFactId: LawBindingDigestSchema,
  lawFrontierDigest: LawBindingDigestSchema,
  boundAt: Schema.String,
  certifyingKeyId: Schema.String,
})
export type FleetComputerAuthorLawBinding = Schema.Schema.Type<
  typeof FleetComputerAuthorLawBindingSchema
>
export const decodeFleetComputerAuthorLawBinding = Schema.decodeUnknownEffect(
  FleetComputerAuthorLawBindingSchema,
)
