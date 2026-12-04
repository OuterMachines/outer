import { Schema, type SchemaAST } from "effect"

const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThan(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)
const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

const diagnostic = <Operation extends string>(operation: Operation) =>
  Schema.Struct({
    operation: Schema.Literal(operation),
    latestBeforeClose: Schema.NullOr(
      Schema.Struct({
        sequence: PositiveSafeIntegerSchema,
        redacted: Schema.Literal(true),
      }),
    ),
    replacementCount: NonNegativeSafeIntegerSchema,
    clearedAfterClose: Schema.Boolean,
  })

const OuterClientHostSessionDiagnosticsSchema = Schema.Tuple([
  diagnostic("server-readiness"),
  diagnostic("runtime-readiness"),
  diagnostic("authentication"),
  diagnostic("connectivity"),
  diagnostic("activity"),
  diagnostic("focus"),
])

export const OuterClientHostSessionBrowserStateSchema = Schema.Struct({
  version: Schema.Literal(1),
  phase: Schema.Literals([
    "starting",
    "authentication-required",
    "ready",
    "failed",
    "released",
  ]),
  physicalSessionAcquired: Schema.Boolean,
  identityInstalled: Schema.Boolean,
  hostDriverSupervised: Schema.Boolean,
  serverReadinessObserved: Schema.Boolean,
  runtimeReadinessObserved: Schema.Boolean,
  authenticationRequiredObserved: Schema.Boolean,
  accountAdmittedObserved: Schema.Boolean,
  activityObserved: Schema.Boolean,
  focusObserved: Schema.Boolean,
  predecessorFenced: Schema.Boolean,
  ownersDisposed: Schema.Boolean,
  diagnostics: Schema.NullOr(OuterClientHostSessionDiagnosticsSchema),
})
export type OuterClientHostSessionBrowserState = Schema.Schema.Type<
  typeof OuterClientHostSessionBrowserStateSchema
>

export const OuterClientHostSessionEntrySettlementSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    status: Schema.Literal("success"),
  }),
  Schema.Struct({
    version: Schema.Literal(1),
    status: Schema.Literal("failed"),
    failure: Schema.Literal(
      "Client host session lifecycle failed; details redacted.",
    ),
  }),
])
export type OuterClientHostSessionEntrySettlement = Schema.Schema.Type<
  typeof OuterClientHostSessionEntrySettlementSchema
>

const strictDecodeOptions: SchemaAST.ParseOptions = {
  onExcessProperty: "error",
}

export const decodeOuterClientHostSessionDiagnostics = Schema.decodeUnknownSync(
  OuterClientHostSessionDiagnosticsSchema,
  strictDecodeOptions,
)

export const encodeOuterClientHostSessionBrowserState = Schema.encodeSync(
  Schema.fromJsonString(OuterClientHostSessionBrowserStateSchema),
  strictDecodeOptions,
)
