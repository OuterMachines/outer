import { Schema } from "effect"

const NonNegativeSafeIntegerSchema = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(0),
  Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER),
)

export const DesktopClientApplicationActivityValueSchema = Schema.Struct({
  version: Schema.Literal(1),
  active: Schema.Boolean,
})
export type DesktopClientApplicationActivityValue = Schema.Schema.Type<
  typeof DesktopClientApplicationActivityValueSchema
>

export const DesktopClientFocusValueSchema = Schema.Struct({
  version: Schema.Literal(1),
  focused: Schema.Boolean,
})
export type DesktopClientFocusValue = Schema.Schema.Type<
  typeof DesktopClientFocusValueSchema
>

export const DesktopClientApplicationActivitySnapshotSchema = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeSafeIntegerSchema,
  value: DesktopClientApplicationActivityValueSchema,
})
export type DesktopClientApplicationActivitySnapshot = Schema.Schema.Type<
  typeof DesktopClientApplicationActivitySnapshotSchema
>

export const DesktopClientFocusSnapshotSchema = Schema.Struct({
  version: Schema.Literal(1),
  sequence: NonNegativeSafeIntegerSchema,
  value: DesktopClientFocusValueSchema,
})
export type DesktopClientFocusSnapshot = Schema.Schema.Type<
  typeof DesktopClientFocusSnapshotSchema
>

export const DesktopClientApplicationActivityChangeSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("change"),
  sequence: NonNegativeSafeIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(1),
  ),
  value: DesktopClientApplicationActivityValueSchema,
})
export type DesktopClientApplicationActivityChange = Schema.Schema.Type<
  typeof DesktopClientApplicationActivityChangeSchema
>

export const DesktopClientFocusChangeSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("change"),
  sequence: NonNegativeSafeIntegerSchema.check(
    Schema.isGreaterThanOrEqualTo(1),
  ),
  value: DesktopClientFocusValueSchema,
})
export type DesktopClientFocusChange = Schema.Schema.Type<
  typeof DesktopClientFocusChangeSchema
>

export const DesktopClientApplicationActivityUnavailableSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("unavailable"),
  redacted: Schema.Literal(true),
})
export const DesktopClientApplicationActivityLiveEventSchema = Schema.Union([
  DesktopClientApplicationActivityChangeSchema,
  DesktopClientApplicationActivityUnavailableSchema,
])
export type DesktopClientApplicationActivityLiveEvent = Schema.Schema.Type<
  typeof DesktopClientApplicationActivityLiveEventSchema
>

export const DesktopClientFocusUnavailableSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("unavailable"),
  redacted: Schema.Literal(true),
})
export const DesktopClientFocusLiveEventSchema = Schema.Union([
  DesktopClientFocusChangeSchema,
  DesktopClientFocusUnavailableSchema,
])
export type DesktopClientFocusLiveEvent = Schema.Schema.Type<
  typeof DesktopClientFocusLiveEventSchema
>

export const DesktopClientApplicationActivityInstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  installed: Schema.Literal(true),
})
export const DesktopClientApplicationActivityUninstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  uninstalled: Schema.Literal(true),
})
export const DesktopClientFocusInstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  installed: Schema.Literal(true),
})
export const DesktopClientFocusUninstalledSchema = Schema.Struct({
  version: Schema.Literal(1),
  uninstalled: Schema.Literal(true),
})

export const ClientWindowEnvironmentIpc = Object.freeze({
  activitySnapshot: "outer:client-window-environment:activity:snapshot",
  activityChanged: "outer:client-window-environment:activity:changed",
  activityInstalled: "outer:client-window-environment:activity:installed",
  activityUninstalled: "outer:client-window-environment:activity:uninstalled",
  focusSnapshot: "outer:client-window-environment:focus:snapshot",
  focusChanged: "outer:client-window-environment:focus:changed",
  focusInstalled: "outer:client-window-environment:focus:installed",
  focusUninstalled: "outer:client-window-environment:focus:uninstalled",
})
