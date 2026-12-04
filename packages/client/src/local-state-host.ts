import type { UserThemeProfileId } from "@outer/design-contract"
import {
  PresentationPreferencesSchema,
  ThemeLibrarySchema,
  ThemeSelectionSchema,
} from "@outer/design-contract"
import { Context, Effect, Schema, Stream } from "effect"

const PositiveSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const OuterClientAppearanceDocumentV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  revision: PositiveSafeIntegerSchema,
  themeLibrary: ThemeLibrarySchema,
  themeSelection: ThemeSelectionSchema,
  presentationPreferences: PresentationPreferencesSchema,
})
export type OuterClientAppearanceDocumentV1 = Schema.Schema.Type<
  typeof OuterClientAppearanceDocumentV1Schema
>

const AppearanceAbsentSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("absent"),
})
const AppearancePresentSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("present"),
  document: OuterClientAppearanceDocumentV1Schema,
})
const AppearanceCorruptSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("corrupt"),
  redacted: Schema.Literal(true),
})

export const OuterClientAppearanceReadResultSchema = Schema.Union([
  AppearanceAbsentSchema,
  AppearancePresentSchema,
  AppearanceCorruptSchema,
])
export type OuterClientAppearanceReadResult = Schema.Schema.Type<
  typeof OuterClientAppearanceReadResultSchema
>

const AppearanceExpectedSchema = Schema.Union([
  AppearanceAbsentSchema,
  AppearancePresentSchema,
])

export const OuterClientAppearanceCompareAndSetSchema = Schema.Struct({
  version: Schema.Literal(1),
  expected: AppearanceExpectedSchema,
  next: OuterClientAppearanceDocumentV1Schema,
})
export type OuterClientAppearanceCompareAndSet = Schema.Schema.Type<
  typeof OuterClientAppearanceCompareAndSetSchema
>

const AppearanceConflictSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("conflict"),
  redacted: Schema.Literal(true),
})
const AppearanceCommittedSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("committed"),
  document: OuterClientAppearanceDocumentV1Schema,
})

export const OuterClientAppearanceCompareAndSetResultSchema = Schema.Union([
  AppearanceCommittedSchema,
  AppearanceConflictSchema,
])
export type OuterClientAppearanceCompareAndSetResult = Schema.Schema.Type<
  typeof OuterClientAppearanceCompareAndSetResultSchema
>

const AppearanceResetSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("reset"),
})

export const OuterClientAppearanceCorruptionResetResultSchema = Schema.Union([
  AppearanceResetSchema,
  AppearanceConflictSchema,
])
export type OuterClientAppearanceCorruptionResetResult = Schema.Schema.Type<
  typeof OuterClientAppearanceCorruptionResetResultSchema
>

export const OuterClientLocalStateFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("local-state-host-failure"),
  operation: Schema.Literals([
    "read",
    "compare-and-set",
    "changes",
    "reset-corrupt",
    "allocate-profile-id",
  ]),
  reason: Schema.Literals([
    "unavailable",
    "permission-denied",
    "quota-exceeded",
    "io-failed",
    "document-too-large",
    "revision-exhausted",
    "source-completed",
    "uuid-unavailable",
  ]),
  redacted: Schema.Literal(true),
})
export type OuterClientLocalStateFailure = Schema.Schema.Type<
  typeof OuterClientLocalStateFailureSchema
>

export interface OuterClientLocalStateHostService {
  readonly readAppearance: Effect.Effect<
    OuterClientAppearanceReadResult,
    OuterClientLocalStateFailure
  >
  readonly compareAndSetAppearance: (
    input: OuterClientAppearanceCompareAndSet,
  ) => Effect.Effect<
    OuterClientAppearanceCompareAndSetResult,
    OuterClientLocalStateFailure
  >
  readonly appearanceChanges: Stream.Stream<
    OuterClientAppearanceReadResult,
    OuterClientLocalStateFailure
  >
  readonly resetCorruptAppearance: Effect.Effect<
    OuterClientAppearanceCorruptionResetResult,
    OuterClientLocalStateFailure
  >
  readonly allocateThemeProfileId: Effect.Effect<
    UserThemeProfileId,
    OuterClientLocalStateFailure
  >
}

export class OuterClientLocalStateHost extends Context.Service<
  OuterClientLocalStateHost,
  OuterClientLocalStateHostService
>()("@outer/client/local-state-host/OuterClientLocalStateHost") {}
