import {
  type OuterComposerQueryInput,
  type OuterEvidenceAddress,
  type OuterIntakeInput,
  OuterIntakeInputSchema,
  OuterInteractionListResultSchema,
  OuterInteractionProjectionSchema,
} from "@outer/sdk/apps"
import { Result, Schema } from "effect"
import { companionClientError } from "#errors"
import {
  COMPANION_APP_SCOPES,
  COMPANION_OPTIONAL_APP_SCOPES,
  type CompanionCreateSpaceInput,
  type CompanionInteractionReplyInput,
  type CompanionPageInput,
} from "#protocol"

const NonEmptyStringSchema = Schema.Trim.check(Schema.isMinLength(1))
const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown)
const PositiveIntegerSchema = Schema.Number.check(
  Schema.isFinite(),
  Schema.isInt(),
  Schema.isGreaterThanOrEqualTo(1),
)
const OptionalMetadataSchema = Schema.optional(JsonRecordSchema)
const OptionalNonEmptyStringSchema = Schema.optional(NonEmptyStringSchema)

export const CompanionAppScopeSchema = Schema.Literals([
  ...COMPANION_APP_SCOPES,
  ...COMPANION_OPTIONAL_APP_SCOPES,
])

export const CompanionCreateSpaceInputSchema = Schema.Struct({
  slug: OptionalNonEmptyStringSchema,
  displayName: OptionalNonEmptyStringSchema,
  name: OptionalNonEmptyStringSchema,
  description: Schema.optional(Schema.NullOr(Schema.String)),
  spaceAvatar: Schema.optional(Schema.NullOr(Schema.String)),
  spaceColor: Schema.optional(Schema.NullOr(Schema.String)),
  workspaceMode: Schema.optional(
    Schema.Literals(["shared", "isolated", "hybrid"]),
  ),
})

export const CompanionPageInputSchema = Schema.Struct({
  limit: Schema.optional(PositiveIntegerSchema),
  cursor: OptionalNonEmptyStringSchema,
})

export const CompanionTaskViewedInputSchema = Schema.Struct({
  viewedAt: OptionalNonEmptyStringSchema,
  metadata: OptionalMetadataSchema,
})

export const CompanionTaskRenameInputSchema = Schema.Struct({
  title: Schema.NullOr(NonEmptyStringSchema),
  recordedAt: OptionalNonEmptyStringSchema,
  metadata: OptionalMetadataSchema,
})

export const CompanionTaskArchiveInputSchema = Schema.Struct({
  archivedAt: OptionalNonEmptyStringSchema,
  metadata: OptionalMetadataSchema,
})

export const CompanionTaskUnarchiveInputSchema = Schema.Struct({
  archivedAt: NonEmptyStringSchema,
  unarchivedAt: OptionalNonEmptyStringSchema,
  metadata: OptionalMetadataSchema,
})

export const CompanionTaskCancelInputSchema = Schema.Struct({
  reason: OptionalNonEmptyStringSchema,
})

export const CompanionEvidenceAddressSchema = Schema.Struct({
  rootId: NonEmptyStringSchema,
  taskId: NonEmptyStringSchema,
  evidenceId: NonEmptyStringSchema,
})

export const CompanionComposerQueryInputSchema = Schema.Struct({
  spaceSlug: NonEmptyStringSchema,
  rootId: OptionalNonEmptyStringSchema,
  query: Schema.String,
  limit: Schema.optional(PositiveIntegerSchema),
})

export const CompanionInteractionReplyInputSchema = Schema.Union([
  Schema.Struct({
    requestId: NonEmptyStringSchema,
    values: Schema.Record(Schema.String, Schema.Unknown),
  }),
  Schema.Struct({
    kind: Schema.Literal("permission"),
    requestId: NonEmptyStringSchema,
    optionId: NonEmptyStringSchema,
    message: Schema.optional(Schema.String),
  }),
  Schema.Struct({
    kind: Schema.Literal("elicitation"),
    requestId: NonEmptyStringSchema,
    decision: Schema.Literals(["submit", "decline", "cancel"]),
    content: OptionalMetadataSchema,
    message: Schema.optional(Schema.String),
    meta: Schema.optional(Schema.Unknown),
  }),
])

export const CompanionInteractionProjectionSchema =
  OuterInteractionProjectionSchema
export const CompanionInteractionListResultSchema =
  OuterInteractionListResultSchema

export const CompanionIntakeInputSchema = OuterIntakeInputSchema

const decodeOptions = { onExcessProperty: "error" } as const

function decodeInput<Result>(decode: () => Result): Result {
  try {
    return decode()
  } catch {
    throw companionClientError("invalid_input")
  }
}

function decodeOutput<Result>(decode: () => Result): Result {
  try {
    return decode()
  } catch {
    throw companionClientError("schema_or_version_incompatible")
  }
}

export function decodeCompanionIdentifier(input: unknown): string {
  const decoded = Schema.decodeUnknownResult(NonEmptyStringSchema)(input)
  if (Result.isFailure(decoded)) throw companionClientError("invalid_input")
  return decoded.success
}

export function decodeCompanionCreateSpaceInput(
  input: unknown,
): CompanionCreateSpaceInput {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionCreateSpaceInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionPageInput(input: unknown): CompanionPageInput {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionPageInputSchema)(input, decodeOptions),
  )
}

export function decodeCompanionTaskViewedInput(input: unknown) {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionTaskViewedInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionTaskRenameInput(input: unknown) {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionTaskRenameInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionTaskArchiveInput(input: unknown) {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionTaskArchiveInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionTaskUnarchiveInput(input: unknown) {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionTaskUnarchiveInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionTaskCancelInput(input: unknown) {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionTaskCancelInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionEvidenceAddress(
  input: unknown,
): OuterEvidenceAddress {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionEvidenceAddressSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionComposerQueryInput(
  input: unknown,
): OuterComposerQueryInput {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionComposerQueryInputSchema)(
      input,
      decodeOptions,
    ),
  )
}

export function decodeCompanionInteractionReplyInput(
  input: unknown,
): CompanionInteractionReplyInput {
  // SAFETY: The schema output is the public readonly interaction-reply contract; this assertion restores its exported nominal view.
  return decodeInput(
    () =>
      Schema.decodeUnknownSync(CompanionInteractionReplyInputSchema)(
        input,
        decodeOptions,
      ) as CompanionInteractionReplyInput,
  )
}

export function decodeCompanionInteractionListResult(input: unknown) {
  return decodeOutput(() =>
    Schema.decodeUnknownSync(CompanionInteractionListResultSchema)(input),
  )
}

export function decodeCompanionIntakeInput(input: unknown): OuterIntakeInput {
  return decodeInput(() =>
    Schema.decodeUnknownSync(CompanionIntakeInputSchema)(input, decodeOptions),
  )
}

export const CompanionUnknownRecordSchema = Schema.Record(
  Schema.String,
  Schema.Unknown,
)
export type CompanionUnknownRecord = Schema.Schema.Type<
  typeof CompanionUnknownRecordSchema
>
export const CompanionPlainValueSchema = Schema.Unknown
export type CompanionPlainValue = Schema.Schema.Type<
  typeof CompanionPlainValueSchema
>
