import {
  type AppSettingsCommand,
  type AppSettingsRecord,
  type AppSettingsResult,
  appSettingsUnavailable,
  makeAppSettingsLayer,
} from "@outer/client/app-settings-data"
import type { Effect } from "effect"

export const makeWebAppSettingsLayer = (input: {
  readonly baseUrl: string
  readonly userId: string
  readonly signOut: Effect.Effect<void, unknown>
}) => {
  const record: AppSettingsRecord = {
    version: 1,
    account: {
      name: input.userId,
      description: `Connected to ${new URL(input.baseUrl).host}`,
    },
    general: {
      launchAtLogin: false,
      installUpdatesAutomatically: false,
      updateChannel: "stable",
    },
    editableFields: [],
  }
  return makeAppSettingsLayer({
    invoke: (command: AppSettingsCommand): Promise<AppSettingsResult> =>
      Promise.resolve(
        command.kind === "read"
          ? { kind: "success", record }
          : { kind: "failed", failure: appSettingsUnavailable() },
      ),
    signOut: input.signOut,
  })
}
