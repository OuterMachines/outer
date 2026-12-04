import {
  type NetworkOptionSettingValue,
  NetworkOptionSettingValueSchema,
} from "@outer/gate/contracts/network-option"
import type { SqliteGatewayDatabaseService } from "@outer/gate-adapters/sqlite"
import { Clock, Effect, Option, Schema } from "effect"
import { outerNetworkOptionSettings } from "#outer/database/network-option-settings-schema"

export type StoredNetworkOptionSettings = {
  readonly on: boolean | null
  readonly settings: Readonly<Record<string, NetworkOptionSettingValue>>
}

const decodeSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(Schema.String, NetworkOptionSettingValueSchema),
  ),
)

const EMPTY: StoredNetworkOptionSettings = { on: null, settings: {} }

export function readNetworkOptionSettings(
  database: SqliteGatewayDatabaseService,
) {
  return Effect.gen(function* () {
    const rows = yield* database.db
      .select()
      .from(outerNetworkOptionSettings)
      .all()
    return new Map<string, StoredNetworkOptionSettings>(
      rows.map((row) => [
        row.pluginId,
        {
          on: row.on === null ? null : row.on === 1,
          settings: Option.getOrElse(
            decodeSettings(row.settingsJson),
            () => ({}),
          ),
        },
      ]),
    )
  })
}

export function writeNetworkOptionSettings(
  database: SqliteGatewayDatabaseService,
  pluginId: string,
  change: {
    readonly on?: boolean | undefined
    readonly settings?:
      | Readonly<Record<string, NetworkOptionSettingValue>>
      | undefined
  },
) {
  return Effect.gen(function* () {
    const held =
      (yield* readNetworkOptionSettings(database)).get(pluginId) ?? EMPTY
    const next: StoredNetworkOptionSettings = {
      on: change.on ?? held.on,
      settings: { ...held.settings, ...change.settings },
    }
    const updatedAt = new Date(yield* Clock.currentTimeMillis).toISOString()
    const values = {
      on: next.on === null ? null : next.on ? 1 : 0,
      settingsJson: JSON.stringify(next.settings),
      updatedAt,
    }
    yield* database.db
      .insert(outerNetworkOptionSettings)
      .values({ pluginId, ...values })
      .onConflictDoUpdate({
        target: outerNetworkOptionSettings.pluginId,
        set: values,
      })
    return next
  })
}
