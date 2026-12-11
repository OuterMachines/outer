import { clearSpaceThreadMemoryCaches } from "#internal/space-thread"
import { forgetSpaceThreadOutbox } from "#internal/space-thread-outbox"
import {
  Action,
  Resource,
  type ResourceObserverPublisher,
} from "@outer/constellation"
import { Context, Effect, Schema, type Scope } from "effect"

import {
  AppSettingsGeneralPatchSchema,
  AppSettingsRecordSchema,
  appSettingsUnavailable,
  OuterClientAppSettingsUnavailable,
  type AppSettingsGeneralPatch,
  type AppSettingsRecordEncoded,
} from "#internal/app-settings-contract"

export {
  appSettingsUnavailable,
  OuterClientAppSettingsUnavailable,
} from "#internal/app-settings-contract"

const AppSettingsUpdateStepSchema = Schema.Literals(["check", "install"])
export type AppSettingsUpdateStep = typeof AppSettingsUpdateStepSchema.Type

const AppSettingsCommandLineStepSchema = Schema.Literals(["install", "remove"])
export type AppSettingsCommandLineStep =
  typeof AppSettingsCommandLineStepSchema.Type

export interface OuterClientAppSettingsService {
  /**
   * Publishes the record into the observer and stays open until the
   * observer's Scope closes; an observation that completes is a defect.
   */
  readonly observe: (input: {
    readonly publish: ResourceObserverPublisher<AppSettingsRecordEncoded>
  }) => Effect.Effect<void, OuterClientAppSettingsUnavailable, Scope.Scope>
  readonly updateGeneral: (input: {
    readonly patch: AppSettingsGeneralPatch
  }) => Effect.Effect<void, OuterClientAppSettingsUnavailable>
  readonly runUpdate: (input: {
    readonly step: AppSettingsUpdateStep
  }) => Effect.Effect<void, OuterClientAppSettingsUnavailable>
  readonly changeCommandLine: (input: {
    readonly step: AppSettingsCommandLineStep
  }) => Effect.Effect<void, OuterClientAppSettingsUnavailable>
  readonly resetData: Effect.Effect<void, OuterClientAppSettingsUnavailable>
  readonly signOut: Effect.Effect<void, OuterClientAppSettingsUnavailable>
}

export class OuterClientAppSettings extends Context.Service<
  OuterClientAppSettings,
  OuterClientAppSettingsService
>()("@outer/client/internal/OuterClientAppSettings") {}

const OuterAppSettingsResourceInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})

const APP_SETTINGS_KEY = "app" as const

export const OuterAppSettingsResource = Resource.define({
  id: "outer.app-settings.record",
  input: OuterAppSettingsResourceInputSchema,
  value: AppSettingsRecordSchema,
  failure: OuterClientAppSettingsUnavailable,
  requires: [OuterClientAppSettings] as const,
  // One record per client, so one key.
  key: {
    codec: Schema.Literal(APP_SETTINGS_KEY),
    select: () => APP_SETTINGS_KEY,
  },
  mode: "observer",
  refreshOn: "none",
  acquire: (input: {
    readonly input: typeof OuterAppSettingsResourceInputSchema.Type
    readonly key: typeof APP_SETTINGS_KEY
    readonly publish: ResourceObserverPublisher<AppSettingsRecordEncoded>
  }): Effect.Effect<
    void,
    OuterClientAppSettingsUnavailable,
    OuterClientAppSettings | Scope.Scope
  > =>
    Effect.gen(function* () {
      const settings = yield* OuterClientAppSettings
      yield* settings.observe({ publish: input.publish })
    }),
})

const AppSettingsGeneralUpdateInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  patch: AppSettingsGeneralPatchSchema,
})
const AppSettingsGeneralUpdateSuccessSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const AppSettingsGeneralUpdateFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-settings-general-update-failure"),
  reason: Schema.Literals(["settings-unavailable"]),
  redacted: Schema.Literal(true),
})
const AppSettingsDiagnosticsSchema = Schema.Struct({
  redacted: Schema.Literal(true),
})
const AppSettingsFailurePresentationSchema = Schema.Struct({
  label: Schema.String,
})

