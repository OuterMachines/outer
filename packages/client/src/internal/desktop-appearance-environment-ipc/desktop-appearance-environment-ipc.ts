import { Schema } from "effect"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const DesktopClientNativeAppearanceEnvironmentV1Schema = Schema.Struct({
  version: Schema.Literal(1),
  systemAppearance: Schema.Literals(["light", "dark"]),
  reducedTransparencySystem: Schema.Literals(["reduced", "not-reduced"]),
})
export type DesktopClientNativeAppearanceEnvironmentV1 = Schema.Schema.Type<
  typeof DesktopClientNativeAppearanceEnvironmentV1Schema
>

export const DesktopClientAppearanceEnvironmentSnapshotSchema = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeSafeIntegerSchema,
  value: DesktopClientNativeAppearanceEnvironmentV1Schema,
})
export type DesktopClientAppearanceEnvironmentSnapshot = Schema.Schema.Type<
  typeof DesktopClientAppearanceEnvironmentSnapshotSchema
>

export const DesktopClientAppearanceEnvironmentChangeSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("change"),
  sequence: NonNegativeSafeIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(1),
  ),
  value: DesktopClientNativeAppearanceEnvironmentV1Schema,
})
export type DesktopClientAppearanceEnvironmentChange = Schema.Schema.Type<
  typeof DesktopClientAppearanceEnvironmentChangeSchema
>

export const DesktopClientAppearanceEnvironmentUnavailableSchema =
  Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("unavailable"),
    redacted: Schema.Literal(true),
  })
export const DesktopClientAppearanceEnvironmentLiveEventSchema = Schema.Union([
  DesktopClientAppearanceEnvironmentChangeSchema,
  DesktopClientAppearanceEnvironmentUnavailableSchema,
])
export type DesktopClientAppearanceEnvironmentLiveEvent = Schema.Schema.Type<
  typeof DesktopClientAppearanceEnvironmentLiveEventSchema
>

export const DesktopClientAppearanceEnvironmentInstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  installed: Schema.Literal(true),
})

export const DesktopClientAppearanceEnvironmentUninstalledSchema =
  Schema.Struct({
    version: Schema.Literal(1),
    uninstalled: Schema.Literal(true),
  })

export const ClientAppearanceEnvironmentIpc = Object.freeze({
  snapshot: "outer:client-appearance-environment:snapshot",
  changed: "outer:client-appearance-environment:changed",
  installed: "outer:client-appearance-environment:installed",
  uninstalled: "outer:client-appearance-environment:uninstalled",
})
