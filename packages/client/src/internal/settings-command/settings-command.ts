import { Action, Command } from "@outer/constellation"
import { Context, Effect, Schema } from "effect"

/**
 * Opens the settings address. The application binds this to its router-owned
 * navigation catalog and merges it into every partition, so a keymap chord
 * can open settings through an Action with no React tree in the loop.
 */
export interface OuterClientSettingsNavigationService {
  readonly open: Effect.Effect<void>
}

export class OuterClientSettingsNavigation extends Context.Service<
  OuterClientSettingsNavigation,
  OuterClientSettingsNavigationService
>()("@outer/client/internal/OuterClientSettingsNavigation") {}

export const SettingsOpenAction = Action.define({
  id: "settings.open",
  input: Schema.Struct({ version: Schema.Literal(1) }),
  success: Schema.Struct({ version: Schema.Literal(1) }),
  failure: Schema.Struct({
    version: Schema.Literal(1),
    _tag: Schema.Literal("settings-open-failure"),
    redacted: Schema.Literal(true),
  }),
  requires: [OuterClientSettingsNavigation],
  concurrency: { policy: "replace" },
  diagnostics: {
    codec: Schema.Struct({ redacted: Schema.Literal(true) }),
    map: () => ({ redacted: true }),
  },
  failurePresentation: {
    codec: Schema.Struct({ label: Schema.String }),
    map: () => ({ label: "Settings could not be opened." }),
  },
  run: () =>
    Effect.gen(function* () {
      const settings = yield* OuterClientSettingsNavigation
      yield* settings.open
      return { version: 1 as const }
    }),
})

export const SettingsOpenCommand = Command.define({
  id: "settings.open",
  action: SettingsOpenAction,
})