export const AppSettingsGeneralUpdateAction = Action.define({
  id: "app-settings.general.update",
  input: AppSettingsGeneralUpdateInputSchema,
  success: AppSettingsGeneralUpdateSuccessSchema,
  failure: AppSettingsGeneralUpdateFailureSchema,
  requires: [OuterClientAppSettings],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: AppSettingsDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSettingsFailurePresentationSchema,
    map: () => ({ label: "The setting could not be saved." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const settings = yield* OuterClientAppSettings
      yield* settings.updateGeneral({ patch: input.patch }).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "app-settings-general-update-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

const AppSettingsUpdatesRunInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  step: AppSettingsUpdateStepSchema,
})
const AppSettingsUpdatesRunFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-settings-updates-run-failure"),
  reason: Schema.Literals(["settings-unavailable"]),
  redacted: Schema.Literal(true),
})

export const AppSettingsUpdatesRunAction = Action.define({
  id: "app-settings.updates.run",
  input: AppSettingsUpdatesRunInputSchema,
  success: AppSettingsGeneralUpdateSuccessSchema,
  failure: AppSettingsUpdatesRunFailureSchema,
  requires: [OuterClientAppSettings],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: AppSettingsDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSettingsFailurePresentationSchema,
    map: () => ({ label: "The update could not be started." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const settings = yield* OuterClientAppSettings
      yield* settings.runUpdate({ step: input.step }).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "app-settings-updates-run-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

const AppSettingsCommandLineInputSchema = Schema.Struct({
  version: Schema.Literal(1),
  step: AppSettingsCommandLineStepSchema,
})
const AppSettingsCommandLineFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-settings-command-line-failure"),
  reason: Schema.Literals(["settings-unavailable"]),
  redacted: Schema.Literal(true),
})

export const AppSettingsCommandLineAction = Action.define({
  id: "app-settings.command-line.change",
  input: AppSettingsCommandLineInputSchema,
  success: AppSettingsGeneralUpdateSuccessSchema,
  failure: AppSettingsCommandLineFailureSchema,
  requires: [OuterClientAppSettings],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: AppSettingsDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSettingsFailurePresentationSchema,
    map: () => ({ label: "The Outer CLI could not be changed." }),
  },
  run: ({ input }) =>
    Effect.gen(function* () {
      const settings = yield* OuterClientAppSettings
      yield* settings.changeCommandLine({ step: input.step }).pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "app-settings-command-line-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

const AppSettingsResetDataInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const AppSettingsResetDataFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-settings-reset-data-failure"),
  reason: Schema.Literals(["settings-unavailable"]),
  redacted: Schema.Literal(true),
})

export const AppSettingsResetDataAction = Action.define({
  id: "app-settings.reset-data",
  input: AppSettingsResetDataInputSchema,
  success: AppSettingsGeneralUpdateSuccessSchema,
  failure: AppSettingsResetDataFailureSchema,
  requires: [OuterClientAppSettings],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: AppSettingsDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSettingsFailurePresentationSchema,
    map: () => ({ label: "Outer could not start the reset." }),
  },
  run: () =>
    Effect.gen(function* () {
      const settings = yield* OuterClientAppSettings
      yield* settings.resetData.pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "app-settings-reset-data-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      return { version: 1 as const }
    }),
})

const AppSettingsSignOutInputSchema = Schema.Struct({
  version: Schema.Literal(1),
})
const AppSettingsSignOutFailureSchema = Schema.Struct({
  version: Schema.Literal(1),
  _tag: Schema.Literal("app-settings-sign-out-failure"),
  reason: Schema.Literals(["settings-unavailable"]),
  redacted: Schema.Literal(true),
})

export const AppSettingsSignOutAction = Action.define({
  id: "app-settings.sign-out",
  input: AppSettingsSignOutInputSchema,
  success: AppSettingsGeneralUpdateSuccessSchema,
  failure: AppSettingsSignOutFailureSchema,
  requires: [OuterClientAppSettings],
  concurrency: { policy: "serialize" },
  diagnostics: {
    codec: AppSettingsDiagnosticsSchema,
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: AppSettingsFailurePresentationSchema,
    map: () => ({ label: "Outer could not sign you out." }),
  },
  run: () =>
    Effect.gen(function* () {
      const settings = yield* OuterClientAppSettings
      yield* settings.signOut.pipe(
        Effect.mapError(
          (failure) =>
            ({
              version: 1,
              _tag: "app-settings-sign-out-failure",
              reason: failure.reason,
              redacted: true,
            }) as const,
        ),
      )
      forgetSpaceThreadOutbox()
      clearSpaceThreadMemoryCaches()
      return { version: 1 as const }
    }),
})
