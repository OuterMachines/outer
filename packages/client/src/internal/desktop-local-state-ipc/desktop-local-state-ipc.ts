import {
  OuterClientAppearanceCompareAndSetResultSchema,
  OuterClientAppearanceCompareAndSetSchema,
  OuterClientAppearanceCorruptionResetResultSchema,
  OuterClientAppearanceReadResultSchema,
  OuterClientLocalStateFailureSchema,
} from "#local-state-host"
import { UserThemeProfileIdSchema } from "@outer/design-contract"
import { Schema } from "effect"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const DesktopClientAppearanceSnapshotSchema = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeSafeIntegerSchema,
  value: OuterClientAppearanceReadResultSchema,
})
export type DesktopClientAppearanceSnapshot = Schema.Schema.Type<
  typeof DesktopClientAppearanceSnapshotSchema
>

export const DesktopClientAppearanceChangeSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("change"),
  sequence: NonNegativeSafeIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(1),
  ),
  value: OuterClientAppearanceReadResultSchema,
})
export type DesktopClientAppearanceChange = Schema.Schema.Type<
  typeof DesktopClientAppearanceChangeSchema
>

export const DesktopClientAppearanceLiveFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("failure"),
  failure: OuterClientLocalStateFailureSchema,
})
export const DesktopClientAppearanceLiveEventSchema = Schema.Union([
  DesktopClientAppearanceChangeSchema,
  DesktopClientAppearanceLiveFailureSchema,
])
export type DesktopClientAppearanceLiveEvent = Schema.Schema.Type<
  typeof DesktopClientAppearanceLiveEventSchema
>

export const DesktopClientAppearanceInstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  installed: Schema.Literal(true),
})

export const DesktopClientAppearanceFailureSchema =
  OuterClientLocalStateFailureSchema
export const DesktopClientAppearanceCompareAndSetInputSchema =
  OuterClientAppearanceCompareAndSetSchema
export const DesktopClientAppearanceCompareAndSetOutputSchema =
  OuterClientAppearanceCompareAndSetResultSchema
export const DesktopClientAppearanceResetOutputSchema =
  OuterClientAppearanceCorruptionResetResultSchema
export const DesktopClientAppearanceProfileIdSchema = UserThemeProfileIdSchema

const FailureResponseSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("failure"),
  failure: OuterClientLocalStateFailureSchema,
})

export const DesktopClientAppearanceReadResponseSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("success"),
    value: OuterClientAppearanceReadResultSchema,
  }),
  FailureResponseSchema,
])
export const DesktopClientAppearanceCompareAndSetResponseSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("success"),
    value: OuterClientAppearanceCompareAndSetResultSchema,
  }),
  FailureResponseSchema,
])
export const DesktopClientAppearanceResetResponseSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("success"),
    value: OuterClientAppearanceCorruptionResetResultSchema,
  }),
  FailureResponseSchema,
])
export const DesktopClientAppearanceProfileIdResponseSchema = Schema.Union([
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("success"),
    value: UserThemeProfileIdSchema,
  }),
  FailureResponseSchema,
])

export const ClientLocalStateHostIpc = Object.freeze({
  read: "outer:client-local-state:read",
  compareAndSet: "outer:client-local-state:compare-and-set",
  resetCorrupt: "outer:client-local-state:reset-corrupt",
  allocateProfileId: "outer:client-local-state:allocate-profile-id",
  snapshot: "outer:client-local-state:snapshot",
  changed: "outer:client-local-state:changed",
  installed: "outer:client-local-state:installed",
  uninstalled: "outer:client-local-state:uninstalled",
})
