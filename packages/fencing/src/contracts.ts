import { Effect, Schema } from "effect"

export const SEAT_DECISION_BINDING_SCHEMA_VERSION =
  "outer.seat-decision-binding.v1" as const

export const FencingCanonicalIdentitySchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.isPattern(/^[a-z][a-z0-9]*(?:[._:/-][a-z0-9]+)*$/u),
)
export const FencingObjectReferenceSchema = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(512),
  Schema.isPattern(/^[a-z0-9][a-z0-9]*(?:[._:/-][a-z0-9]+)*$/u),
)
export const FencingSha256DigestSchema = Schema.String.check(
  Schema.isPattern(/^sha256:[a-f0-9]{64}$/u),
)
export const RecoveryGenerationSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
export const SeatEpochSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)
export const DecisionRevisionSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.makeFilter((value) =>
    Number.isSafeInteger(value) ? undefined : "Expected a safe integer.",
  ),
)

export const AuthorStreamHeadSchema = Schema.Struct({
  streamId: FencingCanonicalIdentitySchema,
  authorRef: FencingCanonicalIdentitySchema,
  sequence: DecisionRevisionSchema,
  factRef: Schema.NullOr(FencingSha256DigestSchema),
}).check(
  Schema.makeFilter((head) =>
    (head.sequence === 0) === (head.factRef === null)
      ? undefined
      : "Only an empty author stream may omit its fact reference.",
  ),
)
export type AuthorStreamHead = Schema.Schema.Type<typeof AuthorStreamHeadSchema>

export const SeatDecisionBindingSchema = Schema.Struct({
  schemaVersion: Schema.Literal(SEAT_DECISION_BINDING_SCHEMA_VERSION),
  objectRef: FencingObjectReferenceSchema,
  recoveryGeneration: RecoveryGenerationSchema,
  seatEpoch: SeatEpochSchema,
  authorStreamHead: AuthorStreamHeadSchema,
  idempotencyIdentity: FencingCanonicalIdentitySchema,
})
export type SeatDecisionBinding = Schema.Schema.Type<
  typeof SeatDecisionBindingSchema
>

export const EnrolledConsequentialSinkSchema = Schema.Literals([
  "task_responsibility_graph_ledger",
  "space_law_repository",
  "folder_all_heads_compare_and_swap",
  "attempt_admission",
  "later_attempt_admission",
  "runtime_pack_grant_broker",
  "host_pause_resolution_consumption",
])
export type EnrolledConsequentialSink = Schema.Schema.Type<
  typeof EnrolledConsequentialSinkSchema
>

export const EnrolledConsequentialSinkRosterSchema = Schema.Struct({
  sinks: Schema.Tuple([
    Schema.Literal("task_responsibility_graph_ledger"),
    Schema.Literal("space_law_repository"),
    Schema.Literal("folder_all_heads_compare_and_swap"),
    Schema.Literal("attempt_admission"),
    Schema.Literal("later_attempt_admission"),
    Schema.Literal("runtime_pack_grant_broker"),
    Schema.Literal("host_pause_resolution_consumption"),
  ]),
})
export type EnrolledConsequentialSinkRoster = Schema.Schema.Type<
  typeof EnrolledConsequentialSinkRosterSchema
>

export const ENROLLED_CONSEQUENTIAL_SINKS = Object.freeze({
  sinks: Object.freeze([
    "task_responsibility_graph_ledger",
    "space_law_repository",
    "folder_all_heads_compare_and_swap",
    "attempt_admission",
    "later_attempt_admission",
    "runtime_pack_grant_broker",
    "host_pause_resolution_consumption",
  ]),
} as const satisfies EnrolledConsequentialSinkRoster)

export class FencingContractError extends Schema.TaggedError<FencingContractError>()(
  "FencingContractError",
  {
    code: Schema.Literals([
      "invalid_enrolled_sink_roster",
      "invalid_seat_decision_binding",
    ]),
    message: Schema.String,
    cause: Schema.optional(Schema.Unknown),
  },
) {}

export const decodeSeatDecisionBinding = (input: unknown) =>
  Schema.decodeUnknownEffect(SeatDecisionBindingSchema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.mapError(
      (cause) =>
        new FencingContractError({
          code: "invalid_seat_decision_binding",
          message: "The seat-decision binding is invalid.",
          cause,
        }),
    ),
  )

export const decodeEnrolledConsequentialSinkRoster = (input: unknown) =>
  Schema.decodeUnknownEffect(EnrolledConsequentialSinkRosterSchema, {
    onExcessProperty: "error",
  })(input).pipe(
    Effect.mapError(
      (cause) =>
        new FencingContractError({
          code: "invalid_enrolled_sink_roster",
          message: "The enrolled consequential-sink roster is invalid.",
          cause,
        }),
    ),
  )
