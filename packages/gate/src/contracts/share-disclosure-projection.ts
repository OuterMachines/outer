import { Schema } from "effect"

const ShareDisclosureProjectionNonEmptyStringSchema = Schema.Trim.check(
  Schema.isMinLength(1),
)
const ShareDisclosureIsoTimestampSchema =
  ShareDisclosureProjectionNonEmptyStringSchema.check(
    Schema.makeFilter((value) => {
      const milliseconds = Date.parse(value)
      return Number.isNaN(milliseconds) ||
        new Date(milliseconds).toISOString() !== value
        ? "Expected a canonical UTC ISO timestamp."
        : undefined
    }),
  )
export const ShareDisclosureVerificationSchema = Schema.Literals([
  "unverified",
  "verified",
  "failed",
])
export type ShareDisclosureVerification = Schema.Schema.Type<
  typeof ShareDisclosureVerificationSchema
>

export const SHARE_DISCLOSURE_NARRATIVE_KINDS = [
  "attempt_started",
  "attempt_completed",
  "task_output_recorded",
  "artifact_produced",
  "wait_registered",
  "cancellation_requested",
  "settlement_recorded",
] as const

export const ShareDisclosureNarrativeItemSchema = Schema.Struct({
  occurredAt: ShareDisclosureIsoTimestampSchema,
  kind: Schema.Literals(SHARE_DISCLOSURE_NARRATIVE_KINDS),
  text: ShareDisclosureProjectionNonEmptyStringSchema,
  verification: ShareDisclosureVerificationSchema,
})
export type ShareDisclosureNarrativeItem = Schema.Codec.Encoded<
  typeof ShareDisclosureNarrativeItemSchema
>
